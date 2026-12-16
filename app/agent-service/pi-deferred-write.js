"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const { DeferredApprovalBroker } = require("./deferred-approval-broker");
const { PiRuntimeHost } = require("./pi-runtime-host");
const { resolveRuntimePermissionMode } = require("./runtime-permission-modes");
const { assertHookWorkspace } = require("./hook-process-host");
const { serviceError } = require("./security");

const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const invalid = () => {
  throw serviceError("MCP_EXTERNAL_APPROVAL_INVALID", "已暂停的写入已失效");
};
const hex = (value) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
// Native OpenCode only has an application-level ask gate. The independent
// creation below ALWAYS uses Seatbelt, never the provider's permission policy.
const sources = new Map([
  ["pi", { name: "Pi", Host: PiRuntimeHost, version: "1.7.0", sandbox: "workspace-write" }],
  [
    "opencode",
    {
      name: "OpenCode",
      Host: require("./opencode-runtime-host").OpenCodeRuntimeHost,
      version: "1.19.6",
      sandbox: "danger-full-access",
      explicitAsk: true,
      pinExecutable: true,
    },
  ],
]);
const binary = fs.realpathSync(process.execPath);
const preview = (args) => JSON.stringify(args, null, 2);

// The denied native call is never replayed. A separate, one-file executor
// can only create the approved leaf relative to its pinned working directory.
// No command, code, environment or file descriptor comes from the model.
const writer = `
const fs = require("node:fs");
const { cwd, id, name, content, parent } = JSON.parse(fs.readFileSync(0));
const st = fs.statSync(".", { bigint: true });
const root = fs.statSync(cwd, { bigint: true });
if (process.ppid !== parent || root.dev !== st.dev || root.ino !== st.ino || String(st.dev)+":"+String(st.ino) !== id
  || name.includes("/") || !name) process.exit(2);
const out = fs.openSync(name, fs.constants.O_NOFOLLOW | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
try { fs.writeFileSync(out, content); fs.fsyncSync(out); } finally { fs.closeSync(out); }
process.stdout.write("created");
`;

function createText(row) {
  const bundle = /^(.*[.]app\/Contents)\/MacOS\/[^/]+$/u.exec(binary)?.[1];
  const target = row.args.file_path;
  const rules = [
    "(version 1)",
    "(deny default)",
    "(allow sysctl-read file-read-metadata)",
    "(allow process-info* (target self))",
    "(allow process-exec (literal " + JSON.stringify(binary) + "))",
    '(allow file-read* (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/private/etc") (literal "/") (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom") (literal ' +
      JSON.stringify(binary) +
      "))",
    ...(bundle
      ? ["(allow file-read* (subpath " + JSON.stringify(path.join(bundle, "Frameworks")) + "))"]
      : []),
    "(allow file-write-create file-write-data (literal " + JSON.stringify(target) + "))",
  ];
  const result = spawnSync(
    "/usr/bin/sandbox-exec",
    ["-p", rules.join("\n"), binary, "-e", writer],
    {
      cwd: row.workspace,
      encoding: "utf8",
      maxBuffer: 8192,
      timeout: 3000,
      killSignal: "SIGKILL",
      input: JSON.stringify({
        cwd: row.workspace,
        id: row.directory,
        parent: process.pid,
        name: path.basename(target),
        content: row.args.content,
      }),
      env: {
        PATH: "/usr/bin:/bin",
        ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
      },
    },
  );
  if (result.status !== 0 || result.stdout !== "created")
    throw serviceError("MCP_SERVER_RESULT_UNKNOWN", "请检查文件是否已创建，系统不会自动重试");
}

