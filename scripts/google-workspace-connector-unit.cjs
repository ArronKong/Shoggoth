"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { resolveServicePaths } = require("../app/agent-service/paths");
const { NativeMcpStore } = require("../app/agent-service/native-mcp-store");
const { NativeMcpClientManager } = require("../app/agent-service/native-mcp-client-manager");
const { McpConnectorController } = require("../app/agent-service/mcp-connector-controller");
const { McpConnectorSecrets } = require("../app/agent-service/mcp-connector-secrets");
const { McpOAuthClient } = require("../app/agent-service/mcp-oauth-client");
const { SharedGoogleDesktopClient } = require("../app/agent-service/google-desktop-client");
const { SecretExecutionBroker } = require("../app/agent-service/secret-execution-broker");
const { validateConnectorParams, validateConnectorResult } = require("../app/core/connector-dto");
const { validateDesktopPreset } = require("../app/agent-service/mcp-desktop-presets");
const { GoogleWorkspaceSetup, googleWorkspaceStatus } = require("../app/google-workspace-setup");
const {
  GoogleWorkspaceCliClient,
  resolveGoogleWorkspaceCli,
  signedIn,
} = require("../app/agent-service/google-workspace-cli");
const products = [
  "gmail",
  "drive",
  "docs",
  "sheets",
  "slides",
  "calendar",
  "chat",
  "people",
  "tasks",
];

test("the Google Cloud bulk link covers all 17 APIs and Workspace recognizes scope-only logins", async () => {
  const apis = [
    "gmail",
    "drive",
    "docs",
    "sheets",
    "slides",
    "calendar-json",
    "chat",
    "people",
    "tasks",
    "gmailmcp",
    "drivemcp",
    "docsmcp",
    "sheetsmcp",
    "slidesmcp",
    "calendarmcp",
    "chatmcp",
    "tasksmcp",
  ].map((api) => api + ".googleapis.com");
  const setup = new GoogleWorkspaceSetup({
    resolve: () => {
      throw Object.assign(Error(), { code: "MCP_PACKAGE_RUNTIME_MISSING" });
    },
  });
  const url = new URL((await setup.status()).enableApisUrl);
  assert.equal(url.origin + url.pathname, "https://console.cloud.google.com/flows/enableapi");
  assert.deepEqual(url.searchParams.get("apiid").split(",").sort(), apis.sort());
  assert.equal(
    signedIn("Granted the following scopes:\n  - https://www.googleapis.com/auth/drive.readonly\n"),
    true,
  );
  assert.equal(signedIn("Logged in as the following user:\nfixture@example.test"), true);
  assert.equal(signedIn("No logged in user found.\nGranted the following scopes:\n"), false);
  const resolve = () => "/tmp/test/gwscli";
  for (const input of [
    { action: "enable" },
    { action: "import", path: "/secret" },
    { action: "login", args: ["drive"] },
    { action: "exec" },
    { action: [] },
  ]) {
    assert.throws(() => setup.start(input), { code: "MCP_TOOL_INVALID_ARGUMENTS" });
  }
  let requirement;
  validateDesktopPreset(resolve(), [], resolve(), {
    platform: "darwin",
    spawnSync: (_, argv) => {
      requirement = argv.at(-2);
      return { status: 0 };
    },
  });
  assert.match(requirement, /anchor apple generic.*EQHXZ8M8AV.*identifier "gwscli"/u);
  assert.throws(
    () =>
      validateDesktopPreset(resolve(), [], resolve(), {
        platform: "darwin",
        spawnSync: () => ({ status: 1 }),
      }),
    { code: "MCP_SERVER_PATH_INVALID" },
  );
});

