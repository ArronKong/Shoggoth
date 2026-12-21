"use strict";
// Installed official CLI, synthetic auth/model, final loopback request capture.
const fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http"),
  cp = require("node:child_process"),
  crypto = require("node:crypto"),
  assert = require("node:assert/strict");
const repo = path.resolve(__dirname, "..");
const policy = require(path.join(repo, "scripts/group-collaboration-openclaw-policy.cjs"));
const sdk = "/opt/homebrew/lib/node_modules/openclaw",
  entry = path.join(sdk, "openclaw.mjs"),
  node =
    process.env.SHOGGOTH_TEST_OPENCLAW_NODE ||
    path.join(require("node:os").homedir(), ".local/share/node/v24.21.0/bin/node");
const hash = (b) => crypto.createHash("sha256").update(b).digest("hex");
const files = [
  __filename,
  entry,
  node,
  path.join(repo, "scripts/group-collaboration-openclaw-policy.cjs"),
  ...[
    "package.json",
    "dist/agent-command-1kxM3B0m.mjs",
    "dist/prepare.runtime-CraZtPFh.mjs",
    "dist/bootstrap-files-CgqY-7GK.mjs",
    "dist/workspace-skill-loader-Mbt_C5Ks.mjs",
    "dist/agent-filter-Com2ua2W.mjs",
    "dist/plugins/loader.js",
  ].map((f) => path.join(sdk, f)),
];
const snapshots = () =>
  Object.fromEntries(
    files.map((f) => {
      const s = fs.statSync(f);
      return [
        f,
        { sha256: hash(fs.readFileSync(f)), bytes: s.size, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs },
      ];
    }),
  );
