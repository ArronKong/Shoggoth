"use strict";

const { spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { randomUUID, createHash } = require("node:crypto");
const path = require("node:path");
const { fail } = require("./condition-watch-protocol");
const { validateOfficialSkillBridgeLaunch } = require("./official-skill-mcp-launch");
const { validatePayload } = require("./official-skill-mcp-bridge");
const { commandEnvironment } = require("./official-skill-runtime");
const run = promisify(execFile);
const { socketKinds, directoryKinds } = require("./connector-event-watch");
const { openWatchSocket } = require("./connector-watch-websocket");

function streamLines(spec, argv, signal, onLine, ready) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(spec.bin, argv, {
      cwd: spec.cwd,
      env: spec.env,
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
    });
    let pending = "",
      marker = "",
      failure,
      force;
    const stop = () => {
      child.kill("SIGTERM");
      force ??= setTimeout(() => child.kill("SIGKILL"), 1500);
      force.unref();
    };
    signal.addEventListener("abort", stop, { once: true });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      marker = (marker + chunk).slice(-2048);
      if (/\bready\b/iu.test(marker)) ready();
    });
    child.stdout.on("data", (chunk) => {
      if (signal.aborted || failure) return;
      pending += chunk;
      let end;
      try {
        // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
        while ((end = pending.indexOf("\n")) >= 0) {
          if (end > 512 * 1024) throw new Error();
          const line = pending.slice(0, end).trim();
          pending = pending.slice(end + 1);
          if (!line) continue;
          const data = JSON.parse(line);
          if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
          onLine(data);
          ready();
        }
        if (Buffer.byteLength(pending) > 512 * 1024) throw new Error();
      } catch {
        failure = new Error("Connector event stream interrupted");
        stop();
      }
    });
    child.on("error", (e) => {
      failure = e;
    });
    child.on("close", () => {
      signal.removeEventListener("abort", stop);
      clearTimeout(force);
      if (signal.aborted) resolve();
      else reject(failure ?? new Error("Connector event stream ended"));
    });
    // The official mail CLI silently waits in a long poll after an authenticated +me.
    if (spec.provider === "agently-mail") child.once("spawn", ready);
  });
}

