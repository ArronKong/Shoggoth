"use strict";

// MiMo receives only prose and public titles. The optional direct voice
// connection uses its own encrypted key and requires an explicit mic click.
const { SECRET_REFERENCE_PATTERN } = require("./core/chat-secret-contract");
const { detectSecrets } = require("./agent-service/secret-detector");
const { execFile } = require("node:child_process");
const { localMediaPermission } = require("./local-media-permission");
const { createRealtimeProfiles } = require("./desktop-companion-providers");
const RATE = 24000;
const fail = (code) => {
  throw Object.assign(new Error("Companion audio unavailable"), { code });
};

function profile(input) {
  const raw = input?.url;
  if (
    typeof raw !== "string" ||
    !/^https?:\/\/[^/?#\\\s]+[^\s?#\\]*$/i.test(raw.trim()) ||
    raw.length > 1024
  )
    fail("VOICE_URL");
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    fail("VOICE_URL");
  }
  if (
    url.username ||
    url.password ||
    (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
  )
    fail("VOICE_URL");
  const base =
    url.origin + (url.pathname.replace(/\/+$/, "").replace(/\/chat\/completions$/, "") || "/v1");
  const name = (value) => {
    if (
      typeof value !== "string" ||
      !value.trim() ||
      value.length > 192 ||
      // biome-ignore lint/suspicious/noControlCharactersInRegex: preserve baseline control-character regex
      /[\u0000-\u001f\u007f]/u.test(value)
    )
      fail("VOICE_MODEL");
    return value.trim();
  };
  return { url: base, speechModel: name(input.speechModel), voice: name(input.voice) };
}

function spokenParts(reply) {
  if (typeof reply !== "string" || !reply.trim()) return [];
  const detected = detectSecrets(reply);
  if (detected.matches.length || detected.ambiguous.length || reply.match(SECRET_REFERENCE_PATTERN))
    fail("VOICE_PRIVATE");
  // Read the prose. Skip code blocks, embedded media and link destinations.
  const text = reply
    .replace(/(?:\x60{3}|~~~)[\s\S]*?(?:\x60{3}|~~~|$)/g, " ")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/(?:https?:\/\/|data:)\S+/gi, " ")
    .replace(/^[\s#>*-]+/gm, "")
    .replace(/[*_\x60]/g, "")
    .trim();
  const chunks = [];
  // Bound requests per turn. Text in the companion always remains complete.
  let rest = Array.from(text).slice(0, 4000).join("");
  while (rest) {
    // Keep the first request short and subsequent retries local to a passage.
    const slice = Array.from(rest)
      .slice(0, chunks.length ? 240 : 80)
      .join("");
    const stop =
      slice.length === rest.length
        ? -1
        : Math.max(
            ...["。", "？", "！", ". ", "! ", "? ", "\n"].map((mark) => slice.lastIndexOf(mark)),
          );
    const part = stop >= (chunks.length ? 119 : 15) ? slice.slice(0, stop + 1) : slice;
    chunks.push(part);
    rest = rest.slice(part.length).trim();
  }
  return chunks;
}

// The matching Chat turn is the only source of narration. Never derive speech
// from tool inputs, results, reasoning, status placeholders or unsealed deltas.
function createProgressReader() {
  const seen = new Set();
  let remaining = 4000; // Independent of the final answer's allowance.
  function take(kind, id, text) {
    if (!remaining || typeof text !== "string" || !text.trim() || !text.isWellFormed()) return [];
    const key = kind + ":" + (typeof id === "string" && id ? id : text.trim());
    if (seen.has(key)) return [];
    seen.add(key);
    let parts;
    try {
      parts = spokenParts(text);
    } catch {
      return [];
    } // Skip the entire sensitive item.
    const count = Array.from(parts.join("")).length;
    if (count > remaining) return [];
    remaining -= count;
    return parts;
  }
  return ({ event, payload } = {}) => {
    if (!remaining) return [];
    if (event === "chat" && payload?.state === "interim") {
      const message = payload.message;
      if (message?.role !== "assistant" || !Array.isArray(message.content)) return [];
      return message.content.flatMap((part) =>
        part?.type === "text" && part.activity === true
          ? take("commentary", part.segmentId, part.text)
          : [],
      );
    }
    if (event !== "session.tool") return [];
    const data = payload?.data;
    if (!["start", "update", "result"].includes(data?.phase)) return [];
    const args = data.args;
    if (!args || typeof args !== "object" || Array.isArray(args)) return [];
    // Only opt-in display metadata, even when Chat has a path or command as
    // a fallback label. A later update may be the first event with a title.
    const name = typeof data.name === "string" ? data.name.trim() : "";
    const title = args.activityTitle || args.nativeActivityTitle;
    // biome-ignore lint/suspicious/noControlCharactersInRegex: preserve baseline control-character regex
    if (typeof title !== "string" || title.length > 120 || /[\u0000-\u001f\u007f]/u.test(title))
      return [];
    const label = title.trim();
    const tool = name.replace(/^(?:mcp__shoggoth__|shoggoth__?|shoggoth\/)/i, "");
    if (
      !label ||
      label === name ||
      label === tool ||
      label === "shoggoth_" + tool ||
      /^(?:mcp__|shoggoth__|functions\.|\$ |\/|~\/)/i.test(label) ||
      [args.command, args.cmd, args.script].some(
        (command) => typeof command === "string" && command.trim().startsWith(label),
      )
    )
      return [];
    return take("tool", data.toolCallId, label);
  };
}

const limit = 22 * 1024 * 1024;
// MiMo TTS synthesizes a single assistant message. Never send audio input.
async function requestAudio(service, input, signal, stream) {
  const response = await fetch(service.url + "/chat/completions", {
    method: "POST",
    redirect: "error",
    signal,
    headers: { Authorization: "Bearer " + service.apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: service.speechModel,
      messages: [{ role: "assistant", content: input }],
      audio: { format: stream ? "pcm16" : "wav", voice: service.voice },
      ...(stream ? { stream: true } : {}),
    }),
  });
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > limit) {
    void response.body?.cancel().catch(() => {});
    if ([401, 403].includes(response.status)) fail("VOICE_AUTH");
    if (response.status === 402) fail("VOICE_BALANCE");
    if (response.status === 429) fail("VOICE_RATE");
    // Some compatible gateways reject the streaming format before synthesis.
    if (stream && [400, 415, 422].includes(response.status)) return null;
    fail("VOICE_SPEECH");
  }
  return response;
}

