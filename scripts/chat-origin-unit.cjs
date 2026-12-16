#!/usr/bin/env node
"use strict";

// Unit: cross-site WebSocket hijacking guards.
//
// The chat broker rides the on-disk operator identity, so only OUR page may open
// /__chatws. The federating proxy serves foreign-backend RPCs locally, so only a
// loopback page may open it. WS handshakes ignore the same-origin policy, hence
// these Origin checks are the only thing standing between a random tab and a
// fully authenticated operator channel.

const assert = require("node:assert");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { isAllowedBrowserOrigin } = require("../app/core/chat-broker");
const { isAllowedInboundOrigin } = require("../app/core/proxy-gateway");
const { startStaticServer } = require("../app/static-server");

let failed = 0;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL ${name}\n       ${err.message}`);
  }
};

function httpRequest({ port, method = "GET", reqPath = "/", headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        method,
        path: reqPath,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function main() {
  console.log("chat-broker isAllowedBrowserOrigin (self port 18799)");
  const allow = (origin) => isAllowedBrowserOrigin(origin, 18799);

  await check("no Origin header (native client) allowed", () =>
    assert.strictEqual(allow(undefined), true),
  );
  await check("our own page allowed", () =>
    assert.strictEqual(allow("http://127.0.0.1:18799"), true),
  );
  await check("localhost form of our page allowed", () =>
    assert.strictEqual(allow("http://localhost:18799"), true),
  );
  await check("ipv6 loopback form of our page allowed", () =>
    assert.strictEqual(allow("http://[::1]:18799"), true),
  );

  await check("cross-site https page refused", () =>
    assert.strictEqual(allow("https://evil.com"), false),
  );
  await check("cross-site http page refused", () =>
    assert.strictEqual(allow("http://evil.com"), false),
  );
  await check('sandboxed iframe / file:// ("null") refused', () =>
    assert.strictEqual(allow("null"), false),
  );
  await check("empty Origin refused", () => assert.strictEqual(allow(""), false));
  await check("garbage Origin refused", () => assert.strictEqual(allow("not a url"), false));
  await check("other loopback port refused (rogue local dev server)", () =>
    assert.strictEqual(allow("http://127.0.0.1:3000"), false),
  );
  await check("loopback without port refused (defaults to :80)", () =>
    assert.strictEqual(allow("http://127.0.0.1"), false),
  );
  await check("evil.com subdomain trick refused", () =>
    assert.strictEqual(allow("http://127.0.0.1.evil.com:18799"), false),
  );

  // When the port is unknown, fall back to loopback-host-only.
  await check("unknown self port → any loopback allowed", () =>
    assert.strictEqual(isAllowedBrowserOrigin("http://127.0.0.1:3000", undefined), true),
  );
  await check("unknown self port → cross-site still refused", () =>
    assert.strictEqual(isAllowedBrowserOrigin("https://evil.com", undefined), false),
  );

  console.log("\nproxy-gateway isAllowedInboundOrigin");
  await check("empty port allowlist denies browser origins", () =>
    assert.strictEqual(isAllowedInboundOrigin("http://127.0.0.1:18799", []), false),
  );
  await check("only serialized HTTP origins accepted", () => {
    for (const value of [
      "file://localhost:18799",
      "http://127.0.0.1:18799/path",
      "http://user@127.0.0.1:18799",
    ]) {
      assert.strictEqual(isAllowedInboundOrigin(value, [18799]), false);
    }
  });
  await check("native client without Origin allowed", () =>
    assert.strictEqual(isAllowedInboundOrigin(undefined, [18799]), true),
  );
  await check("configured port allowed", () =>
    assert.strictEqual(isAllowedInboundOrigin("http://127.0.0.1:18799", [18799]), true),
  );
  await check("configured dev port allowed when in allowlist", () =>
    assert.strictEqual(isAllowedInboundOrigin("http://127.0.0.1:5173", [18799, 5173]), true),
  );
  await check("unlisted loopback port refused when ports configured", () =>
    assert.strictEqual(isAllowedInboundOrigin("http://127.0.0.1:3000", [18799, 5173]), false),
  );
  await check("loopback without port refused when ports configured", () =>
    assert.strictEqual(isAllowedInboundOrigin("http://127.0.0.1", [18799]), false),
  );
  await check("cross-site refused even without configured ports", () =>
    assert.strictEqual(isAllowedInboundOrigin("https://evil.com", undefined), false),
  );
  await check("unconfigured ports fall back to loopback-host-only", () =>
    assert.strictEqual(isAllowedInboundOrigin("http://127.0.0.1:3000", undefined), true),
  );

  console.log("\nstatic-server /__api live HTTP enforcement");
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-origin-unit-"));
  const hostCalls = [];
  const hostOps = {
    openPath: async (p) => {
      hostCalls.push(["openPath", p]);
      return "";
    },
    reveal: async (p) => {
      hostCalls.push(["reveal", p]);
      return true;
    },
  };
  const registry = {
    backends: new Map(),
    chatLocalFilePath: async (id) => path.join(workDir, `${id}.txt`),
  };
  const srv = await startStaticServer(0, {
    registry,
    hostOps,
    homeDir: workDir,
    userDataRoot: workDir,
    packaged: true,
  });

  try {
    const rogueOrigin = `http://127.0.0.1:${srv.port === 59999 ? 59998 : 59999}`;
    const sameOrigin = `http://127.0.0.1:${srv.port}`;

    for (const site of ["same-origin", "none", "same-site", "cross-site", "unknown"]) {
      await check(`management request with Sec-Fetch-Site: ${site}`, async () => {
        const before = hostCalls.length;
        const allowed = site === "same-origin" || site === "none";
        const res = await httpRequest({
          port: srv.port,
          method: "POST",
          reqPath: "/__api/host/open-path",
          headers: {
            Origin: sameOrigin,
            "Sec-Fetch-Site": site,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ path: workDir }),
        });
        assert.equal(res.status, allowed ? 200 : 403);
        assert.equal(hostCalls.length, before + Number(allowed));
        hostCalls.length = before;
      });
    }
    await check("valid origin but untyped JSON is refused", async () => {
      const res = await httpRequest({
        port: srv.port,
        method: "POST",
        reqPath: "/__api/host/open-path",
        headers: { Origin: sameOrigin },
        body: JSON.stringify({ path: workDir }),
      });
      assert.equal(res.status, 415);
      assert.equal(hostCalls.length, 0);
    });

    await check(
      "cross-port POST with same-site + text/plain to /__api/host/open-path returns 403",
      async () => {
        const res = await httpRequest({
          port: srv.port,
          method: "POST",
          reqPath: "/__api/host/open-path",
          headers: {
            Host: `127.0.0.1:${srv.port}`,
            Origin: rogueOrigin,
            "Sec-Fetch-Site": "same-site",
            "Content-Type": "text/plain",
          },
          body: JSON.stringify({ path: "/tmp/inert-origin-bypass-marker" }),
        });
        assert.strictEqual(res.status, 403);
        assert.strictEqual(hostCalls.length, 0);
      },
    );

    await check(
      "cross-port POST with same-site + text/plain to /__api/inspirations/media/reveal returns 403",
      async () => {
        const res = await httpRequest({
          port: srv.port,
          method: "POST",
          reqPath: "/__api/inspirations/media/reveal?id=inert-marker",
          headers: {
            Host: `127.0.0.1:${srv.port}`,
            Origin: rogueOrigin,
            "Sec-Fetch-Site": "same-site",
            "Content-Type": "text/plain",
          },
        });
        assert.strictEqual(res.status, 403);
        assert.strictEqual(hostCalls.length, 0);
      },
    );

    await check("cross-port POST without Sec-Fetch-Site still returns 403", async () => {
      const res = await httpRequest({
        port: srv.port,
        method: "POST",
        reqPath: "/__api/host/open-path",
        headers: {
          Host: `127.0.0.1:${srv.port}`,
          Origin: rogueOrigin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ path: "/tmp/inert-origin-bypass-marker" }),
      });
      assert.strictEqual(res.status, 403);
      assert.strictEqual(hostCalls.length, 0);
    });

    await check("same-port POST with Sec-Fetch-Site: same-site returns 403", async () => {
      const res = await httpRequest({
        port: srv.port,
        method: "POST",
        reqPath: "/__api/host/open-path",
        headers: {
          Host: `127.0.0.1:${srv.port}`,
          Origin: sameOrigin,
          "Sec-Fetch-Site": "same-site",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ path: "/tmp/inert-origin-bypass-marker" }),
      });
      assert.strictEqual(res.status, 403);
      assert.strictEqual(hostCalls.length, 0);
    });

    await check(
      "same-port POST with Content-Type: text/plain returns 415 without invoking hostOps",
      async () => {
        const res = await httpRequest({
          port: srv.port,
          method: "POST",
          reqPath: "/__api/host/open-path",
          headers: {
            Host: `127.0.0.1:${srv.port}`,
            Origin: sameOrigin,
            "Sec-Fetch-Site": "same-origin",
            "Content-Type": "text/plain",
          },
          body: JSON.stringify({ path: "/tmp/inert-origin-bypass-marker" }),
        });
        assert.strictEqual(res.status, 415);
        assert.strictEqual(hostCalls.length, 0);
      },
    );

    await check(
      "same-port POST with same-origin + application/json succeeds on /__api/host/open-path",
      async () => {
        const res = await httpRequest({
          port: srv.port,
          method: "POST",
          reqPath: "/__api/host/open-path",
          headers: {
            Host: `127.0.0.1:${srv.port}`,
            Origin: sameOrigin,
            "Sec-Fetch-Site": "same-origin",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ path: workDir }),
        });
        assert.strictEqual(res.status, 200);
        assert.deepStrictEqual(hostCalls[hostCalls.length - 1], [
          "openPath",
          fs.realpathSync(workDir),
        ]);
      },
    );

    await check(
      "same-port POST with same-origin succeeds on /__api/inspirations/media/reveal",
      async () => {
        const res = await httpRequest({
          port: srv.port,
          method: "POST",
          reqPath: "/__api/inspirations/media/reveal?id=ok-marker",
          headers: {
            Host: `127.0.0.1:${srv.port}`,
            Origin: sameOrigin,
            "Sec-Fetch-Site": "same-origin",
            "Content-Type": "application/json",
          },
        });
        assert.strictEqual(res.status, 200);
        assert.deepStrictEqual(hostCalls[hostCalls.length - 1], [
          "reveal",
          path.join(workDir, "ok-marker.txt"),
        ]);
      },
    );

    await check(
      "native client without Origin or Sec-Fetch-Site succeeds on /__api/host/open-path",
      async () => {
        const before = hostCalls.length;
        const res = await httpRequest({
          port: srv.port,
          method: "POST",
          reqPath: "/__api/host/open-path",
          headers: {
            Host: `127.0.0.1:${srv.port}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ path: workDir }),
        });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(hostCalls.length, before + 1);
      },
    );

    await check(
      "native client without Origin is still refused on hasShoggothMutationOrigin route",
      async () => {
        const before = hostCalls.length;
        const res = await httpRequest({
          port: srv.port,
          method: "POST",
          reqPath: "/__api/inspirations/media/reveal?id=no-origin",
          headers: {
            Host: `127.0.0.1:${srv.port}`,
            "Content-Type": "application/json",
          },
        });
        assert.strictEqual(res.status, 403);
        assert.strictEqual(hostCalls.length, before);
      },
    );
  } finally {
    await srv.close();
    fs.rmSync(workDir, { recursive: true, force: true });
  }

  console.log(
    failed === 0 ? "\nchat-origin-unit: all passed" : `\nchat-origin-unit: ${failed} FAILED`,
  );
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
