#!/usr/bin/env node

import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { constants as fsConstants, createReadStream } from "node:fs";
import {
  access,
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parsePackagedSmokeOptions } from "./shoggoth-packaged-smoke-options.cjs";
import { runStapler } from "./release-stapler.cjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), "..");
const configuredArtifactRoot = process.env.SHOGGOTH_SMOKE_DIST_DIR;
const cli = parsePackagedSmokeOptions(process.argv.slice(2), {
  artifactRoot: configuredArtifactRoot,
});
const ARTIFACT_ROOT =
  configuredArtifactRoot === undefined
    ? path.join(REPO_ROOT, "dist")
    : path.normalize(configuredArtifactRoot);
const require = createRequire(import.meta.url);
const { CODEX_VERSION } = require("../app/agent-service/codex-schema-contract.js");
const { SERVICE_PROTOCOL_VERSION: EXPECTED_SERVICE_PROTOCOL_VERSION } = require(
  path.join(REPO_ROOT, "app/agent-service/service-protocol-version.js"),
);
assert.equal(
  Number.isSafeInteger(EXPECTED_SERVICE_PROTOCOL_VERSION) && EXPECTED_SERVICE_PROTOCOL_VERSION > 0,
  true,
);
const {
  extractFile: extractAsarFile,
  listPackage: listAsarFiles,
  statFile: statAsarFile,
} = require("@electron/asar");
const yauzl = require("yauzl");
const OUTPUT_LIMIT = 512 * 1024;
// Rosetta 首次冷启动可能需要几十秒；保持有界，但不要把冷启动误判为 runtime 失败。
const TIMEOUT_MS = 90_000;
const CLAUDE_AGENT_SDK_VERSION = "0.3.329";
const EXPECTED_DIRECTORIES = [
  "bin",
  "codex-path",
  "codex-resources",
  "codex-resources/voice",
  "codex-resources/voice/bin",
  "codex-resources/voice/lib",
  "codex-resources/voice/licenses",
  "codex-resources/voice/plugins",
];
const EXPECTED_FILES = [
  "bin/codex",
  "bin/codex-code-mode-host",
  "bin/codex-exec-server",
  "codex-package.json",
  "codex-path/rg",
  "codex-resources/voice/NOTICE.md",
  "codex-resources/voice/bin/codex-voice-host",
  "codex-resources/voice/lib/libffi.8.dylib",
  "codex-resources/voice/lib/libgio-2.0.0.dylib",
  "codex-resources/voice/lib/libglib-2.0.0.dylib",
  "codex-resources/voice/lib/libgmodule-2.0.0.dylib",
  "codex-resources/voice/lib/libgobject-2.0.0.dylib",
  "codex-resources/voice/lib/libgstapp-1.0.0.dylib",
  "codex-resources/voice/lib/libgstaudio-1.0.0.dylib",
  "codex-resources/voice/lib/libgstbase-1.0.0.dylib",
  "codex-resources/voice/lib/libgstnet-1.0.0.dylib",
  "codex-resources/voice/lib/libgstpbutils-1.0.0.dylib",
  "codex-resources/voice/lib/libgstreamer-1.0.0.dylib",
  "codex-resources/voice/lib/libgstrtp-1.0.0.dylib",
  "codex-resources/voice/lib/libgsttag-1.0.0.dylib",
  "codex-resources/voice/lib/libgstvideo-1.0.0.dylib",
  "codex-resources/voice/lib/libintl.8.dylib",
  "codex-resources/voice/lib/libopus.0.dylib",
  "codex-resources/voice/lib/libpcre2-8.0.dylib",
  "codex-resources/voice/lib/libz.1.dylib",
  "codex-resources/voice/licenses/LGPL-2.1.txt",
  "codex-resources/voice/licenses/Opus.txt",
  "codex-resources/voice/licenses/PCRE2.md",
  "codex-resources/voice/licenses/libffi.txt",
  "codex-resources/voice/licenses/proxy-libintl.txt",
  "codex-resources/voice/licenses/sljit.txt",
  "codex-resources/voice/licenses/zlib.txt",
  "codex-resources/voice/manifest.json",
  "codex-resources/voice/plugins/libgstapp.dylib",
  "codex-resources/voice/plugins/libgstaudioconvert.dylib",
  "codex-resources/voice/plugins/libgstaudioresample.dylib",
  "codex-resources/voice/plugins/libgstcoreelements.dylib",
  "codex-resources/voice/plugins/libgstopus.dylib",
  "codex-resources/voice/plugins/libgstrtp.dylib",
  "codex-resources/voice/plugins/libgstrtpmanager.dylib",
  "codex-resources/voice/runtime.json",
  "codex-resources/voice/sources.json",
];
const MACHO_MAGIC = new Set([
  "cafebabe",
  "bebafeca",
  "cafebabf",
  "bfbafeca",
  "feedface",
  "cefaedfe",
  "feedfacf",
  "cffaedfe",
]);

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function runCaptured(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? REPO_ROOT,
      env: options.env ?? {
        PATH: process.env.PATH ?? "",
        TMPDIR: process.env.TMPDIR ?? tmpdir(),
        // Keep the selected Apple toolchain for lipo/xcrun without inheriting credentials.
        ...(process.env.DEVELOPER_DIR ? { DEVELOPER_DIR: process.env.DEVELOPER_DIR } : {}),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    };
    const append = (name, previous, chunk) => {
      const next = previous + chunk.toString("utf8");
      if (Buffer.byteLength(next) > (options.outputLimit ?? OUTPUT_LIMIT)) {
        child.kill("SIGKILL");
        finish(new Error(`${name} exceeded output limit`));
      }
      return next;
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new Error(`${path.basename(command)} timed out`));
    }, options.timeoutMs ?? TIMEOUT_MS);
    child.stdout.on("data", (chunk) => {
      stdout = append("stdout", stdout, chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr = append("stderr", stderr, chunk);
    });
    child.once("error", finish);
    child.once("close", (code, signal) => finish(undefined, { code, signal, stdout, stderr }));
  });
}

async function verifyPackagedRunAsNode(appPath, electronExecutable) {
  const canonicalAppPath = await realpath(appPath);
  const resourcesPath = path.join(canonicalAppPath, "Contents", "Resources");
  const canonicalExecutable = path.join(canonicalAppPath, "Contents", "MacOS", "Shoggoth");
  const bootstrapPath = path.join(resourcesPath, "app.asar", "app", "bootstrap.js");
  const relayPath = path.join(resourcesPath, "app.asar", "app", "runtime-mcp-relay.js");
  const agentServicePath = path.join(resourcesPath, "app.asar", "app", "agent-service.js");
  const agentServiceServerPath = path.join(
    resourcesPath,
    "app.asar",
    "app",
    "agent-service",
    "server.js",
  );
  const standaloneMcpClientPath = path.join(
    resourcesPath,
    "app.asar",
    "app",
    "agent-service",
    "native-mcp-client-manager.js",
  );
  const scratchPath = await mkdtemp(path.join(tmpdir(), "shoggoth-run-as-node-"));
  await chmod(scratchPath, 0o700);
  try {
    const probe = await runCaptured(
      electronExecutable,
      [
        "-e",
        `
      "use strict";
      const assert = require("node:assert/strict");
      const { execFileSync } = require("node:child_process");
      const fs = require("node:fs");
      const path = require("node:path");
      (async () => {
        const relay = require(${JSON.stringify(relayPath)});
        const agentService = require(${JSON.stringify(agentServicePath)});
        require(${JSON.stringify(path.join(resourcesPath, "app.asar/app/bootstrap-role.js"))})
          .assertServiceRoleIsolation();
        const agentServiceServer = require(${JSON.stringify(agentServiceServerPath)});
        const standaloneMcpClient = require(${JSON.stringify(standaloneMcpClientPath)});
        const { resolveServicePaths } = require(${JSON.stringify(path.join(resourcesPath, "app.asar/app/agent-service/paths.js"))});
        const { createRuntimeCliAuth } = require(${JSON.stringify(path.join(resourcesPath, "app.asar/app/runtime-cli-auth.js"))});
        const { normalizeConfig, projectNativeRuntimeConfig } = require(${JSON.stringify(path.join(resourcesPath, "app.asar/app/core/config-store.js"))});
        const { lexicalTerms } = require(${JSON.stringify(path.join(resourcesPath, "app.asar/app/agent-service/conversation-recall-index.js"))});
        const { DatabaseSync } = require("node:sqlite");
        const sqlitePath = path.join(${JSON.stringify(scratchPath)}, "recall-fts-smoke.sqlite");
        const terms = lexicalTerms("蓝色番茄");
        assert.deepEqual(lexicalTerms("蓝色"), ["蓝色"]);
        let sqlite = new DatabaseSync(sqlitePath);
        sqlite.exec("CREATE VIRTUAL TABLE recall_fts USING fts5(search_terms, tokenize='unicode61')");
        sqlite.prepare("INSERT INTO recall_fts(search_terms) VALUES (?)").run(terms.join(" "));
        sqlite.close();
        sqlite = new DatabaseSync(sqlitePath);
        const match = sqlite.prepare("SELECT search_terms FROM recall_fts WHERE recall_fts MATCH ?")
          .get('"蓝色"');
        assert.equal(match?.search_terms, terms.join(" "));
        sqlite.close();
        fs.unlinkSync(sqlitePath);
        const authCatalog = createRuntimeCliAuth({
          paths: resolveServicePaths({ homeDir: ${JSON.stringify(scratchPath)} }),
          homedir: ${JSON.stringify(scratchPath)}, parentEnv: {},
          packaged: true, resourcesPath: ${JSON.stringify(resourcesPath)},
        });
        await new Promise((resolve) => setTimeout(resolve, 750));
        const rows = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,command="], {
          encoding: "utf8", maxBuffer: 1024 * 1024,
        }).split("\\n").map((line) => /^\\s*(\\d+)\\s+(\\d+)\\s+(.*)$/u.exec(line))
          .filter(Boolean).map((match) => ({
            pid: Number(match[1]), ppid: Number(match[2]), command: match[3],
          }));
        const descendants = [];
        const pending = [process.pid];
        while (pending.length > 0) {
          const parentPid = pending.shift();
          for (const row of rows) {
            if (row.ppid !== parentPid || descendants.some((item) => item.pid === row.pid)) continue;
            descendants.push(row);
            pending.push(row.pid);
          }
        }
        process.stdout.write(JSON.stringify({
          execPath: process.execPath,
          resourcesPath: process.resourcesPath,
          nodeVersion: process.versions.node,
          processArch: process.arch,
          electronVersion: process.versions.electron,
          sqliteFtsChineseBigram: Boolean(match),
          bootstrapResolved: require.resolve(${JSON.stringify(bootstrapPath)}),
          relayResolved: require.resolve(${JSON.stringify(relayPath)}),
          relayStartType: typeof relay.startRuntimeMcpRelay,
          agentServiceResolved: require.resolve(${JSON.stringify(agentServicePath)}),
          agentServiceStartType: typeof agentService.startAgentServiceProcess,
          agentServiceServerResolved: require.resolve(${JSON.stringify(agentServiceServerPath)}),
          agentServiceCreateType: typeof agentServiceServer.createAgentService,
          standaloneMcpClientResolved: require.resolve(${JSON.stringify(standaloneMcpClientPath)}),
          standaloneMcpClientType: typeof standaloneMcpClient.NativeMcpClientManager,
          initialRuntimeConfig: projectNativeRuntimeConfig(normalizeConfig({})),
          enabledRuntimeAccountIds: require(${JSON.stringify(path.join(resourcesPath, "app.asar/app/agent-service/runtime-account.js"))}).DEFAULT_RUNTIME_ACCOUNTS
            .filter(account => require(${JSON.stringify(path.join(resourcesPath, "app.asar/app/runtime-availability.js"))}).isRuntimeAvailable(account.runtime))
            .map(account => account.id),
          authCatalog: authCatalog.map(row => ({
            id: row.runtimeAccountId, kind: row.accountKind, home: row.accountHome,
            binaryPath: row.binaryPath,
          })),
          forbiddenDescendants: descendants.filter(({ command }) => (
            /--type=gpu-process|network\\.mojom\\.NetworkService|Network Service/u.test(command)
          )),
        }));
      })().catch((error) => {
        process.stderr.write(String(error?.stack || error));
        process.exitCode = 1;
      });
    `,
      ],
      {
        cwd: scratchPath,
        timeoutMs: TIMEOUT_MS,
        env: {
          ELECTRON_RUN_AS_NODE: "1",
          HOME: scratchPath,
          PATH: "/usr/bin:/bin",
          TMPDIR: scratchPath,
        },
      },
    );
    assert.equal(probe.code, 0, `${appPath} RunAsNode probe failed: ${probe.stderr}`);
    const result = JSON.parse(probe.stdout);
    assert.equal(result.execPath, canonicalExecutable);
    assert.equal(result.resourcesPath, resourcesPath);
    assert.match(result.nodeVersion, /^\d+\.\d+\.\d+$/u);
    assert.match(result.electronVersion, /^\d+\.\d+\.\d+$/u);
    assert.equal(
      result.sqliteFtsChineseBigram,
      true,
      "packaged Electron node:sqlite must persist and query Chinese FTS5 bigrams",
    );
    assert(["arm64", "x64"].includes(result.processArch));
    assert.equal(result.bootstrapResolved, bootstrapPath);
    assert.equal(result.relayResolved, relayPath);
    assert.equal(result.relayStartType, "function");
    assert.equal(result.agentServiceResolved, agentServicePath);
    assert.equal(result.agentServiceStartType, "function");
    assert.equal(result.agentServiceServerResolved, agentServiceServerPath);
    assert.equal(result.agentServiceCreateType, "function");
    assert.equal(result.standaloneMcpClientResolved, standaloneMcpClientPath);
    assert.equal(
      result.standaloneMcpClientType,
      "function",
      "packaged independent MCP client must load",
    );
    assert.deepEqual(
      result.initialRuntimeConfig,
      {
        revision: 0,
        maxActive: 32,
        startupConcurrency: 8,
        flags: {
          runtimeAdmissionV1: true,
          runtimeContextLifecycleV1: true,
          runtimeMultiBinding: true,
          runtimeConversationHandoff: true,
        },
      },
      "fresh packaged App must enable the shipped Runtime switching and lifecycle features",
    );
    assert.deepEqual(
      result.authCatalog.map((row) => row.id).sort(),
      result.enabledRuntimeAccountIds.sort(),
      "desktop startup must resolve every enabled account exactly once",
    );
    const managed = result.authCatalog.filter((row) => row.kind === "shoggoth-managed");
    assert.equal(managed.length, 1);
    assert.equal(
      managed[0].home,
      path.join(
        scratchPath,
        "Library/Application Support/Shoggoth",
        "shoggoth-core/runtime-accounts/codex",
        managed[0].id,
        "home",
      ),
    );
    assert.ok(managed[0].binaryPath, "managed account must resolve the bundled runtime");
    assert.deepEqual(
      await readdir(scratchPath),
      [],
      "desktop auth catalog must not create Runtime Homes",
    );
    assert.deepEqual(
      result.forbiddenDescendants,
      [],
      "RunAsNode must not start GPU or Network Service child processes",
    );
  } finally {
    await rm(scratchPath, { recursive: true, force: true });
  }
}

