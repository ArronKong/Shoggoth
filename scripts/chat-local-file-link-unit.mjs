#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
const uiRoot = path.join(root, "app/manage-ui");
const helperPath = path.join(uiRoot, "src/lib/sessionArtifacts.ts");
const appLinksHelperPath = path.join(uiRoot, "src/lib/appLinks.ts");
const esbuild = path.join(uiRoot, "node_modules/.bin/esbuild");
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-local-file-link-"));
const outfile = path.join(outDir, "session-artifacts.cjs");
const appLinksOutfile = path.join(outDir, "app-links.cjs");
const markdownOutfile = path.join(outDir, "markdown.cjs");
let server = null;

try {
  execFileSync(
    esbuild,
    [helperPath, "--bundle", "--platform=node", "--format=cjs", `--outfile=${outfile}`],
    {
      stdio: "pipe",
    },
  );
  execFileSync(
    esbuild,
    [
      appLinksHelperPath,
      "--bundle",
      "--platform=node",
      "--format=cjs",
      `--outfile=${appLinksOutfile}`,
    ],
    {
      stdio: "pipe",
    },
  );
  execFileSync(
    esbuild,
    [
      path.join(uiRoot, "src/lib/markdown.ts"),
      "--bundle",
      "--platform=node",
      "--format=cjs",
      "--loader:.css=empty",
      "--loader:.png=dataurl",
      `--outfile=${markdownOutfile}`,
    ],
    {
      stdio: "pipe",
    },
  );
  const { localFilePathFromHref, relativeSessionFilePathFromHref, findLocalFileLinks } =
    createRequire(import.meta.url)(outfile);
  const { md, managedAgentFileLinksInMarkdown, sessionImageLinksInMarkdown } = createRequire(
    import.meta.url,
  )(markdownOutfile);
  const { internalAppHashFromHref, isRetiredPageStudioHref } = createRequire(import.meta.url)(
    appLinksOutfile,
  );

  const productImage = md.render(
    String.raw`![Canvas \[blue\] & "large"](<https://catalog.example.test/photo/blue(bag)?size=640&variant=blue>)`,
  );
  assert.ok(
    productImage.includes('alt="Canvas [blue] &amp; &quot;large&quot;"'),
    "product image labels decode Markdown escapes while keeping HTML attributes escaped",
  );
  assert.ok(
    productImage.includes(
      'src="https://catalog.example.test/photo/blue(bag)?size=640&amp;variant=blue"',
    ),
    "product image URLs preserve their exact path and query",
  );

  const expected = "/Users/example/Library/Application Support/Shoggoth/workspaces/abc/index.html";
  assert.equal(
    localFilePathFromHref(
      "/Users/example/Library/Application%20Support/Shoggoth/workspaces/abc/index.html",
    ),
    expected,
  );
  assert.equal(
    localFilePathFromHref(
      "file:///Users/example/Library/Application%20Support/Shoggoth/workspaces/abc/index.html",
    ),
    expected,
  );
  assert.equal(
    localFilePathFromHref(
      "http://127.0.0.1:18799/Users/example/Library/Application%20Support/Shoggoth/workspaces/abc/index.html",
    ),
    expected,
  );
  assert.equal(localFilePathFromHref("http://localhost:3000/dashboard"), null);
  assert.equal(localFilePathFromHref("https://example.com/index.html"), null);
  assert.equal(localFilePathFromHref("/settings"), null);
  assert.equal(localFilePathFromHref("/__api/status"), null);
  assert.equal(localFilePathFromHref("/Users/example/a%00b.txt"), null);
  assert.equal(localFilePathFromHref("/Applications/Shoggoth.app"), "/Applications/Shoggoth.app");
  assert.equal(localFilePathFromHref("~/Desktop/report.md:12:3"), "~/Desktop/report.md");
  assert.equal(
    localFilePathFromHref("/Users/example/report.md#L12-L20"),
    "/Users/example/report.md",
  );
  assert.equal(localFilePathFromHref("/Library/Logs/report.log"), "/Library/Logs/report.log");
  assert.equal(localFilePathFromHref("file://other-host/Users/example/report.md"), null);
  assert.equal(localFilePathFromHref("//other-host/Users/example/report.md"), null);

  assert.equal(relativeSessionFilePathFromHref("images/1.jpg"), "images/1.jpg");
  assert.equal(relativeSessionFilePathFromHref("./images/1.jpg"), "images/1.jpg");
  assert.equal(relativeSessionFilePathFromHref("1.jpg"), "1.jpg");
  assert.equal(
    relativeSessionFilePathFromHref("images/my%20photo%20(1).png"),
    "images/my photo (1).png",
  );
  assert.equal(relativeSessionFilePathFromHref("src/app.ts:12:3"), "src/app.ts");
  assert.equal(relativeSessionFilePathFromHref("docs/guide.md#L10-L20"), "docs/guide.md");
  for (const rejected of [
    "../secret.jpg",
    "a/../b.jpg",
    "/settings",
    "/__api/status",
    "~/Desktop/a.jpg",
    "#/tasks",
    "?tab=1",
    "https://example.com/images/1.jpg",
    "mailto:a@b.test",
    "javascript:alert(1)",
    "example.com",
    "next",
    "images/1.jpg?foo=1",
    "images\\1.jpg",
  ]) {
    assert.equal(
      relativeSessionFilePathFromHref(rejected),
      null,
      `must reject relative href ${rejected}`,
    );
  }

  const sessionContext = { backendId: "shoggoth", sessionKey: "agent:shoggoth-grok:session-1" };
  const relativeRendered = md.render("新的 1:1 方图已经生成。\n\n[images/1.jpg](images/1.jpg)", {
    localFiles: true,
    imageContext: sessionContext,
  });
  assert.match(relativeRendered, /href="#"/);
  assert.match(relativeRendered, /data-session-file="[^"]*ref=images%2F1\.jpg"/);
  assert.match(relativeRendered, /title="images\/1\.jpg"/);
  assert.match(relativeRendered, />1\.jpg<\/a>/);
  assert.doesNotMatch(relativeRendered, /markdown-link-icon/);
  assert.doesNotMatch(
    md.render("[images/1.jpg](images/1.jpg)", { localFiles: true }),
    /data-session-file/,
  );

  const sessionImages = sessionImageLinksInMarkdown(
    [
      "新的 1:1 方图已经生成。\n\n[images/1.jpg](images/1.jpg)\n\n[重复](./images/1.jpg)\n\n[PDF](docs/report.pdf)\n\n[外链](https://example.com/a.jpg)\n\n`[代码](images/code.jpg)`\n\n/Users/example/plain.png",
    ],
    sessionContext,
  );
  assert.equal(sessionImages.length, 1);
  assert.equal(sessionImages[0].label, "1.jpg");
  assert.equal(sessionImages[0].ref, "images/1.jpg");
  assert.ok(sessionImages[0].src.startsWith("/__api/sessions/image?"));

  const dedupedImages = sessionImageLinksInMarkdown(
    [
      "![已内联](./images/1.jpg)\n\n[images/1.jpg](images/1.jpg)\n\nMEDIA:/Users/example/out.png\n\n[out.png](/Users/example/out.png)",
    ],
    sessionContext,
  );
  assert.deepEqual(
    dedupedImages,
    [],
    "image links already shown inline or via MEDIA are deduplicated",
  );

  const localPaths = (text, wholePath = false) =>
    findLocalFileLinks(text, wholePath).map((link) => link.path);
  assert.deepEqual(
    localPaths("打开/Users/example/Desktop/报告.pdf，然后查看 ~/Downloads/report.csv。"),
    ["/Users/example/Desktop/报告.pdf", "~/Downloads/report.csv"],
  );
  assert.deepEqual(localPaths('文件 "' + expected + '" 已生成'), [expected]);
  assert.deepEqual(localPaths(expected, true), [expected]);
  const reminderPath =
    "/Users/example/Library/Application Support/Shoggoth/shoggoth-core/workspaces/abc/sessions/def/.artifacts/group-acceptance-0.8.211-20261016-L06-recheck/reminder-plan.md";
  assert.deepEqual(localPaths("文件：" + reminderPath), [reminderPath]);
  assert.deepEqual(localPaths("文件：" + reminderPath + " 已生成，请复核。"), [reminderPath]);
  const spacedPath = "/Users/example/My Project Files/Quarterly Reports/最终 报告.md";
  assert.deepEqual(localPaths("结果：" + spacedPath + " saved successfully"), [spacedPath]);
  assert.deepEqual(localPaths(reminderPath + " /tmp/next.md"), [reminderPath, "/tmp/next.md"]);
  assert.deepEqual(localPaths("/tmp/report.md see docs/guide.md"), ["/tmp/report.md"]);
  assert.deepEqual(localPaths("/tmp/output saved successfully"), ["/tmp/output"]);
  assert.deepEqual(localPaths("/tmp/output\nnext/report.md"), ["/tmp/output"]);
  assert.deepEqual(localPaths("/tmp/output\tnext/report.md"), ["/tmp/output"]);
  assert.deepEqual(localPaths("/tmp/one\u00a0two/report.md"), ["/tmp/one\u00a0two/report.md"]);
  assert.deepEqual(localPaths("/tmp/output /Users/example/next.md"), [
    "/tmp/output",
    "/Users/example/next.md",
  ]);
  assert.deepEqual(localPaths("文件（/Users/example/report(1).pdf），以及 (/tmp/output.txt)."), [
    "/Users/example/report(1).pdf",
    "/tmp/output.txt",
  ]);
  assert.deepEqual(localPaths("/Users/example/a.ts:12:3 ~/Desktop/a.ts#L8-L10"), [
    "/Users/example/a.ts",
    "~/Desktop/a.ts",
  ]);
  assert.deepEqual(localPaths("/Users/example/100%ready.txt /Users/example/literal%20space.txt"), [
    "/Users/example/100%ready.txt",
    "/Users/example/literal%20space.txt",
  ]);
  assert.deepEqual(localPaths("file:///Users/example/my%20report.pdf"), [
    "/Users/example/my report.pdf",
  ]);
  for (const text of [
    "/new /settings /__api/status",
    "https://example.com/Users/example/a.txt",
    "file://other-host/Users/example/a.txt",
    "//other-host/Users/example/a.txt",
    "/Users/example/a\0b.txt",
  ]) {
    assert.deepEqual(
      localPaths(text),
      [],
      `must not treat ${JSON.stringify(text)} as a local file`,
    );
  }

  const renderedPaths = (text) =>
    Array.from(
      md.render(text, { localFiles: true }).matchAll(/data-local-path="([^"]*)"/g),
      (match) => decodeURIComponent(match[1]),
    );
  const renderedLabels = (text) =>
    Array.from(
      md
        .render(text, { localFiles: true })
        .matchAll(/<a\b[^>]*data-local-path="[^"]*"[^>]*>([\s\S]*?)<\/a>/g),
      (match) => match[1].replace(/<[^>]*>/g, ""),
    );
  assert.deepEqual(
    renderedLabels(
      `文件：${reminderPath}；\`${reminderPath}\`；[reminder-plan.md](<${reminderPath}>)`,
    ),
    ["reminder-plan.md", "reminder-plan.md", "reminder-plan.md"],
  );
  assert.deepEqual(renderedLabels(`[查看文件](<${expected}>) [**结果**](<${expected}>)`), [
    "index.html",
    "index.html",
  ]);
  assert.deepEqual(
    renderedLabels(
      `${spacedPath}；\`/Users/example/report.ts:12:3\`；file:///Users/example/My%20Report.pdf`,
    ),
    ["最终 报告.md", "report.ts", "My Report.pdf"],
  );
  assert.deepEqual(
    renderedLabels("/Users/example/100%ready.txt /Users/example/literal%20space.txt"),
    ["100%ready.txt", "literal%20space.txt"],
  );
  assert.deepEqual(renderedLabels("~/Documents/Project/"), ["Project"]);
  assert.deepEqual(renderedPaths("/tmp/one/report.md /tmp/two/report.md"), [
    "/tmp/one/report.md",
    "/tmp/two/report.md",
  ]);
  assert.deepEqual(renderedLabels("/tmp/one/report.md /tmp/two/report.md"), [
    "report.md",
    "report.md",
  ]);
  assert.deepEqual(
    renderedPaths("打开 /Users/example/report.pdf，然后查看 `~/Desktop/报告.csv`。"),
    ["/Users/example/report.pdf", "~/Desktop/报告.csv"],
  );
  assert.deepEqual(renderedPaths("`" + expected + "`"), [expected]);
  assert.deepEqual(renderedPaths("文件：" + reminderPath + "\nSHA-256：637b3167"), [reminderPath]);
  assert.deepEqual(renderedPaths("文件：" + spacedPath + " 已保存。"), [spacedPath]);
  assert.deepEqual(
    renderedPaths("文件：" + reminderPath + "；[reminder-plan.md](<" + reminderPath + ">)"),
    [reminderPath, reminderPath],
  );
  assert.deepEqual(renderedPaths("[文件](</Users/example/My Report.pdf:12>)"), [
    "/Users/example/My Report.pdf",
  ]);
  assert.deepEqual(renderedPaths("[文件](file:///Users/example/My%20Report.pdf#L12)"), [
    "/Users/example/My Report.pdf",
  ]);
  assert.deepEqual(renderedPaths("[文件](~/Desktop/report.md)"), ["~/Desktop/report.md"]);
  assert.deepEqual(renderedPaths("file:///Users/example/My%20Report.pdf"), [
    "/Users/example/My Report.pdf",
  ]);
  assert.deepEqual(
    renderedPaths(
      "[/Users/example/a.txt](https://example.com) [`/Users/example/b.txt`](https://example.com)",
    ),
    [],
  );
  assert.deepEqual(
    renderedPaths(
      "https://example.com/Users/example/a.txt ![/Users/example/a.txt](https://example.com/image.png)",
    ),
    [],
  );
  assert.deepEqual(renderedPaths("```sh\ncat /Users/example/a.txt\n```"), []);
  assert.deepEqual(
    renderedPaths('<a data-local-path="%2FUsers%2Fexample%2Fa.txt">injected</a>'),
    [],
  );
  assert.match(
    md.render("`/Users/example/a.txt`", { localFiles: true }),
    /<a [^>]*><code>a.txt<\/code><\/a>/,
  );
  assert.match(md.render("/Users/example/A&B.md", { localFiles: true }), />A&amp;B\.md<\/a>/);
  assert.match(
    md.render("```text\n" + reminderPath + "\n```", { localFiles: true }),
    /\/Users\/example\/Library\/Application Support/,
  );
  assert.match(md.render("[查看文件](<" + expected + ">)"), />查看文件<\/a>/);
  assert.doesNotMatch(md.render("/Users/example/a.txt `~/Desktop/b.txt`"), /data-local-path/);

  const currentHref = "http://127.0.0.1:18799/#/chat";
  const managed = (id) =>
    `/__api/agents/files/managed-files/${id.repeat(64)}/content?backend=shoggoth`;
  const seasons = `### 🌸 春\n![春](${managed("a")})\n\n### ⛵ 夏\n![夏](${managed("b")})\n\n### ❄️ 冬\n![冬](${managed("c")})`;
  const previews = managedAgentFileLinksInMarkdown(
    [seasons, `[原图](${managed("b")}) ![重复](http://127.0.0.1:18799${managed("a")}&preview=1)`],
    currentHref,
  );
  assert.deepEqual(
    [...previews.values()],
    ["a", "b", "c"].map((id) => ({
      agentId: "files",
      backend: "shoggoth",
      fileId: id.repeat(64),
    })),
    "managed images and links share preview identity and retain the first appearance order",
  );
  assert.equal(
    managedAgentFileLinksInMarkdown(
      [
        `![外站](https://example.com${managed("a")}) ![其他端口](http://127.0.0.1:18800${managed("a")})`,
        `![无后端](${managed("a").split("?")[0]}) ![无效](${managed("x")})`,
        `\`![行内代码](${managed("a")})\`\n\n~~~md\n![示例](${managed("b")})\n~~~`,
        `纯文本 ${managed("c")}`,
      ],
      currentHref,
    ).size,
    0,
    "only explicit same-origin managed references supply previews",
  );
  for (const oldPageHref of [
    "#/pages?id=report",
    "/pages?id=report",
    "http://127.0.0.1:18800/#/pages?id=report",
  ]) {
    assert.equal(isRetiredPageStudioHref(oldPageHref, currentHref), true);
    assert.match(
      md.render("[**打开完整报告**](" + oldPageHref + ")"),
      /<span><strong>打开完整报告<\/strong><\/span>/,
    );
    assert.doesNotMatch(md.render("[打开完整报告](" + oldPageHref + ")"), /<a\b/);
  }
  assert.equal(
    isRetiredPageStudioHref("https://example.com/#/pages?id=report", currentHref),
    false,
  );
  assert.equal(
    isRetiredPageStudioHref("http://127.0.0.1:18800/pages?id=report", currentHref),
    false,
  );
  assert.equal(isRetiredPageStudioHref("#/pages-archive", currentHref), false);
  const taskRoute = "#/tasks?backend=pi&board=board-1&task=task-1";
  assert.equal(internalAppHashFromHref(taskRoute, currentHref), taskRoute);
  assert.equal(
    internalAppHashFromHref(`http://127.0.0.1:18799/${taskRoute}`, currentHref),
    taskRoute,
  );
  assert.equal(internalAppHashFromHref(`http://127.0.0.1:18800/${taskRoute}`, currentHref), null);
  assert.equal(internalAppHashFromHref("https://example.com/#/tasks", currentHref), null);
  assert.equal(internalAppHashFromHref("#message-1", currentHref), null);
  assert.equal(internalAppHashFromHref("javascript:#/tasks", currentHref), null);
  const resultPath = "/inspirations?id=note%2Fone&filter=result";
  const resultRoute = `#${resultPath}`;
  assert.equal(
    internalAppHashFromHref(`http://127.0.0.1:18799${resultPath}`, currentHref),
    resultRoute,
  );
  assert.equal(internalAppHashFromHref(resultPath, currentHref), resultRoute);
  assert.equal(
    internalAppHashFromHref(`http://127.0.0.1:18799/${resultRoute}`, currentHref),
    resultRoute,
  );
  assert.equal(internalAppHashFromHref(`http://127.0.0.1:18800${resultPath}`, currentHref), null);
  assert.equal(internalAppHashFromHref(`https://example.com${resultPath}`, currentHref), null);
  assert.equal(internalAppHashFromHref("/inspirations/guide", currentHref), null);
  assert.equal(
    internalAppHashFromHref("/__api/inspirations/detail?id=note%2Fone", currentHref),
    null,
  );
  assert.equal(internalAppHashFromHref(`file://${resultPath}`, "file:///index.html#/chat"), null);

  const markdownSource = fs.readFileSync(path.join(uiRoot, "src/lib/markdown.ts"), "utf8");
  const chatSource = fs.readFileSync(path.join(uiRoot, "src/pages/ChatPage.tsx"), "utf8");
  const clientSource = fs.readFileSync(path.join(uiRoot, "src/api/client.ts"), "utf8");
  assert.match(markdownSource, /data-local-path/);
  assert.match(markdownSource, /data-session-file/);
  assert.match(markdownSource, /internalAppHashFromHref/);
  assert.match(markdownSource, /appRoute[\s\S]{0,240}removeAttribute\("target"\)/);
  const linkHandlerSource = fs.readFileSync(
    path.join(uiRoot, "src/components/LocalFileLinks.tsx"),
    "utf8",
  );
  assert.match(linkHandlerSource, /a\[data-local-path\]/);
  assert.match(linkHandlerSource, /a\[data-session-file\]/);
  assert.match(chatSource, /chat-artifacts-panel/);
  assert.match(
    chatSource,
    /onClick=\{event => toggleAgentHeaderPanel\("artifacts", event.currentTarget, event.detail === 0\)\}/,
  );
  assert.match(
    chatSource,
    /function ChatAgentArtifacts[\s\S]*?listAgentArtifacts\(backend, agentId\)[\s\S]*?const items = data\?\.items \?\? \[\]/,
  );
  assert.doesNotMatch(chatSource, /extractLocalFilePaths|mergeSessionArtifacts|messageReferenced/);
  assert.match(
    chatSource,
    /<ChatFileCard[\s\S]*?onClick=\{\(\) => \{ void reveal\(artifact\); \}\}/,
  );
  assert.match(
    chatSource,
    /if \(file\.fileId\) await revealManagedAgentFile\(backend, agentId, file\.fileId\);\s*else await revealPath\(file\.path\)/,
  );
  assert.match(clientSource, /export async function revealPath[\s\S]*\/__api\/host\/reveal-path/);
  assert.match(
    clientSource,
    /export function locateSessionFile[\s\S]*\/__api\/sessions\/locate-file/,
  );

  const home = fs.realpathSync(outDir);
  const desktop = path.join(home, "Desktop");
  const external = path.join(home, "custom-workspace");
  fs.mkdirSync(desktop);
  fs.mkdirSync(external);
  const report = path.join(desktop, "报告.pdf");
  const html = path.join(external, "index.html");
  const failed = path.join(external, "open-failed.txt");
  for (const file of [report, html, failed]) fs.writeFileSync(file, "fixture", { mode: 0o600 });
  const revealCalls = [];
  const openCalls = [];
  const { startStaticServer } = createRequire(import.meta.url)(
    path.join(root, "app/static-server.js"),
  );
  server = await startStaticServer(0, {
    registry: {},
    homeDir: home,
    hostOps: {
      reveal: (target) => {
        revealCalls.push(target);
        return true;
      },
      openPath: async (target) => {
        openCalls.push(target);
        return target === failed ? "File not found" : "";
      },
    },
  });
  const missing = await fetch(`${server.url}/__api/host/reveal-path`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(missing.status, 400);
  const revealed = await fetch(`${server.url}/__api/host/reveal-path`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: expected }),
  });
  assert.equal(revealed.status, 200);
  assert.deepEqual(await revealed.json(), { ok: true });
  assert.deepEqual(revealCalls, [expected]);
  for (const [target, status, body] of [
    [html, 200, { ok: true }],
    ["~/Desktop/报告.pdf", 200, { ok: true }],
    ["~/custom-workspace", 200, { ok: true }],
    [failed, 500, { ok: false, error: "File not found" }],
  ]) {
    const opened = await fetch(`${server.url}/__api/host/open-path`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: target }),
    });
    assert.equal(opened.status, status);
    assert.deepEqual(await opened.json(), body);
  }
  assert.deepEqual(openCalls, [html, report, external, failed]);

  const blocked = ["relative.txt", path.join(home, "missing.txt"), html + "\0", null, 42];
  for (const name of [
    "setup.DMG",
    "setup.pkg",
    "run.sh",
    "launch.CoMmAnD",
    "link.webloc",
    "app.workflow",
    "program.txt",
  ]) {
    const file = path.join(external, name);
    fs.writeFileSync(file, "fixture", { mode: name === "program.txt" ? 0o700 : 0o600 });
    blocked.push(file);
  }
  const bundle = path.join(external, "Example.App");
  fs.mkdirSync(bundle);
  const nested = path.join(bundle, "document.txt");
  fs.writeFileSync(nested, "fixture");
  blocked.push(bundle, nested);
  for (const [name, destination] of [
    ["alias.txt", bundle],
    ["note.txt", path.join(external, "run.sh")],
    ["alias.command", report],
  ]) {
    const link = path.join(desktop, name);
    fs.symlinkSync(destination, link);
    blocked.push(link);
  }
  for (const target of blocked) {
    const result = await fetch(server.url + "/__api/host/open-path", {
      method: "POST",
      headers: { Origin: server.url, "Content-Type": "application/json" },
      body: JSON.stringify({ path: target }),
    });
    assert.equal(result.status, 400, JSON.stringify(target));
  }
  assert.deepEqual(
    openCalls,
    [html, report, external, failed],
    "blocked files never reach the OS open handler",
  );

  console.log("✓ chat-local-file-link-unit: all cases passed");
} finally {
  if (server) await server.close();
  fs.rmSync(outDir, { recursive: true, force: true });
}
