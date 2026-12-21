"use strict";
// Trusted App composition only. Never adopts or signals an unowned Hermes process.
const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto"),
  net = require("node:net");
const { spawn, spawnSync, execFileSync } = require("node:child_process");
const { WebSocket } = require("ws");
const {
  createManagedHostRuntimeAuthority,
  hashFile,
  snapshotRuntimeTree,
} = require("./managed-plugin-host-runtime");
const pins = require("./managed-hermes-runtime-pins.json");
const HASH = /^[a-f0-9]{64}$/,
  OP = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/,
  ID = "shoggoth_shared_capabilities";
const FILES = ["__init__.py", "mcp-tools.json", "plugin.yaml", "transport.py"];
const fail = (code) => Object.assign(new Error(code), { code });
const demand = (v, c) => {
  if (!v) throw fail(c);
};
const plain = (v) =>
  v &&
  Object.getPrototypeOf(v) === Object.prototype &&
  Reflect.ownKeys(v).every(
    (k) =>
      typeof k === "string" &&
      !["__proto__", "constructor", "prototype"].includes(k) &&
      Object.getOwnPropertyDescriptor(v, k).enumerable &&
      Object.hasOwn(Object.getOwnPropertyDescriptor(v, k), "value"),
  );
const exact = (v, keys) =>
  plain(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const same = (a, b) => a && b && ["pid", "startIdentity", "nonce"].every((k) => a[k] === b[k]);
const inside = (r, p) => p === r || p.startsWith(r + path.sep);
function privateDir(dir) {
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  }
  const s = fs.lstatSync(dir);
  demand(
    s.isDirectory() &&
      !s.isSymbolicLink() &&
      !(s.mode & 0o077) &&
      (!process.getuid || s.uid === process.getuid()) &&
      fs.realpathSync(dir) === dir,
    "MANAGED_HERMES_PRIVATE_PATH_UNSAFE",
  );
}
function managedBundledPlugins(dataRoot, runtimeRoot, adapterRoot) {
  const source = path.join(runtimeRoot, "plugins");
  const parent = path.join(dataRoot, "managed-bundled-plugins");
  const st = fs.lstatSync(source);
  demand(
    st.isDirectory() &&
      !st.isSymbolicLink() &&
      fs.realpathSync(source) === source &&
      !(st.mode & 0o277) &&
      (!process.getuid || st.uid === process.getuid()),
    "MANAGED_HERMES_BUNDLED_SOURCE_UNSAFE",
  );
  const expected = new Map();
  for (const name of fs.readdirSync(source).sort()) {
    demand(name !== ID, "MANAGED_HERMES_BUNDLED_SOURCE_COLLISION");
    const target = path.join(source, name);
    const s = fs.lstatSync(target);
    demand(
      (s.isDirectory() || s.isFile()) &&
        !s.isSymbolicLink() &&
        fs.realpathSync(target) === target &&
        !(s.mode & 0o277) &&
        (!process.getuid || s.uid === process.getuid()),
      "MANAGED_HERMES_BUNDLED_SOURCE_UNSAFE",
    );
    expected.set(name, target);
  }
  demand(adapterRoot === path.join(dataRoot, "plugins", ID), "MANAGED_HERMES_ADAPTER_CHANGED");
  privateDir(adapterRoot);
  demand(
    JSON.stringify(fs.readdirSync(adapterRoot).sort()) === JSON.stringify(FILES),
    "MANAGED_HERMES_ADAPTER_CHANGED",
  );
  for (const name of FILES) {
    const s = fs.lstatSync(path.join(adapterRoot, name));
    demand(s.isFile() && !s.isSymbolicLink(), "MANAGED_HERMES_ADAPTER_CHANGED");
  }
  expected.set(ID, adapterRoot);
  // A new candidate gets a new immutable overlay; the prior generation remains
  // intact for exact restart/compensation. This runs only under startPaused's
  // owned data fence with no live writer, never from renderer command input.
  const adapterHash = snapshotRuntimeTree(adapterRoot, { immutable: true }).sha256;
  const generation = crypto
    .createHash("sha256")
    .update(JSON.stringify([Array.from(expected), adapterHash]))
    .digest("hex");
  privateDir(parent);
  const root = path.join(parent, generation);
  privateDir(root);
  for (const name of fs.readdirSync(root))
    demand(expected.has(name), "MANAGED_HERMES_BUNDLED_CHANGED");
  for (const [name, target] of expected) {
    const link = path.join(root, name);
    try {
      fs.lstatSync(link);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
      fs.symlinkSync(target, link);
    }
    const s = fs.lstatSync(link);
    demand(
      s.isSymbolicLink() &&
        (!process.getuid || s.uid === process.getuid()) &&
        fs.readlinkSync(link) === target &&
        fs.realpathSync(link) === target,
      "MANAGED_HERMES_BUNDLED_CHANGED",
    );
  }
  fs.chmodSync(root, 0o500);
  return root;
}
function readPrivate(file) {
  const before = fs.lstatSync(file);
  demand(
    before.isFile() &&
      !before.isSymbolicLink() &&
      before.nlink === 1 &&
      before.size <= 1024 * 1024 &&
      !(before.mode & 0o077) &&
      (!process.getuid || before.uid === process.getuid()),
    "MANAGED_HERMES_PRIVATE_FILE_UNSAFE",
  );
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const a = fs.fstatSync(fd);
    demand(a.dev === before.dev && a.ino === before.ino, "MANAGED_HERMES_FILE_CHANGED");
    const b = fs.readFileSync(fd);
    const z = fs.fstatSync(fd);
    demand(
      z.size === a.size && z.mtimeMs === a.mtimeMs && z.ctimeMs === a.ctimeMs,
      "MANAGED_HERMES_FILE_CHANGED",
    );
    return b;
  } finally {
    fs.closeSync(fd);
  }
}
function writePrivate(file, value) {
  if (fs.existsSync(file)) readPrivate(file);
  const temp = path.join(path.dirname(file), "." + path.basename(file) + "-" + crypto.randomUUID());
  const fd = fs.openSync(
    temp,
    fs.constants.O_WRONLY |
      fs.constants.O_CREAT |
      fs.constants.O_EXCL |
      (fs.constants.O_NOFOLLOW || 0),
    0o600,
  );
  try {
    fs.writeFileSync(fd, JSON.stringify(value) + "\n");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temp, file);
  const d = fs.openSync(path.dirname(file), fs.constants.O_RDONLY);
  try {
    fs.fsyncSync(d);
  } finally {
    fs.closeSync(d);
  }
}
function configurationData(value, depth = 0) {
  demand(depth <= 24, "MANAGED_HERMES_CONFIGURATION_INVALID");
  if (
    value === null ||
    typeof value === "boolean" ||
    (typeof value === "string" && Buffer.byteLength(value) <= 1024 * 1024) ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return;
  if (Array.isArray(value)) {
    demand(value.length <= 10000, "MANAGED_HERMES_CONFIGURATION_INVALID");
    for (const item of value) configurationData(item, depth + 1);
    return;
  }
  demand(
    plain(value) && Object.keys(value).length <= 10000,
    "MANAGED_HERMES_CONFIGURATION_INVALID",
  );
  for (const item of Object.values(value)) configurationData(item, depth + 1);
}
function managedConfiguration(supplied, current = null) {
  demand(
    plain(supplied) && Object.keys(supplied).every((k) => ["model", "auxiliary"].includes(k)),
    "MANAGED_HERMES_CONFIGURATION_INVALID",
  );
  configurationData(supplied);
  if (current !== null) {
    demand(plain(current), "MANAGED_HERMES_CONFIGURATION_INVALID");
    configurationData(current);
  }
  const config = JSON.parse(JSON.stringify(current === null ? supplied : current));
  for (const key of [
    "plugins",
    "dashboard",
    "auxiliary",
    "agent",
    "timeouts",
    "approvals",
    "compression",
  ])
    demand(config[key] === undefined || plain(config[key]), "MANAGED_HERMES_CONFIGURATION_INVALID");
  config.plugins = { enabled: [ID], entries: { [ID]: { allow_selection_dispatch_gate: true } } };
  config.dashboard = {
    ...config.dashboard,
    input_mode: "queue",
    process_isolation: { enabled: false },
  };
  config.auxiliary = {
    ...config.auxiliary,
    title_generation: { enabled: false, model_upgrade_enabled: false },
  };
  // Shoggoth owns these managed-runtime limits; preserve all unrelated user settings.
  demand(
    config.timeouts?.tools === undefined || plain(config.timeouts.tools),
    "MANAGED_HERMES_CONFIGURATION_INVALID",
  );
  config.agent = { ...config.agent, clarify_timeout: 0 };
  config.timeouts = {
    ...config.timeouts,
    tools: { ...config.timeouts?.tools, sequential_call: 0, concurrent_batch: 0 },
  };
  // Hermes native approvals/serialization require positive finite seconds.
  config.approvals = { ...config.approvals, timeout: 2147000 };
  config.compression = { ...config.compression, context_total_ceiling_seconds: 2400 };
  return config;
}
function startIdentity(pid) {
  const r = spawnSync("/bin/ps", ["-p", String(pid), "-o", "lstart="], {
    encoding: "utf8",
    timeout: 2000,
    maxBuffer: 4096,
  });
  demand(
    !r.error && r.status === 0 && r.stdout.trim(),
    "MANAGED_HERMES_PROCESS_IDENTITY_UNAVAILABLE",
  );
  return r.stdout.trim();
}
function guard(c, cleanup = false) {
  demand(
    c && OP.test(c.operationId) && Number.isSafeInteger(c.deadlineAt) && c.deadlineAt > Date.now(),
    "MANAGED_HERMES_DEADLINE_EXPIRED",
  );
  if (!cleanup) {
    c.signal?.throwIfAborted();
    c.assertCurrent?.();
  }
}
const wait = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason || fail("MANAGED_HERMES_ABORTED"));
    const cancel = () => {
      clearTimeout(timer);
      reject(signal.reason || fail("MANAGED_HERMES_ABORTED"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    signal?.addEventListener("abort", cancel, { once: true });
  });
const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close((e) => (e ? reject(e) : resolve(p)));
    });
  });