async function verifyPackagedService(appPath) {
  const canonicalAppPath = await realpath(appPath);
  const resourcesPath = path.join(canonicalAppPath, "Contents", "Resources");
  const appRoot = path.join(resourcesPath, "app.asar", "app");
  // A short, canonical root also keeps the macOS Unix socket under its byte limit.
  const scratchPath = await realpath(await mkdtemp(path.join(tmpdir(), "sg-svc-")));
  await chmod(scratchPath, 0o700);
  try {
    const probe = await runCaptured(
      path.join(canonicalAppPath, "Contents", "MacOS", "Shoggoth"),
      [
        "-e",
        `
      const assert = require("node:assert/strict");
      const fs = require("node:fs");
      const path = require("node:path");
      const crypto = require("node:crypto");
      const appRoot = ${JSON.stringify(appRoot)};
      const { createAgentService, PROTOCOL_VERSION } = require(path.join(appRoot, "agent-service/server.js"));
      const { resolveServicePaths } = require(path.join(appRoot, "agent-service/paths.js"));
      const { requestService, readClientToken } = require(path.join(appRoot, "agent-service/client.js"));
      const { ShoggothBackend } = require(path.join(appRoot, "core/shoggoth-backend.js"));
      const { DEFAULT_AGENT_PROFILE_ID: profileId, STORE_SCHEMA_VERSION } = require(path.join(appRoot, "agent-service/product-store.js"));
      const { CHAT_SESSION_STORE_VERSION } = require(path.join(appRoot, "agent-service/chat-session-store.js"));
      const { STORE_VERSION: TOKEN_USAGE_STORE_VERSION } = require(path.join(appRoot, "agent-service/token-usage-store.js"));
      const { DATA_AUTHORITY_MANIFEST, validateDataAuthorityManifest } = require(path.join(appRoot, "agent-service/data-authority-manifest.js"));
      const { CHUNK_BYTES } = require(path.join(appRoot, "agent-service/inspiration-media.js"));
      const root = ${JSON.stringify(scratchPath)};
      const paths = resolveServicePaths({ trustedRoot: root, stateRoot: path.join(root, "state"),
        profileRoot: path.join(root, "profiles"), cacheRoot: path.join(root, "cache") });
      // Synthetic data only. Never unlock the real user's keychain or launch a model.
      const safeStorage = { isEncryptionAvailable: () => true,
        encryptString: value => Buffer.from(value), decryptString: value => Buffer.from(value).toString() };
      const ipc = async (method, params) => {
        const startedAt = performance.now();
        // Match the actual facade's ordinary and connector deadlines,
        // rather than the low-level client's 2s convenience default. This
        // persistence probe separately bounds cold readiness at 10s; it is
        // not an assertion of the GUI's 1s status probe/retry latency.
        const timeoutMs = method === "service.status" ? 10_000
          : method.startsWith("connector.") ? 95_000 : 5_000;
        try {
          const result = await requestService(paths, { id: crypto.randomUUID(),
            token: readClientToken(paths), version: PROTOCOL_VERSION, method, params }, { timeoutMs });
          const elapsedMs = Math.round(performance.now() - startedAt);
          if (elapsedMs >= 2_000) process.stdout.write("SLOW_IPC " + method + " " + elapsedMs + "ms\\n");
          return result;
        } catch (error) {
          error.message = "IPC " + method + " failed after "
            + Math.round(performance.now() - startedAt) + "ms: " + error.message;
          throw error;
        }
      };
      let mcpProbe;
      (async () => {
        assert.equal(PROTOCOL_VERSION, ${JSON.stringify(EXPECTED_SERVICE_PROTOCOL_VERSION)}, "packaged Service protocol must match the fixed source contract");
        const { PROFILE_SERVICE_METHODS } = require(path.join(appRoot, "agent-service/profile-service-protocol.js"));
        for (const method of ["profile.capabilities.read", "profile.binding.capabilities.read"]) {
          assert.equal(PROFILE_SERVICE_METHODS.includes(method), true, "packaged v15 capability read method: " + method);
        }
        assert.equal(STORE_SCHEMA_VERSION, 17, "packaged current Product17 reader is required");
        assert.equal(CHAT_SESSION_STORE_VERSION, 8, "packaged Chat8 reader is required");
        assert.equal(TOKEN_USAGE_STORE_VERSION, 2, "packaged usage attribution reader is required");
        assert.equal(validateDataAuthorityManifest(DATA_AUTHORITY_MANIFEST), true);
        assert.equal(DATA_AUTHORITY_MANIFEST.stores.product.schemaVersion, STORE_SCHEMA_VERSION);
        assert.equal(DATA_AUTHORITY_MANIFEST.stores.chatSession.schemaVersion, CHAT_SESSION_STORE_VERSION);
        assert.equal(DATA_AUTHORITY_MANIFEST.stores.tokenUsage.schemaVersion, TOKEN_USAGE_STORE_VERSION);
        let session;
        let chatAcceptance;
        let idea;
        let mcpConnectorId;
        let nativeMemoryOwnerId;
        let packagedMemoryId;
        let packagedUiMemoryId;
        const sourceEventId = "packaged-memory-source-user";
        const sourceRunId = "packaged-memory-source-run";
        const sourceText = "Please remember: Packaged memory survives restart";
        const memoryList = status => ipc("harness.memory.list", {
          profileId, status, scope: null, cursor: 0, limit: 20 });
        const image = Buffer.alloc(CHUNK_BYTES + 31, 42);
        Buffer.from("89504e470d0a1a0a", "hex").copy(image);
        const voice = Buffer.alloc(80); voice.write("RIFF"); voice.write("WAVE", 8);
        const media = [
          { data: image, attachment: { id: crypto.randomUUID(), name: "packaged-note.png", mimeType: "image/png", size: image.length } },
          { data: voice, attachment: { id: crypto.randomUUID(), name: "packaged-voice.wav", mimeType: "audio/wav", size: voice.length } },
        ];
        mcpProbe = require("node:http").createServer((req,res) => {
          if(req.method!=="POST"){res.writeHead(405);res.end();return;}
          let raw="";req.on("data",chunk=>raw+=chunk);req.on("end",()=>{
            const msg=JSON.parse(raw||"{}");if(!Object.hasOwn(msg,"id")){res.writeHead(202);res.end();return;}
            const result=msg.method==="initialize"?{protocolVersion:"2025-03-26",capabilities:{tools:{}},serverInfo:{name:"packaged-probe",version:"1.0.0"}}
              :msg.method==="tools/list"?{tools:[{name:"echo",description:"Package fixture echo",inputSchema:{type:"object",properties:{value:{type:"string"}}}}]}
              :{content:[{type:"text",text:msg.params.arguments.value}]};
            res.writeHead(200,{"content-type":"application/json"});res.end(JSON.stringify({jsonrpc:"2.0",id:msg.id,result}));
          });
        });
        await new Promise(resolve=>mcpProbe.listen(0,"127.0.0.1",resolve));
        const mcpProbeUrl="http://127.0.0.1:"+mcpProbe.address().port+"/mcp";
        for (let generation = 0; generation < 3; generation++) {
          const service = createAgentService({ paths, safeStorage, prewarmMcpAuth: true,
            packaged: true, resourcesPath: ${JSON.stringify(resourcesPath)}, parentEnv: {},
            runtimeStorageHomedir: root, version: "packaged-service-smoke",
            memoryCoreConfig: { memory: { search: { provider: "none", rememberAcrossConversations: true,
              query: { minScore: 0 } } } } });
          try {
            await service.start();
            assert.equal(service.memoryEngine.owner, "shoggoth-memory-core",
              "fresh packaged Service must use the shipped native memory owner by default");
            assert.equal(service.memoryEngine.legacy, null, "fresh packaged startup must not import old memory");
            const nativeOwner = service.memoryEngine.initialization.assertOwned(profileId);
            if (generation === 0) nativeMemoryOwnerId = nativeOwner.ownerId;
            else assert.equal(nativeOwner.ownerId, nativeMemoryOwnerId, "native memory ownership survives restart");
            const searchPackagedMemory = () => service.memoryEngine.searchMemory({ profileId,
              workspace: service.memoryEngine.host(profileId).workspaceDir, query: "Packaged memory",
              record: false, minScore: 0, maxSensitivity: "private" });
            let status;
            for (let attempt = 0; attempt < 100; attempt++) {
              status = await ipc("service.status", {});
              if (!status.pendingCommandsLocked && !status.mcpCredentialsLocked) break;
              await new Promise(resolve => setTimeout(resolve, 20));
            }
            assert.equal(status.healthy, true);
            assert.equal(status.productSchemaVersion, STORE_SCHEMA_VERSION);
            assert.equal(status.pendingCommandsLocked, false);
            assert.equal(status.chatAcceptanceV1, true);
            assert.equal(status.mcpCredentialsLocked, false);
            assert.equal(Object.hasOwn(service, "pluginStore"), false);
            assert.equal(fs.existsSync(paths.pluginCatalogPath), false, "a fresh connector App never creates a retired catalog");
            assert.equal(service.connectorRuntime,null,"retired sidecar is never constructed");
            assert.equal(fs.existsSync(path.join(${JSON.stringify(resourcesPath)},"open-connector")),false);
            await assert.rejects(ipc("connector.apps.list",{q:"github",limit:10}),{code:"OPEN_CONNECTOR_RETIRED"});
            const installed=await ipc("connector.mcp.list",{});
            if(generation===0){
              const added=await ipc("connector.mcp.add",{source:{kind:"custom"},name:"Packaged MCP fixture",
                option:{kind:"remote",protocol:"streamable-http",url:mcpProbeUrl},expectedRevision:installed.revision});
              assert.equal(added.server.status,"ready");mcpConnectorId=added.server.id;
            }else assert.ok(installed.servers.some(server=>server.id===mcpConnectorId),"MCP connector persists across actual Service restart");
            const checked=await ipc("connector.mcp.verify",{id:mcpConnectorId});assert.equal(checked.server.lastCheck.toolCount,1);
            const echoed=await service.nativeMcpClientManager.callTool(mcpConnectorId,"echo",{value:"packaged-mcp-value"});
            assert.equal(echoed.content[0].text,"packaged-mcp-value");
            assert.equal(fs.existsSync(path.join(paths.connectorsDir,"runtime-child.json")),false);
            process.stdout.write("PACKAGED_MCP_CONNECTOR_OK "+generation+String.fromCharCode(10));
            await assert.rejects(ipc("plugins.install", {}), { code: "PLUGIN_PLATFORM_RETIRED" });
            assert.ok(service.productStore.listAgentProfiles().every(profile => profile.backendId === "shoggoth"),
              "packaged native Profiles share the current shoggoth owner");
            const profile = service.productStore.getAgentProfile(profileId);
            const bindings = service.productStore.getAgentRuntimeBindings(profileId);
            assert.equal(bindings.defaultBindingId, profile.defaultBindingId);
            assert.ok(bindings.bindings.some(binding => binding.id === profile.defaultBindingId && binding.enabled));
            const selected = service.productStore.resolveAgentRuntimeProfile(profileId, profile.defaultBindingId);
            assert.equal(selected.runtimeAccountId, profile.runtimeAccountId);
            const runtimePolicy = await ipc("agent.runtimePolicy.get", { profileId });
            assert.equal(runtimePolicy.version, 1);
            if (generation === 0) {
              await ipc("agent.runtimePolicy.set", { profileId, policy: { ...runtimePolicy,
                mode: "fixed", allowedBindingIds: [profile.defaultBindingId], affinity: false } });
            } else {
              assert.equal(runtimePolicy.affinity, false, "packaged selection policy survives Service restart");
              assert.deepEqual(runtimePolicy.allowedBindingIds, [profile.defaultBindingId]);
            }
            const observations = await ipc("runtime.observability.get", {});
            assert.equal(observations.version, 1);
            assert.equal(observations.scope, "service-process");
            const publicProfiles = await ipc("profile.list", {
              backendId: "shoggoth", cursor: null, limit: 100, enabledOnly: false });
            assert.ok(publicProfiles.profiles.length > 0);
            assert.ok(publicProfiles.profiles.every(item => item.backendId === "shoggoth"),
              "all native Agent DTOs must use the canonical Shoggoth facade");
            if (generation === 0) {
              session = service.chatSessionStore.listSessions()[0];
              assert.ok(session, "default chat session must exist");
              assert.equal(session.runtimeBindingId, profile.defaultBindingId);
              assert.ok(Number.isSafeInteger(session.revision) && session.revision >= 1);
              assert.deepEqual(session.retiredRuntimeSessions, []);
              service.transcriptStore.appendEvent({ profileId, sessionId: session.id,
                id: "packaged-chat-event", kind: "user", content: { text: "Packaged chat history survives restart" } });
              // These synthetic events have no WorkRun. They exercise the
              // packaged recall policy only; source-level Service regression
              // covers actual conversation_search/get eligibility and results.
              service.transcriptStore.appendEvent({ profileId, sessionId: session.id,
                id: sourceEventId, runId: sourceRunId, kind: "user", content: { text: sourceText } });
              service.transcriptStore.appendEvent({ profileId, sessionId: session.id,
                id: "packaged-memory-source-echo", runId: sourceRunId, kind: "assistant",
                content: { text: "I heard: Packaged memory survives restart" } });
              const remembered = await service.memoryEngine.propose({
                id: "packaged-memory-persistence", profileId, scope: "user", type: "semantic",
                content: "Packaged memory survives restart", sensitivity: "normal",
                sourceRefs: [sourceEventId, sourceRunId], classification: "explicit",
              });
              packagedMemoryId = remembered.id;
              assert.equal((await searchPackagedMemory())
                .items.some(item => item.id === packagedMemoryId), true);
              const uiCreated = await ipc("harness.memory.create", { profileId,
                content: "Packaged UI memory persists through Service restart", scope: "user",
                expectedRevision: service.memoryStore.getRevision(profileId) });
              packagedUiMemoryId = uiCreated.item.id;
              assert.equal(uiCreated.item.status, "active");
              assert.equal((await ipc("harness.memory.explain", { profileId,
                id: packagedUiMemoryId })).evidence.origin, "ui_create");
              assert.equal((await memoryList("active")).items.some(item => item.id === packagedUiMemoryId), true);
              for (const item of media) {
                for (let offset = 0; offset < item.data.length; offset += CHUNK_BYTES) {
                  await ipc("inspiration.media.write", { attachment: item.attachment, offset,
                    content: item.data.subarray(offset, offset + CHUNK_BYTES).toString("base64") });
                }
              }
              idea = (await ipc("inspiration.create", { operationId: "packaged-idea",
                body: "Packaged SQLite persistence regression", attachments: media.map(item => item.attachment) })).idea;
            }
            const sessions = await ipc("chat.session.list", {
              profileId, cursor: null, limit: 10, includeArchived: false });
            assert.ok(sessions.sessions.some(item => item.sessionKey === session.sessionKey));
            const resumed = service.chatSessionStore.getSession(session.sessionKey);
            assert.equal(resumed.runtimeBindingId, session.runtimeBindingId,
              "restart must retain the selected Binding instead of resolving a new default");
            const transcript = await ipc("harness.transcript.events", {
              profileId, sessionId: session.id, cursor: 0, limit: 10 });
            assert.ok(JSON.stringify(transcript).includes("Packaged chat history survives restart"));
            if (generation === 0) {
              // Hold projection so this can exercise the actual packaged Inbox
              // worker and cancellation without acquiring a real Runtime.
              const coordinator = service.workRunCoordinator;
              const original = service.transcriptStore.appendEvent.bind(service.transcriptStore);
              const operationId = "packaged-chat-acceptance";
              let hold = true;
              service.transcriptStore.appendEvent = event => {
                if (hold && event.content?.operationId === operationId) {
                  throw Object.assign(new Error("fixture projection withheld"), { code: "ENOSPC" });
                }
                return original(event);
              };
              try {
                chatAcceptance = await ipc("chat.send.accept", { operationId, sessionKey: session.sessionKey,
                  prompt: "Packaged durable acceptance fixture", createdAt: Date.now() });
                assert.equal(chatAcceptance.operationId, operationId);
                assert.equal(service.pendingCommandInbox.get(operationId).runId, chatAcceptance.runId);
                assert.deepEqual(await ipc("chat.send.cancel", { operationId, sessionKey: session.sessionKey }), chatAcceptance);
              } finally { hold = false; }
              for (let attempt = 0; attempt < 100; attempt++) {
                if (service.pendingCommandInbox.get(operationId)?.state === "canceled") break;
                await new Promise(resolve => setTimeout(resolve, 25));
              }
              assert.equal(coordinator.getRun(chatAcceptance.runId)?.status, "canceled");
            }
            const receipt = service.pendingCommandInbox.get(chatAcceptance.operationId);
            assert.equal(receipt?.receipt?.runId, chatAcceptance.runId);
            assert.equal(receipt.state, "canceled");
            const history = await ipc("chat.history", { sessionKey: session.sessionKey, cursor: null, limit: 10 });
            assert.ok(JSON.stringify(history.messages).includes("Packaged chat history survives restart"));
            if (generation === 1) {
              assert.equal((await searchPackagedMemory())
                .items.some(item => item.id === packagedMemoryId), true,
                "packaged memory must survive Service restart");
              assert.equal((await memoryList("active")).items.some(item => item.id === packagedUiMemoryId), true,
                "UI-created memory must survive Service restart through the product IPC path");
              const sourceEvents = await ipc("harness.transcript.events", {
                profileId, sessionId: session.id, cursor: 0, limit: 20 });
              const sourceEvent = sourceEvents.items.find(item => item.id === sourceEventId);
              const sourceEcho = sourceEvents.items.find(item => item.id === "packaged-memory-source-echo");
              assert.equal(sourceEvent?.content?.text, sourceText);
              assert.ok(sourceEcho);
              assert.equal(service.memoryEngine.recallPolicy.isEventVisible(profileId, sourceEvent), true);
              const uiDeleted = await ipc("harness.memory.delete", { profileId,
                id: packagedUiMemoryId, expectedRevision: service.memoryStore.getRevision(profileId) });
              assert.equal(uiDeleted.item.status, "deleted");
              await service.memoryEngine.delete({ profileId, id: packagedMemoryId,
                reason: "forgotten", operationId: "packaged-memory-forget" });
              assert.equal(service.memoryEngine.recallPolicy.isEventVisible(profileId, sourceEvent), false,
                "forget must revoke the original user transcript source");
              assert.equal(service.memoryEngine.recallPolicy.isEventVisible(profileId, sourceEcho), false,
                "forget must also revoke an assistant echo from the same source Run");
            }
            if (generation === 2) {
              assert.equal((await searchPackagedMemory())
                .items.some(item => item.id === packagedMemoryId), false,
                "forgotten packaged memory must stay hidden after restart");
              const audit = await ipc("harness.memory.explain", { profileId, id: packagedMemoryId });
              assert.equal(audit.item.status, "deleted");
              assert.equal(audit.withdrawalReason, "forgotten");
              const uiAudit = await ipc("harness.memory.explain", { profileId, id: packagedUiMemoryId });
              assert.equal(uiAudit.item.status, "deleted");
              assert.equal(uiAudit.withdrawalReason, "user_deleted");
              assert.equal(uiAudit.evidence.origin, "ui_create");
              assert.equal((await memoryList("active")).items.some(item => item.id === packagedUiMemoryId), false);
              const sourceEvents = await ipc("harness.transcript.events", {
                profileId, sessionId: session.id, cursor: 0, limit: 20 });
              const sourceEvent = sourceEvents.items.find(item => item.id === sourceEventId);
              const sourceEcho = sourceEvents.items.find(item => item.id === "packaged-memory-source-echo");
              assert.equal(sourceEvent?.content?.text, sourceText,
                "user audit retains the original transcript after forgetting");
              assert.ok(sourceEcho);
              assert.equal(service.memoryEngine.recallPolicy.isEventVisible(profileId, sourceEvent), false,
                "forgotten source remains unavailable to Agent recall after restart");
              assert.equal(service.memoryEngine.recallPolicy.isEventVisible(profileId, sourceEcho), false,
                "forgotten assistant echo remains unavailable after restart");
            }
            const saved = await ipc("inspiration.get", { id: idea.id });
            assert.equal(saved.idea.body, idea.body);
            assert.deepEqual(saved.idea.attachments, media.map(item => item.attachment));
            for (const item of media) {
              const chunks = [];
              for (let offset = 0; offset < item.data.length; offset += CHUNK_BYTES) {
                const chunk = await ipc("inspiration.media.read", { id: item.attachment.id, offset });
                assert.deepEqual(chunk.attachment, item.attachment);
                chunks.push(Buffer.from(chunk.content, "base64"));
              }
              assert.deepEqual(Buffer.concat(chunks), item.data, "packaged media survives Service restart byte for byte");
            }
            const search = await ipc("inspiration.list", { query: "SQLite", filter: "all", cursor: null, limit: 10 });
            assert.deepEqual(search.items.map(item => item.id), [idea.id]);
          } finally {
            await service.stop({ notify: false });
            assert.equal(fs.existsSync(path.join(paths.connectorsDir,"runtime-child.json")),false);

          }
        }
        // A second, independent root proves an actual packaged upgrade rather
        // than treating the fresh three-generation path as migration evidence.
        const upgradeRoot = path.join(root, "upgrade");
        fs.mkdirSync(upgradeRoot, { mode: 0o700 });
        const upgradePaths = resolveServicePaths({ trustedRoot: upgradeRoot, stateRoot: path.join(upgradeRoot, "state"),
          profileRoot: path.join(upgradeRoot, "profiles"), cacheRoot: path.join(upgradeRoot, "cache") });
        const legacy = { "plugins/catalog.sqlite": "opaque retired catalog", "plugins/catalog.sqlite-wal": "opaque WAL",
          "plugins/packages/previous/manifest.json": "opaque retired package", "plugins/active-memory/transcripts/kept.jsonl": "independent retained memory" };
        for (const [relative, text] of Object.entries(legacy)) {
          const file = path.join(upgradePaths.stateDir, relative);
          fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(file, text, { mode: 0o600 });
        }
        const legacyOC = {
          "access-v1.json": Buffer.from("opaque retired account data; intentionally not JSON"),
          "external-selection-v1.sqlite": Buffer.from([0, 255, 13, 10, 7]),
          "external-selection-v1.sqlite-wal": Buffer.from("opaque old selection WAL"),
          "external-selection-v1.sqlite-shm": Buffer.from("opaque old selection SHM"),
          "runtime-version.json": Buffer.from("opaque old runtime version; intentionally not JSON"),
          "runtime/connect.sqlite": Buffer.from([0, 1, 254, 255, 42]),
          "runtime/nested/kept.bin": Buffer.from([255, 254, 253, 0]),
        };
        const ocHashes = new Map();
        for (const [relative, bytes] of Object.entries(legacyOC)) {
          const file = path.join(upgradePaths.connectorsDir, relative);
          fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(file, bytes, { mode: 0o600 });
          ocHashes.set(relative, crypto.createHash("sha256").update(bytes).digest("hex"));
        }
        const assertOcBytesPreserved = () => {
          for (const [relative, bytes] of Object.entries(legacyOC)) {
            const actual = fs.readFileSync(path.join(upgradePaths.connectorsDir, relative));
            assert.deepEqual(actual, bytes, "retired OpenConnector data stays byte-identical: " + relative);
            assert.equal(crypto.createHash("sha256").update(actual).digest("hex"), ocHashes.get(relative));
          }
        };
        const upgradeEmbeddingChildren = new Set();
        const assertNoConnectorChildren = (service, { stopped = false } = {}) => {
          assert.equal(service.connectorRuntime, null, "upgrade must never construct the retired sidecar");
          assert.equal(service.nativeMcpClientManager.clients.size, 0, "opaque old registrations never become MCP clients");
          assert.equal(fs.existsSync(path.join(upgradePaths.connectorsDir, "runtime-child.json")), false);
          const liveChildren = process._getActiveHandles().filter(handle => handle.constructor?.name === "ChildProcess"
            && handle.exitCode === null && handle.signalCode === null);
          if (stopped) {
            assert.equal(liveChildren.length, 0, "Service stop reaps all upgrade children, including its owned embedding worker");
            for (const child of upgradeEmbeddingChildren) assert.ok(child.exitCode !== null || child.signalCode !== null,
              "the exact observed embedding child has exited");
            return;
          }
          // Packaged native recall owns one E5 worker. Permit only the exact
          // Service-owned child with the exact bundled script and executable;
          // unrelated children, retired sidecars and MCP clients still fail.
          for (const child of liveChildren) {
            assert.equal(child, service.nativeMemorySemanticService.embedding.child,
              "the only permitted upgrade child is this Service's owned embedding worker");
            assert.equal(child.spawnfile, process.execPath);
            assert.ok(child.spawnargs.includes(path.join(appRoot, "agent-service", "embedding-worker.cjs")));
            upgradeEmbeddingChildren.add(child);
          }
        };
        let ocReceiptBytes;
        for (let upgradeGeneration = 0; upgradeGeneration < 2; upgradeGeneration++) {
          const upgraded = createAgentService({ paths: upgradePaths, safeStorage, prewarmMcpAuth: false,
            packaged: true, resourcesPath: ${JSON.stringify(resourcesPath)}, parentEnv: {}, runtimeStorageHomedir: upgradeRoot,
            version: "packaged-connector-upgrade", memoryCoreConfig: { memory: { search: { provider: "none" } } } });
          try {
            await upgraded.start();
            assertNoConnectorChildren(upgraded); assertOcBytesPreserved();
            const receipt = JSON.parse(fs.readFileSync(path.join(upgradePaths.connectorsDir, "legacy-platform-retired-v1.json"), "utf8"));
            assert.equal(receipt.version, 2); assert.equal(receipt.legacyExecution, false); assert.ok(receipt.upgradeSnapshot);
            const snapshot = require(path.join(appRoot, "agent-service/upgrade-snapshot.js")).verifyUpgradeSnapshot({
              paths: upgradePaths, generationId: receipt.upgradeSnapshot.generationId });
            assert.equal(snapshot.manifest.authorityRootDigest, receipt.upgradeSnapshot.rootDigest);
            // The original plugin snapshot contract remains unchanged. Old
            // OpenConnector runtime data is preserved locally, never copied
            // back into a new authority snapshot or opened as executable data.
            for (const [relative, text] of Object.entries(legacy)) {
              assert.equal(fs.readFileSync(path.join(upgradePaths.stateDir, relative), "utf8"), text);
              assert.equal(fs.readFileSync(path.join(snapshot.backupPath, "payload", relative), "utf8"), text);
            }
            const receiptPath = path.join(upgradePaths.connectorsDir, "open-connector-retired-v1.json"), currentReceiptBytes = fs.readFileSync(receiptPath);
            const ocReceipt = JSON.parse(currentReceiptBytes.toString("utf8"));
            assert.equal(ocReceipt.state, "retired"); assert.equal(ocReceipt.legacyDataPreserved, true);
            assert.equal(ocReceipt.credentialEntriesPreserved, true);
            assert.equal(ocReceipt.files.length, Object.keys(legacyOC).length);
            for (const [relative, bytes] of Object.entries(legacyOC)) {
              const entry = ocReceipt.files.find(file => file.path === relative);
              assert.ok(entry, "retirement receipt hashes every old OpenConnector file: " + relative);
              assert.equal(entry.bytes, bytes.length); assert.equal(entry.sha256, ocHashes.get(relative));
            }
            if (ocReceiptBytes) assert.deepEqual(currentReceiptBytes, ocReceiptBytes, "restart does not rewrite the retirement receipt");
            else ocReceiptBytes = currentReceiptBytes;
            await assert.rejects(requestService(upgradePaths,{id:crypto.randomUUID(),token:readClientToken(upgradePaths),
              version:PROTOCOL_VERSION,method:"connector.apps.list",params:{q:"github",limit:10}},{timeoutMs:95000}),{code:"OPEN_CONNECTOR_RETIRED"});
          } finally {
            await upgraded.stop({notify:false});
            assertNoConnectorChildren(upgraded, { stopped: true }); assertOcBytesPreserved();
          }
          process.stdout.write("PACKAGED_CONNECTOR_UPGRADE_CLOSED " + upgradeGeneration + "\\n");
        }
        process.stdout.write("PACKAGED_SERVICE_PERSISTENCE_OK");
      })().catch(error => {
        const describe = (failure, depth = 0) => ({
          name: failure?.name,
          code: failure?.code,
          errno: failure?.errno,
          syscall: failure?.syscall,
          stack: String(failure?.stack || failure),
          ...(depth < 4 && failure?.cause ? { cause: describe(failure.cause, depth + 1) } : {}),
          ...(depth < 4 && Array.isArray(failure?.errors)
            ? { errors: failure.errors.map(child => describe(child, depth + 1)) } : {}),
        });
        process.stderr.write(JSON.stringify(describe(error)) + "\\n");
        process.exitCode = 1;
      }).finally(()=>mcpProbe?.close());
    `,
      ],
      {
        cwd: scratchPath,
        env: {
          ELECTRON_RUN_AS_NODE: "1",
          HOME: scratchPath,
          PATH: "/usr/bin:/bin",
          TMPDIR: scratchPath,
        },
      },
    );
    assert.equal(
      probe.code,
      0,
      `packaged Agent Service startup/persistence failed: ${probe.stderr}`,
    );
    assert.ok(probe.stdout.includes("PACKAGED_SERVICE_PERSISTENCE_OK"));
    for (const line of probe.stdout.split("\n")) {
      if (
        line.startsWith("SLOW_IPC ") ||
        line.startsWith("PACKAGED_CONNECTOR_CHILD_CLOSED ") ||
        line.startsWith("PACKAGED_CONNECTOR_UPGRADE_CLOSED ") ||
        line.startsWith("PACKAGED_CONNECTOR_LOCAL_ACTION_OK")
      )
        console.log(`[shoggoth-packaged-runtime-smoke] ${line}`);
    }
  } finally {
    await rm(scratchPath, { recursive: true, force: true });
  }
}

