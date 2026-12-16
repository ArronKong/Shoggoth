#!/usr/bin/env node
"use strict";
// Render-only acceptance host. It proxies the disposable product byte-for-byte.
// The original product CSP stays unchanged; ONLY this host's HTML copy permits
// same-origin framing. Parent-owned JS reads child layout; no child DOM mutation.
const http = require("node:http"),
  fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto"),
  assert = require("node:assert/strict");
const FRAME_PREFIX = "/__render";
function loopback(raw) {
  const u = new URL(raw);
  if (u.protocol !== "http:" || u.hostname !== "127.0.0.1" || u.username || u.password)
    throw Error("OWNED_LOOPBACK_REQUIRED");
  return u;
}
async function startRenderHost(infoPath) {
  const info = JSON.parse(fs.readFileSync(infoPath, "utf8"));
  if (
    info.disposable !== true ||
    !info.root?.startsWith("/private/tmp/shg-insp-") ||
    !fs.existsSync(info.root)
  )
    throw Error("DISPOSABLE_PRODUCT_REQUIRED");
  const product = loopback(info.productUrl),
    control = loopback(info.controlUrl),
    snapshot = await (await fetch(`${control.origin}/control/state`)).json();
  if (!snapshot.disposable || snapshot.productUrl !== info.productUrl)
    throw Error("FIXTURE_IDENTITY_MISMATCH");
  const original = await fetch(product.origin),
    originalBytes = Buffer.from(await original.arrayBuffer()),
    originalCsp = original.headers.get("content-security-policy");
  if (!originalCsp?.includes("frame-ancestors 'none'")) throw Error("ORIGINAL_CSP_UNEXPECTED");
  const sourceSha256 = crypto.createHash("sha256").update(originalBytes).digest("hex"),
    sockets = new Set(),
    reports = [];
  let origin;
  const script = `const frame=document.getElementById('product'),metrics=document.getElementById('metrics'),history=document.getElementById('saved');let last=null;const n=value=>Math.round(value*100)/100;
function inspect(){try{const win=frame.contentWindow,doc=frame.contentDocument,root=doc.documentElement,scroll=doc.scrollingElement||root,vw=win.innerWidth;const controls=[...doc.querySelectorAll('input,textarea,select,button,[role="dialog"]')].filter(el=>{const r=el.getBoundingClientRect(),s=win.getComputedStyle(el);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none';});const overflow=controls.map(el=>{const r=el.getBoundingClientRect();return {tag:el.tagName.toLowerCase(),role:el.getAttribute('role')||'',type:el.getAttribute('type')||'',left:n(r.left),right:n(r.right),width:n(r.width)};}).filter(r=>r.left< -1||r.right>vw+1);last={kind:'responsive-render-fixture',observedAt:new Date().toISOString(),sourceSha256:${JSON.stringify(sourceSha256)},locationHash:win.location.hash,frameInnerWidth:vw,frameInnerHeight:win.innerHeight,visualViewportWidth:win.visualViewport?win.visualViewport.width:null,dpr:win.devicePixelRatio,narrow680:win.matchMedia('(max-width: 680px)').matches,theme:root.dataset.theme||null,lang:root.lang,documentClientWidth:root.clientWidth,documentScrollWidth:scroll.scrollWidth,bodyScrollWidth:doc.body?.scrollWidth||0,renderedControls:controls.length,dialogCount:doc.querySelectorAll('[role="dialog"]').length,overflowControls:overflow,readyState:doc.readyState};metrics.textContent=JSON.stringify(last,null,2);}catch(error){metrics.textContent='Waiting for same-origin product frame: '+error.message;}}
const reset=()=>{const route=document.getElementById('route').value;frame.src='/#/'+route;};document.getElementById('width').addEventListener('change',event=>{frame.style.width=event.target.value+'px';inspect();});document.getElementById('height').addEventListener('change',event=>{frame.style.height=event.target.value+'px';inspect();});document.getElementById('frame-top').addEventListener('click',()=>document.getElementById('frame-wrap').scrollIntoView({block:'start',behavior:'auto'}));document.getElementById('route').addEventListener('change',reset);document.getElementById('reload').addEventListener('click',()=>{frame.contentWindow.location.reload();});document.getElementById('appearance').addEventListener('submit',async event=>{event.preventDefault();const body=Object.fromEntries(new FormData(event.target)),response=await fetch('/__render/appearance',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});if(!response.ok){history.textContent='Appearance request failed';return;}frame.contentWindow.location.reload();});document.getElementById('save').addEventListener('click',async()=>{inspect();if(!last||last.renderedControls===0){history.textContent='No rendered controls yet; observation not saved.';return;}const response=await fetch('/__render/evidence',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(last)});history.textContent=JSON.stringify(await response.json());});frame.addEventListener('load',inspect);setInterval(inspect,700);reset();`;
  const shell = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Responsive render fixture — not product shell viewport</title><style>body{margin:16px;font:14px system-ui;color:#20242b;background:#fafafa}h1{font-size:19px}.warning{padding:12px;border:2px solid #ac7d28;background:#fff7df;max-width:1050px}button,select{font:inherit;padding:7px;margin:3px}form{display:inline-block}#frame-wrap{overflow:auto;max-width:100%;border:1px solid #888;margin:16px 0;background:#ddd}iframe{display:block;border:0;width:390px;height:600px;background:white}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#eee;padding:12px;max-width:1050px}.controls{display:flex;gap:12px;flex-wrap:wrap;align-items:center}</style><h1>Responsive-render fixture · 响应式渲染夹具</h1><p class="warning">This is a real browser iframe viewport running unchanged compiled product HTML/JS/CSS through an owned loopback proxy. It is <strong>not</strong> a resized Codex IAB shell, a native device, or proof of the production frame policy. The original product response still has <code>frame-ancestors 'none'</code>; only this test host allows its own frame. Product Service/Backend/REST responses are forwarded, not mocked. Parent metrics only read layout; they never read input values or alter the child DOM. Theme/locale changes apply only to the disposable fixture config.</p><p>Original compiled HTML SHA-256: <code>${sourceSha256}</code></p><div class="controls"><label>Actual iframe CSS width <select id="width"><option>390</option><option>680</option><option>1100</option></select></label><label>Actual iframe CSS height <select id="height"><option>600</option><option>900</option></select></label><button id="frame-top">Scroll frame top for screenshot</button><label>Product route <select id="route"><option value="connectors">Connectors</option><option value="agents">Agents</option><option value="chat">Chat</option></select></label><button id="reload">Reload product frame</button><button id="save">Save current DOM observation</button><form id="appearance"><label>Theme <select name="theme"><option>light</option><option>dark</option></select></label><label>Language <select name="locale"><option value="zh-CN">简体中文</option><option value="en">English</option></select></label><button>Apply disposable appearance + reload</button></form></div><p id="saved" aria-live="polite"></p><div id="frame-wrap"><iframe id="product" title="Real product responsive-render fixture"></iframe></div><h2>Read-only DOM evidence</h2><p>Document overflow and control bounds are observations, not an automatic pass. Check the screenshot and scroll/focus behavior. The outer wrapper may scroll to view the 1100px frame; this is distinct from overflow inside the product.</p><pre id="metrics" aria-live="polite">Waiting for product render…</pre><script src="/__render/observer.js"></script></html>`;
  const json = (res, status, value) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(value));
  };
  const read = async (req) => {
    let value = "";
    for await (const bytes of req) {
      value += bytes;
      if (Buffer.byteLength(value) > 32768) throw Error("BODY_TOO_LARGE");
    }
    return JSON.parse(value);
  };
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, origin);
      if (url.pathname === FRAME_PREFIX || url.pathname === FRAME_PREFIX + "/") {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "content-security-policy":
            "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        });
        return res.end(shell);
      }
      if (url.pathname === FRAME_PREFIX + "/observer.js") {
        res.writeHead(200, {
          "content-type": "application/javascript",
          "cache-control": "no-store",
        });
        return res.end(script);
      }
      if (url.pathname === FRAME_PREFIX + "/reports")
        return json(res, 200, { sourceSha256, originalProductCsp: originalCsp, items: reports });
      if (url.pathname.startsWith(FRAME_PREFIX + "/")) {
        if (req.method !== "POST" || req.headers.origin !== origin)
          return json(res, 403, { error: "RENDER_ORIGIN_REQUIRED" });
        const value = await read(req);
        if (url.pathname === FRAME_PREFIX + "/appearance") {
          if (
            Object.keys(value).sort().join(",") !== "locale,theme" ||
            !["light", "dark"].includes(value.theme) ||
            !["zh-CN", "en"].includes(value.locale)
          )
            return json(res, 400, { error: "INVALID_APPEARANCE" });
          const response = await fetch(`${control.origin}/control/appearance`, {
            method: "POST",
            headers: { Origin: control.origin, "content-type": "application/json" },
            body: JSON.stringify(value),
          });
          return json(res, response.status, { updated: response.ok });
        }
        if (url.pathname === FRAME_PREFIX + "/evidence") {
          const keys = [
            "kind",
            "observedAt",
            "sourceSha256",
            "locationHash",
            "frameInnerWidth",
            "frameInnerHeight",
            "visualViewportWidth",
            "dpr",
            "narrow680",
            "theme",
            "lang",
            "documentClientWidth",
            "documentScrollWidth",
            "bodyScrollWidth",
            "renderedControls",
            "dialogCount",
            "overflowControls",
            "readyState",
          ];
          if (
            Object.keys(value).length !== keys.length ||
            Object.keys(value).some((key) => !keys.includes(key)) ||
            value.sourceSha256 !== sourceSha256 ||
            value.kind !== "responsive-render-fixture" ||
            !Array.isArray(value.overflowControls) ||
            value.overflowControls.length > 100 ||
            ![390, 680, 1100].includes(value.frameInnerWidth)
          )
            return json(res, 400, { error: "INVALID_OBSERVATION" });
          if (reports.length >= 64) reports.shift();
          reports.push(value);
          return json(res, 200, { saved: reports.length, fixtureOnly: true });
        }
        return json(res, 404, { error: "NOT_FOUND" });
      }
      if (!["GET", "HEAD"].includes(req.method) && req.headers.origin !== origin)
        return json(res, 403, { error: "RENDER_ORIGIN_REQUIRED" });
      const proxy = http.request(
        new URL(req.url, product.origin),
        {
          method: req.method,
          headers: {
            ...req.headers,
            host: product.host,
            ...(!["GET", "HEAD"].includes(req.method) ? { origin: product.origin } : {}),
          },
        },
        (upstream) => {
          const headers = { ...upstream.headers };
          if (String(headers["content-type"] || "").includes("text/html"))
            headers["content-security-policy"] = String(
              headers["content-security-policy"] || originalCsp,
            ).replace(/frame-ancestors 'none'/u, "frame-ancestors 'self'");
          headers["x-responsive-render-fixture"] = "true";
          res.writeHead(upstream.statusCode, headers);
          upstream.pipe(res);
        },
      );
      proxy.on("error", () => {
        if (!res.headersSent) json(res, 502, { error: "PRODUCT_PROXY_UNAVAILABLE" });
        else res.destroy();
      });
      req.pipe(proxy);
    } catch {
      if (!res.headersSent) json(res, 400, { error: "INVALID_RENDER_REQUEST" });
      else res.destroy();
    }
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("upgrade", (req, socket, head) => {
    if (req.headers.origin !== origin) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const proxy = http.request(new URL(req.url, product.origin), {
      method: req.method,
      headers: { ...req.headers, host: product.host, origin: product.origin },
    });
    proxy.on("upgrade", (response, upstream, upstreamHead) => {
      sockets.add(upstream);
      upstream.on("close", () => sockets.delete(upstream));
      socket.write(
        `HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\n` +
          Object.entries(response.headers)
            .flatMap(([key, value]) =>
              Array.isArray(value)
                ? value.map((item) => `${key}: ${item}\r\n`)
                : [`${key}: ${value}\r\n`],
            )
            .join("") +
          "\r\n",
      );
      if (head.length) upstream.write(head);
      if (upstreamHead.length) socket.write(upstreamHead);
      upstream.pipe(socket);
      socket.pipe(upstream);
      upstream.on("error", () => socket.destroy());
      socket.on("error", () => upstream.destroy());
    });
    proxy.on("error", () => socket.destroy());
    proxy.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  const close = async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  };
  return {
    url: origin + FRAME_PREFIX,
    reportsUrl: origin + FRAME_PREFIX + "/reports",
    productOrigin: product.origin,
    sourceSha256,
    close,
  };
}
module.exports = { startRenderHost };
if (require.main === module) {
  const info = process.argv[2];
  if (!info)
    throw Error(
      "Usage: node mcp-connector-responsive-render.cjs <acceptance-info.json> [output-info.json]",
    );
  startRenderHost(info)
    .then(async (host) => {
      if (process.argv.includes("--smoke")) {
        try {
          const direct = await fetch(host.productOrigin),
            proxied = await fetch(new URL("/", host.url));
          assert.ok(
            direct.headers.get("content-security-policy").includes("frame-ancestors 'none'"),
          );
          assert.ok(
            proxied.headers.get("content-security-policy").includes("frame-ancestors 'self'"),
          );
          assert.deepEqual(
            Buffer.from(await direct.arrayBuffer()),
            Buffer.from(await proxied.arrayBuffer()),
          );
          assert.ok(
            (await (await fetch(host.url)).text()).includes("Parent metrics only read layout"),
          );
          assert.equal(
            (
              await fetch(new URL("/__api/connectors/mcp/verify", host.url), {
                method: "POST",
                headers: { Origin: "https://foreign.example", "content-type": "application/json" },
                body: "{}",
              })
            ).status,
            403,
          );
          console.log(
            "PASS responsive-render fixture proxy: compiled HTML byte equality and original product CSP preserved; no browser rendering claimed",
          );
        } finally {
          await host.close();
        }
        return;
      }
      const publicInfo = {
        url: host.url,
        reportsUrl: host.reportsUrl,
        productOrigin: host.productOrigin,
        sourceSha256: host.sourceSha256,
        kind: "responsive-render-fixture",
      };
      if (process.argv[3])
        fs.writeFileSync(process.argv[3], JSON.stringify(publicInfo), { mode: 0o600 });
      console.log(JSON.stringify(publicInfo));
      const stop = async () => {
        await host.close();
        process.exit(0);
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    })
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