function directoryIdentity(workspace, args, paths) {
  if (
    process.platform !== "darwin" ||
    !fs.existsSync("/usr/bin/sandbox-exec") ||
    typeof workspace !== "string" ||
    !workspace ||
    workspace === "/" ||
    workspace === paths.homeDir ||
    fs.realpathSync.native(workspace) !== workspace ||
    !args ||
    Object.keys(args).sort().join(",") !== "content,file_path" ||
    typeof args.content !== "string" ||
    !args.content ||
    !args.content.isWellFormed() ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: preserve baseline control-character regex
    /[\u0000-\u0008\u000b-\u001f\u007f\p{Bidi_Control}]/u.test(args.content) ||
    typeof args.file_path !== "string" ||
    !args.file_path.isWellFormed() ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: preserve baseline control-character regex
    /[\u0000-\u001f\u007f\p{Bidi_Control}]/u.test(args.file_path) ||
    path.join(workspace, path.basename(args.file_path)) !== args.file_path ||
    !/^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,120}\.(?:txt|md)$/u.test(path.basename(args.file_path)) ||
    /^(?:AGENTS|CLAUDE|GEMINI|SOUL|MEMORY|HEARTBEAT|SKILL|IDENTITY|USER|TOOLS)\.md$/iu.test(
      path.basename(args.file_path),
    ) ||
    Buffer.byteLength(preview(args)) > 8000 ||
    fs.lstatSync(args.file_path, { throwIfNoEntry: false })
  )
    invalid();
  assertHookWorkspace(workspace, paths, false);
  const st = fs.lstatSync(workspace, { bigint: true });
  if (!st.isDirectory() || st.uid !== BigInt(process.getuid()) || st.mode & 0o022n) invalid();
  return String(st.dev) + ":" + String(st.ino);
}

function route(c, run, paths, args, runtime) {
  const session = c.chatSessionStore.getSession(run.sourceId);
  if (
    run.source !== "chat" ||
    session?.status !== "ready" ||
    session.profileId !== run.profileId ||
    session.sessionKey !== run.sourceId ||
    session.workspace !== run.workspace ||
    !session.id ||
    session.nextRuntimeSelection ||
    session.runtimeSessionId !== run.runtimeSessionRef?.sessionId ||
    !session.runtimeSessionId ||
    !session.runtimeBindingId ||
    !run.runtimeTurnRef?.turnId ||
    c.isInternalChatSession(run.sourceId) ||
    c.isBackgroundTaskSession(run.sourceId) ||
    c.hookService.store.list(run.profileId, { enabled: true, limit: 1 }).items.length
  )
    invalid();
  const profile = c.productStore.resolveAgentRuntimeProfile(
    run.profileId,
    session.runtimeBindingId,
  );
  const binding = c.productStore.getAgentRuntimeBinding(run.profileId, session.runtimeBindingId);
  const mode = resolveRuntimePermissionMode(
    runtime,
    session.permissionMode ?? null,
    profile.permissionPolicy,
  );
  const source = sources.get(runtime);
  const revision = c.getCapabilityPolicyRevision(run.profileId);
  if (
    profile?.backendId !== "shoggoth" ||
    !profile.enabled ||
    !profile.agentId ||
    profile.runtime !== runtime ||
    !binding?.enabled ||
    !Number.isSafeInteger(binding.revision) ||
    !hex(revision) ||
    profile.runtimeAccountId !== run.runtimeSessionRef.runtimeAccountId ||
    profile.runtimeProfileId !== run.runtimeSessionRef.runtimeProfileId ||
    (source.explicitAsk && session.permissionMode !== "request-approval") ||
    !["ask", "request-approval"].includes(mode.mode) ||
    mode.nativeMode !== "ask" ||
    mode.permissionPolicy.sandbox !== source.sandbox ||
    mode.permissionPolicy.approvalPolicy !== "on-request" ||
    c.assertSecretSafe(args, { runId: run.id, kind: "approval" }) !== true ||
    c.temporarySecrets?.projectText(
      { profileId: profile.id, sessionId: session.sessionKey },
      preview(args),
    ) !== preview(args)
  )
    invalid();
  const directory = directoryIdentity(run.workspace, args, paths);
  const runtimeBinding = {
    runtime,
    runtimeProfileId: profile.runtimeProfileId,
    runtimeAccountId: profile.runtimeAccountId,
  };
  const executable = source.pinExecutable
    ? c.runtimeManager.runtimeIdentityKey?.(runtimeBinding)
    : null;
  if (source.pinExecutable && !hex(executable)) invalid();
  const authorization = hash([
    binding,
    revision,
    profile.permissionPolicy,
    session.permissionMode,
    session.id,
    session.modelOverride,
    session.modelSettings,
    run.runtimeSessionRef,
    run.runtimeTurnRef,
    run.idempotencyKey,
  ]);
  return {
    profileId: profile.id,
    agentId: profile.agentId,
    sessionId: session.sessionKey,
    bindingId: session.runtimeBindingId,
    workspace: run.workspace,
    directory,
    authorization,
    ...(executable ? { executable } : {}),
    binding: runtimeBinding,
  };
}