async function listPackage(root) {
  const directories = [];
  const files = [];
  async function visit(current, relative = "") {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const entryRelative = relative ? `${relative}/${entry.name}` : entry.name;
      const entryPath = path.join(current, entry.name);
      const entryStat = await lstat(entryPath);
      assert.equal(entryStat.isSymbolicLink(), false, `${entryRelative} must not be a symlink`);
      if (entryStat.isDirectory()) {
        directories.push(entryRelative);
        await visit(entryPath, entryRelative);
      } else {
        assert.equal(entryStat.isFile(), true, `${entryRelative} must be a regular file`);
        assert.equal(entryStat.nlink, 1, `${entryRelative} must not be hard linked`);
        files.push(entryRelative);
      }
    }
  }
  await visit(root);
  return { directories: directories.sort(), files: files.sort() };
}

async function verifyPackage(packageRoot, expected) {
  const packageStat = await lstat(packageRoot);
  assert.equal(packageStat.isDirectory(), true);
  assert.equal(packageStat.isSymbolicLink(), false);
  assert.deepEqual(await listPackage(packageRoot), {
    directories: [...EXPECTED_DIRECTORIES].sort(),
    files: [...EXPECTED_FILES].sort(),
  });
  const metadata = JSON.parse(await readFile(path.join(packageRoot, "codex-package.json"), "utf8"));
  assert.deepEqual(metadata, {
    layoutVersion: 1,
    version: CODEX_VERSION,
    target: expected.target,
    variant: "codex",
    entrypoint: "bin/codex",
    execServer: "bin/codex-exec-server",
    resourcesDir: "codex-resources",
    pathDir: "codex-path",
  });
  for (const executable of [
    "bin/codex",
    "bin/codex-code-mode-host",
    "bin/codex-exec-server",
    "codex-path/rg",
  ]) {
    const executableStat = await stat(path.join(packageRoot, executable));
    assert.equal((executableStat.mode & 0o111) !== 0, true, `${executable} must be executable`);
  }
}

