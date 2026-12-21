"use strict";

const { checkedVoiceText } = require("./desktop-companion-context");

// This allowlist is owned by the desktop process. Settings can choose a model
// and a DashScope workspace, never an arbitrary socket URL or credential scope.
const openAI = [
  "marin",
  "cedar",
  "alloy",
  "ash",
  "ballad",
  "coral",
  "echo",
  "sage",
  "shimmer",
  "verse",
];
const openAILive = "gpt-live-1.2";
const previousLive = "gpt-live-1.1";
const canStreamScreen = (model) => model === openAILive || model === "gpt-realtime-2.1";
const liveVoices = [
  openAI[0],
  "bailin",
  "tanyang",
  ...openAI.slice(1),
  "meridian",
  "bossa",
  "cinder",
  "delta",
  "senda",
  "lino",
  "yaz",
  "orkun",
  "sandeul",
  "aabha",
  "yomna",
  "nader",
];
const gemini = ["Kore", "Puck", "Aoede", "Zephyr", "Charon", "Leda", "Fenrir", "Orus"];
const models = [
  {
    model: "gpt-realtime-2.1",
    name: "GPT-Realtime 2.1",
    provider: "openai",
    voices: openAI,
    rate: 24000,
  },
  {
    model: "gemini-4-live",
    name: "Gemini 4 Live",
    provider: "google",
    voices: gemini,
    rate: 16000,
  },
  {
    model: "gemini-live-1",
    name: "Gemini Live 1",
    provider: "google",
    voices: gemini,
    rate: 16000,
  },
  {
    model: "gemini-live-duplex-1",
    name: "Gemini Live Duplex 1",
    provider: "google",
    voices: ["Fola", ...gemini],
    rate: 16000,
  },
  {
    model: "qwen3.8-omni-flash-realtime",
    name: "Qwen3.8-Omni-Flash-Realtime",
    provider: "qwen",
    voices: [
      "Tina",
      "longanlingxin",
      "Cindy",
      "Raymond",
      "Zane",
      "Ryan",
      "Mia",
      "Cici",
      "Serena",
      "Evan",
      "Maia",
      "Momo",
    ],
    rate: 16000,
  },
  { model: openAILive, name: "GPT-Live 1.2", provider: "openai", voices: liveVoices, rate: 24000 },
];
// Resolve saved 1.1 selections on read. Keep the sealed provider key and consent intact.
const findModel = (model) =>
  models.find((entry) => entry.model === (model === previousLive ? openAILive : model));
const fail = (code) => {
  throw Object.assign(new Error("Voice configuration unavailable"), { code });
};

const choices = {
  pace: ["normal", "slowest", "slow", "fast", "fastest"],
  style: ["agent", "natural", "gentle", "lively", "calm", "professional"],
  emotion: ["natural", "subtle", "expressive"],
  length: ["brief", "medium", "detailed"],
};
function expression(value, apiKey) {
  if (value == null) return {};
  const result = {};
  for (const [field, options] of Object.entries(choices)) {
    if (value[field] != null && !options.includes(value[field])) fail("VOICE_MODEL");
    result[field] = value[field] ?? options[0];
  }
  if (typeof value.custom === "string" && value.custom.trim()) {
    if (value.custom.length > 240 || !checkedVoiceText(value.custom, apiKey)) fail("VOICE_STYLE");
    result.custom = value.custom.trim();
  }
  return { expression: result };
}

function destination(model, workspaceId) {
  switch (findModel(model)?.provider) {
    case "google":
      return "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
    case "openai":
      return "wss://api.openai.com/v1";
    case "qwen": {
      if (
        typeof workspaceId !== "string" ||
        !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(workspaceId)
      )
        fail("VOICE_WORKSPACE");
      return "wss://" + workspaceId + ".cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime";
    }
    default:
      fail("VOICE_MODEL");
  }
}

