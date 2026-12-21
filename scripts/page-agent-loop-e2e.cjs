#!/usr/bin/env node
"use strict";

/**
 * End-to-end closed-loop verification for Shoggoth Page Components:
 * Agent Service -> MCP Product Tools (page_sdk_reference, page_asset_upload, page_write, page_read)
 * -> Transcript persistence + Live Run page_artifact event -> Native Content Projection
 * -> Service RPC (chunked page.get / page.render.open / page.render.read)
 * -> ShoggothBackend -> BackendRegistry -> /__api/pages/* HTTP + isolated sandbox frame CSP
 * -> Cold Service restart durability.
 */

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { createAgentService } = require("../app/agent-service/server");
const { fingerprintMcpToolCall } = require("../app/agent-service/mcp-product-tool-controller");
const { resolveServicePaths } = require("../app/agent-service/paths");
const { requestService, readClientToken } = require("../app/agent-service/client");
const { CodexRuntimeAdapter } = require("../app/agent-service/codex-runtime-adapter");
const { FakeHost } = require("./shoggoth-work-run-coordinator-unit.cjs");
const { SERVICE_PROTOCOL_VERSION } = require("../app/agent-service/service-protocol-version");
const {
  reduceNativeContent,
  projectNativeContent,
  projectNativeHistory,
} = require("../app/core/native-chat-ui-projection");
const { BackendRegistry } = require("../app/core/backend-registry");
const { ShoggothBackend } = require("../app/core/shoggoth-backend");
const { createPageApiHandler } = require("../app/page-api-handler");
const { PAGE_SANDBOX_CSP, PAGE_SANDBOX_HTTP_CSP } = require("../app/page-sandbox-html");

const VALID_TSX_V1 = `
import { Page, Section, Metrics, LineChart, Table, Image, Segmented, useState } from "shoggoth/page";

export default function QuarterlyBrief() {
  const [unit, setUnit] = useState<"usd" | "cny">("usd");
  const mult = unit === "usd" ? 1 : 7.2;
  return (
    <Page
      title="季度经营复盘报告"
      summary="包含核心指标、趋势图与本地上传图表资产"
      width="wide"
      lang="zh-Hans"
    >
      <Section
        heading="核心指标"
        actions={
          <Segmented
            value={unit}
            onChange={setUnit}
            options={[{ value: "usd", label: "USD" }, { value: "cny", label: "CNY" }]}
          />
        }
      >
        <Metrics
          metrics={[
            { label: "季度收入", value: (128 * mult).toFixed(1), detail: unit.toUpperCase() },
            { label: "活跃转化率", value: "42.6%", tone: "success" },
          ]}
        />
      </Section>
      <Section heading="月度走势">
        <LineChart
          points={[
            { label: "Jan", value: 38 * mult },
            { label: "Feb", value: 44 * mult },
            { label: "Mar", value: 46 * mult },
          ]}
          ceiling={50 * mult}
          unit={unit.toUpperCase()}
        />
        <Table columns={["月份", "复核样本"]} rows={[["Jan", "quote-table-row-42571"]]} />
      </Section>
      <Section heading="本地封面资产">
        <Image src="asset:cover.svg" alt="季度封面" caption="来自工作区本地上传" />
      </Section>
    </Page>
  );
}
`;

// Cross the page.get chunk boundary so a partial read cannot satisfy the quote check.
const VALID_TSX_V2 =
  VALID_TSX_V1.replace("季度经营复盘报告", "季度经营复盘报告（修订 v2）") +
  `\n/* ${"page quote fixture ".repeat(1500)}end of page source */\n`;

const BROKEN_TSX = `
import { Page } from "shoggoth/page";
export default function BadPage() {
  return <Page title="Bad"><form onSubmit={() => {}}><input /></form></Page>;
}
`;