async function sha256(target) {
  return crypto
    .createHash("sha256")
    .update(await readFile(target))
    .digest("hex");
}

function normalizeThinMachOLinkeditSize(binary) {
  const magic = binary.subarray(0, 4).toString("hex");
  const littleEndian = magic === "cffaedfe";
  if (!littleEndian && magic !== "feedfacf") return binary;
  const readU32 = littleEndian
    ? (offset) => binary.readUInt32LE(offset)
    : (offset) => binary.readUInt32BE(offset);
  const commandCount = readU32(16);
  let offset = 32;
  for (let index = 0; index < commandCount; index += 1) {
    if (offset + 8 > binary.length) throw new Error("truncated Mach-O load commands");
    const command = readU32(offset);
    const commandSize = readU32(offset + 4);
    if (commandSize < 8 || offset + commandSize > binary.length) {
      throw new Error("invalid Mach-O load command size");
    }
    if (command === 0x19 && commandSize >= 72) {
      const segment = binary
        .subarray(offset + 8, offset + 24)
        .toString("ascii")
        .replace(/\0+$/u, "");
      if (segment === "__LINKEDIT") {
        // codesign grows/shrinks both the virtual and physical link-edit
        // extents to fit its signature superblob.
        binary.fill(0, offset + 32, offset + 40);
        binary.fill(0, offset + 48, offset + 56);
      }
    }
    offset += commandSize;
  }
  return binary;
}

async function unsignedMachOIdentity(target) {
  const scratchPath = await mkdtemp(path.join(tmpdir(), "shoggoth-unsigned-macho-"));
  await chmod(scratchPath, 0o700);
  const copyPath = path.join(scratchPath, "binary");
  try {
    // The package can be nearly 1 GiB. macOS cp -c uses clonefile so
    // signature normalization does not require another full physical copy.
    const cloned = await runCaptured("/bin/cp", ["-c", target, copyPath]);
    assert.equal(cloned.code, 0, `${target} could not be cloned for signature normalization`);
    const removed = await runCaptured("/usr/bin/codesign", ["--remove-signature", copyPath]);
    assert.equal(removed.code, 0, `${target} signature could not be normalized`);
    const binary = normalizeThinMachOLinkeditSize(await readFile(copyPath));
    return {
      size: binary.length,
      sha256: crypto.createHash("sha256").update(binary).digest("hex"),
    };
  } finally {
    await rm(scratchPath, { recursive: true, force: true });
  }
}

async function isMachO(target) {
  const handle = await open(target, "r");
  try {
    const magic = Buffer.alloc(4);
    const { bytesRead } = await handle.read(magic, 0, magic.length, 0);
    return bytesRead === magic.length && MACHO_MAGIC.has(magic.toString("hex"));
  } finally {
    await handle.close();
  }
}

async function listPhysicalFiles(root) {
  const files = [];
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      const entryStat = await lstat(target);
      if (entryStat.isSymbolicLink()) continue;
      if (entryStat.isDirectory()) await visit(target);
      else if (entryStat.isFile()) files.push(target);
    }
  }
  await visit(root);
  return files.sort((left, right) => left.localeCompare(right));
}