async function connect(baseUrl, token, context) {
  guard(context);
  const ws = new WebSocket(
    baseUrl.replace(/^http/, "ws") + "/api/ws?token=" + encodeURIComponent(token),
  );
  const pending = new Map();
  let seq = 0;
  let readyResolve, readyReject;
  const ready = new Promise((r, j) => {
    readyResolve = r;
    readyReject = j;
  });
  const rejectAll = (e) => {
    readyReject(e);
    for (const x of [...pending.values()]) x.reject(e);
  };
  ws.on("error", () => rejectAll(fail("MANAGED_HERMES_SOCKET_FAILED")));
  ws.on("close", () => rejectAll(fail("MANAGED_HERMES_SOCKET_CLOSED")));
  ws.on("open", readyResolve);
  ws.on("message", (bytes) => {
    let f;
    try {
      f = JSON.parse(bytes.toString());
    } catch {
      return rejectAll(fail("MANAGED_HERMES_FRAME_INVALID"));
    }
    const x = pending.get(f.id);
    if (!x) return;
    if (f.error) {
      const code = f.error?.data?.code || f.error?.message;
      x.reject(
        fail(
          typeof code === "string" && /^[A-Z][A-Z0-9_]{0,127}$/.test(code)
            ? code
            : "MANAGED_HERMES_RPC_REJECTED",
        ),
      );
    } else x.resolve(f.result);
  });
  const cancel = () => {
    ws.terminate();
    rejectAll(context.signal?.reason || fail("MANAGED_HERMES_ABORTED"));
  };
  context.signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, Math.max(1, Math.min(1500, context.deadlineAt - Date.now())));
  try {
    await ready;
    guard(context);
  } catch (e) {
    ws.terminate();
    throw e;
  } finally {
    clearTimeout(timer);
    context.signal?.removeEventListener("abort", cancel);
  }
  return {
    isOpen: () => ws.readyState === WebSocket.OPEN,
    close: () => ws.terminate(),
    request: (method, params, opts = {}) =>
      new Promise((resolve, reject) => {
        if (opts.signal?.aborted)
          return reject(opts.signal.reason || fail("MANAGED_HERMES_ABORTED"));
        if (ws.readyState !== WebSocket.OPEN) return reject(fail("MANAGED_HERMES_SOCKET_CLOSED"));
        const id = "hermes-owned-" + ++seq;
        const cleanup = () => {
          clearTimeout(t);
          pending.delete(id);
          opts.signal?.removeEventListener("abort", abort);
        };
        const abort = () => {
          cleanup();
          reject(opts.signal.reason || fail("MANAGED_HERMES_ABORTED"));
        };
        const t = setTimeout(() => {
          cleanup();
          reject(fail("MANAGED_HERMES_RPC_TIMEOUT"));
        }, opts.timeoutMs || 10000);
        pending.set(id, {
          resolve: (v) => {
            cleanup();
            resolve(v);
          },
          reject: (e) => {
            cleanup();
            reject(e);
          },
        });
        opts.signal?.addEventListener("abort", abort, { once: true });
        ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }), (e) => {
          if (e) {
            cleanup();
            reject(fail("MANAGED_HERMES_SOCKET_FAILED"));
          }
        });
      }),
  };
}
// Rotation happens under the real Python lifetime flock, never from a stale JSON
// record alone. An unknown lock holder prevents any write and any Host spawn.
function rotatePythonFence(executable, file, previous, row, deadlineAt) {
  const code = String.raw`import fcntl,json,os,stat,sys
try:
 p=sys.argv[1]; body=json.load(sys.stdin); old=body["previous"]; new=body["row"]
 flags=os.O_RDWR|os.O_NOFOLLOW|(os.O_CREAT|os.O_EXCL if old is None else 0)
 fd=os.open(p,flags,0o600)
 try:
  a=os.fstat(fd); b=os.lstat(p)
  if not stat.S_ISREG(a.st_mode) or a.st_nlink!=1 or a.st_uid!=os.getuid() or a.st_mode&0o077 or (a.st_dev,a.st_ino)!=(b.st_dev,b.st_ino): raise RuntimeError("MANAGED_HERMES_PYTHON_FENCE_CHANGED")
  try: fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
  except BlockingIOError: raise RuntimeError("MANAGED_HERMES_PYTHON_FENCE_BUSY")
  raw=os.read(fd,65537)
  if (old is None and raw) or (old is not None and json.loads(raw)!=old): raise RuntimeError("MANAGED_HERMES_PYTHON_FENCE_CHANGED")
  z=os.lstat(p)
  if (a.st_dev,a.st_ino)!=(z.st_dev,z.st_ino): raise RuntimeError("MANAGED_HERMES_PYTHON_FENCE_CHANGED")
  os.lseek(fd,0,os.SEEK_SET);os.ftruncate(fd,0);os.write(fd,json.dumps(new,separators=(",",":")).encode());os.fsync(fd)
 finally: os.close(fd)
except Exception as e:
 c=str(e);sys.stderr.write(c if c.startswith("MANAGED_HERMES_") else "MANAGED_HERMES_PYTHON_FENCE_INDETERMINATE");sys.exit(1)
`;
  try {
    execFileSync(executable, ["-I", "-B", "-c", code, file], {
      input: JSON.stringify({ previous, row }),
      env: { PATH: "/usr/bin:/bin", PYTHONHOME: "", PYTHONPATH: "", PYTHONDONTWRITEBYTECODE: "1" },
      timeout: Math.max(1, Math.min(10000, deadlineAt - Date.now())),
      maxBuffer: 4096,
      stdio: ["pipe", "ignore", "pipe"],
    });
  } catch (e) {
    const c = e.stderr?.toString().match(/MANAGED_HERMES_[A-Z_]+/)?.[0];
    throw fail(c || "MANAGED_HERMES_PYTHON_FENCE_INDETERMINATE");
  }
}
function validProof(v, c, w, dataRoot, adapterHash) {
  const fields = [
    "version",
    "protocol",
    "backend_id",
    "pid",
    "start_identity",
    "nonce",
    "generation",
    "runtime_root",
    "runtime_tree_sha256",
    "data_root",
    "adapter_tree_sha256",
    "selection_supported",
    "adapter_generation",
    "paused",
    "snapshot",
    "operation_id",
  ];
  if (
    !exact(v, fields) ||
    v.version !== 1 ||
    v.protocol !== "hermes-managed-v1" ||
    v.backend_id !== "hermes" ||
    v.operation_id !== c.operationId ||
    v.pid !== w.identity.pid ||
    v.start_identity !== w.identity.startIdentity ||
    v.nonce !== w.identity.nonce ||
    v.runtime_root !== w.runtimeRoot ||
    v.runtime_tree_sha256 !== w.runtimeTreeSha256 ||
    v.data_root !== dataRoot ||
    v.adapter_tree_sha256 !== adapterHash ||
    !HASH.test(v.generation) ||
    typeof v.paused !== "boolean" ||
    typeof v.selection_supported !== "boolean" ||
    (v.selection_supported && !OP.test(v.adapter_generation)) ||
    (w.proof && w.proof.generation !== v.generation)
  )
    return false;
  const s = v.snapshot;
  if (
    !exact(s, [
      "complete",
      "idle",
      "running",
      "queued",
      "building",
      "active_work",
      "active_model_turns",
      "active_model_identities",
      "unknown_queued",
      "reason",
    ]) ||
    typeof s.complete !== "boolean" ||
    typeof s.idle !== "boolean" ||
    !["running", "queued", "building", "active_work", "active_model_turns", "unknown_queued"].every(
      (k) => Number.isSafeInteger(s[k]) && s[k] >= 0,
    ) ||
    !Array.isArray(s.active_model_identities) ||
    s.active_model_identities.length !== s.active_model_turns ||
    s.active_model_identities.length > 10000 ||
    (s.idle &&
      (!s.complete ||
        [
          "running",
          "queued",
          "building",
          "active_work",
          "active_model_turns",
          "unknown_queued",
        ].some((k) => s[k] !== 0)))
  )
    return false;
  return s.active_model_identities.every(
    (r) =>
      exact(r, ["runtime_session_id", "ui_session_id", "task_id", "turn_id"]) &&
      typeof r.runtime_session_id === "string" &&
      r.runtime_session_id.length <= 256 &&
      typeof r.ui_session_id === "string" &&
      r.ui_session_id.length <= 256 &&
      ["task_id", "turn_id"].every(
        (k) => r[k] === null || (typeof r[k] === "string" && r[k].length <= 256),
      ),
  );
}
function createManagedHermesHostSupervisor(options = {}) {
  demand(
    plain(options) &&
      Object.keys(options).every((k) =>
        [
          "stateDir",
          "adapterResourcesRoot",
          "getHermesConfiguration",
          "serviceUserDataRoot",
        ].includes(k),
      ) &&
      typeof options.stateDir === "string" &&
      path.isAbsolute(options.stateDir) &&
      typeof options.adapterResourcesRoot === "string" &&
      path.isAbsolute(options.adapterResourcesRoot) &&
      (!options.getHermesConfiguration || typeof options.getHermesConfiguration === "function"),
    "MANAGED_HERMES_OPTIONS_INVALID",
  );
  const serviceRoot = require("./managed-hermes-host-client")._protocol.serviceRootFor(
    options.serviceUserDataRoot,
  );
  const serviceAnchor = fs.lstatSync(serviceRoot);
  function assertServiceRoot() {
    const current = fs.lstatSync(
      require("./managed-hermes-host-client")._protocol.serviceRootFor(serviceRoot),
    );
    demand(
      current.dev === serviceAnchor.dev && current.ino === serviceAnchor.ino,
      "MANAGED_HERMES_SERVICE_ROOT_CHANGED",
    );
    return serviceRoot;
  }
  const stateDir = path.resolve(options.stateDir);
  privateDir(stateDir);
  const parent = path.join(stateDir, "external-plugin-host-data");
  privateDir(parent);
  const backendRoot = path.join(parent, "hermes");
  privateDir(backendRoot);
  const dataRoot = path.join(backendRoot, "v1");
  privateDir(dataRoot);
  const marker = path.join(dataRoot, "owner-root.json");
  if (!fs.existsSync(marker)) {
    demand(fs.readdirSync(dataRoot).length === 0, "MANAGED_HERMES_UNKNOWN_DATA_OWNER");
    writePrivate(marker, { version: 1, backendId: "hermes", rootId: crypto.randomUUID() });
  }
  const mark = JSON.parse(readPrivate(marker));
  demand(
    exact(mark, ["version", "backendId", "rootId"]) &&
      mark.version === 1 &&
      mark.backendId === "hermes" &&
      OP.test(mark.rootId),
    "MANAGED_HERMES_UNKNOWN_DATA_OWNER",
  );
  const profileRoot = path.join(dataRoot, "profiles");
  privateDir(profileRoot);
  const adapterSource = fs.realpathSync(path.join(options.adapterResourcesRoot, "hermes"));
  demand(
    JSON.stringify(fs.readdirSync(adapterSource).sort()) === JSON.stringify(FILES),
    "MANAGED_HERMES_ADAPTER_INVALID",
  );
  const adapterBytes = new Map(
    FILES.map((n) => {
      const f = path.join(adapterSource, n),
        s = fs.lstatSync(f);
      demand(s.isFile() && !s.isSymbolicLink() && !(s.mode & 2), "MANAGED_HERMES_ADAPTER_INVALID");
      return [n, fs.readFileSync(f)];
    }),
  );
  const pin = pins.hosts.hermes,
    ledger = path.join(dataRoot, "parent-writer.json"),
    fence = path.join(dataRoot, "parent-writer.fence"),
    pythonFence = path.join(dataRoot, "shoggoth-managed-writer.fence"),
    descriptor = path.join(dataRoot, "managed-control.json");
  let writer = null,
    fd = null,
    fdStat = null,
    fenceNonce = null,
    drain = null,
    state = "absent",
    verified = false,
    known = null;
  const tasks = new Set();
  if (fs.existsSync(ledger)) {
    known = JSON.parse(readPrivate(ledger));
    demand(
      exact(known, [
        "version",
        "rootId",
        "phase",
        "identity",
        "runtimeRoot",
        "runtimeTreeSha256",
        "pythonFence",
      ]) &&
        known.version === 1 &&
        known.rootId === mark.rootId,
      "MANAGED_HERMES_WRITER_RECORD_INVALID",
    );
  }
  const tracking = async (p) => {
    tasks.add(p);
    try {
      return await p;
    } finally {
      tasks.delete(p);
    }
  };
  const live = () =>
    writer && !writer.exited && writer.child.exitCode === null && writer.child.signalCode === null;
  const assertWriter = (expected) => {
    demand(
      live() &&
        same(expected, writer.identity) &&
        startIdentity(writer.child.pid) === writer.identity.startIdentity,
      "MANAGED_HERMES_WRITER_CHANGED",
    );
  };
  function assertFence(c, cleanup = false) {
    guard(c, cleanup);
    demand(fd !== null && fenceNonce === c.nonce, "MANAGED_HERMES_FENCE_UNAVAILABLE");
    const a = fs.lstatSync(fence),
      b = fs.fstatSync(fd);
    demand(
      a.isFile() &&
        !a.isSymbolicLink() &&
        a.nlink === 1 &&
        a.dev === fdStat.dev &&
        a.ino === fdStat.ino &&
        b.ino === a.ino,
      "MANAGED_HERMES_FENCE_CHANGED",
    );
    const row = JSON.parse(readPrivate(fence));
    demand(row.nonce === c.nonce && row.rootId === mark.rootId, "MANAGED_HERMES_FENCE_CHANGED");
    return {
      backendId: "hermes",
      operationId: c.operationId,
      dataRoot,
      exclusive: true,
      fenceNonce: c.nonce,
    };
  }
  function releaseFence() {
    if (fd === null) return;
    const s = fs.lstatSync(fence);
    demand(s.dev === fdStat.dev && s.ino === fdStat.ino, "MANAGED_HERMES_FENCE_CHANGED");
    fs.closeSync(fd);
    fd = null;
    fs.unlinkSync(fence);
    fdStat = null;
    fenceNonce = null;
  }
  function knownExit(captured) {
    captured.exited = true;
    verified = false;
    captured.connection?.close();
    try {
      const row = JSON.parse(readPrivate(pythonFence));
      demand(
        exact(row, ["version", "data_root", "runtime_root", "nonce"]) &&
          row.version === 1 &&
          row.data_root === dataRoot &&
          row.runtime_root === captured.runtimeRoot &&
          row.nonce === captured.identity.nonce,
        "MANAGED_HERMES_PYTHON_FENCE_CHANGED",
      );
      known = {
        version: 1,
        rootId: mark.rootId,
        phase: "known_exited",
        identity: { ...captured.identity },
        runtimeRoot: captured.runtimeRoot,
        runtimeTreeSha256: captured.runtimeTreeSha256,
        pythonFence: row,
      };
      writePrivate(ledger, known);
    } catch {
      state = "needs_verification";
      captured.exitUnverified = true;
    }
  }
  function ownership() {
    if (live()) return "managed";
    if (
      (fs.existsSync(fence) && fd === null) ||
      (known && known.phase !== "known_exited") ||
      writer?.exitUnverified
    )
      return "unknown";
    if (!known && fs.existsSync(pythonFence)) return "unknown";
    if (known?.phase === "known_exited") {
      try {
        const r = JSON.parse(readPrivate(pythonFence));
        if (JSON.stringify(r) !== JSON.stringify(known.pythonFence)) return "unknown";
      } catch {
        return "unknown";
      }
    }
    return "absent";
  }
  async function connection(c, cleanup = false) {
    guard(c, cleanup);
    assertWriter(writer.identity);
    if (writer.connection?.isOpen()) return writer.connection;
    const captured = writer;
    const socket = await tracking(
      connect(
        captured.baseUrl,
        captured.token,
        cleanup ? { ...c, signal: undefined, assertCurrent: undefined } : c,
      ),
    );
    try {
      guard(c, cleanup);
      assertWriter(captured.identity);
      captured.connection = socket;
      return socket;
    } catch (e) {
      socket.close();
      throw e;
    }
  }
  async function control(kind, c, cleanup = false) {
    const captured = writer;
    demand(captured, "MANAGED_HERMES_WRITER_ABSENT");
    const socket = await connection(c, cleanup);
    guard(c, cleanup);
    const proof = await tracking(
      socket.request(
        "runtime.managed." + kind,
        {
          version: 1,
          control_token: captured.controlToken,
          nonce: captured.identity.nonce,
          operation_id: c.operationId,
          deadline_at: c.deadlineAt,
          generation: captured.proof?.generation ?? null,
        },
        {
          timeoutMs: Math.max(1, c.deadlineAt - Date.now()),
          signal: cleanup ? undefined : c.signal,
        },
      ),
    );
    guard(c, cleanup);
    assertWriter(captured.identity);
    demand(
      validProof(proof, c, captured, dataRoot, captured.adapterHash),
      "MANAGED_HERMES_HEALTH_BINDING_INVALID",
    );
    captured.proof = proof;
    return proof;
  }
  const health = (c, p) => ({
    backendId: "hermes",
    operationId: c.operationId,
    dataRoot,
    identity: { ...writer.identity },
    runtimeTreeSha256: writer.runtimeTreeSha256,
    selectionSupported: p.selection_supported,
    adapterGeneration: p.adapter_generation,
    paused: p.paused,
  });
  async function idle(c) {
    while (true) {
      guard(c);
      if (!live()) {
        demand(ownership() === "absent", "MANAGED_HERMES_WRITER_OWNER_UNKNOWN");
        return {
          backendId: "hermes",
          operationId: c.operationId,
          dataRoot,
          complete: true,
          running: 0,
          queued: 0,
        };
      }
      const proof = await control("status", c);
      demand(proof.paused, "MANAGED_HERMES_NOT_PAUSED");
      if (proof.snapshot.complete && proof.snapshot.idle)
        return {
          backendId: "hermes",
          operationId: c.operationId,
          dataRoot,
          complete: true,
          running: 0,
          queued: 0,
        };
      await wait(100, c.signal);
    }
  }
  async function terminate(c, expected, cleanup = false) {
    guard(c, cleanup);
    assertWriter(expected);
    const captured = writer;
    verified = false;
    state = "stopping";
    captured.connection?.close();
    captured.connection = null;
    captured.child.kill("SIGTERM");
    while (!captured.exited) {
      guard(c, cleanup);
      await wait(40, cleanup ? undefined : c.signal);
    }
    demand(writer === captured && !captured.exitUnverified, "MANAGED_HERMES_EXIT_UNVERIFIED");
    writer = null;
    releaseFence();
    state = "absent";
  }
  const controller = {
    async inspectWriter(c) {
      guard(c);
      if (live()) {
        assertWriter(writer.identity);
        return {
          backendId: "hermes",
          dataRoot,
          ownership: "managed",
          identity: { ...writer.identity },
        };
      }
      if (writer?.exited && !writer.exitUnverified) {
        writer = null;
        releaseFence();
        state = "absent";
      }
      return { backendId: "hermes", dataRoot, ownership: ownership(), identity: null };
    },
    async acquireDrain(c) {
      guard(c);
      demand(!drain, "MANAGED_HERMES_DRAIN_HELD");
      if (live()) {
        verified = false;
        state = "needs_verification";
        const p = await control("pause", c);
        demand(p.paused, "MANAGED_HERMES_NOT_PAUSED");
        state = "paused";
        verified = false;
      }
      demand(ownership() !== "unknown", "MANAGED_HERMES_WRITER_OWNER_UNKNOWN");
      const leaseNonce = crypto.randomBytes(32).toString("hex");
      drain = { operationId: c.operationId, leaseNonce, expiresAt: c.deadlineAt + 60000 };
      return {
        assertValid: async (x) => {
          guard(x);
          demand(
            drain &&
              drain.operationId === c.operationId &&
              drain.leaseNonce === leaseNonce &&
              drain.expiresAt > Date.now(),
            "MANAGED_HERMES_DRAIN_INVALID",
          );
          return {
            backendId: "hermes",
            operationId: c.operationId,
            dataRoot,
            leaseNonce,
            expiresAt: drain.expiresAt,
          };
        },
        release: async () => {
          if (drain?.leaseNonce === leaseNonce) drain = null;
        },
      };
    },
    assertIdle: idle,
    async stopWriter(c) {
      guard(c);
      demand(c.previousWriter, "MANAGED_HERMES_PREVIOUS_WRITER_REQUIRED");
      await idle(c);
      await terminate(c, c.previousWriter);
    },
    async claimExclusiveDataFence(c) {
      guard(c);
      demand(
        !live() && fd === null && ownership() === "absent",
        "MANAGED_HERMES_FENCE_UNAVAILABLE",
      );
      fd = fs.openSync(
        fence,
        fs.constants.O_WRONLY |
          fs.constants.O_CREAT |
          fs.constants.O_EXCL |
          (fs.constants.O_NOFOLLOW || 0),
        0o600,
      );
      fdStat = fs.fstatSync(fd);
      fenceNonce = c.nonce;
      fs.writeFileSync(
        fd,
        JSON.stringify({
          version: 1,
          rootId: mark.rootId,
          nonce: c.nonce,
          operationId: c.operationId,
        }) + "\n",
      );
      fs.fsyncSync(fd);
      return {
        assertValid: async (x) => assertFence(x),
        release: async () => {
          if (!live()) releaseFence();
        },
      };
    },
    async startPaused(c) {
      guard(c);
      assertFence(c);
      demand(
        !live() &&
          c.candidate.backendId === "hermes" &&
          c.candidate.dependencyMode === "candidate-owned" &&
          c.candidate.runtimeTreeSha256 === pin.outputTreeSha256 &&
          hashFile(fs.realpathSync(c.candidate.launch.executable)) === pin.interpreter.sha256,
        "MANAGED_HERMES_CANDIDATE_UNSUPPORTED",
      );
      demand(
        snapshotRuntimeTree(c.candidate.runtimeRoot, { immutable: true }).sha256 ===
          pin.outputTreeSha256,
        "MANAGED_HERMES_CANDIDATE_CHANGED",
      );
      guard(c);
      assertFence(c);
      if (fs.existsSync(pythonFence)) {
        demand(known?.phase === "known_exited", "MANAGED_HERMES_WRITER_OWNER_UNKNOWN");
        const previous = JSON.parse(readPrivate(pythonFence));
        demand(
          JSON.stringify(previous) === JSON.stringify(known.pythonFence),
          "MANAGED_HERMES_PYTHON_FENCE_CHANGED",
        );
      }
      const row = {
        version: 1,
        data_root: dataRoot,
        runtime_root: c.candidate.runtimeRoot,
        nonce: c.nonce,
      };
      rotatePythonFence(
        c.candidate.launch.executable,
        pythonFence,
        known?.pythonFence || null,
        row,
        c.deadlineAt,
      );
      guard(c);
      assertFence(c);
      privateDir(profileRoot);
      const home = path.join(dataRoot, "home");
      privateDir(home);
      const workspace = path.join(dataRoot, "workspace");
      privateDir(workspace);
      const plugins = path.join(dataRoot, "plugins");
      privateDir(plugins);
      const adapter = path.join(plugins, ID);
      if (!fs.existsSync(adapter)) {
        privateDir(adapter);
        for (const [n, b] of adapterBytes) {
          const f = path.join(adapter, n);
          fs.writeFileSync(f, b, { mode: 0o400, flag: "wx" });
        }
        fs.chmodSync(adapter, 0o500);
      } else {
        const s = fs.lstatSync(adapter);
        demand(
          s.isDirectory() && !s.isSymbolicLink() && !(s.mode & 0o277),
          "MANAGED_HERMES_ADAPTER_CHANGED",
        );
        for (const [n, b] of adapterBytes)
          demand(
            hashFile(path.join(adapter, n)) === crypto.createHash("sha256").update(b).digest("hex"),
            "MANAGED_HERMES_ADAPTER_CHANGED",
          );
      }
      const bundledPlugins = managedBundledPlugins(dataRoot, c.candidate.runtimeRoot, adapter);
      const adapterHash = snapshotRuntimeTree(adapter, { immutable: true }).sha256;
      const configPath = path.join(dataRoot, "config.yaml");
      const previousConfig = fs.existsSync(configPath) ? readPrivate(configPath) : null;
      const currentConfig =
        previousConfig === null ? null : require("js-yaml").load(previousConfig.toString("utf8"));
      const config = managedConfiguration(options.getHermesConfiguration?.() || {}, currentConfig);
      guard(c);
      assertFence(c);
      if (previousConfig !== null)
        demand(
          readPrivate(configPath).equals(previousConfig),
          "MANAGED_HERMES_CONFIGURATION_CHANGED",
        );
      writePrivate(configPath, config);
      const port = await freePort();
      guard(c);
      assertFence(c);
      const token = crypto.randomBytes(32).toString("hex"),
        controlToken = crypto.randomBytes(32).toString("hex");
      writePrivate(descriptor, {
        version: 1,
        backend_id: "hermes",
        runtime_root: c.candidate.runtimeRoot,
        runtime_tree_sha256: c.candidate.runtimeTreeSha256,
        data_root: dataRoot,
        nonce: c.nonce,
        control_token: controlToken,
        required_adapter_id: ID,
        adapter_tree_sha256: adapterHash,
      });
      const env = {
        HOME: home,
        HERMES_HOME: dataRoot,
        HERMES_BUNDLED_PLUGINS: bundledPlugins,
        PATH: "/usr/bin:/bin",
        PYTHONPATH: c.candidate.runtimeRoot,
        PYTHONHOME: "",
        PYTHONDONTWRITEBYTECODE: "1",
        LANG: "en_US.UTF-8",
        HERMES_DASHBOARD_SESSION_TOKEN: token,
        HERMES_CODEX_HARD_TIMEOUT_SECONDS: "0",
        HERMES_TUI_SLASH_TIMEOUT_S: "180",
        SHOGGOTH_HERMES_MANAGED_CONTROL_FILE: descriptor,
        SHOGGOTH_SERVICE_USER_DATA_ROOT: assertServiceRoot(),
      };
      const child = spawn(
        c.candidate.launch.executable,
        ["-B", "-m", "hermes_cli.main", "serve", "--isolated", "--port", String(port), "--no-open"],
        { cwd: c.candidate.runtimeRoot, env, stdio: ["ignore", "pipe", "pipe"] },
      );
      child.stdout.resume();
      child.stderr.resume();
      state = "starting_paused";
      verified = false;
      const captured = {
        child,
        identity: null,
        exited: false,
        baseUrl: "http://127.0.0.1:" + port,
        token,
        controlToken,
        runtimeRoot: c.candidate.runtimeRoot,
        runtimeTreeSha256: c.candidate.runtimeTreeSha256,
        candidateId: c.candidate.candidateId,
        adapterHash,
        connection: null,
        proof: null,
      };
      writer = captured;
      child.once("exit", () => {
        if (captured.identity) knownExit(captured);
        else {
          captured.exited = true;
          captured.exitUnverified = true;
          state = "needs_verification";
        }
      });
      child.once("error", () => {
        captured.exited = true;
        captured.exitUnverified = true;
        state = "needs_verification";
        verified = false;
      });
      demand(child.pid > 1, "MANAGED_HERMES_SPAWN_FAILED");
      captured.identity = {
        pid: child.pid,
        startIdentity: startIdentity(child.pid),
        nonce: c.nonce,
      };
      known = {
        version: 1,
        rootId: mark.rootId,
        phase: "running",
        identity: { ...captured.identity },
        runtimeRoot: captured.runtimeRoot,
        runtimeTreeSha256: captured.runtimeTreeSha256,
        pythonFence: row,
      };
      writePrivate(ledger, known);
      captured.execution = Object.freeze({
        runtimeRoot: captured.runtimeRoot,
        interpreterPath: c.candidate.launch.executable,
        entryPath: path.join(captured.runtimeRoot, "hermes_cli/main.py"),
        home,
        stateDir: dataRoot,
        configPath,
        workspace,
        env: Object.freeze(env),
      });
      return { ...captured.identity };
    },
    async waitHealthy(c) {
      while (true) {
        guard(c);
        assertWriter(c.identity);
        try {
          const p = await control("status", c);
          demand(
            p.paused &&
              p.selection_supported &&
              OP.test(p.adapter_generation) &&
              p.snapshot.complete &&
              p.snapshot.idle,
            "MANAGED_HERMES_SELECTION_UNAVAILABLE",
          );
          state = "paused";
          return health(c, p);
        } catch (e) {
          guard(c);
          assertWriter(c.identity);
          if (
            [
              "MANAGED_HERMES_HEALTH_BINDING_INVALID",
              "MANAGED_HERMES_SELECTION_UNAVAILABLE",
            ].includes(e.code) ||
            (e.code?.startsWith("MANAGED_") &&
              ![
                "MANAGED_HERMES_SOCKET_FAILED",
                "MANAGED_HERMES_SOCKET_CLOSED",
                "MANAGED_HERMES_ABORTED",
              ].includes(e.code))
          )
            throw e;
          await wait(100, c.signal);
        }
      }
    },
    async resume(c) {
      guard(c);
      assertWriter(c.identity);
      assertFence(c);
      const p = await control("resume", c);
      demand(!p.paused, "MANAGED_HERMES_RESUME_FAILED");
      state = "running";
      verified = true;
      return health(c, p);
    },
    async failClosed(c) {
      verified = false;
      if (
        !live() ||
        !same(c.identity || writer.identity, writer.identity) ||
        writer.identity.nonce !== c.nonce
      )
        return;
      state = "needs_verification";
      try {
        await control("pause", c, true);
      } catch {}
      await terminate(c, writer.identity, true);
    },
    async abortAndWait(c) {
      verified = false;
      if (
        live() &&
        writer.identity.nonce === c.nonce &&
        (!c.identity || same(c.identity, writer.identity))
      ) {
        try {
          await control("pause", c, true);
        } catch {}
        await terminate(c, writer.identity, true);
      }
      while (tasks.size) {
        guard(c, true);
        await wait(30);
      }
      return { backendId: "hermes", operationId: c.operationId, dataRoot, complete: true };
    },
  };
  function getStatus() {
    const own = ownership();
    return Object.freeze({
      backendId: "hermes",
      state: own === "unknown" ? "needs_verification" : state,
      ownership: own,
      dataRoot,
      identity: live() ? Object.freeze({ ...writer.identity }) : null,
      runtimeRoot: writer?.runtimeRoot || null,
      candidateId: writer?.candidateId || null,
      generation: writer?.proof?.generation || null,
      selectionSupported: verified && writer?.proof?.selection_supported === true,
      adapterGeneration: writer?.proof?.adapter_generation || null,
      adapterInstanceId: null,
      counts: writer?.proof?.snapshot || null,
      operationId: writer?.proof?.operation_id || null,
    });
  }
  const context = (operationId, timeoutMs, signal) => ({
    backendId: "hermes",
    operationId,
    nonce: writer?.identity?.nonce,
    deadlineAt: Date.now() + timeoutMs,
    signal,
    assertCurrent() {},
  });
  return Object.freeze({
    controller: Object.freeze(controller),
    activationAuthority: createManagedHostRuntimeAuthority(controller),
    getStatus,
    getEndpoint: () =>
      verified && live()
        ? Object.freeze({
            baseUrl: writer.baseUrl,
            token: writer.token,
            identity: Object.freeze({ ...writer.identity }),
            dataRoot,
            runtimeRoot: writer.runtimeRoot,
            interpreterPath: writer.execution.interpreterPath,
            entryPath: writer.execution.entryPath,
          })
        : null,
    getExecution: () => (verified && live() ? writer.execution : null),
    async observe({
      operationId = "observe-" + crypto.randomUUID(),
      timeoutMs = 10000,
      signal,
    } = {}) {
      const c = context(operationId, timeoutMs, signal);
      await controller.inspectWriter(c);
      if (live()) {
        const p = await control("status", c);
        state = p.paused ? "paused" : "running";
        if (!p.paused && p.selection_supported) verified = true;
      }
      return getStatus();
    },
    async manage(kind, { operationId, timeoutMs = 15000, signal } = {}) {
      demand(
        ["status", "pause", "resume"].includes(kind) &&
          OP.test(operationId) &&
          Number.isSafeInteger(timeoutMs) &&
          timeoutMs > 0 &&
          timeoutMs <= 60000,
        "MANAGED_HERMES_CONTROL_INVALID",
      );
      const c = context(operationId, timeoutMs, signal);
      if (kind !== "status") {
        verified = false;
        state = "needs_verification";
      }
      if (kind === "resume") await idle(c);
      const p = await control(kind, c);
      state = p.paused ? "paused" : "running";
      verified = !p.paused && p.selection_supported;
      return p;
    },
    async request(method, params = {}, opts = {}) {
      demand(verified && live(), "MANAGED_HERMES_ENDPOINT_UNVERIFIED");
      const c = context(
        "read-" + crypto.randomUUID(),
        Math.min(60000, opts.timeoutMs || 15000),
        opts.signal,
      );
      const socket = await connection(c);
      const captured = writer;
      const result = await tracking(
        socket.request(method, params, {
          timeoutMs: c.deadlineAt - Date.now(),
          signal: opts.signal,
        }),
      );
      guard(c);
      assertWriter(captured.identity);
      return result;
    },
    async stopOwned({
      operationId = "stop-" + crypto.randomUUID(),
      timeoutMs = 15000,
      signal,
    } = {}) {
      demand(
        OP.test(operationId) &&
          Number.isSafeInteger(timeoutMs) &&
          timeoutMs > 0 &&
          timeoutMs <= 60000,
        "MANAGED_HERMES_STOP_INVALID",
      );
      const c = context(operationId, timeoutMs, signal);
      const own = await controller.inspectWriter(c);
      demand(own.ownership !== "unknown", "MANAGED_HERMES_WRITER_OWNER_UNKNOWN");
      if (own.ownership === "absent") return getStatus();
      c.previousWriter = own.identity;
      const lease = await controller.acquireDrain(c);
      try {
        await idle(c);
        await terminate(c, own.identity);
      } finally {
        await lease.release(c);
      }
      return getStatus();
    },
  });
}
module.exports = {
  createManagedHermesHostSupervisor,
  _protocol: {
    plain,
    exact,
    privateDir,
    readPrivate,
    validProof,
    guard,
    same,
    rotatePythonFence,
    managedConfiguration,
    configurationData,
    managedBundledPlugins,
  },
};