test("Gmail checks live scopes for new messages, replies and forwarding without changing other Workspace approvals", async (t) => {
  const client = new GoogleWorkspaceCliClient({ command: process.execPath }, {});
  t.after(() => client.close());
  let status = "Logged in as the following user:\nprivate@example.test";
  const grant = (scope) => {
    status =
      "Granted the following scopes:\r\n  - " +
      (scope.startsWith("https:") ? scope : "https://www.googleapis.com/auth/" + scope) +
      "\r\n";
  };
  const requests = [];
  client.run = async (argv, options) => {
    if (argv[0] === "auth") {
      assert.deepEqual(argv, ["auth", "status"]);
      return status;
    }
    if (argv[1] === "--help")
      return "Available Commands:\n  send_message  Send.\n  reply  Reply.\n  forward  Forward.";
    if (argv[2] === "--help") return "Usage:\n  send\nFlags:\n  --to stringArray  Recipients.";
    assert.equal(options.business, true);
    requests.push(argv);
    return "fixture";
  };
  const invoke = (action, options, service = "gmail") =>
    client.callTool("run_action", { service, action, parameters: {} }, options);
  const approval = { requestApproval: async () => true };
  const discover = async () =>
    (await client.listTools()).find((tool) => tool.name === "run_action").description;
  const unknown = await discover();
  assert.match(unknown, /not reported/u);
  assert.doesNotMatch(unknown, /private@example/u);
  await assert.rejects(invoke("send_message"), { code: "MCP_TOOL_CONFIRMATION_REQUIRED" });
  grant("gmail.readonly");
  const readonly = await discover();
  assert.match(readonly, /gmail\.send.*授权读写权限/u);
  assert.match(
    JSON.parse((await client.callTool("list_actions", { service: "gmail" })).content[0].text)
      .forward,
    /gmail\.modify/u,
  );
  const help = await client.callTool("describe_action", {
    service: "gmail",
    action: "send_message",
  });
  assert.match(help.content[0].text, /gmail\.send.*修改连接设置.*其他设置.*授权读写权限/su);
  assert.match(help.content[0].text, /--to stringArray/u);
  const blocked = async (action) => {
    const before = requests.length;
    const result = await invoke(action, {
      requestApproval: () => assert.fail("No approval before Google authorization"),
    });
    assert.equal(result.isError, true);
    assert.deepEqual(result.structuredContent, {
      code: "GOOGLE_WORKSPACE_GMAIL_SEND_REQUIRED",
      action,
      dispatched: false,
    });
    assert.equal(requests.length, before);
  };
  for (const action of ["send_message", "reply", "forward"]) await blocked(action);
  await assert.rejects(invoke("send_message", {}, "chat"), {
    code: "MCP_TOOL_CONFIRMATION_REQUIRED",
  });
  for (const scope of ["gmail.send", "gmail.compose", "gmail.modify", "https://mail.google.com/"]) {
    grant(scope);
    assert.match(await discover(), /scope granted/u);
    await assert.rejects(invoke("send_message"), { code: "MCP_TOOL_CONFIRMATION_REQUIRED" });
    assert.equal((await invoke("send_message", approval)).content[0].text, "fixture");
    assert.equal((await invoke("reply", approval)).content[0].text, "fixture");
    if (scope === "gmail.modify" || scope.startsWith("https:"))
      assert.equal((await invoke("forward", approval)).content[0].text, "fixture");
    else await blocked("forward");
  }
  grant("gmail.send.self");
  assert.match(await discover(), /limited to gmail\.send\.self/u);
  await blocked("reply");
  grant("gmail.send.readonly");
  await blocked("send_message");
  status = "No logged in user found.";
  await assert.rejects(invoke("send_message", approval), { code: "MCP_AUTH_REQUIRED" });
});