const NONSTANDARD_TSX = `
import { Page, useState } from "shoggoth/page";
export default function Trend() {
  const [count, setCount] = useState(50);
  return <Page title="Trend">
    <button onClick={() => setCount(75)}>Switch view</button>
    <div style={{ width: count + "%", background: "blue" }} />
  </Page>;
}
`;

function createMockSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(`enc:${text}`, "utf8"),
    decryptString: (buf) => {
      const s = Buffer.from(buf).toString("utf8");
      if (!s.startsWith("enc:")) throw new Error("bad ciphertext");
      return s.slice(4);
    },
  };
}

async function httpRequest(port, method, urlPath, bodyObj) {
  return new Promise((resolve, reject) => {
    const payload = bodyObj !== undefined ? Buffer.from(JSON.stringify(bodyObj), "utf8") : null;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: urlPath,
        method,
        headers: payload
          ? { "Content-Type": "application/json", "Content-Length": payload.length }
          : {},
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function main() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-page-e2e-")));
  const paths = resolveServicePaths({
    userDataRoot: path.join(root, "ud"),
    stateRoot: path.join(root, "ud", "shoggoth-core"),
    profileRoot: path.join(root, "ud", "agent-service-profile"),
    cacheRoot: path.join(root, "cache"),
    trustedRoot: root,
  });
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(path.join(workspace, "charts"), { recursive: true });
  const coverSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="#2563eb"/></svg>';
  fs.writeFileSync(path.join(workspace, "charts", "cover.svg"), coverSvg, "utf8");
  fs.writeFileSync(path.join(workspace, "report-v2.canvas.tsx"), VALID_TSX_V2, "utf8");
  fs.writeFileSync(path.join(workspace, "nonstandard.canvas.tsx"), NONSTANDARD_TSX, "utf8");

  const fakeHost = new FakeHost([]);
  const runtime = new CodexRuntimeAdapter({
    runtimePool: {
      async get() {
        return fakeHost;
      },
      async stop() {},
      async stopAll() {},
    },
  });
  const dataSources = [
    {
      id: "metrics",
      kind: "https-json",
      url: "https://metrics.example/report",
      refreshSeconds: 10,
    },
  ];
  let reads = 0;
  const pageSourceRequest = async (url, options) => {
    assert.equal(url, dataSources[0].url);
    assert.deepEqual(options.headers, { Accept: "application/json" });
    return { body: Buffer.from(JSON.stringify({ total: ++reads })) };
  };
  let service = createAgentService({
    pageSourceRequest,
    paths,
    safeStorage: createMockSafeStorage(),
    builtinCliProfiles: false,
    prewarmMcpAuth: false,
    codexRuntimeAdapter: runtime,
    runtimeManager: runtime,
    runtimeSupportDiscover: async (_binding, profile) => ({
      installed: true,
      releaseEnabled: true,
      authenticated: true,
      models: [profile.defaultModel],
      attachmentKinds: ["file"],
      permissionEnforcementProven: true,
    }),
  });
  let server = null;
  let backend = null;

  try {
    await service.start();
    const profiles = service.productStore.listAgentProfiles();
    assert.ok(profiles.length >= 1, "default native agent profile exists");
    const profile = profiles[0];
    const token = readClientToken(paths);

    // 1. Create a real native chat session and an active WorkRun
    const createdSession = await requestService(paths, {
      version: SERVICE_PROTOCOL_VERSION,
      token,
      method: "chat.session.create",
      params: {
        profileId: profile.id,
        workspace,
        operationId: `op-sess-${crypto.randomUUID()}`,
        createdAt: Date.now(),
      },
    });
    const session = createdSession.session;
    assert.ok(session?.sessionKey, "chat session created");

    const run = service.workDispatcher.enqueue({
      id: `run-${crypto.randomUUID()}`,
      profileId: profile.id,
      source: "chat",
      sourceId: session.sessionKey,
      workspace,
      idempotencyKey: `shoggoth:chat-send:${crypto.randomUUID()}`,
    });
    service.workDispatcher.admit(run.id);
    service.workDispatcher.transition(run.id, "running");
    service.hookService.freezeRun(service.workDispatcher.getRun(run.id), profile);

    const scope = {
      runId: run.id,
      assertCurrent: () => {},
      signal: new AbortController().signal,
    };
    const auth = () => ({ profileId: profile.id, callId: crypto.randomUUID() });

    // 2. Agent calls page_sdk_reference
    const sdkRes = await service.mcpProductToolController.handle(
      "page_sdk_reference",
      { topic: "charts" },
      auth(),
      scope,
    );
    assert.equal(sdkRes.ok, true);
    assert.equal(sdkRes.sdkModule, "shoggoth/page");
    assert.match(sdkRes.referenceMarkdown, /LineChart/);
    assert.match(sdkRes.referenceMarkdown, /Segmented/);
    assert.match(sdkRes.decisionPrompt, /before creating or revising a Page/iu);

    // 3. Agent uploads local workspace asset & verifies path traversal rejection
    await assert.rejects(
      () =>
        service.mcpProductToolController.handle(
          "page_asset_upload",
          { relativePath: "../outside.svg" },
          auth(),
          scope,
        ),
      (err) => err?.code === "PAGE_ASSET_INVALID",
      "rejects workspace path escape",
    );
    const assetRes = await service.mcpProductToolController.handle(
      "page_asset_upload",
      { relativePath: "charts/cover.svg" },
      auth(),
      scope,
    );
    assert.equal(assetRes.ok, true);
    assert.equal(assetRes.assetRef, "asset:cover.svg");
    assert.equal(assetRes.mimeType, "image/svg+xml");

    // 4. Agent submits broken TSX (<form>) -> structured diagnostics, no crash, no transcript pollution
    const badRes = await service.mcpProductToolController.handle(
      "page_write",
      { source: BROKEN_TSX },
      auth(),
      scope,
    );
    assert.equal(badRes.ok, false);
    assert.equal(badRes.compiled, false);
    assert.ok(
      Array.isArray(badRes.diagnostics) &&
        badRes.diagnostics.some((d) => d.code === "PAGE_FORM_FORBIDDEN"),
    );
    assert.equal(service.mcpProductToolController.poisonError, null);

    // 5. Agent self-heals and calls page_write with valid TSX (v1)
    const writeV1 = await service.mcpProductToolController.handle(
      "page_write",
      { source: VALID_TSX_V1, dataSources, note: "初版复盘" },
      auth(),
      scope,
    );
    assert.equal(writeV1.ok, true);
    assert.equal(writeV1.compiled, true);
    assert.equal(writeV1.publishedInChat, true);
    assert.equal(writeV1.revision, 1);
    assert.equal(writeV1.title, "季度经营复盘报告");
    assert.deepEqual(writeV1.missingAssets, []);
    assert.equal(writeV1.part?.type, "page_artifact");
    assert.equal(writeV1.uiTarget, undefined, "the chat card is the Page entry point");

    const refusedRevision = await service.mcpProductToolController.handle(
      "page_write",
      { pageId: writeV1.pageId, sourceFile: "nonstandard.canvas.tsx" },
      auth(),
      scope,
    );
    assert.equal(refusedRevision.ok, false);
    assert.equal(refusedRevision.compiled, false);
    assert.equal(refusedRevision.publishedInChat, undefined);
    assert.deepEqual(
      refusedRevision.diagnostics.map((diagnostic) => diagnostic.code),
      ["PAGE_STANDARD_COMPONENT_REQUIRED", "PAGE_STANDARD_COMPONENT_REQUIRED"],
    );
    assert.match(refusedRevision.diagnostics[0].message, /Segmented/);
    assert.match(refusedRevision.diagnostics[1].message, /Bars/);

    // 6. Verify Transcript persistence + Chat History projection + Live Run Stream projection
    const history = await requestService(paths, {
      version: SERVICE_PROTOCOL_VERSION,
      token,
      method: "chat.history",
      params: { sessionKey: session.sessionKey, cursor: null, limit: 50 },
    });
    const pageMsgs = (history.messages || []).filter((item) =>
      item.payload?.message?.content?.some(
        (p) => p?.type === "page_artifact" && p.pageId === writeV1.pageId,
      ),
    );
    assert.equal(pageMsgs.length, 1, "chat.history contains durable page_artifact");

    // Verify projectNativeHistory preserves page_artifact directly
    const projectedHist = projectNativeHistory([pageMsgs[0].payload.message]);
    assert.equal(projectedHist[0].content[0].type, "page_artifact");

    // Verify live run event stream carries page_artifact via real run.subscribe RPC
    const streamSnap = await requestService(paths, {
      version: SERVICE_PROTOCOL_VERSION,
      token,
      method: "run.subscribe",
      params: { runId: run.id, streamId: null, afterSeq: 0, limit: 50 },
    });
    const livePageEvent = (streamSnap.events || []).find((e) => e.type === "page_artifact");
    assert.ok(livePageEvent, "live WorkRun event stream emitted page_artifact");
    const liveState = {};
    const view = reduceNativeContent(liveState, run.id, livePageEvent);
    assert.equal(view.hasUi, true);
    const projectedLive = projectNativeContent(view, false);
    assert.equal(projectedLive[0].type, "page_artifact");
    assert.equal(projectedLive[0].pageId, writeV1.pageId);

    // 7. Agent calls page_read & revises via workspace sourceFile (v2)
    const readRes = await service.mcpProductToolController.handle(
      "page_read",
      { pageId: writeV1.pageId },
      auth(),
      scope,
    );
    assert.equal(readRes.ok, true);
    assert.equal(readRes.uiTarget, undefined);
    assert.equal(readRes.revision, 1);
    assert.deepEqual(readRes.dataSources, dataSources);
    const discovery = await service.mcpProductToolController.handle(
      "page_sdk_reference",
      { topic: "data" },
      auth(),
      scope,
    );
    assert.ok(Array.isArray(discovery.available.connectors));
    assert.match(discovery.referenceMarkdown, /refreshSources/);
    assert.match(readRes.sourceChunk, /季度经营复盘报告/);

    const legacyArgs = { source: VALID_TSX_V1, note: "初版复盘" };
    const legacyAuth = auth();
    const legacyReceipt = service.productStore.beginMcpToolCall({
      ...legacyAuth,
      name: "page_write",
      fingerprint: fingerprintMcpToolCall("page_write", legacyArgs),
      binding: null,
      createdAt: Date.now(),
    });
    service.productStore.completeMcpToolCall({
      id: legacyReceipt.id,
      outcome: {
        ok: true,
        result: { ...writeV1, uiTarget: { href: `#/pages?id=${writeV1.pageId}` } },
      },
    });
    const replay = await service.mcpProductToolController.handle(
      "page_write",
      legacyArgs,
      legacyAuth,
      scope,
    );
    assert.deepEqual(replay, writeV1, "old receipts replay the Page without a Studio link");

    const writeV2 = await service.mcpProductToolController.handle(
      "page_write",
      { pageId: writeV1.pageId, sourceFile: "report-v2.canvas.tsx", note: "升级到 v2" },
      auth(),
      scope,
    );
    assert.equal(writeV2.ok, true);
    assert.equal(writeV2.revision, 2);
    assert.equal(writeV2.title, "季度经营复盘报告（修订 v2）");
    const quoteSession = service.chatSessionStore.createSession({
      profileId: profile.id,
      workspace,
      operationId: "page-quote-session",
      createdAt: Date.now(),
    });

    // 8. Wire ShoggothBackend -> BackendRegistry -> Page API Handler over real HTTP
    backend = new ShoggothBackend({
      paths,
      ensureService: async () => {},
    });
    await backend.start();
    const registry = new BackendRegistry();
    registry.register(backend);
    registry.setInspirationOwner(backend);

    const api = createPageApiHandler({ registry });
    server = http.createServer((req, res) => {
      const pathname = new URL(req.url, "http://127.0.0.1").pathname;
      const segs = pathname.slice("/__api/".length).split("/").filter(Boolean);
      const sendJson = (r, status, data) => {
        const buf = Buffer.from(JSON.stringify(data), "utf8");
        r.writeHead(status, {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": buf.length,
        });
        r.end(buf);
      };
      void api.handle(req, res, segs, sendJson);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;

    const compileResponse = await httpRequest(port, "POST", "/__api/pages/compile", {
      source: NONSTANDARD_TSX,
    });
    const saveResponse = await httpRequest(port, "POST", "/__api/pages/save", {
      id: writeV1.pageId,
      source: NONSTANDARD_TSX,
    });
    assert.equal(compileResponse.status, 200);
    assert.equal(saveResponse.status, 200);
    const checked = JSON.parse(compileResponse.text);
    const refusedSave = JSON.parse(saveResponse.text);
    assert.equal(checked.ok, false);
    assert.equal(refusedSave.ok, false);
    assert.equal(checked.diagnostics[0].code, "PAGE_STANDARD_COMPONENT_REQUIRED");
    assert.deepEqual(refusedSave.diagnostics, checked.diagnostics);

    const listResp = await httpRequest(port, "GET", "/__api/pages");
    assert.equal(listResp.status, 200);
    const listJson = JSON.parse(listResp.text);
    assert.equal(listJson.ok, true);
    const found = listJson.pages.find((p) => p.id === writeV1.pageId);
    assert.ok(
      found,
      "Agent-created page appears in /__api/pages via BackendRegistry -> Agent Service",
    );
    assert.equal(found.revision, 2);
    assert.equal(found.sourceHash, writeV2.sourceHash);

    const metadataResponse = await httpRequest(
      port,
      "GET",
      `/__api/pages/detail?id=${writeV1.pageId}&metadata=1`,
    );
    assert.equal(metadataResponse.status, 200);
    assert.deepEqual(JSON.parse(metadataResponse.text), {
      ok: true,
      page: { id: writeV1.pageId, revision: 2, firstAvailableRevision: 1, title: writeV2.title },
    });

    // Render sandbox frame via registry & fetch isolated frame document
    const renderResp = await httpRequest(port, "POST", "/__api/pages/render", {
      id: writeV1.pageId,
      theme: "dark",
    });
    const renderJson = JSON.parse(renderResp.text);
    assert.equal(renderJson.ok, true);
    assert.equal(renderJson.metadata.revision, 2);
    assert.deepEqual(renderJson.metadata.dataSources, [{ id: "metrics", refreshSeconds: 10 }]);
    const readSource = async (revision, sourceId = "metrics") =>
      httpRequest(port, "POST", "/__api/pages/source", {
        id: writeV1.pageId,
        revision,
        sourceId,
      });
    const live = JSON.parse((await readSource(2)).text);
    assert.deepEqual(live.value, { total: 1 });
    assert.ok(Date.parse(live.asOf));
    assert.deepEqual(JSON.parse((await readSource(2)).text).value, { total: 2 });
    assert.equal(JSON.parse((await readSource(1)).text).clear, true);
    assert.equal((await readSource(2, "undeclared")).status, 400);
    assert.equal(reads, 2);
    assert.match(renderJson.frameUrl, /^\/__api\/pages\/frame\?ticket=[a-f0-9]{32}$/);

    const frameResp = await httpRequest(port, "GET", renderJson.frameUrl);
    assert.equal(frameResp.status, 200);
    assert.equal(frameResp.headers["content-security-policy"], PAGE_SANDBOX_HTTP_CSP);
    const frameCspDirectives = String(frameResp.headers["content-security-policy"] || "")
      .toLowerCase()
      .split(";")
      .map((d) => d.trim());
    assert.ok(
      frameCspDirectives.includes("sandbox allow-scripts"),
      "HTTP CSP must enforce sandbox allow-scripts",
    );
    assert.ok(
      !frameCspDirectives.some((d) => d.includes("allow-same-origin")),
      "HTTP CSP must not allow-same-origin",
    );
    assert.ok(
      frameCspDirectives.includes("frame-ancestors 'self'"),
      "HTTP CSP must enforce frame-ancestors 'self'",
    );
    assert.match(frameResp.text, /季度经营复盘报告（修订 v2）/);

    const expiredThumbResp = await httpRequest(
      port,
      "GET",
      `/__api/pages/frame?ticket=${"0".repeat(32)}&layout=thumbnail`,
    );
    assert.equal(expiredThumbResp.status, 404);
    assert.equal(expiredThumbResp.headers["content-security-policy"], PAGE_SANDBOX_HTTP_CSP);
    const originalFrame = JSON.parse(
      (
        await httpRequest(port, "POST", "/__api/pages/render", {
          id: writeV1.pageId,
          revision: 1,
        })
      ).text,
    );
    assert.equal(originalFrame.metadata.revision, 1);
    const originalHtml = (await httpRequest(port, "GET", originalFrame.frameUrl)).text;
    assert.ok(originalHtml.includes(writeV1.title));
    assert.ok(!originalHtml.includes(writeV2.title));
    const unavailable = JSON.parse(
      (
        await httpRequest(port, "POST", "/__api/pages/render", {
          id: writeV1.pageId,
          revision: 3,
        })
      ).text,
    );
    assert.equal(unavailable.ok, false);
    assert.equal(unavailable.diagnostics[0].code, "PAGE_REVISION_UNAVAILABLE");
    assert.match(frameResp.text, /data:image\/svg\+xml;base64,/);

    // Standalone offline export
    const standaloneResp = await httpRequest(port, "POST", "/__api/pages/render", {
      id: writeV1.pageId,
      standalone: true,
    });
    const standaloneJson = JSON.parse(standaloneResp.text);
    assert.equal(standaloneJson.ok, true);
    assert.ok(standaloneJson.html.length > 200_000, "standalone HTML embeds runtime");
    assert.ok(
      standaloneJson.html.includes(
        `<meta http-equiv="Content-Security-Policy" content="${PAGE_SANDBOX_CSP}" />`,
      ),
      "standalone HTML keeps meta PAGE_SANDBOX_CSP",
    );
    assert.ok(
      !standaloneJson.html.includes("frame-ancestors"),
      "standalone HTML meta omits frame-ancestors",
    );

    // The ordinary chat send path resolves the reference, saves a text snapshot,
    // and inlines the complete content in the Runtime's user message.
    service.workDispatcher.transition(run.id, "completed");
    const quoteKey = `agent:${backend.getAgents()[0].id}:${quoteSession.sessionKey}`;
    const quoteText = `> ${writeV2.title}\n\nWhat does the Page show for January?`;
    const abortQuote = new AbortController();
    const originalQuote = await backend._resolveChatPageQuote(
      writeV1.pageId,
      {
        profile: { id: profile.id },
        sessionKey: quoteSession.sessionKey,
      },
      1,
    );
    assert.ok(Buffer.from(originalQuote.content, "base64").toString("utf8").includes(VALID_TSX_V1));
    assert.equal(originalQuote.fileName, writeV1.pageId + "-v1.tsx");
    let failure;
    const sendId = crypto.randomUUID();
    const phases = [];
    const quotedSend = backend.sendMessage(
      quoteKey,
      quoteText,
      sendId,
      {
        error: (message, details) => {
          failure = { message, details };
        },
        status: (value) => {
          phases.push(value);
        },
      },
      { attachments: [{ pageQuote: writeV1.pageId }], signal: abortQuote.signal },
    );
    try {
      const deadline = Date.now() + 8_000;
      while (!fakeHost.lastTurnStartParams && !failure && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.ok(
        fakeHost.lastTurnStartParams,
        failure
          ? JSON.stringify(failure)
          : `Page quote did not reach turn/start. ${JSON.stringify({
              phases,
              runs: service.workRunCoordinator
                .listSessionRuns(quoteSession.sessionKey)
                .map((r) => [r.status, r.errorCode]),
            })}`,
      );
      const modelText = fakeHost.lastTurnStartParams.input
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");
      assert.ok(modelText.includes(quoteText));
      assert.ok(
        modelText.includes(VALID_TSX_V2),
        "Runtime receives the complete quoted revision across IPC chunks",
      );
      assert.match(modelText, /quote-table-row-42571/u);
      assert.match(modelText, /label: "Jan", value: 38 \* mult/u);
    } finally {
      abortQuote.abort();
      await quotedSend;
    }

    const rejectId = crypto.randomUUID();
    let rejection;
    await backend.sendMessage(
      quoteKey,
      quoteText,
      rejectId,
      {
        error: (_message, details) => {
          rejection = details;
        },
      },
      { attachments: [{ pageQuote: "missing-quoted-page" }] },
    );
    assert.equal(rejection?.code, "CHAT_PAGE_QUOTE_UNAVAILABLE");
    assert.equal(rejection?.admissionAccepted, false);
    assert.equal(fakeHost.turnStartCalls, 1, "A missing quote must not start another turn");
    await assert.rejects(
      () =>
        backend._resolveChatPageQuote(writeV1.pageId, {
          profile: { id: "another-profile" },
          sessionKey: crypto.randomUUID(),
        }),
      { code: "CHAT_PAGE_QUOTE_UNAVAILABLE", admissionAccepted: false },
    );

    // 9. Cold restart durability test
    await new Promise((resolve) => server.close(resolve));
    server = null;
    await backend.stop();
    backend = null;
    await service.stop({ notify: false });

    service = createAgentService({
      pageSourceRequest,
      paths,
      safeStorage: createMockSafeStorage(),
      builtinCliProfiles: false,
      prewarmMcpAuth: false,
    });
    await service.start();
    const restartedToken = readClientToken(paths);
    const persisted = await requestService(paths, {
      version: SERVICE_PROTOCOL_VERSION,
      token: restartedToken,
      method: "page.get",
      params: { id: writeV1.pageId, offset: 0, maxBytes: 24 * 1024 },
    });
    assert.equal(persisted.ok, true);
    assert.equal(Object.hasOwn(persisted, "chat"), false, "regular Page reads omit chat binding");
    assert.equal(persisted.page.revision, 2);
    assert.equal(persisted.page.title, "季度经营复盘报告（修订 v2）");
    assert.match(persisted.sourceChunk, /季度经营复盘报告（修订 v2）/);
    const restored = await requestService(paths, {
      version: SERVICE_PROTOCOL_VERSION,
      token: restartedToken,
      method: "page.source.read",
      params: { id: writeV1.pageId, revision: 2, sourceId: "metrics" },
    });
    assert.deepEqual(restored.value, { total: 3 });
    const original = await requestService(paths, {
      version: SERVICE_PROTOCOL_VERSION,
      token: restartedToken,
      method: "page.get",
      params: {
        id: writeV1.pageId,
        revision: 1,
        offset: 0,
        maxBytes: 24 * 1024,
        includeChat: true,
      },
    });
    assert.equal(original.page.revision, 1);
    assert.deepEqual(original.chat, {
      sessionKey: session.sessionKey,
      eventId: writeV1.part.sourceEventId,
      part: 0,
    });
    assert.equal(original.sourceChunk, VALID_TSX_V1);

    console.log(
      `PASS page-agent-loop-e2e (pageId=${writeV1.pageId}, v1->v2, frameCSP=ok, standalone=${(standaloneJson.html.length / 1024).toFixed(1)}KiB, completePageQuote=ok, restartPersistence=ok)`,
    );
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (backend)
      try {
        await backend.stop();
      } catch {}
    if (service)
      try {
        await service.stop({ notify: false });
      } catch {}
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