function audioFailure(error, signal, timeout) {
  // Never forward HTTP bodies, exception text or authorization headers over IPC.
  if (signal.aborted) fail("VOICE_STOPPED");
  if (timeout.aborted) fail("VOICE_TIMEOUT");
  if (typeof error?.code === "string" && error.code.startsWith("VOICE_")) throw error;
  fail("VOICE_NETWORK");
}

async function wav(body) {
  const chunks = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > limit) fail("VOICE_SPEECH");
    chunks.push(chunk);
  }
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks, size).toString("utf8")).choices[0].message.audio.data;
  } catch {
    fail("VOICE_SPEECH");
  }
  if (typeof data !== "string") fail("VOICE_SPEECH");
  const audio = Buffer.from(data, "base64");
  if (
    audio.length <= 44 ||
    audio.toString("ascii", 0, 4) !== "RIFF" ||
    audio.toString("ascii", 8, 12) !== "WAVE"
  )
    fail("VOICE_SPEECH");
  return audio;
}

async function speech(service, input, signal) {
  const timeout = AbortSignal.timeout(45_000);
  try {
    const response = await requestAudio(service, input, AbortSignal.any([signal, timeout]), false);
    return await wav(response.body);
  } catch (error) {
    audioFailure(error, signal, timeout);
  }
}