function connection({ model: id, workspaceId, apiKey }) {
  const base = destination(id, workspaceId);
  const { model, provider } = findModel(id);
  if (provider === "google") {
    if (model === "gemini-live-duplex-1") {
      // Same key scope, different protocol. No configurable hosts or redirects.
      return {
        url: "wss://generativelanguage.googleapis.com/v1beta/interactions/live",
        headers: { "x-goog-api-key": apiKey },
      };
    }
    // Google's raw WebSocket API uses a key query parameter. The URL stays
    // inside the main process and must never be included in errors or logs.
    return { url: base + "?key=" + encodeURIComponent(apiKey), headers: {} };
  }
  const route = provider === "qwen" ? "" : "/realtime";
  return {
    url: base + (model === openAILive ? "/live/sessions" : route + "?model=" + model),
    headers: { Authorization: "Bearer " + apiKey },
  };
}

// Before provider selection, realtime held one encrypted OpenAI record.
// Reading that record is enough to switch models. No write on upgrade.
function credentials(record) {
  if (record?.providers) return record.providers;
  return record?.sealed && findModel(record.model)?.provider === "openai"
    ? { openai: { sealed: record.sealed, voice: record.voice, model: record.model } }
    : {};
}

function modelPresets(entry, provider) {
  if (entry?.presets) return { ...entry.presets };
  const presets = {};
  if (entry?.voice) {
    for (const m of models)
      if (m.provider === provider && m.voices.includes(entry.voice))
        presets[m.model] = { voice: entry.voice };
  }
  return presets;
}

const presetFor = (presets, model) =>
  presets?.[model] ?? (model === openAILive ? presets?.[previousLive] : undefined);

