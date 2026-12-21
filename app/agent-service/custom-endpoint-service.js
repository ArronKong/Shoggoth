"use strict";

const crypto = require("node:crypto");
const { buildProviderPreset, normalizedApiRoot } = require("./codex-provider-service");
const { OPENAI_RESPONSES_BASE_URL } = require("./codex-runtime-config");
const { customResponseApiRoot, discoverCustomResponseModels } = require("./custom-response-models");
const { SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID } = require("./runtime-account");

const OPENAI_API_ORIGIN = new URL(OPENAI_RESPONSES_BASE_URL).origin;
const SUPPORTED_CUSTOM_ENDPOINT_APIS = Object.freeze([
  "openai-responses",
  "openai-completions",
  "anthropic-messages",
]);
const SUPPORTED_CUSTOM_ENDPOINT_API_SET = new Set(SUPPORTED_CUSTOM_ENDPOINT_APIS);
const DEFAULT_CUSTOM_ENDPOINT_API = "openai-responses";
const error = (message) => Object.assign(new Error(message), { code: "CUSTOM_ENDPOINT_REJECTED" });
const modelsOf = (provider) => provider.models ?? (provider.model ? [provider.model] : []);
const apiOf = (provider) => (typeof provider?.api === "string" && SUPPORTED_CUSTOM_ENDPOINT_API_SET.has(provider.api)
  ? provider.api : DEFAULT_CUSTOM_ENDPOINT_API);

function canDiscoverWithSavedKey(previousUrl, nextUrl) {
  // Correcting the official OpenAI root stays within the same API's credential scope.
  return nextUrl === previousUrl
    || (previousUrl === OPENAI_API_ORIGIN && nextUrl === OPENAI_RESPONSES_BASE_URL);
}

// Endpoint configuration and credentials remain owned by the native Service.
// The desktop adapter receives only the same public snapshot used by other backends.
class CustomEndpointService {
  constructor({ productStore, providerService, secretStore, profileServiceController, now = Date.now, randomUUID = crypto.randomUUID }) {
    Object.assign(this, { productStore, providerService, secretStore, profileServiceController, now, randomUUID });
    this.tail = Promise.resolve();
    this.incompleteCreates = new Map();
  }

  profiles() { return this.productStore.listAgentProfiles(); }

  target(profileId) {
    const profiles = this.profiles();
    const profile = profileId
      ? profiles.find((item) => item.id === profileId)
      : profiles.find((item) => item.backendId === "shoggoth" && item.isDefault);
    if (!profile || profile.backendId !== "shoggoth" || profile.runtime !== "codex"
      || profile.runtimeAccountId !== SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID || !profile.enabled) {
      throw error("请选择可用的 Shoggoth 助理。");
    }
    return profile;
  }

  provider(id) {
    const provider = this.productStore.getModelProvider(id);
    if (!provider || provider.kind !== "custom-responses") throw error("自定义端点不存在。");
    if (this.profiles().some((profile) => profile.providerRef === id && profile.backendId !== "shoggoth")) {
      throw error("此端点由其他后端管理。");
    }
    return provider;
  }

  list(profileId = null) {
    const target = this.target(profileId);
    const allProfiles = this.profiles();
    const profiles = allProfiles.filter((item) => item.backendId === "shoggoth");
    const endpoints = this.providerService.list().filter((provider) => provider.kind === "custom-responses"
      && !allProfiles.some((profile) => profile.providerRef === provider.id && profile.backendId !== "shoggoth"))
      .map((provider) => ({
        id: provider.id, name: provider.name, baseUrl: normalizedApiRoot(provider.baseUrl),
        model: provider.model, models: modelsOf(provider), api: apiOf(provider),
        hasApiKey: provider.credentialRef !== null, discoverModels: false,
        isCurrent: target.providerRef === provider.id,
        profiles: profiles.map((profile) => profile.name),
        activeIn: profiles.filter((profile) => profile.providerRef === provider.id).map((profile) => profile.name),
      }));
    return { supported: true, endpoints, profiles: profiles.map((profile) => profile.name),
      form: { apiOptions: [...SUPPORTED_CUSTOM_ENDPOINT_APIS], defaultApi: DEFAULT_CUSTOM_ENDPOINT_API, nameEditable: false, firstModelIsDefault: false } };
  }

  enqueue(action) {
    const pending = this.tail.then(action);
    this.tail = pending.catch(() => {});
    return pending;
  }

