"use strict";

const crypto = require("node:crypto");
const { webhookProviders } = require("./connector-watch-providers");

const error = (status) => Object.assign(new Error("Connector webhook"), { status });
const requireValue = (ok, status = 401) => {
  if (!ok) throw error(status);
};
const object = (value) => !!value && typeof value === "object" && !Array.isArray(value);
function equal(a, b) {
  if (
    typeof a !== "string" ||
    typeof b !== "string" ||
    !a ||
    !b ||
    a.length > 8192 ||
    b.length > 8192
  )
    return false;
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
const hash = (raw) => crypto.createHash("sha256").update(raw).digest("hex");
const sign = (secret, raw, { algo = "sha256", encoding = "hex", prefix = "", suffix = "" } = {}) =>
  crypto.createHmac(algo, secret).update(prefix).update(raw).update(suffix).digest(encoding);
const fresh = (millis, now, window = 300_000) =>
  Number.isFinite(millis) && Math.abs(millis - now) <= window;
const echo = (value, json = false) => ({
  status: 200,
  type: json ? "application/json" : "text/plain; charset=utf-8",
  body: json ? JSON.stringify(value) : value,
});
const ack = { status: 200 };
const safeId = (value) => typeof value === "string" && value.length > 0 && value.length < 512;
const publicKeyCaches = new WeakMap();
async function publicKeys(url, now, fetchImpl) {
  let cache = publicKeyCaches.get(fetchImpl);
  if (!cache) {
    cache = new Map();
    publicKeyCaches.set(fetchImpl, cache);
  }
  let cached = cache.get(url);
  if (!cached || cached.until < now) {
    const response = await fetchImpl(url, { redirect: "error", signal: AbortSignal.timeout(5000) });
    requireValue(response.ok, 503);
    const { keys } = await response.json();
    requireValue(Array.isArray(keys) && keys.length < 64, 503);
    const seconds = Number(response.headers.get("cache-control")?.match(/max-age=(\d+)/u)?.[1]);
    cached = { keys, until: now + Math.min(seconds || 60, 3600) * 1000 };
    cache.set(url, cached);
  }
  return cached.keys;
}
async function verifyGoogle(token, route, now, fetchImpl) {
  const parts = token?.match(/^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/u);
  requireValue(parts && token.length < 8192);
  let h, p;
  try {
    h = JSON.parse(Buffer.from(parts[1], "base64url"));
    p = JSON.parse(Buffer.from(parts[2], "base64url"));
  } catch {
    throw error(401);
  }
  requireValue(
    h?.alg === "RS256" &&
      safeId(h.kid) &&
      ["accounts.google.com", "https://accounts.google.com"].includes(p?.iss) &&
      p.aud === route.audience &&
      p.email === route.principal &&
      p.email_verified === true &&
      Number.isSafeInteger(p.iat) &&
      p.iat * 1000 <= now + 60_000 &&
      Number.isSafeInteger(p.exp) &&
      p.exp * 1000 > now,
  );
  const keys = await publicKeys("https://www.googleapis.com/oauth2/v3/certs", now, fetchImpl);
  const jwk = keys.find((k) => k.kid === h.kid && k.kty === "RSA");
  requireValue(
    jwk &&
      crypto.verify(
        "RSA-SHA256",
        Buffer.from(parts[1] + "." + parts[2]),
        crypto.createPublicKey({ key: jwk, format: "jwk" }),
        Buffer.from(parts[3], "base64url"),
      ),
  );
}

// The route key is a dedicated unguessable callback per subscription. Provider signing
// credentials, handshakes and tenant filters never enter chat or the watch database.
async function decodeWebhook(
  route,
  { method, query, headers: h, raw },
  now,
  { saveSecret, fetchImpl = fetch },
) {
  const spec = webhookProviders[route.provider],
    { auth } = spec,
    secret = route.secret;
  if (auth === "dropbox" && method === "GET") {
    const c = query.get("challenge");
    requireValue(typeof c === "string" && /^[\w-]{1,128}$/u.test(c), 400);
    return echo(c);
  }
  if (auth === "evernote") {
    requireValue(method === "GET", 405);
    const data = Object.fromEntries(
      ["userId", "guid", "notebookGuid", "reason"]
        .filter((k) => query.has(k))
        .map((k) => [k, query.get(k)]),
    );
    requireValue(
      data.userId === route.resource &&
        safeId(data.notebookGuid) &&
        /^(?:business_)?(?:notebook_)?(?:create|update)$/u.test(data.reason),
    );
    return { ...ack, events: [{ slug: "NEW_EVENT", id: crypto.randomUUID(), data }] };
  }
  if (auth === "strava" && method === "GET") {
    requireValue(
      query.get("hub.mode") === "subscribe" &&
        equal(query.get("hub.verify_token"), secret) &&
        safeId(query.get("hub.challenge")),
    );
    return echo({ "hub.challenge": query.get("hub.challenge") }, true);
  }
  if (auth === "withings") {
    if (method === "HEAD") return ack;
    requireValue(method === "POST", 405);
    const data = Object.fromEntries(new URLSearchParams(raw.toString("utf8")));
    requireValue(data.userid === route.resource && /^\d{1,5}$/u.test(data.appli ?? ""));
    return { ...ack, events: [{ slug: "NEW_EVENT", id: hash(raw), data }] };
  }
  requireValue(method === "POST", 405);
  if (auth === "graph" && query.has("validationToken")) {
    const token = query.get("validationToken");
    requireValue(safeId(token), 400);
    return echo(token);
  }
  if (auth === "asana" && h["x-hook-secret"]) {
    const s = h["x-hook-secret"];
    requireValue(/^[!-~]{16,256}$/u.test(s) && (!secret || equal(s, secret)));
    if (!secret) await saveSecret(s);
    return { ...ack, headers: { "x-hook-secret": s } };
  }
  if (auth === "google" && !route.principal) {
    requireValue(
      equal(h["x-goog-channel-token"], secret) &&
        h["x-goog-channel-id"] === route.resource &&
        safeId(h["x-goog-resource-id"]) &&
        /^\d{1,24}$/u.test(h["x-goog-message-number"] ?? ""),
    );
    if (h["x-goog-resource-state"] === "sync") return ack;
    return {
      ...ack,
      events: [
        {
          slug: "NEW_EVENT",
          id: h["x-goog-resource-id"] + "." + h["x-goog-message-number"],
          data: {
            resourceId: h["x-goog-resource-id"],
            state: h["x-goog-resource-state"],
            messageNumber: h["x-goog-message-number"],
          },
        },
      ],
    };
  }
  if (auth === "google") await verifyGoogle(h.authorization, route, now, fetchImpl);
  let body;
  if (auth === "canva") {
    // Consume only a notification whose bytes verify with Canva's own Ed25519
    // key set. A detached signature authenticates the body; for compact JWS the
    // notification is taken exclusively from the signed payload.
    const parse = (bytes) => {
      try {
        return JSON.parse(bytes);
      } catch {
        return null;
      }
    };
    const json = parse(raw),
      rawText = raw.toString("utf8");
    const candidates = [
      rawText,
      json?.token,
      json?.signed_payload,
      ...Object.entries(h)
        .filter(([name]) => /signature|^authorization$|^x-canva-/iu.test(name))
        .map(([, value]) => value),
    ];
    const compact = candidates
      .map(
        (s) =>
          typeof s === "string" &&
          s.replace(/^Bearer /u, "").match(/^([\w-]+)\.([\w-]+)\.([\w-]+)$/u),
      )
      .find(Boolean);
    let bytes = raw,
      sig,
      kid,
      notification = json;
    if (compact) {
      const header = parse(Buffer.from(compact[1], "base64url"));
      requireValue(header?.alg === "EdDSA" && safeId(header.kid));
      kid = header.kid;
      sig = Buffer.from(compact[3], "base64url");
      bytes = Buffer.from(compact[1] + "." + compact[2]);
      const payload = parse(Buffer.from(compact[2], "base64url"));
      notification = payload?.notification ?? payload;
    } else {
      const value = candidates
        .slice(3)
        .find(
          (s) => typeof s === "string" && /^(?:[0-9a-f]{128}|[A-Za-z0-9_+/-]{86}={0,2})$/iu.test(s),
        );
      requireValue(value);
      sig = Buffer.from(value, /^[0-9a-f]{128}$/iu.test(value) ? "hex" : "base64url");
    }
    requireValue(sig.length === 64 && safeId(notification?.id) && object(notification.content));
    const keys = await publicKeys("https://api.canva.com/rest/v1/connect/keys", now, fetchImpl);
    requireValue(
      keys.some(
        (k) =>
          (!kid || k.kid === kid) &&
          k.kty === "OKP" &&
          k.crv === "Ed25519" &&
          crypto.verify(null, bytes, crypto.createPublicKey({ key: k, format: "jwk" }), sig),
      ),
    );
    body = notification;
  } else {
    try {
      body = JSON.parse(raw);
    } catch {
      throw error(400);
    }
  }
  requireValue(object(body) || Array.isArray(body), 400);
  if (auth === "notion" && safeId(body.verification_token) && !h[spec.header]) {
    requireValue(!secret || equal(body.verification_token, secret));
    if (!secret) await saveSecret(body.verification_token);
    return ack;
  }
  if (auth === "challenge-url" && safeId(body.challenge))
    return echo({ challenge: body.challenge }, true);
  if (auth === "higgsfield") {
    // The registered callback is a wake-up. Only authenticated, read-only data
    // from the configured official job endpoint can become watch evidence.
    requireValue(body.request_id === route.resource && /^[a-f0-9-]{36}$/iu.test(route.resource));
    const response = await fetchImpl(
      "https://api.higgsfield.ai/requests/" + route.resource + "/status",
      {
        redirect: "error",
        headers: { authorization: "Key " + secret },
        signal: AbortSignal.timeout(8000),
      },
    );
    requireValue(response.ok, 503);
    body = await response.json();
    requireValue(body?.request_id === route.resource, 503);
    if (!["completed", "failed", "nsfw", "canceled", "cancelled"].includes(body.status)) return ack;
    return {
      ...ack,
      events: [{ slug: "NEW_EVENT", id: route.resource + "." + body.status, data: body }],
    };
  } else if (auth === "plaid") {
    const parts = h["plaid-verification"]?.match(/^([\w-]+)\.([\w-]+)\.([\w-]+)$/u);
    requireValue(parts && body.item_id === route.resource);
    let header, claims;
    try {
      header = JSON.parse(Buffer.from(parts[1], "base64url"));
      claims = JSON.parse(Buffer.from(parts[2], "base64url"));
    } catch {
      throw error(401);
    }
    requireValue(
      header.alg === "ES256" &&
        safeId(header.kid) &&
        fresh(claims.iat * 1000, now) &&
        equal(claims.request_body_sha256, hash(raw)),
    );
    const response = await fetchImpl("https://production.plaid.com/webhook_verification_key/get", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_id: route.principal, secret, key_id: header.kid }),
    });
    requireValue(response.ok, response.status >= 500 ? 503 : 401);
    const { key } = await response.json();
    requireValue(
      key?.kid === header.kid &&
        key.kty === "EC" &&
        key.crv === "P-256" &&
        !key.expired_at &&
        crypto.verify(
          "sha256",
          Buffer.from(parts[1] + "." + parts[2]),
          { key: crypto.createPublicKey({ key, format: "jwk" }), dsaEncoding: "ieee-p1363" },
          Buffer.from(parts[3], "base64url"),
        ),
    );
  } else if (auth === "fal") {
    const rid = h["x-fal-webhook-request-id"],
      uid = h["x-fal-webhook-user-id"],
      t = h["x-fal-webhook-timestamp"],
      sig = h["x-fal-webhook-signature"];
    requireValue(
      safeId(rid) &&
        uid === route.resource &&
        fresh(Number(t) * 1000, now) &&
        /^[0-9a-f]{128}$/iu.test(sig ?? ""),
    );
    const msg = Buffer.from([rid, uid, t, hash(raw)].join("\n")),
      ed = await publicKeys("https://rest.fal.ai/.well-known/jwks.json", now, fetchImpl);
    requireValue(
      ed.some(
        (key) =>
          key.kty === "OKP" &&
          key.crv === "Ed25519" &&
          crypto.verify(
            null,
            msg,
            crypto.createPublicKey({ key, format: "jwk" }),
            Buffer.from(sig, "hex"),
          ),
      ),
    );
  } else if (auth === "highlevel") {
    const key =
      "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAi2HR1srL4o18O8BRa7gVJY7G7bupbN3H9AwJrHCDiOg=\n-----END PUBLIC KEY-----";
    requireValue(
      safeId(h["x-ghl-signature"]) &&
        crypto.verify(null, raw, key, Buffer.from(h["x-ghl-signature"], "base64")) &&
        body.locationId === route.resource,
    );
  } else if (auth === "standard") {
    const id = h["webhook-id"],
      t = h["webhook-timestamp"];
    requireValue(safeId(id) && fresh(Number(t) * 1000, now) && secret?.startsWith("whsec_"));
    const expected =
      "v1," +
      sign(Buffer.from(secret.slice(6), "base64"), raw, {
        prefix: id + "." + t + ".",
        encoding: "base64",
      });
    requireValue((h["webhook-signature"] ?? "").split(/\s+/u).some((s) => equal(s, expected)));
  } else if (auth === "netlify") {
    const token = h["x-webhook-signature"]?.match(/^([\w-]+)\.([\w-]+)\.([\w-]+)$/u);
    requireValue(
      token && equal(token[3], sign(secret, token[1] + "." + token[2], { encoding: "base64url" })),
    );
    let header, claims;
    try {
      header = JSON.parse(Buffer.from(token[1], "base64url"));
      claims = JSON.parse(Buffer.from(token[2], "base64url"));
    } catch {
      throw error(401);
    }
    requireValue(
      header.alg === "HS256" && claims.iss === "netlify" && equal(claims.sha256, hash(raw)),
    );
  } else if (auth === "readwise") {
    requireValue(equal(body.secret, secret));
    delete body.secret;
  } else if (auth === "pocket") {
    const t = h["x-heypocket-timestamp"];
    requireValue(
      fresh(Number(t), now) &&
        equal(h["x-heypocket-signature"], sign(secret, raw, { prefix: t + "." })),
    );
  } else if (auth === "strava") {
    requireValue(
      String(body.owner_id) === route.resource &&
        safeId(body.aspect_type) &&
        body.subscription_id != null,
    );
  } else if (auth === "alert-url") {
    requireValue(body.alert_id != null && String(body.alert_id) === route.resource);
  } else if (auth === "timestamp") {
    const parts = (h[spec.header] ?? "").split(",").map((v) => v.trim());
    const t = parts.find((p) => /^t=\d{1,12}$/u.test(p))?.slice(2);
    requireValue(
      fresh(Number(t) * 1000, now) &&
        parts.some(
          (p) => p.startsWith("v1=") && equal(p.slice(3), sign(secret, raw, { prefix: t + "." })),
        ),
    );
  } else if (
    [
      "hex",
      "linear",
      "base64",
      "sha1",
      "sha1-prefixed",
      "sha256-prefixed",
      "github",
      "jira",
      "notion",
      "asana",
      "airtable",
      "dropbox",
    ].includes(auth)
  ) {
    const header =
      spec.header ??
      {
        github: "x-hub-signature-256",
        asana: "x-hook-signature",
        airtable: "x-airtable-content-mac",
        dropbox: "x-dropbox-signature",
      }[auth];
    const prefix = ["github", "jira", "notion", "sha256-prefixed"].includes(auth)
      ? "sha256="
      : auth === "airtable"
        ? "hmac-sha256="
        : auth === "sha1-prefixed"
          ? "sha1="
          : "";
    requireValue(
      secret &&
        equal(
          h[header],
          prefix +
            sign(auth === "airtable" ? Buffer.from(secret, "base64") : secret, raw, {
              algo: auth.startsWith("sha1") ? "sha1" : "sha256",
              encoding: auth === "base64" ? "base64" : "hex",
            }),
        ),
    );
    if (auth === "linear") requireValue(fresh(body.webhookTimestamp, now));
  } else if (auth === "box") {
    const t = h["box-delivery-timestamp"];
    requireValue(
      fresh(Date.parse(t), now, 600_000) &&
        [h["box-signature-primary"], h["box-signature-secondary"]].some((v) =>
          equal(v, sign(secret, raw, { suffix: t, encoding: "base64" })),
        ),
    );
  } else if (auth === "zoom") {
    const t = h["x-zm-request-timestamp"];
    requireValue(
      fresh(Number(t) * 1000, now) &&
        equal(h["x-zm-signature"], "v0=" + sign(secret, raw, { prefix: "v0:" + t + ":" })),
    );
    if (body.event === "endpoint.url_validation") {
      const plainToken = body.payload?.plainToken;
      requireValue(safeId(plainToken), 400);
      return echo({ plainToken, encryptedToken: sign(secret, plainToken) }, true);
    }
  } else if (auth === "webflow") {
    const t = h["x-webflow-timestamp"];
    requireValue(
      fresh(Number(t), now) &&
        equal(h["x-webflow-signature"], sign(secret, raw, { prefix: t + ":" })),
    );
  } else if (auth === "klaviyo") {
    const t = h["klaviyo-timestamp"];
    requireValue(
      safeId(t) &&
        equal(h["klaviyo-signature"], sign(secret, raw, { suffix: t })) &&
        equal(body.meta?.klaviyo_webhook_id, h["klaviyo-webhook-id"]),
    );
  } else if (auth === "passcode") {
    requireValue(equal(body.passcode, secret));
    delete body.passcode;
    if (body.event_type === "PING") return ack;
  } else if (auth === "header" || auth === "bearer") {
    requireValue(
      equal(h[spec.header ?? "authorization"], auth === "bearer" ? "Bearer " + secret : secret),
    );
  } else requireValue(["graph", "google", "challenge-url", "canva", "private-url"].includes(auth));
  if (auth === "github") {
    requireValue(String(body.repository?.id) === route.resource && safeId(h["x-github-delivery"]));
    const topic = h["x-github-event"];
    if (topic === "ping") return ack;
    requireValue(typeof topic === "string" && /^[a-z][a-z0-9_]{1,60}$/u.test(topic), 400);
    const slug = topic.toUpperCase();
    if (!route.events.includes(slug)) return ack;
    // The repository id and payload are signed. Delivery and event headers are not.
    if (topic === "push")
      requireValue(typeof body.ref === "string" && typeof body.after === "string", 400);
    if (topic === "issues")
      requireValue(object(body.issue) && !body.comment && !body.pull_request, 400);
    if (topic === "pull_request")
      requireValue(object(body.pull_request) && !body.review && !body.comment, 400);
    return { ...ack, events: [{ id: hash(raw), slug, data: body }] };
  }
  if (auth === "graph") {
    requireValue(Array.isArray(body.value) && body.value.length <= 1000, 400);
    for (const item of body.value)
      requireValue(
        object(item) && equal(item.clientState, secret) && item.subscriptionId === route.resource,
      );
    return {
      status: 202,
      events: body.value
        .filter((v) => !v.lifecycleEvent)
        .map((v) => {
          const { clientState, encryptedContent, ...data } = v;
          return { id: safeId(v.id) ? v.id : crypto.randomUUID(), slug: "NEW_EVENT", data };
        }),
    };
  }
  if (auth === "google") {
    requireValue(
      body.subscription === route.resource &&
        safeId(body.message?.messageId) &&
        typeof body.message?.data === "string",
    );
    let data;
    try {
      data = JSON.parse(Buffer.from(body.message.data, "base64"));
    } catch {
      throw error(400);
    }
    requireValue(object(data), 400);
    return { ...ack, events: [{ id: body.message.messageId, slug: "NEW_EVENT", data }] };
  }
  const rows =
    auth === "asana"
      ? body.events
      : auth === "dropbox"
        ? body.list_folder?.accounts?.map((account) => ({ account }))
        : Array.isArray(body)
          ? body
          : [body];
  requireValue(Array.isArray(rows) && rows.length <= 2048 && rows.every(object), 400);
  return {
    ...ack,
    events: rows.flatMap((data, i) => {
      if (route.matchField) {
        const scoped = route.matchField
          .split(".")
          .reduce((v, k) => (v != null && Object.hasOwn(v, k) ? v[k] : undefined), data);
        if (!["string", "number"].includes(typeof scoped) || String(scoped) !== route.resource)
          return [];
      }
      const id =
        auth === "canva"
          ? data.id
          : auth === "standard"
            ? h["webhook-id"]
            : auth === "dropbox"
              ? crypto.randomUUID()
              : hash(raw) + "." + i;
      return [
        {
          slug: "NEW_EVENT",
          id,
          data,
          ...(auth === "canva" && Number.isSafeInteger(data.created_at)
            ? { occurredAt: data.created_at * 1000 }
            : {}),
        },
      ];
    }),
  };
}

module.exports = { decodeWebhook, equal, error };
