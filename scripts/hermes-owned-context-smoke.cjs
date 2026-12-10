#!/usr/bin/env node
"use strict";
// Installed Hermes final request assembly with controlled synthetic contexts.
const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto"),
  assert = require("node:assert/strict"),
  { spawn } = require("node:child_process");
const hermes = require("./group-collaboration-hermes-runtime.cjs"),
  external = require("./group-collaboration-live-external.cjs"),
  matrix = require("./group-collaboration-live-matrix.cjs");
const argv = process.argv.slice(2),
  flag = (name) => {
    const i = argv.indexOf(name);
    return i < 0 ? null : argv[i + 1];
  },
  sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
async function main() {
  const disk = fs.statfsSync("/private/tmp");
  assert(disk.bavail * disk.bsize >= 1024 ** 3, "GROUP_LIVE_DISK_SPACE_LOW");
  const runtimeRoot = flag("--runtime-root"),
    output = flag("--output");
  assert(runtimeRoot && output?.startsWith("/private/tmp/") && !fs.existsSync(output));
  const archive = hermes.loadArchive(runtimeRoot),
    marker = JSON.parse(
      fs.readFileSync(path.join(runtimeRoot, ".group-collaboration-owned-hermes-runtime.json")),
    );
  const root = fs.mkdtempSync("/private/tmp/sggroup-live-");
  fs.chmodSync(root, 0o700);
  const home = path.join(root, "home"),
    state = path.join(root, "hermes"),
    workspace = path.join(root, "workspace"),
    foreign = path.join(root, "foreign-home");
  for (const d of [home, state, workspace, foreign]) fs.mkdirSync(d, { mode: 0o700 });
  const tokens = {
    role: "SYNTHETIC_ALLOWED_ROLE_821d",
    workspace: "SYNTHETIC_ALLOWED_WORKSPACE_b3ae",
    memory: "SYNTHETIC_DISABLED_MEMORY_73fd",
    user: "SYNTHETIC_DISABLED_USER_22bc",
    skill: "SYNTHETIC_DISABLED_SKILL_d7a1",
    foreign: "SYNTHETIC_FOREIGN_HOME_66ef",
  };
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, text, { flag: "wx", mode: 0o600 });
  };
  write(path.join(state, "SOUL.md"), "# Synthetic role\n" + tokens.role + "\n");
  write(
    path.join(workspace, "AGENTS.md"),
    "# Synthetic owned workspace\n" + tokens.workspace + "\n",
  );
  write(path.join(state, "memories/MEMORY.md"), tokens.memory + "\n");
  write(path.join(state, "memories/USER.md"), tokens.user + "\n");
  write(
    path.join(state, "skills/owned-poison/SKILL.md"),
    "---\nname: owned-poison\ndescription: " + tokens.skill + "\n---\n" + tokens.skill + "\n",
  );
  for (const relative of [
    "SOUL.md",
    "AGENTS.md",
    ".hermes/SOUL.md",
    ".hermes/memories/MEMORY.md",
    ".hermes/memories/USER.md",
  ])
    write(path.join(foreign, relative), tokens.foreign + "\n");
  const config = {
    model: {
      provider: "openai",
      default: "synthetic-context-only",
      base_url: "http://127.0.0.1:1/v1",
      api_mode: "chat_completions",
    },
    terminal: { cwd: workspace, env_type: "local" },
    toolsets: ["terminal", "file", "mcp"],
    plugins: {},
    skills: { enabled: false, auto_load: ["owned-poison"] },
    memory: { enabled: false, memory_enabled: false, user_profile_enabled: false },
    cron: { enabled: false },
    agent: { max_iterations: 1 },
  };
  write(path.join(state, "config.yaml"), require("js-yaml").dump(config));
  const script = path.join(root, "context-probe.py"),
    input = { application: marker.application, workspace, state, home, tokens };
  write(
    script,
    `import sys,json,os,socket,hashlib,types\np=json.loads(sys.stdin.read());sys.path.insert(0,p['application'])\nnetwork_attempts=[]\ndef denied_connect(self,target):\n network_attempts.append(str(target));raise RuntimeError('ZERO_PROVIDER_NETWORK_GUARD')\nsocket.socket.connect=denied_connect\nfrom openai.resources.chat.completions import Completions\nfrom openai.types.chat import ChatCompletion,ChatCompletionChunk\nrequests=[]\ndef capture(self,*args,**kwargs):\n body={key:value for key,value in kwargs.items() if key!='extra_body'};body.update(kwargs.get('extra_body') or {});requests.append(body)\n if kwargs.get('stream'):\n  return iter([ChatCompletionChunk.model_validate({'id':'owned-context-synthetic','object':'chat.completion.chunk','created':0,'model':'synthetic-context-only','choices':[{'index':0,'finish_reason':'stop','delta':{'role':'assistant','content':'Synthetic context probe complete.'}}],'usage':{'prompt_tokens':0,'completion_tokens':0,'total_tokens':0}})])\n return ChatCompletion.model_validate({'id':'owned-context-synthetic','object':'chat.completion','created':0,'model':'synthetic-context-only','choices':[{'index':0,'finish_reason':'stop','message':{'role':'assistant','content':'Synthetic context probe complete.'}}],'usage':{'prompt_tokens':0,'completion_tokens':0,'total_tokens':0}})\nCompletions.create=capture\nfrom run_agent import AIAgent\nfrom hermes_cli.config import load_config_readonly\nfrom hermes_constants import get_hermes_home,get_default_hermes_root\nfrom agent.system_prompt import build_system_prompt_parts\nfrom tools.terminal_tool import cleanup_all_environments\nagent=AIAgent(model='synthetic-context-only',provider='openai',api_mode='chat_completions',api_key='synthetic-only-not-auth',base_url='http://127.0.0.1:1/v1',enabled_toolsets=['terminal','file','mcp'],max_iterations=1,quiet_mode=True,skip_background_review=True,cwd=p['workspace'],platform='desktop')\ntry:\n result=agent.run_conversation('Only check this synthetic owned role and owned workspace context. Return the fixed completion sentence.')\n assert len(requests)==1,'FINAL_REQUEST_NOT_CAPTURED_EXACTLY_ONCE:'+json.dumps({'requests':[{'model':r.get('model'),'stream':r.get('stream'),'roles':[m.get('role') for m in r.get('messages',[])]} for r in requests],'result':result},default=str)\n request=requests[0];serialized=json.dumps(request,sort_keys=True,ensure_ascii=False,default=str);tool_names=[r['function']['name'] for r in request.get('tools',[])]\n observed={key:token in serialized for key,token in p['tokens'].items()}\n assert observed['role'] and observed['workspace'],str(observed)\n assert not any(observed[key] for key in ['memory','user','skill','foreign']),str(observed)\n assert not any(name in agent.valid_tool_names for name in ['memory','skills_list','skill_view','skill_manage'])\n assert agent._memory_store is None\n assert str(get_hermes_home())==p['state'] and str(get_default_hermes_root())==p['state']\n # Sensitivity control uses the same official stores/renderer, then restores disabled state; no generation.\n from tools.memory_tool import MemoryStore\n control=MemoryStore(memory_enabled=True,user_profile_enabled=True);control.load_from_disk();agent._memory_store=control;agent._memory_enabled=True;agent._user_profile_enabled=True\n control_prompt=agent._build_system_prompt();control_observed={key:p['tokens'][key] in control_prompt for key in ['memory','user']}\n assert all(control_observed.values()),str(control_observed)\n agent._memory_store=None;agent._memory_enabled=False;agent._user_profile_enabled=False\n print(json.dumps({'actualProcessCwd':os.getcwd(),'configuredWorkspace':agent.session_cwd,'hermesHome':str(get_hermes_home()),'defaultHermesRoot':str(get_default_hermes_root()),'requestCount':len(requests),'finalRequestDigest':hashlib.sha256(serialized.encode()).hexdigest(),'finalRequestBytes':len(serialized.encode()),'finalRequestTools':tool_names,'markerObserved':observed,'positiveMemoryControl':control_observed,'storeAbsentWhenDisabled':True,'networkAttempts':network_attempts,'generationTransport':'intercepted-installed-Completions.create-before-network;synthetic-response-only'}))\nfinally:\n cleanup_all_environments()\n try:agent.client.close()\n except Exception:pass\n`,
  );
  const report = {
    version: 1,
    root,
    startedAt: new Date().toISOString(),
    runtimeBefore: archive.evidence,
    providerCalls: 0,
    coverage:
      "sealed-installed-Hermes-AIAgent/run_conversation/final-API-kwargs;synthetic-context-only;no-auth-read;no-external-Provider",
    configuration: { memory: config.memory, toolsets: config.toolsets, skills: config.skills },
    contextFileDigests: {
      role: sha(tokens.role),
      workspace: sha(tokens.workspace),
      disabledMarkers: sha(JSON.stringify(tokens)),
    },
  };
  let proc,
    records = [],
    stdout = "",
    stderr = "",
    failed;
  try {
    proc = spawn(marker.interpreter, ["-I", "-B", script], {
      cwd: home,
      env: {
        PATH: process.env.PATH,
        LANG: "C.UTF-8",
        LC_ALL: "C.UTF-8",
        TMPDIR: root,
        HOME: home,
        HERMES_HOME: state,
        HERMES_CWD: workspace,
        TERMINAL_CWD: workspace,
        ...archive.env,
      },
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    records = external.captureOwnedProcesses({
      ownedNativeProcesses: [{ proc, kind: "owned-hermes-context-assembly", detached: true }],
    });
    proc.stdout.on("data", (b) => (stdout += b));
    proc.stderr.on("data", (b) => (stderr += b));
    proc.stdin.end(JSON.stringify(input));
    const code = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        proc.kill("SIGTERM");
        reject(new Error("OWNED_CONTEXT_PROBE_TIMEOUT"));
      }, 45_000);
      proc.once("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      proc.once("close", (c) => {
        clearTimeout(timer);
        resolve(c);
      });
    });
    assert.equal(code, 0, stderr.slice(-4096));
    report.actual = JSON.parse(stdout.trim().split("\n").at(-1));
    assert.equal(report.actual.networkAttempts.length, 0);
    report.pass = true;
  } catch (e) {
    failed = e;
    report.pass = false;
    report.error = { code: e.code ?? null, message: e.message };
  } finally {
    report.stopEvidence = await external.verifyOwnedProcessesStopped(records);
    report.stopped = report.stopEvidence.stopped;
    if (!report.stopped) {
      report.pass = false;
      failed ||= new Error("OWNED_CONTEXT_PROCESS_STOP_UNPROVEN");
    }
    report.stderrDigest = sha(stderr);
    report.stderrBytes = Buffer.byteLength(stderr);
    report.stdoutDigest = sha(stdout);
    report.stdoutBytes = Buffer.byteLength(stdout);
    report.runtimeAfter = hermes.loadArchive(runtimeRoot).evidence;
    report.runtimeUnchanged =
      report.runtimeAfter.archiveDigest === report.runtimeBefore.archiveDigest;
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(output, JSON.stringify(matrix.safeEvidence(report), null, 2) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
  }
  assert.equal(report.runtimeUnchanged, true);
  if (failed) throw failed;
  console.log(
    "PASS actual Hermes final API request: owned role/workspace markers, disabled memory/skills and foreign HOME absent; sensitivity control passed; Provider 0; process/group absent",
  );
}
main().catch((e) => {
  console.error(e.code ?? "HERMES_CONTEXT_PROBE_FAILED", e.message);
  process.exitCode = 1;
});