// MiMo's SSE events contain independently encoded 24 kHz mono PCM16LE frames.
// Time the wait for usable audio, excluding time spent in the playback queue.
async function* stream(service, input, signal) {
  if (service.speechModel !== "mimo-v2.5-tts") {
    yield { audio: await speech(service, input, signal) };
    return;
  }
  const idle = new AbortController();
  const arm = () => setTimeout(() => idle.abort(), 15_000);
  let timer = arm();
  try {
    const response = await requestAudio(
      service,
      input,
      AbortSignal.any([signal, idle.signal]),
      true,
    );
    if (!response || response.headers.get("content-type")?.includes("application/json")) {
      if (!response) clearTimeout(timer);
      const audio = response ? await wav(response.body) : await speech(service, input, signal);
      clearTimeout(timer);
      yield { audio };
      return;
    }
    const decoder = new TextDecoder();
    let pending = "";
    let heard = false;
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > limit) fail("VOICE_SPEECH");
      pending += decoder.decode(chunk, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop();
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data) continue;
        if (data === "[DONE]" && heard) return;
        let event;
        try {
          event = JSON.parse(data);
        } catch {
          fail("VOICE_SPEECH");
        }
        if (!event || event.error) fail("VOICE_SPEECH");
        const choice = event.choices?.[0];
        const encoded = choice?.delta?.audio?.data;
        if (encoded != null && encoded !== "") {
          if (typeof encoded !== "string" || !/^[a-zA-Z0-9+/]+={0,2}$/.test(encoded))
            fail("VOICE_SPEECH");
          const audio = Buffer.from(encoded, "base64");
          if (!audio.length || audio.length % 2) fail("VOICE_SPEECH");
          heard = true;
          clearTimeout(timer);
          yield { audio, pcm: true };
          if (signal.aborted) fail("VOICE_STOPPED");
          timer = arm();
        }
        if (choice?.finish_reason) {
          if (heard && choice.finish_reason === "stop") return;
          fail("VOICE_SPEECH");
        }
      }
    }
    if (!heard || pending.trim() !== "data: [DONE]") fail("VOICE_SPEECH");
  } catch (error) {
    audioFailure(error, signal, idle.signal);
  } finally {
    clearTimeout(timer);
  }
}