test("desktop setup installs once, imports via a native picker, and completes read-only browser authorization", async (t) => {
  const homeDir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "google-workspace-desktop-")),
  );
  const command = path.join(homeDir, "gwscli");
  const config = path.join(
    homeDir,
    "Library",
    "Application Support",
    "gwscli",
    "client_credentials.json",
  );
  const selectedFile = path.join(homeDir, "chosen client 'file'.json");
  const approved = path.join(homeDir, "consent");
  fs.writeFileSync(
    selectedFile,
    JSON.stringify({
      installed: {
        client_id: "fixture.apps.googleusercontent.com",
        client_secret: "test-client-secret",
        auth_uri: "https://accounts.google.com/o/oauth2/auth",
        token_uri: "https://oauth2.googleapis.com/token",
        redirect_uris: ["http://localhost"],
      },
    }),
  );
  const executable =
    "#!" +
    process.execPath +
    "\n" +
    String.raw`
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
const home = process.env.HOME, [, action, ...args] = process.argv.slice(2);
const consent = path.join(home, "consent");
const config = path.join(home, "Library", "Application Support", "gwscli", "client_credentials.json");
if (action === "status") {
  console.log(fs.existsSync(path.join(home, "granted")) ? "Granted the following scopes:\n  - https://www.googleapis.com/auth/gmail.readonly" : "No logged in user found.");
} else if (action === "setup") {
  const file = args[0].split("=")[1];
  const data = fs.readFileSync(file, "utf8");
  assert.equal(JSON.parse(data).installed.client_secret, "test-client-secret");
  assert.notEqual(path.dirname(file), home);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  let text = "";
  process.stdin.setEncoding("utf8").on("data", chunk => { text += chunk; });
  process.stdin.on("end", () => {
    assert.equal(text, "Y\n");
    fs.mkdirSync(path.dirname(config), { recursive: true });
    const {client_id,client_secret}=JSON.parse(data).installed;
    fs.writeFileSync(config, JSON.stringify({client_id,client_secret}), {mode:0o600});
  });
} else if (action === "login") {
  assert.deepEqual(args, ["--bundle=readonly"]);
  console.log("https://accounts.google.com.example/o/oauth2/v2/auth?response_type=code");
  console.log("https://accounts.google.com/o/oauth2/v2/auth?response_type=code&state=test&code_challenge=fixture&redirect_uri=http%3A%2F%2F127.0.0.1%3A4321%2F");
  const watch = setInterval(() => {
    if (!fs.existsSync(consent)) return;
    fs.writeFileSync(path.join(home, "granted"), "{}"); clearInterval(watch);
  }, 25);
}
`;
  let chosen = null,
    signIns = 0,
    installations = 0;
  const opened = [],
    shared = [];
  const setup = new GoogleWorkspaceSetup({
    homeDir,
    env: { PATH: "/usr/bin:/bin" },
    resolve: () => {
      if (!fs.existsSync(command))
        throw Object.assign(Error(), { code: "MCP_PACKAGE_RUNTIME_MISSING" });
      return command;
    },
    install: async () => {
      installations++;
      fs.writeFileSync(command, executable, { mode: 0o700 });
    },
    selectClient: async () => chosen,
    saveSharedClient: async (client) => {
      shared.push(client);
    },
    openExternal: async (url) => {
      opened.push(url);
      return true;
    },
    onAuthorized: async () => {
      signIns++;
    },
  });
  t.after(() => {
    setup.close();
    fs.rmSync(homeDir, { recursive: true, force: true });
  });
  const waitFor = async (state) => {
    const end = Date.now() + 5000;
    do {
      const status = await setup.status();
      if (state(status)) return status;
      await new Promise((resolve) => setTimeout(resolve, 25));
    } while (Date.now() < end);
    assert.fail("desktop authorization did not reach expected phase");
  };
  assert.equal((await setup.status()).state, "missing");
  assert.equal(setup.start({ action: "install" }).phase, "installing");
  assert.throws(() => setup.start({ action: "install" }), { code: "GOOGLE_WORKSPACE_BUSY" });
  await waitFor((s) => s.state === "signedOut" && !s.phase);
  setup.start({ action: "install" });
  await waitFor((s) => !s.phase);
  assert.equal(installations, 1);
  setup.start({ action: "import" });
  await waitFor((s) => !s.phase);
  assert.equal(
    fs.existsSync(config),
    false,
    "canceling the native picker must not alter CLI configuration",
  );
  chosen = path.join(homeDir, "invalid.json");
  fs.writeFileSync(chosen, '{"web":{}}');
  setup.start({ action: "import" });
  assert.equal((await waitFor((s) => !s.phase)).errorCode, "GOOGLE_WORKSPACE_CLIENT_INVALID");
  chosen = selectedFile;
  setup.start({ action: "import" });
  await waitFor((s) => s.phase === "waitingForConsent");
  assert.equal(opened.length, 1);
  assert.equal(new URL(opened[0]).hostname, "accounts.google.com");
  assert.deepEqual(shared, [
    { clientId: "fixture.apps.googleusercontent.com", clientSecret: "test-client-secret" },
  ]);
  assert.equal(fs.existsSync(config), true);
  setup.start({ action: "cancel" });
  await waitFor((s) => s.state === "signedOut" && !s.phase);
  assert.equal(signIns, 0);
  setup.start({ action: "login" });
  await waitFor((s) => s.phase === "waitingForConsent");
  fs.writeFileSync(approved, "yes");
  const connected = await waitFor((s) => s.state === "signedIn" && !s.phase);
  assert.equal(connected.gmailSendMissing, true);
  assert.equal(connected.configured, true);
  assert.equal(signIns, 1);
  assert.equal(opened.length, 2);
  assert.doesNotMatch(
    JSON.stringify(connected),
    /test-client-secret|chosen client|code_challenge|local files/u,
  );
  setup.start({ action: "import" });
  await waitFor((s) => s.state === "signedIn" && !s.phase);
  assert.equal(
    opened.length,
    2,
    "importing the same client keeps the existing Google authorization",
  );
});