function createRealtimeProfiles({ read, write, safeStorage }) {
  const validKey = (value) => typeof value === "string" && /^[\x21-\x7e]{1,4096}$/.test(value);
  function publicModel(info, entry) {
    if (!entry?.sealed) return null;
    // Earlier versions shared one OpenAI voice. Keep it for both models until
    // individually customized. The key and consent remain provider-scoped.
    const preset = presetFor(entry.presets, info.model);
    const voice = preset?.voice ?? (entry.presets ? info.voices[0] : entry.voice);
    if (!info.voices.includes(voice)) return null;
    try {
      destination(info.model, entry.workspaceId);
      return {
        model: info.model,
        voice,
        ...expression(preset?.expression),
        ...(canStreamScreen(info.model) && preset?.continuousScreen === true
          ? { continuousScreen: true }
          : {}),
        ...(info.provider === "qwen" ? { workspaceId: entry.workspaceId } : {}),
        ...(typeof entry.agentContext === "boolean" ? { agentContext: entry.agentContext } : {}),
      };
    } catch {
      return null;
    }
  }
  function catalog() {
    const records = credentials(read());
    return models.map((info) => ({ ...info, saved: publicModel(info, records[info.provider]) }));
  }
  function realtime(record = read()) {
    const info = findModel(record?.model);
    const profile = info && publicModel(info, credentials(record)[info.provider]);
    return profile ? { ...profile, enabled: record.enabled === true } : null;
  }
  // Prepare the selected preset for the same atomic write as the companion switch.
  // No keychain access, voice activation or changes to sibling models.
  function withContinuousScreen(record) {
    const profile = realtime(record);
    if (!profile?.enabled || !canStreamScreen(profile.model) || profile.continuousScreen)
      return record;
    const providers = credentials(record);
    const entry = providers.openai;
    const presets = modelPresets(entry, "openai");
    const { model, voice } = profile;
    presets[model] = { ...presetFor(presets, model), voice, continuousScreen: true };
    return {
      model,
      enabled: true,
      providers: { ...providers, openai: { ...entry, model, presets } },
    };
  }
  async function unseal(entry, target) {
    try {
      const { result } = await safeStorage.decryptStringAsync(Buffer.from(entry.sealed, "base64"));
      const secret = JSON.parse(result);
      if (secret.destination !== target || !validKey(secret.apiKey)) fail("VOICE_KEY");
      return secret.apiKey;
    } catch {
      fail("VOICE_KEY");
    }
  }
  async function loadRealtime() {
    const record = read(),
      active = realtime(record);
    if (!active?.enabled) fail("VOICE_KEY");
    const entry = credentials(record)[findModel(active.model).provider];
    const apiKey = await unseal(entry, destination(active.model, active.workspaceId));
    return { ...active, ...expression(active.expression, apiKey), apiKey };
  }
  async function resolveDraft(draft) {
    const info = findModel(draft?.model);
    if (!info || !info.voices.includes(draft.voice)) fail("VOICE_MODEL");
    const previous = credentials(read())[info.provider];
    const workspaceId =
      info.provider === "qwen"
        ? String(draft.workspaceId ?? previous?.workspaceId ?? "")
            .trim()
            .toLowerCase()
        : undefined;
    const target = destination(info.model, workspaceId);
    const typed = typeof draft.apiKey === "string" ? draft.apiKey.trim() : "";
    if (typed && !validKey(typed)) fail("VOICE_KEY");
    const apiKey = typed || (await unseal(previous, target));
    const preset = { voice: draft.voice, ...expression(draft.expression, apiKey) };
    return { info, previous, target, apiKey, typed, workspaceId, preset };
  }
  async function previewProfile(draft) {
    const { info, workspaceId, apiKey, preset } = await resolveDraft(draft);
    return { model: info.model, workspaceId, apiKey, ...preset };
  }
  async function saveRealtime(draft, check = () => {}) {
    const { info, previous, target, apiKey, typed, workspaceId, preset } =
      await resolveDraft(draft);
    let sealed = previous?.sealed;
    if (typed) {
      try {
        const bytes = await safeStorage.encryptStringAsync(
          JSON.stringify({ destination: target, apiKey }),
        );
        sealed = bytes.toString("base64");
      } catch {
        fail("VOICE_STORAGE");
      }
    }
    check();
    const presets = modelPresets(previous, info.provider);
    // Sharing a provider key doesn't grant either model access to a live view.
    // If the destination account changes, other models need a fresh opt-in.
    if (typed && info.provider === "openai") {
      for (const [id, prior] of Object.entries(presets)) {
        if (prior?.continuousScreen) {
          const { continuousScreen, ...audio } = prior;
          presets[id] = audio;
        }
      }
    }
    if (canStreamScreen(info.model) && draft.continuousScreen === true)
      preset.continuousScreen = true;
    presets[info.model] = preset;
    const entry = {
      model: info.model,
      voice: draft.voice,
      presets,
      sealed,
      ...(workspaceId ? { workspaceId } : {}),
    };
    const shared = draft.agentContext ?? previous?.agentContext;
    if (typeof shared === "boolean") entry.agentContext = shared;
    write({
      model: info.model,
      enabled: true,
      providers: { ...credentials(read()), [info.provider]: entry },
    });
  }
  function enableRealtime(enabled) {
    const record = read();
    if (!realtime(record) || typeof enabled !== "boolean") fail("VOICE_KEY");
    write({ ...record, enabled });
  }
  function removeRealtime(model) {
    const record = read(),
      info = findModel(model ?? record?.model);
    if (!info) fail("VOICE_MODEL");
    const providers = { ...credentials(record) };
    delete providers[info.provider];
    if (findModel(record.model)?.provider !== info.provider) return write({ ...record, providers });
    const next = models.find((m) => publicModel(m, providers[m.provider]));
    write(next ? { model: providers[next.provider].model, enabled: false, providers } : null);
  }
  return {
    realtime,
    realtimeModels: catalog,
    withContinuousScreen,
    loadRealtime,
    previewProfile,
    saveRealtime,
    enableRealtime,
    removeRealtime,
  };
}

module.exports = { createRealtimeProfiles, findModel, connection, openAILive, canStreamScreen };