async function verifyEveryMachOSigned(appPath) {
  let count = 0;
  for (const target of await listPhysicalFiles(appPath)) {
    if (!(await isMachO(target))) continue;
    count += 1;
    const verified = await runCaptured("/usr/bin/codesign", [
      "--verify",
      "--strict",
      "--verbose=2",
      target,
    ]);
    assert.equal(verified.code, 0, `unsigned or invalid Mach-O: ${path.relative(appPath, target)}`);
  }
  assert.equal(count > 10, true, "packaged App did not expose the expected Mach-O surface");
  return count;
}

async function verifyPackagedCua(appPath, archivePath, electronExecutable, expected) {
  const resourcesPath = path.join(appPath, "Contents", "Resources");
  const manifest = JSON.parse(
    await readFile(path.join(resourcesPath, "cua-driver", "manifest.json"), "utf8"),
  );
  const sourceManifest = JSON.parse(
    await readFile(path.join(REPO_ROOT, "build", "cua-driver-manifest.json"), "utf8"),
  );
  assert.deepEqual(manifest, sourceManifest);
  assert.equal(manifest.version, "0.22.0");
  assert.equal(manifest.contractVersion, "0.7.0");
  const binary = path.join(resourcesPath, "cua-driver", "cua-driver");
  const sourceBinary = path.join(REPO_ROOT, ".vendor", "cua", "package", "cua-driver");
  assert.equal((await stat(sourceBinary)).size, manifest.binarySizeBytes);
  assert.equal(await sha256(sourceBinary), manifest.binarySha256);
  const packagedIdentity = { size: (await stat(binary)).size, sha256: await sha256(binary) };
  const sourceIdentity = { size: manifest.binarySizeBytes, sha256: manifest.binarySha256 };
  if (
    !Object.is(packagedIdentity.size, sourceIdentity.size) ||
    packagedIdentity.sha256 !== sourceIdentity.sha256
  ) {
    // App-level signing intentionally replaces nested signatures. Normalize
    // both Mach-O files so supply-chain verification compares executable code,
    // not the mutable code-signature blob.
    assert.deepEqual(
      await unsignedMachOIdentity(binary),
      await unsignedMachOIdentity(sourceBinary),
    );
  }
  const architectures = await runCaptured("/usr/bin/lipo", ["-archs", binary]);
  assert.equal(architectures.code, 0);
  assert.deepEqual(architectures.stdout.trim().split(/\s+/u).sort(), ["arm64", "x86_64"]);

  const nativePackages = [
    `@trycua/cua-driver-darwin-${expected.arch}`,
    `@ubjs/node-darwin-${expected.arch}`,
  ];
  assert.equal(
    JSON.parse(
      extractAsarFile(archivePath, "node_modules/@trycua/cua-driver/package.json").toString("utf8"),
    ).version,
    "0.22.0",
  );
  for (const packageName of nativePackages) {
    const metadata = JSON.parse(
      extractAsarFile(archivePath, `node_modules/${packageName}/package.json`).toString("utf8"),
    );
    assert.deepEqual(metadata.os, ["darwin"]);
    assert.deepEqual(metadata.cpu, [expected.arch]);
  }
  const unpacked = path.join(resourcesPath, "app.asar.unpacked", "node_modules");
  for (const nested of [
    path.join(unpacked, "@trycua", "cua-driver", "node_modules"),
    path.join(unpacked, "@ubjs", "node", "node_modules"),
  ])
    await assert.rejects(access(nested), (error) => error?.code === "ENOENT");
  await access(
    path.join(
      unpacked,
      `@trycua/cua-driver-darwin-${expected.arch}`,
      "cua_driver_node_runtime.node",
    ),
  );
  await access(
    path.join(unpacked, `@trycua/cua-driver-darwin-${expected.arch}`, "libcua_driver_sdk.dylib"),
  );
  await access(
    path.join(
      unpacked,
      `@ubjs/node-darwin-${expected.arch}`,
      `uniffi-runtime-napi.darwin-${expected.arch}.node`,
    ),
  );

  for (const legalName of [
    "SHOGGOTH-LICENSE.txt",
    "ELECTRON-LICENSE.txt",
    "LICENSES.chromium.html",
    "CODEX-LICENSE.txt",
    "CODEX-NOTICE.txt",
    "MPL-2.0.txt",
    "RUNTIME-LICENSE-SOURCES.md",
    "LICENSE-SHA256SUMS",
    "third-party-index.json",
    "CUA-LICENSE.md",
    "CUA-NOTICE.md",
    "THIRD-PARTY-NOTICES.md",
    "release-sbom.cdx.json",
  ])
    await access(path.join(resourcesPath, "legal", legalName));
  const sbom = JSON.parse(
    await readFile(path.join(resourcesPath, "legal", "release-sbom.cdx.json"), "utf8"),
  );
  assert.equal(sbom.bomFormat, "CycloneDX");
  assert.equal(
    sbom.components.some((component) => component.name === "@oomol-lab/open-connector"),
    false,
  );
  assert.equal(
    sbom.components.some(
      (component) =>
        component.name === "gogcli" ||
        component["bom-ref"].startsWith("urn:shoggoth:bundled-plugin:"),
    ),
    false,
  );
  assert.equal(
    sbom.components.some(
      (component) => component.name === `@trycua/cua-driver-darwin-${expected.arch}`,
    ),
    true,
  );

  const sdkEntry = path.join(
    resourcesPath,
    "app.asar.unpacked",
    "node_modules",
    "@trycua",
    "cua-driver",
    "dist",
    "index.js",
  );
  const sdkProbe = await runCaptured(
    electronExecutable,
    [
      "-e",
      `
    const { pathToFileURL } = require("node:url");
    (async () => {
      const sdk = await import(pathToFileURL(${JSON.stringify(sdkEntry)}).href);
      const status = await Promise.resolve(sdk.currentMacOsPermissionStatus());
      process.stdout.write(JSON.stringify({
        loaded: typeof sdk.CuaDriver?.createPrivateWorker === "function",
        accessibility: status?.accessibility === true,
        screenRecording: status?.screenRecording === true,
      }));
    })().catch((error) => { process.stderr.write(String(error?.message || error)); process.exitCode = 1; });
  `,
    ],
    {
      timeoutMs: TIMEOUT_MS,
      env: {
        ELECTRON_RUN_AS_NODE: "1",
        HOME: tmpdir(),
        PATH: process.env.PATH ?? "",
        TMPDIR: tmpdir(),
      },
    },
  );
  assert.equal(sdkProbe.code, 0, `packaged Cua SDK load failed: ${sdkProbe.stderr}`);
  assert.equal(JSON.parse(sdkProbe.stdout).loaded, true);
}

async function verifyClaudeSdkJavaScriptOnly(archivePath, electronExecutable) {
  const files = listAsarFiles(archivePath);
  assert.equal(
    files.some((file) =>
      /node_modules[/\\]@anthropic-ai[/\\]claude-agent-sdk[/\\]sdk\.mjs$/u.test(file),
    ),
    true,
    "Claude Agent SDK JavaScript must be packaged",
  );
  assert.equal(
    files.some((file) => /node_modules[/\\]@anthropic-ai[/\\]claude-agent-sdk-/u.test(file)),
    false,
    "Claude Code uses the installed CLI; platform SDK packages bundle a CLI and must stay out",
  );
  const policy = JSON.parse(extractAsarFile(archivePath, "app/release-policy.json"));
  assert.ok(
    policy.disabledRuntimes.includes("claude-code"),
    "the packaged policy must pause native Claude Code",
  );
  const pkg = JSON.parse(extractAsarFile(archivePath, "package.json"));
  assert.equal(pkg.dependencies?.["@anthropic-ai/claude-agent-sdk"], CLAUDE_AGENT_SDK_VERSION);
  const sdkEntry = path.join(
    path.dirname(archivePath),
    "app.asar",
    "node_modules",
    "@anthropic-ai",
    "claude-agent-sdk",
    "sdk.mjs",
  );
  const probe = await runCaptured(
    electronExecutable,
    [
      "-e",
      `
    const { pathToFileURL } = require("node:url");
    import(pathToFileURL(${JSON.stringify(sdkEntry)}).href).then((sdk) => {
      process.stdout.write(JSON.stringify(["query", "renameSession", "deleteSession"].map((name) => typeof sdk[name])));
    }).catch((error) => { process.stderr.write(String(error?.stack || error)); process.exitCode = 1; });
  `,
    ],
    {
      timeoutMs: TIMEOUT_MS,
      env: { ELECTRON_RUN_AS_NODE: "1", HOME: tmpdir(), PATH: "/usr/bin:/bin", TMPDIR: tmpdir() },
    },
  );
  assert.equal(probe.code, 0, `packaged Claude Agent SDK load failed: ${probe.stderr}`);
  assert.deepEqual(JSON.parse(probe.stdout), ["function", "function", "function"]);
}

async function verifyPackagedPiExtension(appPath, electronExecutable) {
  const extensionPath = path.join(
    appPath,
    "Contents",
    "Resources",
    "pi",
    "shoggoth-pi-extension.mjs",
  );
  await access(extensionPath);
  const probe = await runCaptured(
    electronExecutable,
    [
      "-e",
      `
    const { pathToFileURL } = require("node:url");
    import(pathToFileURL(${JSON.stringify(extensionPath)}).href).then((extension) => {
      process.stdout.write(typeof extension.default);
    }).catch((error) => {
      process.stderr.write(String(error?.stack || error));
      process.exitCode = 1;
    });
  `,
    ],
    {
      timeoutMs: TIMEOUT_MS,
      env: {
        ELECTRON_RUN_AS_NODE: "1",
        HOME: tmpdir(),
        PATH: "/usr/bin:/bin",
        TMPDIR: tmpdir(),
      },
    },
  );
  assert.equal(probe.code, 0, `packaged Pi extension load failed: ${probe.stderr}`);
  assert.equal(probe.stdout, "function");
}