test("Workspace and Notebook share the private desktop client without copying authorization tokens", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "google-desktop-sharing-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const paths = resolveServicePaths({ homeDir: root, trustedRoot: root, userDataRoot: root });
  const store = new NativeMcpStore({ paths }).open();
  const values = new Map();
  const secrets = new McpConnectorSecrets({
    secretStore: {
      get: async (key) => values.get(key) ?? null,
      put: async (key, value) => {
        values.set(key, value);
      },
      delete: async (key) => values.delete(key),
    },
  });
  const config = path.join(
    root,
    "Library",
    "Application Support",
    "gwscli",
    "client_credentials.json",
  );
  const workspace = {
    clientId: "workspace-fixture.apps.googleusercontent.com",
    clientSecret: "workspace-fixture-secret",
  };
  const notebook = {
    clientId: "notebook-fixture.apps.googleusercontent.com",
    clientSecret: "notebook-fixture-secret",
  };
  const writeCliClient = (client) => {
    fs.mkdirSync(path.dirname(config), { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      config,
      JSON.stringify({ client_id: client.clientId, client_secret: client.clientSecret }),
      { mode: 0o600 },
    );
  };
  writeCliClient(workspace);
  const googleDesktopClient = new SharedGoogleDesktopClient({ store, secrets, homeDir: root });
  const oauth = new McpOAuthClient({
    store,
    secrets,
    googleDesktopClient,
    callback: {
      redirectUri: "http://127.0.0.1:18873/mcp/oauth/callback",
      async register() {},
      cancel() {},
      async close() {},
    },
  });
  const manager = new NativeMcpClientManager({
    store,
    secrets,
    oauth,
    googleDesktopClient,
    fetch: async () => assert.fail("unapproved Notebook tools must not be dispatched"),
  });
  const configured = [];
  const controller = new McpConnectorController({
    store,
    secrets,
    manager,
    oauth,
    paths,
    googleDesktopClient,
    configureGoogleWorkspaceClient: async (client) => {
      configured.push(client);
      writeCliClient(client);
    },
  }).open();
  t.after(async () => {
    await controller.close();
    await manager.close();
    await oauth.close();
    store.close();
  });
  const request = async (method, params = {}) =>
    validateConnectorResult(
      method,
      await controller.handle(method, validateConnectorParams(method, params)),
    );
  const sharedInfo = async () =>
    (await request("connector.mcp.oauth.info", { googleClient: "desktop" })).googleDesktopClient;
  assert.deepEqual(await sharedInfo(), { configured: true, workspaceNeedsSetup: false });
  assert.deepEqual(await request("connector.mcp.oauth.info"), { redirectUri: oauth.redirectUri });
  const result = await request("connector.mcp.add", {
    source: { kind: "custom" },
    name: "Gemini Notebook",
    auth: { kind: "oauth-client" },
    option: {
      kind: "remote",
      protocol: "streamable-http",
      url: "https://notebook.googleapis.com/mcp",
    },
    expectedRevision: store.revision,
  });
  const id = result.server.id;
  assert.equal(result.server.status, "signedOut");
  const first = await request("connector.mcp.signin.start", { id });
  assert.equal(new URL(first.authorizationUrl).searchParams.get("client_id"), workspace.clientId);
  assert.equal(await secrets.read(id), null, "Notebook needs its own Google grant");

  await request("connector.mcp.credentials.update", {
    id,
    fields: { oauthClient: notebook },
    expectedRevision: store.revision,
  });
  assert.deepEqual(await sharedInfo(), { configured: true, workspaceNeedsSetup: true });
  assert.equal((await secrets.read(id)).oauthToken, undefined);
  const grant = {
    access_token: "notebook-existing-grant",
    refresh_token: "notebook-existing-refresh",
  };
  await secrets.write(id, { oauthToken: grant });
  await controller.mutate(() =>
    controller.writeCredentials({
      id,
      fields: { oauthClient: notebook },
      expectedRevision: store.revision,
    }),
  );
  assert.deepEqual(
    (await secrets.read(id)).oauthToken,
    grant,
    "selecting the same client preserves the existing Notebook grant",
  );
  await request("connector.mcp.oauth.googleClient.configureWorkspace");
  await request("connector.mcp.oauth.googleClient.configureWorkspace");
  assert.deepEqual(configured, [notebook], "the CLI receives the new client once");
  assert.deepEqual(await sharedInfo(), { configured: true, workspaceNeedsSetup: false });
  await request("connector.mcp.oauth.googleClient.save", { oauthClient: workspace });
  const last = await request("connector.mcp.signin.start", { id });
  assert.equal(new URL(last.authorizationUrl).searchParams.get("client_id"), workspace.clientId);
  assert.doesNotMatch(JSON.stringify(await sharedInfo()), /fixture-secret|googleusercontent/u);
});