  save(profileId, input) {
    return this.enqueue(async () => {
      const profile = this.target(profileId);
      if (!input || typeof input !== "object" || Array.isArray(input)
        || (input.api !== undefined && (typeof input.api !== "string" || !SUPPORTED_CUSTOM_ENDPOINT_API_SET.has(input.api)))) {
        throw error("不受支持的 API 协议。支持：openai-responses、openai-completions、anthropic-messages。");
      }
      const id = input.id;
      if (typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(id)) {
        throw error("请填写有效的 Provider ID。");
      }
      const existing = this.productStore.getModelProvider(id);
      const creationId = input.creationId;
      if (creationId !== undefined && (typeof creationId !== "string" || !/^[\w-]{1,128}$/u.test(creationId))) {
        throw error("请重新打开新增端点窗口。");
      }
      const retry = this.incompleteCreates.get(id);
      if (existing && creationId && (retry?.creationId !== creationId || retry.revision !== existing.revision)) {
        throw error("此 Provider ID 已存在，请更换后再保存。");
      }
      if (existing) this.provider(id);
      const api = input.api ?? existing?.api ?? DEFAULT_CUSTOM_ENDPOINT_API;
      const models = input.models ?? [input.model];
      const draft = buildProviderPreset({
        id, kind: "custom-responses", name: existing?.name ?? input.name,
        baseUrl: customResponseApiRoot(input.baseUrl), model: Array.isArray(models) ? models[0] : null, models,
        ...(api !== DEFAULT_CUSTOM_ENDPOINT_API || input.api !== undefined || existing?.api !== undefined ? { api } : {}),
        ...(existing?.headers ? { headers: existing.headers } : {}),
      });
      const key = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
      if (key && (Buffer.byteLength(key, "utf8") < 4 || key.length > 64 * 1024 || /[\u0000-\u001f\u007f]/u.test(key))) {
        throw error("API Key 格式无效。");
      }
      const owners = this.profiles().filter((item) => item.providerRef === id);
      if (owners.some((item) => item.id !== profile.id && !models.includes(item.defaultModel))) {
        throw error("请保留其他助理正在使用的默认模型，或先为这些助理切换模型。");
      }
      await this.providerService.save({ id, kind: draft.kind, name: draft.name,
        baseUrl: draft.baseUrl, model: draft.model, models: draft.models, headers: draft.headers,
        ...(draft.api !== undefined ? { api: draft.api } : {}) });
      this.incompleteCreates.delete(id);
      try {
        if (key) await this.providerService.setSecret({ providerId: id, secret: key });
        await this.providerService.validate({ providerId: id, level: "protocol" });
      } catch (cause) {
        // The provider record is already written. Only this form may retry
        // its own incomplete create, and only until that record changes.
        const current = this.productStore.getModelProvider(id);
        if (creationId && current && ["unverified", "invalid"].includes(current.validationStatus)) {
          this.incompleteCreates.set(id, { creationId, revision: current.revision });
          if (this.incompleteCreates.size > 128) this.incompleteCreates.delete(this.incompleteCreates.keys().next().value);
        }
        throw cause;
      }
      // Saving adds the endpoint's models to every conversation's menu; it no
      // longer replaces the assistant's default source. Only an assistant that
      // already defaults to this endpoint keeps a default model it still offers.
      if (profile.providerRef === id && !(draft.models ?? [draft.model]).includes(profile.defaultModel)) {
        await this.profileServiceController.handle("profile.bind", {
          operationId: `endpoint-${this.randomUUID()}`, profileId: profile.id,
          providerRef: id, defaultModel: draft.model, createdAt: this.now(),
        });
      }
      return this.list(profile.id);
    });
  }

  remove(profileId, id) {
    return this.enqueue(async () => {
      const profile = this.target(profileId);
      this.provider(id);
      const owners = this.profiles().filter((item) => item.providerRef === id);
      if (owners.some((item) => !item.enabled)) throw error("请先恢复使用此端点的已归档助理，再切换其模型或删除端点。");
      for (const owner of owners) {
        await this.profileServiceController.handle("profile.clear", {
          operationId: `endpoint-${this.randomUUID()}`, profileId: owner.id,
          providerRef: id, defaultModel: owner.defaultModel, createdAt: this.now(),
        });
      }
      await this.providerService.delete({ providerId: id });
      this.incompleteCreates.delete(id);
      return this.list(profile.id);
    });
  }

  async discover(profileId, input) {
    this.target(profileId);
    let key = typeof input?.apiKey === "string" ? input.apiKey.trim() : "";
    try {
      let catalogAfterSave = false;
      let resolvedApi = typeof input?.api === "string" && SUPPORTED_CUSTOM_ENDPOINT_API_SET.has(input.api)
        ? input.api : undefined;
      if (input?.id && !input.creationId) {
        const provider = this.productStore.getModelProvider(input.id);
        if (provider?.kind === "custom-responses") {
          if (!resolvedApi) resolvedApi = apiOf(provider);
          if (!key && provider.credentialRef) {
            this.provider(provider.id);
            catalogAfterSave = !canDiscoverWithSavedKey(provider.baseUrl, customResponseApiRoot(input.baseUrl));
            if (!catalogAfterSave) key = await this.secretStore.get(provider.credentialRef) || "";
          }
        }
      }
      const result = await discoverCustomResponseModels({
        baseUrl: input?.baseUrl,
        apiKey: key,
        api: resolvedApi ?? DEFAULT_CUSTOM_ENDPOINT_API,
      });
      if (catalogAfterSave && result.code === "authentication_failed") {
        return { ...result, code: "catalog_after_save", message: "Save the endpoint to load models with its saved API key." };
      }
      return result;
    } finally { key = null; }
  }
}

module.exports = { CustomEndpointService };