async function verifyPackagedPageCompiler(archivePath, electronExecutable) {
  const worker = path.join(archivePath, "app/agent-service/page-compiler.js");
  const valid =
    'import { Page, Text } from "shoggoth/page";' +
    'export default function Report() { return <Page title="Offline Page"><Text>Local report</Text></Page>; }';
  const invalid = valid.replace('title="Offline Page"', "title={42}");
  const program = [
    'const assert = require("node:assert/strict");',
    "const { PageCompiler } = require(process.argv[1]);",
    "(async () => {",
    "  const compiler = new PageCompiler();",
    "  try {",
    "    const page = await compiler.compile(process.argv[2]);",
    "    assert.ok(page.ok, JSON.stringify(page.diagnostics));",
    '    assert.equal(page.metadata.title, "Offline Page");',
    "    assert.equal((await compiler.compile(process.argv[3])).ok, false);",
    '    console.log("PASS packaged Page compiler and type diagnostics");',
    "  } finally { await compiler.close(); }",
    "})().catch(error => { console.error(error); process.exitCode = 1; });",
  ].join("\n");
  const scratch = await mkdtemp(path.join(tmpdir(), "shoggoth-page-compiler-"));
  await chmod(scratch, 0o700);
  try {
    const probe = await runCaptured(electronExecutable, ["-e", program, worker, valid, invalid], {
      timeoutMs: TIMEOUT_MS,
      env: { ELECTRON_RUN_AS_NODE: "1", HOME: scratch, PATH: "/usr/bin:/bin", TMPDIR: scratch },
    });
    assert.equal(probe.code, 0, "packaged Page compiler failed: " + probe.stderr);
    assert.match(probe.stdout, /PASS packaged Page compiler/u);
    assert.ok(extractAsarFile(archivePath, "app/page-kit/dist/page-runtime.js").length);
    assert.ok(extractAsarFile(archivePath, "app/page-kit/dist/page-runtime.css").length);
    console.log(probe.stdout.trim());
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function verifyPackagedDeepSeekHarnessBridge(appPath, electronExecutable) {
  const bridgePath = path.join(
    appPath,
    "Contents",
    "Resources",
    "deepseek-harness",
    "shoggoth-dsh-bridge.mjs",
  );
  await access(bridgePath);
  const probe = await runCaptured(electronExecutable, ["--check", bridgePath], {
    timeoutMs: TIMEOUT_MS,
    env: {
      ELECTRON_RUN_AS_NODE: "1",
      HOME: tmpdir(),
      PATH: "/usr/bin:/bin",
      TMPDIR: tmpdir(),
    },
  });
  assert.equal(probe.code, 0, `packaged DeepSeek Bridge check failed: ${probe.stderr}`);
}

async function verifySourceContract(onlyArch = null) {
  const packageJson = JSON.parse(await readFile(path.join(REPO_ROOT, "package.json"), "utf8"));
  assert.equal(packageJson.dependencies?.["electron-updater"], "6.8.9");
  assert.equal(packageJson.repository?.url, "https://github.com/ArronKong/Shoggoth.git");
  const commonPreflight = [
    "node scripts/macos-release-signing.cjs preflight",
    "node scripts/shoggoth-host-capability-coverage-unit.cjs",
    "npm run build:manage",
  ];
  const preparedInputs = [
    "node scripts/release-package-checks.cjs preflight",
    "npm run release:metadata",
  ];
  assert.equal(
    packageJson.scripts?.dist,
    [
      ...commonPreflight,
      "npm run prepare:runtimes",
      ...preparedInputs,
      "electron-builder --mac --publish never",
    ].join(" && "),
    "dist must verify the signing identity and validate complete inputs before packaging",
  );
  const arm64Preflight = [
    ...commonPreflight,
    "npm run prepare:runtimes:arm64",
    ...preparedInputs,
    "",
  ].join(" && ");
  assert.ok(
    packageJson.scripts?.["dist:arm64"]?.startsWith(arm64Preflight),
    "dist:arm64 must verify the signing identity and validate complete inputs before packaging",
  );
  const agentService = require(path.join(REPO_ROOT, "app", "agent-service.js"));
  const agentServiceServer = require(path.join(REPO_ROOT, "app", "agent-service", "server.js"));
  assert.equal(typeof agentService.startAgentServiceProcess, "function");
  assert.equal(typeof agentServiceServer.createAgentService, "function");
  const builder = await readFile(path.join(REPO_ROOT, "electron-builder.yml"), "utf8");
  assert.match(builder, /files:[\s\S]*\n\s*- schemas\/\*\*\/\*/);
  const builderConfig = require("js-yaml").load(builder);
  assert.equal(builderConfig.beforePack, "scripts/macos-release-signing.cjs");
  assert.equal(builderConfig.afterExtract, "scripts/package-immersive-backgrounds.cjs");
  assert.ok(
    builderConfig.files.includes(`schemas/codex-app-server/${CODEX_VERSION}/**/*`),
    "package the schema matching the pinned Codex runtime",
  );
  assert.ok(builderConfig.files.includes("node_modules/@anthropic-ai/claude-agent-sdk/**/*"));
  assert.ok(builderConfig.files.includes("!node_modules/@anthropic-ai/claude-agent-sdk-*/**/*"));
  assert.equal(
    packageJson.dependencies?.["@anthropic-ai/claude-agent-sdk"],
    CLAUDE_AGENT_SDK_VERSION,
  );
  assert.ok(builderConfig.files.includes("node_modules/electron-updater/**/*"));
  assert.deepEqual(builderConfig.publish, {
    provider: "github",
    owner: "ArronKong",
    repo: "Shoggoth",
    releaseType: "draft",
  });
  assert.ok(
    builderConfig.extraResources.some(
      (resource) =>
        resource.from === ".vendor/codex/${arch}/package" && resource.to === "codex/package",
    ),
    "extraResources must include the architecture-specific Codex package",
  );
  assert.match(builder, /from: \.vendor\/cua\/node-modules\/\$\{arch\}\/node_modules/u);
  assert.match(builder, /from: \.vendor\/cua\/package\s*\n\s*to: cua-driver/u);
  assert.match(
    builder,
    /from: resources\/pi\/shoggoth-pi-extension\.mjs\s*\n\s*to: pi\/shoggoth-pi-extension\.mjs/u,
  );
  assert.match(
    builder,
    /from: resources\/deepseek-harness\/shoggoth-dsh-bridge\.mjs\s*\n\s*to: deepseek-harness\/shoggoth-dsh-bridge\.mjs/u,
  );
  assert.ok(
    require("js-yaml")
      .load(builder)
      .extraResources.some((entry) => entry.from === "resources/legal" && entry.to === "legal"),
  );
  assert.match(builder, /afterSign: scripts\/notarize\.cjs/u);
  // Without declared languages macOS gives the App English even on a Chinese Mac,
  // so "follow system" would never pick Chinese.
  assert.deepEqual(builderConfig.mac.extendInfo.CFBundleLocalizations, ["en", "zh_CN"]);
  assert.match(builder, /entitlements:\s*build\/entitlements\.mac\.plist/);
  const entitlements = await readFile(
    path.join(REPO_ROOT, "build", "entitlements.mac.plist"),
    "utf8",
  );
  for (const entitlement of [
    "com.apple.security.cs.allow-jit",
    "com.apple.security.cs.allow-unsigned-executable-memory",
    "com.apple.security.cs.disable-library-validation",
  ])
    assert.match(
      entitlements,
      new RegExp(`<key>${entitlement.replaceAll(".", "\\.")}</key>\\s*<true/>`),
    );
  const manifest = JSON.parse(
    await readFile(path.join(REPO_ROOT, "build", "codex-runtime-manifest.json"), "utf8"),
  );
  assert.equal(manifest.runtime.version, CODEX_VERSION);
  const cuaManifest = JSON.parse(
    await readFile(path.join(REPO_ROOT, "build", "cua-driver-manifest.json"), "utf8"),
  );
  assert.equal(cuaManifest.version, "0.22.0");
  assert.equal(cuaManifest.nodePackages.length, 4);
  for (const expected of [
    { arch: "arm64", target: "aarch64-apple-darwin" },
    { arch: "x64", target: "x86_64-apple-darwin" },
  ].filter((expected) => onlyArch === null || expected.arch === onlyArch)) {
    await verifyPackage(
      path.join(REPO_ROOT, ".vendor", "codex", expected.arch, "package"),
      expected,
    );
  }
  verifyJsonlFailureContract();
  await verifyOwnedProcessGroupCleanup();
  await verifyZipFailureContract();
}

class JsonlClient {
  constructor(child) {
    this.child = child;
    this.buffer = "";
    this.nextId = 1;
    this.pending = new Map();
    this.stdoutBytes = 0;
    this.fatalError = null;
    child.stdout.on("data", (chunk) => {
      try {
        this.consume(chunk);
      } catch (error) {
        this.fail(error);
      }
    });
    child.once("close", () => {
      for (const pending of this.pending.values())
        pending.reject(new Error("app-server closed early"));
      this.pending.clear();
    });
  }
  consume(chunk) {
    this.stdoutBytes += chunk.length;
    if (this.stdoutBytes > OUTPUT_LIMIT) throw new Error("app-server stdout exceeded limit");
    this.buffer += chunk.toString("utf8");
    for (;;) {
      const newline = this.buffer.indexOf("\n");
      if (newline < 0) break;
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      if (!Object.hasOwn(message, "id") || Object.hasOwn(message, "method")) continue;
      const pending = this.pending.get(message.id);
      if (!pending) throw new Error("unexpected app-server response id");
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error)
        pending.reject(
          new Error(`RPC ${Number.isInteger(message.error.code) ? message.error.code : "unknown"}`),
        );
      else pending.resolve(message.result);
    }
  }
  fail(error) {
    if (this.fatalError) return;
    this.fatalError = error;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.child.kill("SIGKILL");
  }
  send(message) {
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }
  notify(method, params) {
    this.send(params === undefined ? { method } : { method, params });
  }
  request(method, params) {
    if (this.fatalError) return Promise.reject(this.fatalError);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ id, method, params });
    });
  }
}

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = { write() {} };
  child.kill = () => {};
  return child;
}

function verifyJsonlFailureContract() {
  for (const failure of [
    (rpc) => rpc.consume(Buffer.from("{malformed}\n")),
    (rpc) => rpc.consume(Buffer.alloc(OUTPUT_LIMIT + 1, "x")),
  ]) {
    const rpc = new JsonlClient(fakeChild());
    const request = rpc.request("initialize", {});
    rpc.consume(Buffer.from('{"id":1,"result":{"ok":true}}\n'));
    request.catch(() => {});
    try {
      failure(rpc);
    } catch (error) {
      rpc.fail(error);
    }
    assert.throws(
      () => assertPackagedRpcClean(rpc),
      (error) => error === rpc.fatalError,
    );
  }
  const child = fakeChild();
  const rpc = new JsonlClient(child);
  monitorAppServerStderr(child, rpc);
  const request = rpc.request("initialize", {});
  rpc.consume(Buffer.from('{"id":1,"result":{"ok":true}}\n'));
  request.catch(() => {});
  child.stderr.emit("data", Buffer.alloc(OUTPUT_LIMIT + 1, "x"));
  assert.throws(() => assertPackagedRpcClean(rpc), /stderr exceeded limit/);
}

function assertPackagedRpcClean(rpc) {
  if (rpc.fatalError) throw rpc.fatalError;
  if (rpc.buffer.trim()) throw new Error("packaged app-server emitted a malformed JSONL tail");
}

function monitorAppServerStderr(child, rpc) {
  let stderrBytes = 0;
  child.stderr.on("data", (chunk) => {
    stderrBytes += chunk.length;
    if (stderrBytes > OUTPUT_LIMIT) rpc.fail(new Error("app-server stderr exceeded limit"));
  });
}

async function verifyZipFailureContract() {
  const scratchPath = await mkdtemp(path.join(tmpdir(), "shoggoth-bad-zip-"));
  await chmod(scratchPath, 0o700);
  try {
    const dummyPath = path.join(scratchPath, "not-an-app.txt");
    const zipPath = path.join(scratchPath, "bad.zip");
    await writeFile(dummyPath, "not an app\n", { mode: 0o600 });
    const zipped = await runCaptured("/usr/bin/zip", ["-q", zipPath, path.basename(dummyPath)], {
      cwd: scratchPath,
    });
    assert.equal(zipped.code, 0);
    await assert.rejects(
      verifyZipArtifact(zipPath, {
        arch: "arm64",
        target: "aarch64-apple-darwin",
        binaryArch: "arm64",
      }),
    );

    const referenceApp = path.join(scratchPath, "Shoggoth.app");
    await mkdir(referenceApp, { mode: 0o700 });
    const payload = path.join(referenceApp, "payload.txt");
    await writeFile(payload, "original", { mode: 0o600 });
    await symlink("payload.txt", path.join(referenceApp, "current"));
    const matchingZip = path.join(scratchPath, "matching.zip");
    const packed = await runCaptured(
      "/usr/bin/zip",
      ["-q", "-y", "-r", matchingZip, "Shoggoth.app"],
      { cwd: scratchPath },
    );
    assert.equal(packed.code, 0);
    const output = path.join(scratchPath, "extracted");
    await mkdir(output, { mode: 0o700 });
    await extractVerifiedZip(matchingZip, output, referenceApp);
    assert.equal(
      await readFile(path.join(output, "Shoggoth.app", "payload.txt"), "utf8"),
      "original",
    );
    assert.equal(await readlink(path.join(output, "Shoggoth.app", "current")), "payload.txt");

    // Every reference payload must also be present in the archive.
    const missingPayload = path.join(referenceApp, "missing.txt");
    await writeFile(missingPayload, "must be included");
    const missingOutput = path.join(scratchPath, "missing-payload");
    await mkdir(missingOutput, { mode: 0o700 });
    await assert.rejects(
      extractVerifiedZip(matchingZip, missingOutput, referenceApp),
      /ZIP omits file/u,
    );
    await rm(missingPayload);

    // A reference must never hide differing archive bytes or executable bits.
    await chmod(payload, 0o700);
    const permissionsOutput = path.join(scratchPath, "different-permissions");
    await mkdir(permissionsOutput, { mode: 0o700 });
    await assert.rejects(
      extractVerifiedZip(matchingZip, permissionsOutput, referenceApp),
      /ZIP permissions differ/u,
    );
    await chmod(payload, 0o600);
    await writeFile(payload, "modified");
    const contentsOutput = path.join(scratchPath, "different-contents");
    await mkdir(contentsOutput, { mode: 0o700 });
    await assert.rejects(
      extractVerifiedZip(matchingZip, contentsOutput, referenceApp),
      /ZIP content differs/u,
    );
  } finally {
    await rm(scratchPath, { recursive: true, force: true });
  }
}