// This adapter is local to the opt-in private chat path. In particular a V1
// session.resume capability, a trace or an MCP request is not an entry point.
function createDeferredWrites(c, options, { assertOpen, wake, poison }) {
  const { paths } = options;
  const adapter = {
    versionFor(row) {
      const runtime = row?.binding?.runtime,
        source = sources.get(runtime);
      if (!source || options[runtime] !== true) invalid();
      return hash([
        runtime,
        "Write",
        source.version,
        writer,
        createText.toString(),
        directoryIdentity.toString(),
      ]);
    },
    check(row, phase) {
      const run = c.dispatcher.getRun(row.runId);
      if (run?.status !== phase || !hex(row.identity) || !hex(row.call)) invalid();
      const owner = route(c, run, paths, row.args, row.binding.runtime);
      if (Object.keys(owner).some((key) => hash(row[key]) !== hash(owner[key]))) invalid();
      const account = c.runtimeAccountAdmission.read(row.binding.runtimeAccountId);
      if (account.generation !== row.generation) invalid();
    },
    display(row) {
      return {
        backendId: "shoggoth",
        agentId: row.agentId,
        sessionId: row.sessionId,
        toolName: "Write",
        serverId: row.binding.runtime,
        argumentsPreview: preview(row.args),
        reason:
          sources.get(row.binding.runtime).name +
          " 请求在原工作区新建这一个文本文件。仅允许一次，不覆盖已有文件。",
      };
    },
    async restore(row, confirm, consume) {
      const { Host, sandbox } = sources.get(row.binding.runtime);
      const permission = { approvalPolicy: "on-request", sandbox };
      const runId = "deferred-write-" + randomUUID();
      const slot = { runId, runtimeAccountId: row.binding.runtimeAccountId };
      const admission = c.runtimeAccountAdmission.admit(slot);
      const busy = () => {
        throw serviceError("MCP_EXTERNAL_CAPACITY", "工作区或运行账号正忙，请稍后再确认");
      };
      if (admission.disposition !== "started") busy();
      let lease,
        held = false,
        gate = false,
        host,
        capability;
      try {
        // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
        if (c.startupGate && !(gate = c.startupGate.acquire(runId))) busy();
        try {
          lease = c.dispatcher.admitDeferredWrite(runId, row.runId);
          held = c.hookWorkspaceWriters.acquire(runId, row.workspace, permission.sandbox);
        } catch {
          busy();
        }
        adapter.check(row, "completed");
        const handle = await c.runtimeManager.acquire(row.binding, {
          workspace: row.workspace,
          permissionPolicy: permission,
          executionContract: {
            runId,
            ...row.binding,
            workspace: row.workspace,
            profileId: row.profileId,
            permissionPolicy: permission,
          },
        });
        host = handle.host;
        if (
          !(host instanceof Host) ||
          host.mcpExecutionRunId !== runId ||
          host.workspace !== row.workspace ||
          !(await host.checkDeferredWriteAccount(row.model, row.identity))
        )
          invalid();
        // A fresh capability is scoped to this precise approval and grants
        // no CLI, MCP or input authority. Never borrow the old Run's lease.
        capability = c.hostCapabilityIssuer.issue({
          identity: {
            ...slot,
            runtime: row.binding.runtime,
            profileId: row.profileId,
            bindingId: row.bindingId,
            attemptId: randomUUID(),
            workspace: row.workspace,
            call: row.call,
            accountGeneration: row.generation,
          },
          grants: ["approval"],
          validate: () => {
            assertOpen();
            lease.assertCurrent();
            c.hookWorkspaceWriters.assert(runId, row.workspace);
            c.runtimeAccountAdmission.assertRunAdmitted({ ...slot, generation: row.generation });
            return host.deferredWriteIdentity() === row.identity;
          },
        });
        await confirm();
        c.hostCapabilityIssuer.consumeReply(capability, row.call, {
          kind: "approval",
          identity: { runId, call: row.call },
        });
        consume();
        createText(row);
      } finally {
        c.hostCapabilityIssuer.revoke(capability);
        try {
          if (host?.mcpExecutionRunId === runId) await host.stop();
        } catch {
          const error = serviceError("RUNTIME_STOP_UNCONFIRMED", "无法确认审批工作进程已退出");
          poison(error);
          // biome-ignore lint/correctness/noUnsafeFinally: preserve baseline fail-closed cleanup throw
          throw error;
        }
        if (held) c.hookWorkspaceWriters.release(runId);
        lease?.release();
        if (gate) c.startupGate.release(runId);
        c.runtimeAccountAdmission.release(slot);
        wake();
      }
    },
  };
  const broker = new DeferredApprovalBroker({
    ...options,
    adapter,
    assertOpen,
    now: c.now,
    timeoutMs: c.approvalTimeoutMs,
  });
  broker.attach = (handle, contract) => {
    const host = handle.host;
    const { runId, runtime } = contract;
    const source = sources.get(runtime);
    if (
      !source ||
      options[runtime] !== true ||
      !(host instanceof source.Host) ||
      host.mcpExecutionRunId !== runId ||
      (source.explicitAsk && contract.permissionMode !== "request-approval") ||
      contract.nativePermissionMode !== "ask" ||
      contract.permissionPolicy.sandbox !== source.sandbox ||
      contract.permissionPolicy.approvalPolicy !== "on-request" ||
      contract.borrowedMemoryRefs?.length ||
      contract.workspaceExecutionVersion ||
      !c.hookWorkspaceWriters
    )
      return;
    host.deferredWrite = {
      async prepare(active, id, args) {
        const run = c.dispatcher.getRun(runId);
        const owner = route(c, run, paths, args, runtime);
        const identity = host.deferredWriteIdentity();
        const model = active.writeCall.model;
        const generation = c.runAccountAdmissions.get(runId)?.generation;
        const check = () => {
          if (
            active.done ||
            active.settled ||
            active.interruptRequested ||
            active.writeCall?.id !== id ||
            host.deferredWriteIdentity() !== identity ||
            (source.pinExecutable && host.runtimeIdentity.stamp !== owner.executable) ||
            active.cwd !== owner.workspace ||
            host.workspace !== owner.workspace ||
            contract.bindingId !== owner.bindingId ||
            c.runHostAssignments.get(runId)?.host !== handle ||
            run.runtimeTurnRef.turnId !== active.turnId ||
            run.runtimeSessionRef.sessionId !== active.sessionId ||
            contract.transcriptSessionId !== c.chatSessionStore.getSession(run.sourceId)?.id
          )
            invalid();
          c.hostCapabilityIssuer.assert(c.runCapabilityLeases.get(runId), {
            kind: "approval",
            sessionId: active.sessionId,
            turnId: active.turnId,
          });
          c.runtimeAccountAdmission.assertRunAdmitted({
            runId,
            runtimeAccountId: owner.binding.runtimeAccountId,
            generation,
          });
          c.hookWorkspaceWriters.assert(runId, owner.workspace);
        };
        check();
        if (!(await host.checkDeferredWriteAccount(model, identity))) invalid();
        await broker.prepare({
          ...owner,
          runId,
          generation,
          args,
          identity,
          model,
          call: hash([id, "Write", args]),
        });
        check();
      },
      stopped: (history) => broker.stopped(runId, history),
      poison,
    };
  };
  return broker;
}

module.exports = { createDeferredWrites };
