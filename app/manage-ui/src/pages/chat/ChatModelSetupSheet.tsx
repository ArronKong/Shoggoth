import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ApiError,
  bindShoggothEndpoint,
  listCustomEndpoints,
  saveCustomEndpoint,
  startShoggothChatGptLogin,
  validateCustomEndpoint,
} from "../../api/client";
import { Option, Select } from "../../components/Field";
import {
  ENDPOINT_API_LABELS,
  ENDPOINT_PRESETS,
  SHOGGOTH_ENDPOINT_API_OPTIONS,
  matchEndpointPreset,
  type ShoggothEndpointApi,
} from "../../lib/endpointPresets";
import { providerOperationId } from "../../lib/shoggothProvider";
import styles from "./ChatModelSetupSheet.module.css";

function fetchableUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol.startsWith("http") && Boolean(url.host);
  } catch {
    return false;
  }
}

export default function ChatModelSetupSheet({
  open,
  profileId,
  onClose,
  onConfigured,
}: {
  open: boolean;
  profileId: string | null;
  onClose: () => void;
  onConfigured: () => Promise<void> | void;
}) {
  const { t } = useTranslation();
  const titleId = useId();

  const [baseUrl, setBaseUrl] = useState("https://api.anthropic.com/v1");
  const [api, setApi] = useState<ShoggothEndpointApi>("anthropic-messages");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [fetched, setFetched] = useState<string[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [modelQuery, setModelQuery] = useState("");
  const [manual, setManual] = useState("");
  const [fetching, setFetching] = useState(false);
  const [fetchNote, setFetchNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginUrl, setLoginUrl] = useState<string | null>(null);

  const reqRef = useRef(0);
  const url = baseUrl.trim();
  const activePreset = matchEndpointPreset(baseUrl, api);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    setFetchNote(null);
    setMessage(null);
    if (!fetchableUrl(url)) {
      setFetched([]);
      setFetching(false);
      return;
    }
    const id = ++reqRef.current;
    const abort = new AbortController();
    const timer = window.setTimeout(async () => {
      setFetching(true);
      try {
        const result = await validateCustomEndpoint(
          "shoggoth",
          profileId ?? undefined,
          {
            name: "endpoint",
            baseUrl: url,
            model: "",
            api,
            ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          },
          abort.signal,
        );
        if (abort.signal.aborted || reqRef.current !== id) return;
        const models = result.models ?? [];
        setFetched(models);
        if (models.length > 0) {
          setSelected((prev) => (prev.length > 0 ? prev : [models[0]]));
          setFetchNote(null);
        } else {
          setFetchNote(
            !result.ok
              ? t(
                  result.code === "authentication_failed"
                    ? "models.settings.endpoints.fetchAuthFailed"
                    : "models.settings.endpoints.fetchFailed",
                )
              : t("models.settings.endpoints.fetchEmpty"),
          );
        }
      } catch (error) {
        if (abort.signal.aborted || reqRef.current !== id) return;
        setFetched([]);
        setFetchNote(error instanceof Error ? error.message : String(error));
      } finally {
        if (!abort.signal.aborted && reqRef.current === id) setFetching(false);
      }
    }, 450);
    return () => {
      window.clearTimeout(timer);
      abort.abort();
    };
  }, [open, url, apiKey, api, profileId, t]);

  const allModels = useMemo(
    () => [...fetched, ...selected.filter((id) => !fetched.includes(id))],
    [fetched, selected],
  );

  const visibleModels = useMemo(() => {
    const query = modelQuery.trim().toLowerCase();
    if (!query) return allModels;
    return allModels.filter((id) => id.toLowerCase().includes(query));
  }, [allModels, modelQuery]);

  if (!open) return null;

  const applyPreset = (presetId: string) => {
    const preset = ENDPOINT_PRESETS.find((item) => item.id === presetId);
    if (!preset) return;
    setApi(preset.api);
    if (preset.baseUrl) {
      setBaseUrl(preset.baseUrl);
    }
    setSelected([]);
    setFetched([]);
    setModelQuery("");
    setFetchNote(null);
    setMessage(null);
  };

  const toggleModel = (modelId: string) => {
    setSelected((prev) =>
      prev.includes(modelId) ? prev.filter((item) => item !== modelId) : [...prev, modelId],
    );
  };

  const addManualModel = () => {
    const value = manual.trim();
    if (!value) return;
    setSelected((prev) => (prev.includes(value) ? prev : [...prev, value]));
    setManual("");
  };

  const save = async () => {
    const chosen = selected.length > 0 ? selected : manual.trim() ? [manual.trim()] : [];
    if (!fetchableUrl(url) || chosen.length === 0) return;
    setBusy(true);
    setMessage(null);
    try {
      const { endpoints } = await listCustomEndpoints("shoggoth", profileId ?? undefined, {
        refreshAuth: false,
      });
      const bare = (value: string) => value.trim().replace(/\/+$/, "");
      const existing = endpoints.find((entry) => bare(entry.baseUrl) === bare(url));
      const host = new URL(url).hostname;
      const base =
        host.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^[-_]+|[-_]+$/g, "").toLowerCase() ||
        "custom-endpoint";
      let id = existing?.id ?? base;
      for (let n = 2; !existing && endpoints.some((entry) => entry.id === id); n += 1) {
        id = `${base}-${n}`;
      }
      await saveCustomEndpoint("shoggoth", profileId ?? undefined, {
        id,
        name: host || id,
        baseUrl: url,
        api,
        model: chosen[0],
        models: [...chosen, ...(existing?.models ?? []).filter((entry) => !chosen.includes(entry))],
        discoverModels: false,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      await bindShoggothEndpoint({
        profileId,
        operationId: providerOperationId("chat-setup-bind"),
        providerRef: id,
        defaultModel: chosen[0],
        createdAt: Date.now(),
      });
      await onConfigured();
      onClose();
    } catch (error) {
      setMessage(
        error instanceof ApiError || error instanceof Error ? error.message : String(error),
      );
    } finally {
      setBusy(false);
    }
  };

  const startChatGptLogin = async () => {
    setLoginBusy(true);
    setMessage(null);
    try {
      const login = await startShoggothChatGptLogin(profileId);
      setLoginUrl(login.authUrl);
      window.open(login.authUrl, "_blank", "noopener,noreferrer");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t("setup.loginFailed"));
    } finally {
      setLoginBusy(false);
    }
  };

  const canSave = !busy && fetchableUrl(url) && (selected.length > 0 || manual.trim().length > 0);

  return (
    <div className={styles.overlay} role="presentation" onClick={onClose}>
      <aside
        className={styles.sheet}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
      >
        <header className={styles.header}>
          <h2 id={titleId} className={styles.title}>
            {t("setup.sheetTitle")}
          </h2>
          <button type="button" className={styles.skipBtn} onClick={onClose}>
            {t("setup.skipForNow")}
          </button>
        </header>

        <div className={styles.body}>
          <div className={styles.section}>
            <span className={styles.label}>{t("setup.providerLabel")}</span>
            <div className={styles.presetRow}>
              {ENDPOINT_PRESETS.map((preset) => {
                const isActive = activePreset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`${styles.presetPill} ${isActive ? styles.presetPillActive : ""}`}
                    onClick={() => applyPreset(preset.id)}
                  >
                    {preset.id === "custom" ? t("setup.presetCustom") : preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className={styles.section}>
            <span className={styles.label}>{t("setup.protocolLabel")}</span>
            <Select
              value={api}
              onChange={(value) => setApi(value as ShoggothEndpointApi)}
            >
              {SHOGGOTH_ENDPOINT_API_OPTIONS.map((option) => (
                <Option key={option} value={option}>
                  {ENDPOINT_API_LABELS[option]}
                </Option>
              ))}
            </Select>
            <p className={styles.hint}>{t("setup.protocolHint")}</p>
          </div>

          <div className={styles.section}>
            <label className={styles.label} htmlFor="chat-setup-url">
              {t("setup.url")}
            </label>
            <input
              id="chat-setup-url"
              type="url"
              className={styles.input}
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder={
                ENDPOINT_PRESETS.find((item) => item.id === activePreset)?.baseUrl ||
                "https://api.openai.com/v1"
              }
              autoComplete="off"
              spellCheck={false}
            />
          </div>

          <div className={styles.section}>
            <label className={styles.label} htmlFor="chat-setup-apikey">
              {t("setup.apiKey")}
            </label>
            <div className={styles.keyWrap}>
              <input
                id="chat-setup-apikey"
                type={showKey ? "text" : "password"}
                className={styles.keyInput}
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                placeholder={t("setup.apiKeyHint")}
                autoComplete="off"
                spellCheck={false}
              />
              <button
                type="button"
                className={styles.keyToggle}
                aria-label={t("setup.toggleKeyVisibility")}
                aria-pressed={showKey}
                onClick={() => setShowKey((prev) => !prev)}
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
                  <circle cx="12" cy="12" r="3" />
                  {showKey ? <path d="M3 3l18 18" /> : null}
                </svg>
              </button>
            </div>
          </div>

          <div className={styles.section}>
            <div className={styles.modelsHeader}>
              <label className={styles.label} htmlFor="chat-setup-model-search">
                {t("models.settings.endpoints.modelsLabel")}
              </label>
              {fetching ? <span className={styles.statusTag}>{t("models.settings.endpoints.fetching")}</span> : null}
            </div>

            <div className={styles.searchWrap}>
              <svg
                className={styles.searchIcon}
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" />
              </svg>
              <input
                id="chat-setup-model-search"
                type="search"
                className={styles.searchInput}
                value={modelQuery}
                onChange={(event) => setModelQuery(event.target.value)}
                placeholder={t("setup.filterModels")}
              />
            </div>

            {visibleModels.length > 0 ? (
              <div className={styles.modelList} role="listbox" aria-multiselectable="true">
                {visibleModels.map((modelId) => {
                  const isSelected = selected.includes(modelId);
                  const isDefault = selected[0] === modelId;
                  return (
                    <button
                      key={modelId}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      className={`${styles.modelRow} ${isSelected ? styles.modelRowSelected : ""}`}
                      onClick={() => toggleModel(modelId)}
                    >
                      <span className={styles.modelName}>{modelId}</span>
                      {isDefault ? (
                        <span className={styles.defaultBadge}>
                          {t("models.settings.endpoints.defaultBadge")}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}

            {fetchNote ? <p className={styles.note}>{fetchNote}</p> : null}

            <div className={styles.manualRow}>
              <input
                type="text"
                className={styles.manualInput}
                value={manual}
                onChange={(event) => setManual(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    addManualModel();
                  }
                }}
                placeholder={t("models.settings.endpoints.manualPlaceholder")}
              />
              <button
                type="button"
                className={styles.manualBtn}
                disabled={!manual.trim()}
                onClick={addManualModel}
              >
                {t("models.settings.endpoints.manualAdd")}
              </button>
            </div>
          </div>

          {loginUrl ? (
            <p className={styles.loginHint}>
              {t("setup.loginWaiting")}{" "}
              <a href={loginUrl} target="_blank" rel="noopener noreferrer">
                {t("setup.loginReopen")}
              </a>
            </p>
          ) : null}

          {message ? <p className={styles.error}>{message}</p> : null}
        </div>

        <footer className={styles.footer}>
          <button
            type="button"
            className={styles.saveBtn}
            disabled={!canSave}
            onClick={() => void save()}
          >
            {busy ? t("common.saving") : t("setup.saveEndpoint")}
          </button>
          <button
            type="button"
            className={styles.chatgptBtn}
            disabled={loginBusy}
            onClick={() => void startChatGptLogin()}
          >
            {t("setup.chatgptLogin")}
          </button>
        </footer>
      </aside>
    </div>
  );
}