function createCompanionVoice({ configStore, safeStorage }) {
  function saved() {
    const record = configStore.readCompanionVoice?.();
    // Existing profiles were saved for click-to-talk. Only opt in on an explicit action.
    try {
      return record?.sealed ? { ...profile(record), enabled: record.enabled === true } : null;
    } catch {
      return null;
    }
  }
  function setEnabled(enabled) {
    const record = configStore.readCompanionVoice?.();
    if (!record?.sealed || typeof enabled !== "boolean") fail("VOICE_KEY");
    profile(record);
    try {
      configStore.writeCompanionVoice({
        ...record,
        enabled,
        ...(enabled && record.realtime ? { realtime: { ...record.realtime, enabled: false } } : {}),
      });
    } catch {
      fail("VOICE_STORAGE");
    }
  }
  async function connect(draft) {
    const data = profile(draft);
    let apiKey = typeof draft.apiKey === "string" ? draft.apiKey.trim() : "";
    if (!apiKey) {
      const record = configStore.readCompanionVoice?.();
      if (!record?.sealed || record.url !== data.url) fail("VOICE_KEY");
      try {
        const decrypted = await safeStorage.decryptStringAsync(
          Buffer.from(record.sealed, "base64"),
        );
        const secret = JSON.parse(decrypted.result);
        // Bind the key to its original destination even if config.json is edited.
        if (secret.url !== data.url) fail("VOICE_KEY");
        apiKey = secret.apiKey;
      } catch {
        fail("VOICE_KEY");
      }
    }
    if (typeof apiKey !== "string" || !/^[\x21-\x7e]{1,4096}$/.test(apiKey)) fail("VOICE_KEY");
    return { ...data, apiKey };
  }
  async function save(draft, check = () => {}) {
    const { apiKey, ...data } = await connect(draft);
    let bytes;
    try {
      bytes = await safeStorage.encryptStringAsync(JSON.stringify({ url: data.url, apiKey }));
    } catch {
      fail("VOICE_STORAGE");
    }
    check();
    try {
      const realtime = savedRealtimeRecord();
      configStore.writeCompanionVoice({
        ...data,
        enabled: draft.enabled === true,
        sealed: bytes.toString("base64"),
        ...(realtime
          ? { realtime: draft.enabled ? { ...realtime, enabled: false } : realtime }
          : {}),
      });
    } catch {
      fail("VOICE_STORAGE");
    }
  }
  async function test(draft, signal, zh) {
    const service = await connect(draft);
    return speech(
      service,
      zh
        ? "你好，我是你的陪伴助理。现在可以和我说话了。"
        : "Hello, this is a companion voice test.",
      signal,
    );
  }
  // Keep the two credentials separate, including when a compatible MiMo
  // endpoint happens to have the same host. Neither is exposed by read().
  function savedRealtimeRecord() {
    return configStore.readCompanionVoice?.()?.realtime;
  }
  function remove() {
    const realtime = savedRealtimeRecord();
    configStore.writeCompanionVoice(realtime ? { realtime } : null);
  }
  function writeRealtime(realtime) {
    const { realtime: previous, ...legacy } = configStore.readCompanionVoice?.() || {};
    if (realtime?.enabled && legacy.sealed) legacy.enabled = false;
    try {
      configStore.writeCompanionVoice(
        realtime ? { ...legacy, realtime } : legacy.sealed ? legacy : null,
      );
    } catch {
      fail("VOICE_STORAGE");
    }
  }
  return {
    saved,
    save,
    setEnabled,
    remove,
    test,
    load: () => connect(saved()),
    speech,
    stream,
    ...createRealtimeProfiles({ read: savedRealtimeRecord, write: writeRealtime, safeStorage }),
  };
}

// Send only the worklet's 24 kHz mono Int16 samples over stdin. No temporary
// filename, audio in command arguments, or network fallback.
function createCompanionDictation(
  binary,
  { permission = localMediaPermission, run = execFile } = {},
) {
  async function authorize() {
    try {
      const result = await permission(binary, true);
      if (!result.authorized) fail("VOICE_DICTATION");
    } catch {
      fail("VOICE_DICTATION");
    }
  }
  async function recognize(pcm, locale, signal) {
    if (
      !(pcm instanceof Uint8Array) ||
      pcm.length < RATE / 5 ||
      pcm.length > RATE * 2 * 60 ||
      pcm.length % 2
    )
      fail("VOICE_INPUT");
    if (signal.aborted) fail("VOICE_STOPPED");
    let result;
    try {
      const output = await new Promise((resolve, reject) => {
        const child = run(
          binary,
          ["--companion-dictate", locale],
          {
            signal,
            timeout: 65_000,
            maxBuffer: 96 * 1024,
            encoding: "utf8",
            env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8" },
          },
          (error, stdout) => (error ? reject(error) : resolve(stdout)),
        );
        child.stdin.on("error", reject);
        child.stdin.end(pcm);
      });
      result = JSON.parse(output);
    } catch {
      fail(signal.aborted ? "VOICE_STOPPED" : "VOICE_TRANSCRIBE");
    }
    if (signal.aborted) fail("VOICE_STOPPED");
    if (["VOICE_DICTATION", "VOICE_OFFLINE", "VOICE_DICTATION_DISABLED"].includes(result?.error))
      fail(result.error);
    const text = result?.transcript;
    if (
      result?.error ||
      typeof text !== "string" ||
      !text.isWellFormed() ||
      text.length > 8192 ||
      text.includes("\0")
    )
      fail("VOICE_TRANSCRIBE");
    return text.trim();
  }
  return { authorize, recognize };
}

module.exports = {
  createCompanionVoice,
  createCompanionDictation,
  createProgressReader,
  spokenParts,
};
