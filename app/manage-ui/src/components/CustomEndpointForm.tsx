import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ApiError,
  bindShoggothEndpoint,
  listCustomEndpoints,
  saveCustomEndpoint,
  validateCustomEndpoint,
} from "../api/client";
import { measureTelemetry, telemetryOnboardingStep } from "../lib/productTelemetry";
import { endpointDefaults, providerOperationId } from "../lib/shoggothProvider";
import { Field, TextInput } from "./Field";
import styles from "./CustomEndpointForm.module.css";

function fetchableUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol.startsWith("http") && Boolean(url.host);
  } catch {
    return false;
  }
}

// Custom OpenAI Responses endpoint configuration shared with onboarding drawer.
// Fetches models after URL/API key input, supports multi-select and manual entry,
// saves all selected models, and binds the first selected model as Shoggoth's default.
export function CustomEndpointForm({
  profileId,
  onConfigured,
}: {
  profileId: string | null;
  onConfigured: () => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [fetched, setFetched] = useState<string[]>([]);
  const [selection, setSelected] = useState<string[] | null>(null);
  const [suggested, setSuggested] = useState<string[]>([]);
  const selected = selection ?? suggested;
  const [manual, setManual] = useState("");
  const chipsRef = useRef<HTMLDivElement>(null);
  const revealRef = useRef<string | null>(null);
  const [revealTick, setRevealTick] = useState(0);
  const [fetching, setFetching] = useState(false);
  const [fetchNote, setFetchNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const url = baseUrl.trim();
  const key = apiKey.trim();
  const typed = manual.trim();

  useEffect(() => { setSelected(null); }, [url, key]);
  useEffect(() => {
    setFetched([]);
    setSuggested([]);
    setFetchNote(null);
    setFetching(false);
    if (!fetchableUrl(url)) return;
    const abort = new AbortController();
    const timer = window.setTimeout(async () => {
      setFetching(true);
      try {
        const result = await validateCustomEndpoint("shoggoth", profileId ?? undefined, {
          name: "endpoint",
          baseUrl: url,
          model: "",
          api: "openai-responses",
          ...(key ? { apiKey: key } : {}),
        }, abort.signal);
        if (abort.signal.aborted) return;
        const found = result.models ?? [];
        setFetched(found);
        if (result.ok) setSuggested(result.suggestedModels ?? (found.length === 1 ? found : []));
        setFetchNote(!result.ok
          ? t(result.code === "authentication_failed"
            ? "models.settings.endpoints.fetchAuthFailed" : "models.settings.endpoints.fetchFailed")
          : found.length === 0 ? t("models.settings.endpoints.fetchEmpty") : null);
      } catch {
        if (!abort.signal.aborted) setFetchNote(t("models.settings.endpoints.fetchFailed"));
      } finally {
        if (!abort.signal.aborted) setFetching(false);
      }
    }, 700);
    return () => {
      window.clearTimeout(timer);
      abort.abort();
    };
  }, [url, key, profileId, t]);

  const chips = [...new Set([...fetched, ...selected])];
  const toggle = (id: string) => setSelected(
    selected.includes(id) ? selected.filter((entry) => entry !== id) : [...selected, id]);
  const addManual = () => {
    if (!typed) return;
    revealRef.current = typed;
    setRevealTick((n) => n + 1);
    setSelected(selected.includes(typed) ? selected : [...selected, typed]);
    setManual("");
  };

  useEffect(() => {
    const id = revealRef.current;
    const box = chipsRef.current;
    if (!id || !box) return;
    revealRef.current = null;
    const chip = [...box.children].find((el) => (el as HTMLElement).dataset.model === id) as HTMLElement | undefined;
    if (!chip) return;
    const top = chip.offsetTop;
    const bottom = top + chip.offsetHeight;
    const target = top < box.scrollTop ? top
      : bottom > box.scrollTop + box.clientHeight ? bottom - box.clientHeight : null;
    if (target === null) return;
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.scrollTo({ top: target, behavior: smooth ? "smooth" : "auto" });
  }, [revealTick]);

  const canSubmit = !busy && fetchableUrl(url) && selected.length > 0;

  const submit = async () => {
    if (!canSubmit) return;
    const telemetryEpoch = telemetryOnboardingStep("configuration_started");
    setBusy(true);
    setMessage(null);
    try {
      const { endpoints } = await listCustomEndpoints("shoggoth", profileId ?? undefined, { refreshAuth: false });
      const bare = (value: string) => {
        const root = new URL(value.trim()).href.replace(/\/+$/, "");
        return root === "https://api.openai.com" ? root + "/v1" : root;
      };
      const existing = endpoints.find((entry) => bare(entry.baseUrl) === bare(url));
      const { id, name } = existing ?? endpointDefaults(url, endpoints);
      await measureTelemetry("model_save", "shoggoth", async () => {
        await saveCustomEndpoint("shoggoth", profileId ?? undefined, {
          id,
          name,
          ...(!existing ? { creationId: providerOperationId("endpoint-create") } : {}),
          baseUrl: url,
          api: "openai-responses",
          model: selected[0],
          models: [...selected, ...(existing?.models ?? []).filter((entry) => !selected.includes(entry))],
          discoverModels: false,
          ...(key ? { apiKey: key } : {}),
        });
        await bindShoggothEndpoint({
          profileId,
          operationId: providerOperationId("endpoint-bind"),
          providerRef: id,
          defaultModel: selected[0],
          createdAt: Date.now(),
        });
      });
      if (await onConfigured()) telemetryOnboardingStep("connection_verified", telemetryEpoch);
    } catch (error) {
      setMessage(error instanceof ApiError && error.code === "CUSTOM_ENDPOINT_REJECTED" && error.message
        ? error.message
        : t("shoggothProvider.failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.form}>
      <Field label={t("setup.url")} hint={t("setup.urlHint")}>
        <TextInput value={baseUrl} disabled={busy} placeholder="https://api.example.com/v1"
          spellCheck={false} autoComplete="off" onChange={(event) => setBaseUrl(event.target.value)} />
      </Field>
      <Field label={t("setup.apiKey")} hint={t("setup.apiKeyHint")}>
        <TextInput type="password" value={apiKey} disabled={busy} autoComplete="off"
          onChange={(event) => setApiKey(event.target.value)} />
      </Field>
      <div className={styles.models}>
        <span className="field-label">{t("models.settings.endpoints.modelsLabel")}</span>
        <span className="field-hint">{t("models.settings.endpoints.modelsHint")}</span>
        {(fetching || fetchNote) && (
          <span className="field-hint" role="status">
            {fetching ? t("models.settings.endpoints.fetching") : fetchNote}
          </span>
        )}
        {chips.length > 0 && (
          <div className={styles.chips} ref={chipsRef}>
            {chips.map((id) => (
              <button key={id} type="button" className={styles.chip} data-model={id} aria-pressed={selected.includes(id)}
                disabled={busy} onClick={() => toggle(id)}>
                {id}
                {selected[0] === id && (
                  <span className={styles.chipDefault}>{t("models.settings.endpoints.defaultBadge")}</span>
                )}
              </button>
            ))}
          </div>
        )}
        <div className={styles.manualRow}>
          <TextInput value={manual} disabled={busy} spellCheck={false} autoComplete="off"
            placeholder={t("models.settings.endpoints.manualPlaceholder")}
            onChange={(event) => setManual(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                addManual();
              }
            }} />
          <button type="button" className="btn-secondary btn-md" disabled={busy || !typed} onClick={addManual}>
            {t("models.settings.endpoints.manualAdd")}
          </button>
        </div>
      </div>
      <div className={styles.formActions}>
        <button type="button" className={`btn-dark btn-md ${styles.submit}`} disabled={!canSubmit} onClick={() => void submit()}>
          {busy ? t("common.saving") : t("shoggothProvider.configure")}
        </button>
        {message && <span className="ui-hint" role="status">{message}</span>}
      </div>
    </div>
  );
}