async function verifyPackagedAppServer(runtimePath, scratchPath) {
  const codexHome = path.join(scratchPath, "codex-home");
  await mkdir(codexHome, { mode: 0o700 });
  const child = spawn(runtimePath, ["app-server", "--stdio"], {
    cwd: REPO_ROOT,
    env: {
      CODEX_HOME: codexHome,
      HOME: scratchPath,
      PATH: process.env.PATH ?? "",
      TMPDIR: scratchPath,
    },
    // Own a separate group so background plugin clones cannot outlive this probe.
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const childClosed = new Promise((resolve) => child.once("close", () => resolve(true)));
  const rpc = new JsonlClient(child);
  monitorAppServerStderr(child, rpc);
  try {
    const initialized = await rpc.request("initialize", {
      clientInfo: {
        name: "shoggoth-packaged-spike",
        title: "Shoggoth Packaged Spike",
        version: "0.0.0",
      },
      capabilities: null,
    });
    assert.equal(Boolean(initialized), true);
    rpc.notify("initialized");
    const auth = await rpc.request("getAuthStatus", { includeToken: false, refreshToken: false });
    assert.equal(auth?.authToken == null, true);
    const thread = await rpc.request("thread/start", {
      cwd: REPO_ROOT,
      approvalPolicy: "never",
      sandbox: "read-only",
      ephemeral: true,
    });
    assert.equal(typeof thread?.thread?.id, "string");
  } finally {
    try {
      child.stdin.end();
      let closed = await Promise.race([childClosed, delay(2_000).then(() => false)]);
      if (!closed) {
        child.kill("SIGKILL");
        closed = await Promise.race([childClosed, delay(2_000).then(() => false)]);
      }
      assert.equal(closed, true, "packaged app-server did not close");
      assertPackagedRpcClean(rpc);
    } finally {
      await stopOwnedProcessGroup(child.pid);
    }
  }
}

async function stopOwnedProcessGroup(pid) {
  assert.ok(Number.isSafeInteger(pid) && pid > 0, "invalid owned process group");
  const signal = (value) => {
    try {
      process.kill(-pid, value);
      return true;
    } catch (error) {
      if (error.code === "ESRCH") return false;
      throw error;
    }
  };
  for (const value of ["SIGTERM", "SIGKILL"]) {
    if (!signal(value)) return;
    for (let attempt = 0; attempt < 40; attempt++) {
      await delay(50);
      if (!signal(0)) return;
    }
  }
  throw new Error("owned app-server process group did not stop");
}

async function verifyOwnedProcessGroupCleanup() {
  const scratchPath = await mkdtemp(path.join(tmpdir(), "shoggoth-process-group-"));
  const heartbeat = path.join(scratchPath, "heartbeat");
  const program = `
    const fs = require("node:fs"), { spawn } = require("node:child_process");
    spawn(process.execPath, ["-e", 'const fs=require("node:fs"); const write=()=>fs.writeFileSync(process.argv[1],String(Date.now())); write(); setInterval(write,10);', process.argv[1]], { stdio: "ignore" });
    const ready = setInterval(() => { if (fs.existsSync(process.argv[1])) { clearInterval(ready); process.stdout.write("ready"); } }, 10);
    process.stdin.resume();
    process.stdin.once("end", () => process.exit(0));
  `;
  const child = spawn(process.execPath, ["-e", program, heartbeat], {
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: { PATH: "/usr/bin:/bin" },
  });
  const closed = new Promise((resolve) => child.once("close", resolve));
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("process-group fixture did not start")),
        5_000,
      );
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.stdout.once("data", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    child.stdin.end();
    assert.equal(await Promise.race([closed, delay(2_000).then(() => "timeout")]), 0);
    const before = await readFile(heartbeat, "utf8");
    await delay(50);
    assert.notEqual(
      await readFile(heartbeat, "utf8"),
      before,
      "fixture must reproduce a surviving writer",
    );
    await stopOwnedProcessGroup(child.pid);
    await rm(scratchPath, { recursive: true, force: true });
    await delay(50);
    await assert.rejects(access(heartbeat), { code: "ENOENT" });
    await assert.rejects(stopOwnedProcessGroup(0), /invalid owned process group/u);
  } finally {
    await stopOwnedProcessGroup(child.pid);
    await rm(scratchPath, { recursive: true, force: true });
  }
}