test("a signed-in Workspace connector verifies, reuses its id, discovers all services, and binds one-time approvals to the waiting process", async (t) => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "workspace-connector-test-"));
  const paths = resolveServicePaths({
    homeDir: root,
    trustedRoot: root,
    stateRoot: path.join(root, "state"),
    cacheRoot: path.join(root, "cache"),
    profileRoot: path.join(root, "profiles"),
  });
  const cli = path.join(root, ".local/bin/gwscli");
  fs.mkdirSync(path.dirname(cli), { recursive: true });
  fs.mkdirSync(paths.defaultWorkspaceDir, { recursive: true });
  const env = { HOME: root, TMPDIR: root, PATH: "/usr/bin:/bin" };
  // This child implements the documented stdout/stderr/stdin contract. No Google identity or network.
  fs.writeFileSync(
    cli,
    "#!" +
      process.execPath +
      "\n" +
      String.raw`
const fs = require("node:fs"), path = require("node:path");
const root = process.env.HOME, [service, action, ...args] = process.argv.slice(2);
if (service === "auth" && action === "status") console.log(fs.existsSync(path.join(root, "signed-in")) ? "Granted the following scopes:\n  - https://www.googleapis.com/auth/drive.readonly" : "No logged in user found.");
else if (action === "--help") console.log("Available Commands:\n  create_draft  Create a draft.\n  search_people  Search for a contact.\n  search_threads  Search mail.\n  download_file_content  Download file content.\n\nFlags:\n  -h, --help   Print help");
else if (args.includes("--help")) console.log("Usage:\n  gwscli service action\n\nFlags:\n      --to stringArray  Recipients.\n      --fileId string   Drive file ID.\n      --filePath string  Local file.\n  -o, --destinationPath string   Local destination.\n      --show-scopes    Show scopes.\n\nGlobal Flags:\n      --oauth_token string   Override.");
else if (action === "download_file_content") fs.writeFileSync(args.find(arg => arg.startsWith("--destinationPath=")).slice(18), "hello");
else if (action === "search_threads") {
  fs.appendFileSync(path.join(root, "search-executions"), "1\n");
  console.error(JSON.stringify({ isError: true, resultType: "complete", content: [{
    type: "text", text: "Access to this tool requires that your Google Cloud project (1234567890) is enrolled in the Google Workspace Developer Preview Program. Fixture-only diagnostics."
  }] }));
  process.exitCode = 1;
}
else {
  process.stderr.write("Approve this draft?\napproval_choice\n(Options: Allow once, Always allow this tool, Don't allow)");
  process.stdin.once("data", data => { const answer = data.toString().trim(); fs.appendFileSync(path.join(root, "answers"), answer + "\n"); console.log(JSON.stringify(args)); process.exit(answer === "ALLOW_ONCE" ? 0 : 1); });
}
`,
    { mode: 0o700 },
  );
  const validated = [];
  const store = new NativeMcpStore({
    paths,
    validateDesktopPreset: (cmd, args, real) => {
      assert.equal(cmd, cli);
      assert.deepEqual(args, []);
      assert.equal(real, cli);
      validated.push(cmd);
    },
  }).open();
  const manager = new NativeMcpClientManager({ store, env });
  const controller = new McpConnectorController({
    store,
    manager,
    paths,
    oauth: { close: async () => {} },
    secrets: { remove: async () => {} },
  }).open();
  t.after(async () => {
    await controller.close();
    await manager.close();
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const control = async (method, params) =>
    validateConnectorResult(
      method,
      await controller.handle(method, validateConnectorParams(method, params)),
    );
  const hostStatus = () =>
    googleWorkspaceStatus({
      resolve: () => resolveGoogleWorkspaceCli(env),
      run: (cmd, args, opts) => promisify(execFile)(cmd, args, { ...opts, env }),
    });
  assert.deepEqual(await hostStatus(), { state: "signedOut" });
  const add = () =>
    control("connector.mcp.add", {
      source: { kind: "custom" },
      name: "Google Workspace",
      option: { kind: "stdio-command", command: "gwscli", args: [], cwd: "" },
      expectedRevision: store.revision,
    });
  let result = await add();
  assert.equal(result.server.status, "signedOut");
  const id = result.server.id;
  fs.writeFileSync(path.join(root, "signed-in"), "1");
  assert.deepEqual(await hostStatus(), { state: "signedIn", gmailSendMissing: true });
  // There is no UI poll or explicit verify here. The Service must finish a detached sign-in.
  const deadline = Date.now() + 15000;
  while (store.get(id).status !== "ready" && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(store.get(id).status, "ready");
  result = await control("connector.mcp.verify", { id });
  assert.equal(result.server.status, "ready");
  assert.equal(result.server.recommendationId, "google-workspace");
  assert.equal((await add()).server.id, id);
  assert.equal(store.list().servers.length, 1);
  assert.equal(store.getPrivate(id).secretRef, null);
  assert.ok(validated.length >= 2);
  const available = await manager.listTools(id);
  assert.deepEqual(
    available.map((tool) => tool.name),
    ["list_actions", "describe_action", "run_action"],
  );
  for (const tool of available)
    assert.deepEqual(tool.inputSchema.properties.service.enum, products);
  const invoke = (tool, args, options) => manager.callTool(id, tool, args, options);
  assert.ok(
    JSON.parse((await invoke("list_actions", { service: "people" })).content[0].text).search_people,
  );
  const broker = new SecretExecutionBroker({
    paths,
    cryptoBroker: {
      encrypt: async (value) => Buffer.from(value),
      decrypt: async (value) => Buffer.from(value),
    },
    secrets: { resolve: (_scope, value) => value, project: (_scope, value) => value },
  });
  await broker.open();
  try {
    const request = {
      scope: { profileId: "fixture-profile", sessionId: "fixture-session" },
      callId: "preview-denial",
      tool: "mcp:" + id + ":run_action",
      args: { service: "gmail", action: "search_threads", parameters: {} },
      assertCurrent() {},
      invoke: (args) => invoke("run_action", args),
    };
    const send = {
      ...request,
      callId: "missing-send-scope",
      args: { service: "gmail", action: "send_message", parameters: {} },
    };
    const unsent = await broker.execute(send);
    assert.equal(unsent.result.isError, true);
    assert.equal(unsent.result.structuredContent.code, "GOOGLE_WORKSPACE_GMAIL_SEND_REQUIRED");
    assert.match(unsent.result.content[0].text, /未提交发信请求/u);
    assert.equal((await broker.execute(send)).recovered, true);
    const denied = await broker.execute(request);
    assert.equal(denied.result.isError, true);
    assert.equal(denied.result.structuredContent.code, "GOOGLE_WORKSPACE_PREVIEW_REQUIRED");
    assert.match(denied.result.content[0].text, /developers\.google\.com\/workspace\/preview/u);
    assert.doesNotMatch(JSON.stringify(denied.result), /1234567890|Fixture-only/u);
    const repeated = await broker.execute(request);
    assert.equal(repeated.recovered, true);
    assert.deepEqual(repeated.result, denied.result);
    assert.equal(fs.readFileSync(path.join(root, "search-executions"), "utf8"), "1\n");
  } finally {
    await broker.close();
  }
  const args = { service: "gmail", action: "create_draft" };
  const help = (await invoke("describe_action", args)).content[0].text;
  assert.match(help, /--to stringArray/u);
  assert.doesNotMatch(help, /oauth_token|filePath|destinationPath|show-scopes/u);
  for (const parameters of [
    { filePath: "/tmp/private" },
    { destinationPath: "/tmp/out" },
    { oauth_token: "secret" },
    { show: true },
  ]) {
    await assert.rejects(invoke("run_action", { ...args, parameters }), {
      code: "MCP_TOOL_INVALID_ARGUMENTS",
    });
  }
  await assert.rejects(invoke("run_action", { service: "auth", action: "login", parameters: {} }), {
    code: "MCP_TOOL_INVALID_ARGUMENTS",
  });
  let reviews = 0;
  const run = (options, reviewedWrite = true) =>
    invoke(
      "run_action",
      { ...args, parameters: { to: ["a@example.test", "b@example.test"] } },
      { reviewedWrite, ...options },
    );
  await assert.rejects(run({}, false), { code: "MCP_TOOL_CONFIRMATION_REQUIRED" });
  await assert.rejects(
    run(
      {
        requestApproval: async (message) => {
          assert.equal(message, "Google Workspace");
          return false;
        },
      },
      false,
    ),
    { code: "MCP_EXTERNAL_APPROVAL_DENIED" },
  );
  const allowed = await run({
    requestApproval: async (message) => {
      reviews++;
      assert.match(message, /Approve this draft/u);
      await assert.rejects(invoke("list_actions", { service: "auth" }), {
        code: "MCP_TOOL_INVALID_ARGUMENTS",
      });
      return true;
    },
  });
  assert.deepEqual(JSON.parse(allowed.content[0].text), [
    "--to=a@example.test",
    "--to=b@example.test",
  ]);
  await assert.rejects(
    run({
      requestApproval: async () => {
        reviews++;
        return false;
      },
    }),
    { code: "MCP_EXTERNAL_APPROVAL_DENIED" },
  );
  await assert.rejects(run({}), { code: "MCP_TOOL_CONFIRMATION_REQUIRED" });
  const aborted = new AbortController();
  await assert.rejects(
    run({
      signal: aborted.signal,
      requestApproval: async () => {
        aborted.abort();
        return true;
      },
    }),
    { code: "MCP_SERVER_RESULT_UNKNOWN" },
  );
  assert.equal(reviews, 2);
  assert.deepEqual(fs.readFileSync(path.join(root, "answers"), "utf8").trim().split("\n"), [
    "ALLOW_ONCE",
    "DENY_ONCE",
  ]);
  const file = await invoke("run_action", {
    service: "drive",
    action: "download_file_content",
    parameters: { fileId: "file-1" },
  });
  assert.equal(
    JSON.parse(file.content[0].text).base64Content,
    Buffer.from("hello").toString("base64"),
  );
  await assert.rejects(
    control("connector.mcp.credentials.update", {
      id,
      expectedRevision: store.revision,
      fields: { env: { TOKEN: "fake" } },
    }),
    { code: "MCP_SECRET_INVALID" },
  );
  await control("connector.mcp.remove", { id, expectedRevision: store.revision });
  assert.equal(store.list().servers.length, 0);
});