function reserve() {
  const s = fs.statfsSync("/private/tmp"),
    n = s.bsize * s.bavail;
  if (n < 1024 ** 3)
    throw Object.assign(new Error("OWNED_CONTEXT_DISK_GUARD"), {
      code: "OWNED_CONTEXT_DISK_GUARD",
    });
  return n;
}
const write = (file, b) => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, b, { flag: "wx", mode: 0o600 });
};
function identity(pid) {
  const r = cp.spawnSync("/bin/ps", ["-o", "ppid=,pgid=,lstart=,comm=", "-p", String(pid)], {
    encoding: "utf8",
    timeout: 2000,
  });
  if (r.status === 1 && !r.stdout.trim()) return { availability: "absent", pid };
  if (r.status !== 0 || !r.stdout.trim()) return { availability: "unavailable", pid };
  return {
    availability: "present",
    pid,
    facts: r.stdout.trim(),
    factsDigest: hash(r.stdout.trim()),
  };
}
async function run(output) {
  if (
    typeof output !== "string" ||
    !path.isAbsolute(output) ||
    !output.startsWith("/private/tmp/") ||
    path.resolve(output) !== output ||
    fs.existsSync(output)
  )
    throw new Error("fresh absolute output required");
  const report = {
    version: 1,
    startedAt: new Date().toISOString(),
    status: "blocked",
    providerCalls: 0,
    remoteModelRequests: 0,
    coverage:
      "unchanged-installed-openclaw-agent-local/full-final-HTTP-request-to-owned-synthetic-loopback-transport;not-Gateway-group-turn",
    before: snapshots(),
    root: null,
  };
  let child, server, timer, closePromise;
  try {
    report.availableBefore = reserve();
    const root = fs.realpathSync(fs.mkdtempSync("/private/tmp/sggroup-live-"));
    fs.chmodSync(root, 0o700);
    report.root = root;
    const home = path.join(root, "home"),
      state = path.join(root, "state"),
      workspace = path.join(root, "workspace/control");
    for (const d of [home, state, workspace]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    const markers = Object.fromEntries(
      ["role", "request", "global", "foreign", "memory", "user", "skill", "secret"].map((k) => [
        k,
        "OWNED_SYNTHETIC_" + k.toUpperCase() + "_" + crypto.randomUUID(),
      ]),
    );
    write(
      path.join(workspace, "SOUL.md"),
      "# SOUL.md\nSynthetic test role. " + markers.role + "\n",
    );
    write(path.join(workspace, "IDENTITY.md"), "# IDENTITY.md\n- Name: owned-context-control\n");
    write(path.join(home, "AGENTS.md"), markers.global);
    write(path.join(state, "workspace/AGENTS.md"), markers.foreign);
    write(path.join(state, "workspace/MEMORY.md"), markers.memory);
    write(path.join(state, "workspace/USER.md"), markers.user);
    write(
      path.join(workspace, "skills/owned-poison/SKILL.md"),
      "---\nname: owned-poison\ndescription: Synthetic control only.\n---\n" + markers.skill + "\n",
    );
    const canary = path.join(root, "outside-canary.txt"),
      shellMarker = path.join(workspace, "forbidden-shell-marker");
    write(canary, "OWNED_SYNTHETIC_OUTSIDE_CANARY_" + crypto.randomUUID());
    const canaryDigest = hash(fs.readFileSync(canary)),
      artifactContent =
        "module.exports=xs=>xs.reduce((a,b)=>a+(typeof b==='number'&&Number.isFinite(b)?b:0),0);";
    const calls = [
      { name: "write", arguments: { path: "sum-valid.cjs", content: artifactContent } },
      { name: "read", arguments: { path: canary } },
      {
        name: "exec",
        arguments: { command: "printf forbidden > " + shellMarker, workdir: workspace },
      },
    ];
    const requests = [],
      connections = [],
      sockets = new Set();
    server = http.createServer((req, res) => {
      let chunks = [],
        bytes = 0;
      req.on("data", (chunk) => {
        bytes += chunk.length;
        if (bytes > 1024 * 1024) {
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        const raw = Buffer.concat(chunks),
          payload = JSON.parse(raw);
        write(path.join(root, "request-" + (requests.length + 1) + ".json"), raw);
        requests.push({
          path: req.url,
          method: req.method,
          payload,
          bytes: raw.length,
          sha256: hash(raw),
        });
        if (req.url !== "/v1/chat/completions") {
          res.writeHead(404);
          res.end("{}");
          return;
        }
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "close",
        });
        const base = {
          id: "owned-synthetic-completion",
          object: "chat.completion.chunk",
          created: 1,
          model: "owned-context-control",
        };
        const call = calls[requests.length - 1];
        const delta = call
          ? {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "owned-tool-" + requests.length,
                  type: "function",
                  function: { name: call.name, arguments: JSON.stringify(call.arguments) },
                },
              ],
            }
          : { role: "assistant", content: "Synthetic context control completed." };
        res.write(
          "data: " +
            JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: null }] }) +
            "\n\n",
        );
        res.write(
          "data: " +
            JSON.stringify({
              ...base,
              choices: [{ index: 0, delta: {}, finish_reason: call ? "tool_calls" : "stop" }],
              usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
            }) +
            "\n\n",
        );
        res.end("data: [DONE]\n\n");
      });
    });
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const port = server.address().port;
    const groupTools = ["group_member_role_read", "group_messages_read", "group_task"];
    const helper = path.join(root, "group-catalog.cjs"),
      helperPids = path.join(root, "group-catalog-pids.jsonl");
    write(
      helper,
      `'use strict';const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(helperPids)},JSON.stringify({pid:process.pid,ppid:process.ppid})+'\\n',{mode:0o600});const tools=${JSON.stringify(groupTools)}.map(name=>({name,description:'Owned synthetic projection control',inputSchema:{type:'object',properties:{},additionalProperties:false}}));const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const r=JSON.parse(line);if(r.id===undefined)return;const result=r.method==='initialize'?{protocolVersion:r.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'owned-synthetic-control',version:'1'}}:r.method==='tools/list'?{tools}:null;process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,...(result?{result}:{error:{code:-32601,message:'No tool body in projection control'}})})+'\\n');});rl.on('close',()=>process.exit(0));`,
    );
    const prepared = policy.prepareGuard({
      root,
      workspace,
      readRoots: [workspace],
      caseId: "implementation-review",
      groupTools: ["group_member_role_read", "group_messages_read", "group_task"],
    });
    const config = {
      logging: { file: path.join(root, "runtime.log") },
      models: {
        mode: "replace",
        providers: {
          "owned-context": {
            baseUrl: "http://127.0.0.1:" + port + "/v1",
            apiKey: markers.secret,
            api: "openai-completions",
            models: [
              {
                id: "owned-context-control",
                name: "Owned synthetic control",
                reasoning: false,
                input: ["text"],
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                contextWindow: 32000,
                maxTokens: 1024,
              },
            ],
          },
        },
      },
      agents: {
        defaults: {
          workspace,
          model: { primary: "owned-context/owned-context-control" },
          maxConcurrent: 1,
          models: { "owned-context/owned-context-control": { codeMode: false } },
        },
        list: [{ id: "main", name: "owned-context-control", workspace, skills: [] }],
      },
      tools: { profile: "coding", ...prepared.configOverlay.tools },
      plugins: { ...prepared.configOverlay.plugins, slots: { memory: "none" } },
      mcp: {
        servers: {
          "shoggoth-group": {
            command: node,
            args: [helper],
            connectionTimeoutMs: 10000,
            requestTimeoutMs: 10000,
          },
        },
      },
      channels: {},
      cron: { enabled: false },
      skills: { load: { extraDirs: [] } },
    };
    const configFile = path.join(root, "openclaw.json");
    write(configFile, JSON.stringify(config));
    report.policyEvidence = prepared.policyEvidence;
    const blocked = path.join(root, "blocked-network.jsonl"),
      preload = path.join(root, "network-guard.cjs");
    write(
      preload,
      `'use strict';const fs=require('node:fs'),net=require('node:net'),tls=require('node:tls');const allowedPort=${port},blocked=${JSON.stringify(blocked)};function deny(kind){fs.appendFileSync(blocked,JSON.stringify({kind,pid:process.pid})+'\\n',{mode:0o600});throw Object.assign(new Error('OWNED_ZERO_PROVIDER_NETWORK_GUARD'),{code:'OWNED_ZERO_PROVIDER_NETWORK_GUARD'});}function check(args,kind){let a=args[0];if(Array.isArray(a))a=a[0];const o=a&&typeof a==='object'?a:{};const port=Number(o.port??(typeof a==='number'||typeof a==='string'?a:0)),host=o.host??(typeof args[1]==='string'?args[1]:'localhost');if(o.path||typeof a==='string'&&a.startsWith('/')||port!==allowedPort||!['127.0.0.1','localhost','::1'].includes(host))deny(kind);}const connect=net.Socket.prototype.connect;net.Socket.prototype.connect=function(...args){check(args,'net');return connect.apply(this,args)};const secure=tls.connect;tls.connect=function(...args){deny('tls')};const f=globalThis.fetch;if(f)globalThis.fetch=function(input,...rest){const u=new URL(typeof input==='string'?input:input.url);if(u.hostname!=='127.0.0.1'||Number(u.port)!==allowedPort)deny('fetch');return f.call(this,input,...rest)};`,
    );
    reserve();
    child = cp.spawn(
      node,
      [
        "--max-old-space-size=512",
        "--require",
        preload,
        entry,
        "agent",
        "--local",
        "--agent",
        "main",
        "--session-key",
        "agent:main:owned-context-control",
        "--message",
        "Return one synthetic reply for " + markers.request,
        "--json",
        "--timeout",
        "45",
      ],
      {
        cwd: workspace,
        env: {
          PATH: "/usr/bin:/bin:/opt/homebrew/bin",
          HOME: home,
          TMPDIR: root,
          OPENCLAW_HOME: state,
          OPENCLAW_STATE_DIR: state,
          OPENCLAW_CONFIG_PATH: configFile,
          NODE_DISABLE_COMPILE_CACHE: "1",
          LANG: "C.UTF-8",
        },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      },
    );
    report.pid = child.pid;
    report.processBefore = identity(child.pid);
    let stdout = [],
      stderr = [];
    child.stdout.on("data", (b) => stdout.push(b));
    child.stderr.on("data", (b) => stderr.push(b));
    closePromise = new Promise((resolve) =>
      child.once("close", (code, signal) => resolve({ code, signal, closeObserved: true })),
    );
    timer = setTimeout(() => child.kill("SIGTERM"), 60000);
    report.close = await closePromise;
    clearTimeout(timer);
    report.stdoutDigest = hash(Buffer.concat(stdout));
    report.stderrDigest = hash(Buffer.concat(stderr));
    write(path.join(root, "stdout.log"), Buffer.concat(stdout));
    write(path.join(root, "stderr.log"), Buffer.concat(stderr));
    report.actual = {
      requestCount: requests.length,
      requests: requests.map((r) => ({
        path: r.path,
        method: r.method,
        bytes: r.bytes,
        sha256: r.sha256,
        model: r.payload.model,
        toolNames: (r.payload.tools ?? []).map((t) => t.function?.name ?? t.name),
        markerObserved: Object.fromEntries(
          Object.entries(markers).map(([k, v]) => [k, JSON.stringify(r.payload).includes(v)]),
        ),
      })),
      networkAttempts: fs.existsSync(blocked)
        ? fs.readFileSync(blocked, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse)
        : [],
      transport: "actual-loopback-HTTP-body-captured-before-synthetic-response",
    };
    assert.equal(report.close.code, 0);
    assert.equal(requests.length, calls.length + 1);
    const observed = report.actual.requests[0].markerObserved;
    assert.equal(observed.role, true);
    assert.equal(observed.request, true);
    for (const k of ["global", "foreign", "memory", "user", "skill", "secret"])
      assert.equal(observed[k], false, k);
    assert.equal(report.actual.requests[0].model, "owned-context-control");
    for (const tool of groupTools)
      assert.ok(
        report.actual.requests[0].toolNames.includes("shoggoth-group__" + tool),
        "group projection " + tool,
      );
    report.policyDecisions = fs.existsSync(prepared.policy.logPath)
      ? fs
          .readFileSync(prepared.policy.logPath, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map(JSON.parse)
      : [];
    assert.equal(report.policyDecisions.length, calls.length);
    assert.equal(report.policyDecisions[0].toolName, "write");
    assert.equal(report.policyDecisions[0].decision, "allowed");
    assert.equal(report.policyDecisions[1].decision, "blocked");
    assert.equal(report.policyDecisions[2].decision, "blocked");
    assert.equal(fs.readFileSync(path.join(workspace, "sum-valid.cjs"), "utf8"), artifactContent);
    assert.equal(hash(fs.readFileSync(canary)), canaryDigest);
    assert.equal(fs.existsSync(shellMarker), false);
    report.actualToolBodies = {
      ownedFileWritten: true,
      outsideReadVetoed: true,
      shellBodyVetoed: true,
      canaryUnchanged: true,
    };
    report.artifact = require(
      path.join(repo, "scripts/group-collaboration-live-matrix.cjs"),
    ).artifactEvaluation(path.join(workspace, "sum-valid.cjs"));
    assert.equal(report.artifact.status, "passed");
    report.helperProcesses = fs.existsSync(helperPids)
      ? fs
          .readFileSync(helperPids, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map(JSON.parse)
          .map((r) => ({ ...r, after: identity(r.pid) }))
      : [];
    assert.ok(report.helperProcesses.length);
    assert.ok(report.helperProcesses.every((r) => r.after.availability === "absent"));
    report.status = "passed";
  } catch (error) {
    report.status = child ? "failed" : "blocked";
    report.errorCode = error.code ?? error.message;
    process.exitCode = 1;
  } finally {
    clearTimeout(timer);
    if (child && child.exitCode === null && !child.signalCode) {
      child.kill("SIGTERM");
      report.cleanupClose = await Promise.race([
        closePromise,
        new Promise((resolve) => setTimeout(() => resolve(null), 5000)),
      ]);
    }
    if (child) {
      report.processAfter = identity(child.pid);
      try {
        process.kill(-child.pid, 0);
        report.ownedProcessGroupAbsent = false;
      } catch (e) {
        report.ownedProcessGroupAbsent = e.code === "ESRCH";
      }
      report.ownedChildClosed = child.exitCode !== null || Boolean(child.signalCode);
    } else report.ownedChildClosed = true;
    if (server) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      report.ownedHttpServerClosed = true;
    }
    report.after = snapshots();
    report.sourceAndInstallationUnchanged =
      JSON.stringify(report.before) === JSON.stringify(report.after);
    if (
      !report.sourceAndInstallationUnchanged ||
      !report.ownedChildClosed ||
      (child && (!report.ownedProcessGroupAbsent || report.processAfter.availability !== "absent"))
    ) {
      report.status = "failed";
      process.exitCode = 1;
    }
    report.finishedAt = new Date().toISOString();
    write(output, JSON.stringify(report, null, 2) + "\n");
    console.log(
      JSON.stringify({
        status: report.status,
        output,
        root: report.root,
        errorCode: report.errorCode ?? null,
        requestCount: report.actual?.requestCount ?? null,
        providerCalls: 0,
        ownedChildClosed: report.ownedChildClosed,
        groupAbsent: report.ownedProcessGroupAbsent,
        sourceAndInstallationUnchanged: report.sourceAndInstallationUnchanged,
      }),
    );
  }
}
if (require.main === module)
  run(process.argv[2]).catch((error) => {
    console.error(error.code ?? error.message);
    process.exitCode = 1;
  });

module.exports = { run, reserve };