function xmlEscape(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

async function verifyLaunchAgent(runtimePath, scratchPath) {
  const label = `ai.shoggoth.m0-spike.${process.pid}`;
  const stdoutPath = path.join(scratchPath, "launchd.stdout");
  const stderrPath = path.join(scratchPath, "launchd.stderr");
  const plistPath = path.join(scratchPath, `${label}.plist`);
  const plist = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array><string>${xmlEscape(runtimePath)}</string><string>--version</string></array><key>RunAtLoad</key><true/><key>KeepAlive</key><false/><key>StandardOutPath</key><string>${xmlEscape(stdoutPath)}</string><key>StandardErrorPath</key><string>${xmlEscape(stderrPath)}</string></dict></plist>\n`;
  await writeFile(plistPath, plist, { mode: 0o600 });
  const domain = `gui/${process.getuid()}`;
  let bootstrapped = false;
  let primaryError;
  try {
    const bootstrap = await runCaptured("/bin/launchctl", ["bootstrap", domain, plistPath]);
    assert.equal(bootstrap.code, 0, "LaunchAgent bootstrap failed");
    bootstrapped = true;
    const output = await (async () => {
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        try {
          const value = await readFile(stdoutPath, "utf8");
          if (value.trim()) return value.trim();
        } catch (error) {
          if (error?.code !== "ENOENT") throw error;
        }
        await delay(50);
      }
      throw new Error("LaunchAgent output timed out");
    })();
    assert.equal(output, `codex-cli ${CODEX_VERSION}`);
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    if (bootstrapped) {
      let cleanupError;
      try {
        const bootout = await runCaptured("/bin/launchctl", ["bootout", `${domain}/${label}`]);
        assert.equal(bootout.code, 0, "LaunchAgent bootout failed");
        const registration = await runCaptured("/bin/launchctl", ["print", `${domain}/${label}`]);
        assert.notEqual(registration.code, 0, "LaunchAgent registration remained after bootout");
      } catch (error) {
        cleanupError = error;
      }
      if (cleanupError && primaryError)
        // biome-ignore lint/correctness/noUnsafeFinally: intentional fail-closed cleanup check in finally
        throw new AggregateError(
          [primaryError, cleanupError],
          "LaunchAgent verification and cleanup failed",
        );
      // biome-ignore lint/correctness/noUnsafeFinally: intentional fail-closed cleanup check in finally
      if (cleanupError) throw cleanupError;
    }
  }
}

async function verifyApp(appPath, expected, runLaunchAgent) {
  console.log(`[shoggoth-packaged-runtime-smoke] ${expected.arch}: package`);
  const appStat = await lstat(appPath);
  assert.equal(appStat.isDirectory(), true, `${appPath} must exist`);
  const { macSigningPolicy, verifyMacAppSigning } = require("./macos-release-signing.cjs");
  const { mode } = macSigningPolicy();
  const distribution = process.env.SHOGGOTH_EXPECT_NOTARIZED === "1" ? "official" : "internal";
  const releaseMarker = verifyMacAppSigning(appPath, { mode, distribution });
  assert.equal(releaseMarker.version, require(path.join(REPO_ROOT, "package.json")).version);
  require("./packaged-renderer-signature.cjs").verifyPackagedRendererSignature(
    appPath,
    expected.binaryArch,
  );
  assert.deepEqual(
    JSON.parse(
      require("node:child_process").execFileSync(
        "/usr/bin/plutil",
        [
          "-extract",
          "CFBundleLocalizations",
          "json",
          "-o",
          "-",
          path.join(appPath, "Contents", "Info.plist"),
        ],
        { encoding: "utf8" },
      ),
    ),
    ["en", "zh_CN"],
    "the packaged App declares its UI languages",
  );
  await require("./connector-package-checks.cjs").checkPackagedConnector(appPath, {
    arch: expected.arch,
  });
  console.log(`[shoggoth-packaged-runtime-smoke] ${expected.arch}: retired-connector-absence`);
  const adapterResources = path.join(appPath, "Contents", "Resources", "external-plugin-adapters");
  const { checkAdapterProtocols } = require("../app/external-plugin-adapter-protocol");
  assert.deepEqual(
    checkAdapterProtocols(adapterResources),
    [],
    "packaged adapter contracts match Service tools",
  );
  const electronExecutable = path.join(appPath, "Contents", "MacOS", "Shoggoth");
  require("./adhoc-sign.cjs").verifyPackagedSqlite(appPath);
  await verifyPackagedRunAsNode(appPath, electronExecutable);
  require("./page-compiler-packaged-smoke.cjs").verifyPackagedPageCompiler(
    appPath,
    electronExecutable,
  );
  console.log(`[shoggoth-packaged-runtime-smoke] ${expected.arch}: agent-service-persistence`);
  await verifyPackagedService(appPath);
  const archivePath = path.join(appPath, "Contents", "Resources", "app.asar");
  require("./package-immersive-backgrounds.cjs").verifyPackagedBackgrounds(archivePath);
  const audio = "app/manage-ui/dist/audio/typewriter-loop.wav";
  assert.equal(
    statAsarFile(archivePath, audio).unpacked,
    true,
    "native afplay and Web Audio must share the physical WAV",
  );
  await access(path.join(`${archivePath}.unpacked`, audio));
  for (const locale of ["en", "en_GB", "zh_CN", "zh_TW"]) {
    await access(
      path.join(
        appPath,
        "Contents/Frameworks/Electron Framework.framework/Resources",
        `${locale}.lproj/locale.pak`,
      ),
    );
  }
  const unexpected = listAsarFiles(archivePath).filter(
    (name) =>
      /^\/app\/manage-ui\/(?!dist(?:\/|$))|^\/node_modules\/better-sqlite3\/(?:src|deps)(?:\/|$)|\.map$/u.test(
        name,
      ) ||
      (name.startsWith("/schemas/codex-app-server/") && name.split("/")[3] !== CODEX_VERSION),
  );
  assert.deepEqual(unexpected, [], "development files or stale Codex schemas in the runtime");
  assert.equal(
    JSON.parse(
      extractAsarFile(archivePath, "node_modules/electron-updater/package.json").toString("utf8"),
    ).version,
    "6.8.9",
  );
  await access(path.join(appPath, "Contents", "Resources", "app-update.yml"));
  const schemaManifest = JSON.parse(
    extractAsarFile(
      archivePath,
      `schemas/codex-app-server/${CODEX_VERSION}/schema-manifest.json`,
    ).toString("utf8"),
  );
  assert.equal(schemaManifest.codexVersion, CODEX_VERSION, "packaged schema contract is missing");
  assert.doesNotThrow(() =>
    extractAsarFile(
      archivePath,
      `schemas/codex-app-server/${CODEX_VERSION}/json/ClientRequest.json`,
    ),
  );
  console.log(`[shoggoth-packaged-runtime-smoke] ${expected.arch}: cua-sdk`);
  await verifyPackagedCua(appPath, archivePath, electronExecutable, expected);
  console.log(`[shoggoth-packaged-runtime-smoke] ${expected.arch}: claude-sdk-js-only`);
  await verifyClaudeSdkJavaScriptOnly(archivePath, electronExecutable);
  console.log(`[shoggoth-packaged-runtime-smoke] ${expected.arch}: pi-extension`);
  await verifyPackagedPiExtension(appPath, electronExecutable);
  console.log(`[shoggoth-packaged-runtime-smoke] ${expected.arch}: deepseek-harness-bridge`);
  await verifyPackagedDeepSeekHarnessBridge(appPath, electronExecutable);
  await verifyPackagedPageCompiler(archivePath, electronExecutable);
  const packageRoot = path.join(appPath, "Contents", "Resources", "codex", "package");
  await verifyPackage(packageRoot, expected);
  const runtimePath = path.join(packageRoot, "bin", "codex");
  const hostPath = path.join(packageRoot, "bin", "codex-code-mode-host");
  const execServerPath = path.join(packageRoot, "bin", "codex-exec-server");
  for (const signedPath of [runtimePath, hostPath, execServerPath]) {
    const signature = await runCaptured("/usr/bin/codesign", [
      "--verify",
      "--strict",
      "--verbose=2",
      signedPath,
    ]);
    assert.equal(signature.code, 0, `${signedPath} code signature is invalid`);
    const signatureDetails = await runCaptured("/usr/bin/codesign", [
      "-d",
      "--verbose=4",
      signedPath,
    ]);
    assert.equal(signatureDetails.code, 0, `${signedPath} signature details are unavailable`);
    assert.match(
      signatureDetails.stderr,
      /^TeamIdentifier=2DC432GLL2$/m,
      `${signedPath} must retain its OpenAI signature for the MCP parent-identity gate`,
    );
  }
  const {
    assertCodeIdentity,
    CODEX_TEAM_IDENTIFIER,
    CODEX_DESIGNATED_REQUIREMENT,
  } = require("../app/agent-service/code-identity");
  const { CODEX_PARENT_VERIFY_TIMEOUT_MS } = require("../app/agent-service/codex-startup-timeouts");
  // Match the real MCP bootstrap's bounded cold verification of the same parent.
  assertCodeIdentity(
    runtimePath,
    { teamIdentifier: CODEX_TEAM_IDENTIFIER, designatedRequirement: CODEX_DESIGNATED_REQUIREMENT },
    { verifyTimeoutMs: CODEX_PARENT_VERIFY_TIMEOUT_MS },
  );
  const architecture = await runCaptured("/usr/bin/lipo", ["-archs", runtimePath]);
  assert.equal(architecture.code, 0);
  assert.equal(architecture.stdout.trim(), expected.binaryArch);
  const scratchPath = await mkdtemp(path.join(tmpdir(), `shoggoth-packaged-${expected.arch}-`));
  await chmod(scratchPath, 0o700);
  try {
    console.log(`[shoggoth-packaged-runtime-smoke] ${expected.arch}: version`);
    const version = await runCaptured(runtimePath, ["--version"], {
      env: {
        CODEX_HOME: scratchPath,
        HOME: scratchPath,
        PATH: process.env.PATH ?? "",
        TMPDIR: scratchPath,
      },
    });
    assert.equal(version.code, 0);
    assert.equal(version.stdout.trim(), `codex-cli ${CODEX_VERSION}`);
    console.log(`[shoggoth-packaged-runtime-smoke] ${expected.arch}: app-server`);
    await verifyPackagedAppServer(runtimePath, scratchPath);
    if (runLaunchAgent) {
      console.log(`[shoggoth-packaged-runtime-smoke] ${expected.arch}: launch-agent`);
      await verifyLaunchAgent(runtimePath, scratchPath);
    }
  } finally {
    await rm(scratchPath, { recursive: true, force: true });
  }
  const signatureDetails = await runCaptured("/usr/bin/codesign", ["-d", "--verbose=4", appPath]);
  assert.equal(signatureDetails.code, 0, `${appPath} signature details are unavailable`);
  assert.match(
    signatureDetails.stderr,
    /flags=.*\bruntime\b/,
    `${appPath} must enable hardened runtime`,
  );
  if (process.env.SHOGGOTH_EXPECT_TEAM_ID) {
    assert.match(
      signatureDetails.stderr,
      new RegExp(`^TeamIdentifier=${process.env.SHOGGOTH_EXPECT_TEAM_ID}$`, "m"),
    );
  }
  const entitlements = await runCaptured("/usr/bin/codesign", [
    "-d",
    "--entitlements",
    ":-",
    appPath,
  ]);
  assert.equal(entitlements.code, 0, `${appPath} entitlements are unavailable`);
  const entitlementDetails = `${entitlements.stdout}\n${entitlements.stderr}`;
  for (const entitlement of [
    "com.apple.security.cs.allow-jit",
    "com.apple.security.cs.allow-unsigned-executable-memory",
    "com.apple.security.cs.disable-library-validation",
  ])
    assert.match(
      entitlementDetails,
      new RegExp(`<key>${entitlement.replaceAll(".", "\\.")}</key><true/>`),
    );
  console.log(`[shoggoth-packaged-runtime-smoke] ${expected.arch}: signed-mach-o`);
  await verifyEveryMachOSigned(appPath);
  if (process.env.SHOGGOTH_EXPECT_NOTARIZED === "1") {
    runStapler("validate", appPath, {
      env: {
        PATH: process.env.PATH ?? "",
        TMPDIR: process.env.TMPDIR ?? tmpdir(),
        ...(process.env.DEVELOPER_DIR ? { DEVELOPER_DIR: process.env.DEVELOPER_DIR } : {}),
      },
    });
    const gatekeeper = await runCaptured("/usr/sbin/spctl", [
      "--assess",
      "--type",
      "execute",
      "--verbose=4",
      appPath,
    ]);
    assert.equal(gatekeeper.code, 0, `${appPath} did not pass Gatekeeper`);
  }
}

function streamDigest(stream) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    stream.on("data", (chunk) => hash.update(chunk));
    stream.once("error", reject);
    stream.once("end", () => resolve(hash.digest("hex")));
  });
}

async function extractVerifiedZip(zipPath, destination, referenceAppPath) {
  // Read every compressed payload before cloning its byte-identical reference.
  // This creates a complete, independent extraction without another 900 MB of
  // physical allocation on APFS. Cloning falls back to copying on other volumes.
  const referenceRoot = path.dirname(referenceAppPath);
  const seen = new Set();
  await new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, strictFileNames: true }, (error, zip) => {
      if (error) return reject(error);
      zip.on("error", reject);
      zip.on("end", resolve);
      zip.on("entry", (entry) => {
        void (async () => {
          const parts = entry.fileName.replace(/\/$/u, "").split("/");
          assert.equal(parts[0], "Shoggoth.app");
          assert.equal(
            parts.some((part) => !part || part === "." || part === ".." || part.includes("\\")),
            false,
          );
          const name = parts.join("/");
          assert.equal(seen.has(name), false, `duplicate ZIP entry: ${name}`);
          seen.add(name);
          let parent = destination;
          for (const part of parts.slice(0, -1)) {
            parent = path.join(parent, part);
            await mkdir(parent, { recursive: true });
            assert.equal(
              (await lstat(parent)).isSymbolicLink(),
              false,
              `ZIP parent is a symlink: ${name}`,
            );
          }
          const target = path.join(destination, ...parts);
          const reference = path.join(referenceRoot, ...parts);
          const sourceStat = await lstat(reference);
          const mode = entry.externalFileAttributes >>> 16;
          const kind = mode & 0o170000;
          if (kind === 0o040000) {
            assert.equal(sourceStat.isDirectory(), true);
            await mkdir(target, { recursive: true });
            await chmod(target, mode & 0o777);
            return;
          }
          const stream = await new Promise((accept, fail) => {
            zip.openReadStream(entry, (streamError, value) =>
              streamError ? fail(streamError) : accept(value),
            );
          });
          if (kind === 0o120000) {
            assert.equal(sourceStat.isSymbolicLink(), true);
            assert.ok(entry.uncompressedSize <= 4096, "ZIP symlink target is too large");
            const link = await new Promise((accept, fail) => {
              const chunks = [];
              stream.on("data", (chunk) => chunks.push(chunk));
              stream.once("error", fail);
              stream.once("end", () => accept(Buffer.concat(chunks).toString("utf8")));
            });
            assert.equal(link, await readlink(reference), `ZIP symlink differs: ${name}`);
            await symlink(link, target);
            return;
          }
          assert.equal(kind, 0o100000, `unsupported ZIP entry: ${name}`);
          assert.equal(sourceStat.isFile(), true);
          assert.equal(sourceStat.size, entry.uncompressedSize, `ZIP size differs: ${name}`);
          assert.equal(sourceStat.mode & 0o777, mode & 0o777, `ZIP permissions differ: ${name}`);
          const digest = await streamDigest(stream);
          assert.equal(
            digest,
            await streamDigest(createReadStream(reference)),
            `ZIP content differs: ${name}`,
          );
          await assert.rejects(
            lstat(target),
            { code: "ENOENT" },
            `ZIP target already exists: ${name}`,
          );
          const cloned = await runCaptured("/bin/cp", ["-cp", reference, target]);
          if (cloned.code !== 0) await copyFile(reference, target, fsConstants.COPYFILE_EXCL);
          await chmod(target, mode & 0o777);
          assert.equal(
            digest,
            await streamDigest(createReadStream(target)),
            `extracted file differs: ${name}`,
          );
        })().then(
          () => zip.readEntry(),
          (failure) => {
            zip.close();
            reject(failure);
          },
        );
      });
      zip.readEntry();
    });
  });
  async function verifyInventory(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const source = path.join(directory, entry.name);
      const name = path.relative(referenceRoot, source).split(path.sep).join("/");
      if (entry.isDirectory()) await verifyInventory(source);
      else assert.equal(seen.has(name), true, `ZIP omits file: ${name}`);
    }
  }
  await verifyInventory(referenceAppPath);
  // macOS cp cannot combine APFS cloning (-c) with omitting attributes (-X).
  // Remove attributes from this new extraction only, so reference metadata
  // cannot make a ZIP with missing signature data pass verification.
  const cleared = await runCaptured("/usr/bin/xattr", [
    "-cr",
    path.join(destination, "Shoggoth.app"),
  ]);
  assert.equal(cleared.code, 0, "could not clear cloned ZIP metadata");
  console.log(
    `[shoggoth-packaged-runtime-smoke] ZIP: ${seen.size} entries fully verified and extracted`,
  );
}

async function verifyZipArtifact(zipPath, expected) {
  // Quiet integrity
  // output stays bounded; extractVerifiedZip validates every member name and
  // payload while comparing the complete inventory with the built App.
  const checked = await runCaptured("/usr/bin/unzip", ["-tq", zipPath], { timeoutMs: 120_000 });
  assert.equal(checked.code, 0, `${path.basename(zipPath)} failed integrity check`);
  const scratchPath = await mkdtemp(path.join(tmpdir(), `shoggoth-zip-${expected.arch}-`));
  await chmod(scratchPath, 0o700);
  try {
    await extractVerifiedZip(zipPath, scratchPath, expected.appPath);
    assert.deepEqual(await readdir(scratchPath), ["Shoggoth.app"]);
    await verifyApp(path.join(scratchPath, "Shoggoth.app"), expected, false);
  } finally {
    await rm(scratchPath, { recursive: true, force: true });
  }
}

async function verifyPackagedSpike(onlyArch = null) {
  const packageJson = JSON.parse(await readFile(path.join(REPO_ROOT, "package.json"), "utf8"));
  const apps = [
    {
      appPath: path.join(ARTIFACT_ROOT, "mac-arm64", "Shoggoth.app"),
      arch: "arm64",
      target: "aarch64-apple-darwin",
      binaryArch: "arm64",
    },
    {
      appPath: path.join(ARTIFACT_ROOT, "mac", "Shoggoth.app"),
      arch: "x64",
      target: "x86_64-apple-darwin",
      binaryArch: "x86_64",
    },
  ].filter((app) => onlyArch === null || app.arch === onlyArch);
  for (const app of apps) await verifyApp(app.appPath, app, app.arch === process.arch);
  const zipArtifacts = apps.map((app) => [
    app.arch === "arm64"
      ? `Shoggoth-${packageJson.version}-arm64-mac.zip`
      : `Shoggoth-${packageJson.version}-mac.zip`,
    app,
  ]);
  for (const [zipName, expected] of zipArtifacts) {
    const zipPath = path.join(ARTIFACT_ROOT, zipName);
    await access(zipPath);
    await verifyZipArtifact(zipPath, expected);
  }
}

const { requestedArch } = cli;
if (cli.mode === "--run-as-node-app") {
  if (!cli.appPath || !path.isAbsolute(cli.appPath)) {
    throw new Error("--run-as-node-app requires one absolute App path");
  }
  await verifyPackagedRunAsNode(
    cli.appPath,
    path.join(cli.appPath, "Contents", "MacOS", "Shoggoth"),
  );
  console.log(
    "[shoggoth-packaged-runtime-smoke] PASS packaged Electron node:sqlite FTS5 and RunAsNode",
  );
  process.exit(0);
}
if (cli.mode === "--service-app") {
  if (!cli.appPath || !path.isAbsolute(cli.appPath)) {
    throw new Error("--service-app requires one absolute App path");
  }
  await verifyPackagedService(cli.appPath);
  console.log("[shoggoth-packaged-runtime-smoke] PASS Agent Service startup and persistence");
  process.exit(0);
}
await verifySourceContract(requestedArch);
if (cli.mode === "--spike") await verifyPackagedSpike();
else if (cli.mode === "--app-arm64")
  await verifyApp(
    path.join(ARTIFACT_ROOT, "mac-arm64", "Shoggoth.app"),
    { arch: "arm64", target: "aarch64-apple-darwin", binaryArch: "arm64" },
    process.arch === "arm64",
  );
else if (cli.mode === "--zip-arm64") {
  const expected = {
    appPath: path.join(ARTIFACT_ROOT, "mac-arm64", "Shoggoth.app"),
    arch: "arm64",
    target: "aarch64-apple-darwin",
    binaryArch: "arm64",
  };
  await verifyZipArtifact(
    path.join(
      ARTIFACT_ROOT,
      `Shoggoth-${require(path.join(REPO_ROOT, "package.json")).version}-arm64-mac.zip`,
    ),
    expected,
  );
} else if (cli.mode === "--spike-arm64") await verifyPackagedSpike("arm64");
else if (cli.mode === "--spike-x64") await verifyPackagedSpike("x64");
else if (cli.mode !== null) throw new Error(`unknown argument: ${cli.mode}`);
console.log(
  `[shoggoth-packaged-runtime-smoke] PASS${
    cli.mode === "--app-arm64"
      ? " packaged App (directory only)"
      : cli.mode === "--zip-arm64"
        ? " packaged arm64 ZIP (CRC, complete extraction and actual App checks)"
        : cli.mode?.startsWith("--spike")
          ? " packaged spike"
          : " source contract"
  }`,
);