class ConnectorWatchStreams {
  constructor({ paths, store, manager, lark, env = process.env }) {
    Object.assign(this, { paths, store, manager, lark, env });
    this.active = new Map();
    this.closing = new Set();
  }
  async #cli(row, signal) {
    if (row.provider === "lark-cli") {
      const installation = this.lark.agentInstallation();
      const info = await this.lark.agentConnector();
      if (info?.accountState !== "authorized" || info.toolsAvailable !== true)
        fail("WATCH_CONNECTOR_SETUP");
      return {
        bin: installation.cliPath,
        env: this.lark.setup.env,
        cwd: this.paths.homeDir,
        provider: row.provider,
      };
    }
    const transport = this.store.getPrivate(row.serverId)?.transport;
    const spec = validateOfficialSkillBridgeLaunch(transport?.command, transport?.args, {
      paths: this.paths,
    });
    if (spec.provider !== "agently-mail") fail("WATCH_CONNECTOR_SETUP");
    const manifest = validatePayload(spec.provider, spec.root, spec.home);
    if (!manifest.files.some((file) => file.path === "runtime/agently-cli"))
      fail("WATCH_CONNECTOR_SETUP");
    const namespace =
      "shoggoth-" + createHash("sha256").update(spec.root).digest("hex").slice(0, 32);
    const env = commandEnvironment(
      spec.provider,
      spec.home,
      this.env,
      {
        AGENTLY_WORKSPACE: namespace,
        AGENTLY_DISABLE_TELEMETRY: "1",
        AGENTLY_CLI_NO_UPDATE_NOTIFIER: "1",
      },
      true,
    );
    const result = {
      bin: path.join(spec.root, "runtime/agently-cli"),
      env,
      cwd: spec.home,
      provider: row.provider,
    };
    const me = await run(result.bin, ["+me"], {
      cwd: result.cwd,
      env,
      signal,
      timeout: 12_000,
      maxBuffer: 128 * 1024,
    });
    if (!JSON.parse(me.stdout)?.data?.aliases?.some((a) => a.email === row.resource))
      fail("WATCH_CONNECTOR_SETUP");
    return result;
  }
  async #larkEvents(spec, signal) {
    const { stdout } = await run(spec.bin, ["event", "list", "--json"], {
      cwd: spec.cwd,
      env: spec.env,
      signal,
      timeout: 5000,
      maxBuffer: 2 * 1024 * 1024,
    });
    return JSON.parse(stdout)
      .filter((e) => e.subscription_type === "event" && /^[a-z][a-z0-9_.]{1,100}$/u.test(e.key))
      .map((e) => ({
        slug: e.key.replaceAll(".", "_").toUpperCase(),
        key: e.key,
        fields: Object.keys(e.resolved_output_schema?.properties ?? {}).slice(0, 30),
      }));
  }
  directoryIdentity(row, signal) {
    return require("./connector-watch-directory").authorizedDirectory(
      row,
      this.manager,
      this.paths,
      signal,
    );
  }
  async catalog(row, signal) {
    if (directoryKinds.includes(row.provider)) {
      if ((await this.directoryIdentity(row, signal)) !== row.dirIdentity)
        fail("WATCH_SOURCE_DENIED");
      return [{ slug: "FILE_CHANGED", fields: ["name", "change"] }];
    }
    if (socketKinds.includes(row.provider)) {
      await openWatchSocket(row, this.store.getPrivate(row.serverId), { signal, probe: true });
      return [
        {
          slug: row.provider === "tessie" ? "VEHICLE_TELEMETRY" : "STATE_CHANGED",
          fields:
            row.provider === "tessie"
              ? ["vin", "createdAt"]
              : ["entity_id", "new_state.state", "old_state.state"],
        },
      ];
    }
    if (row.provider === "mcp-resource") {
      if (!(await this.manager.resourceChannel(row.serverId, row.resource, { signal })))
        fail("WATCH_CONNECTOR_EVENT");
      return [{ slug: "RESOURCE_UPDATED" }];
    }
    const spec = await this.#cli(row, signal);
    return row.provider === "lark-cli"
      ? this.#larkEvents(spec, signal)
      : [
          {
            slug: "NEW_MAIL",
            fields: [
              "message.subject",
              "message.from.email",
              "message.message_id",
              "message.created_at",
            ],
          },
        ];
  }
  async #listen({ row, slug, deliver }, signal, ready) {
    if (directoryKinds.includes(row.provider)) {
      if ((await this.directoryIdentity(row, signal)) !== row.dirIdentity)
        fail("WATCH_SOURCE_DENIED");
      return require("./connector-watch-directory").watchDirectory(row, signal, ready, deliver);
    }
    if (socketKinds.includes(row.provider))
      return openWatchSocket(row, this.store.getPrivate(row.serverId), { signal, ready, deliver });
    if (row.provider === "mcp-resource") {
      await this.manager.resourceChannel(row.serverId, row.resource, {
        signal,
        ready,
        onUpdate: (data) => deliver({ id: randomUUID(), data }),
      });
      return;
    }
    const spec = await this.#cli(row, signal);
    let argv = ["message", "+watch", "--msg-format", "full"];
    if (row.provider === "lark-cli") {
      const entry = (await this.#larkEvents(spec, signal)).find((e) => e.slug === slug);
      if (!entry) fail("WATCH_CONNECTOR_EVENT");
      argv = ["event", "consume", entry.key];
    }
    await streamLines(
      spec,
      argv,
      signal,
      (data) => {
        if (row.provider === "lark-cli" && row.resource && data.tenant_key !== row.resource) return;
        const id = row.provider === "agently-mail" ? data.message?.message_id : data.event_id;
        if (id != null && typeof id !== "string") fail("WATCH_SOURCE_INVALID");
        if (row.provider === "agently-mail" && !id) return;
        deliver({ id: id ?? randomUUID(), data });
      },
      ready,
    );
  }
  receiving(id) {
    return this.active.get(id)?.ready === true;
  }
  sync(targets) {
    for (const [id, item] of this.active)
      if (targets.get(id)?.row !== item.row) {
        this.active.delete(id);
        item.controller.abort();
        clearTimeout(item.timer);
      }
    for (const [id, target] of targets) {
      if (this.active.has(id)) continue;
      const item = {
        row: target.row,
        controller: new AbortController(),
        ready: false,
        delay: 1000,
      };
      this.active.set(id, item);
      const connect = () => {
        if (item.controller.signal.aborted) return;
        const promise = this.#listen(target, item.controller.signal, () => {
          item.ready = true;
          item.delay = 1000;
        })
          .catch(() => {})
          .finally(() => {
            this.closing.delete(promise);
            item.ready = false;
            if (item.controller.signal.aborted) return;
            item.timer = setTimeout(connect, item.delay);
            item.timer.unref();
            item.delay = Math.min(item.delay * 2, 120_000);
          });
        this.closing.add(promise);
      };
      connect();
    }
  }
  async close() {
    this.sync(new Map());
    await Promise.allSettled([...this.closing]);
  }
}
module.exports = { ConnectorWatchStreams, streamLines };
