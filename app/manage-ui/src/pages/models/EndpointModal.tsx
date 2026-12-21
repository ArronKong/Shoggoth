import { IconSearch } from "../../components/ActionIcons";
import { measureTelemetry } from "../../lib/productTelemetry";
import { providerOperationId } from "../../lib/shoggothProvider";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { CustomEndpoint, CustomEndpointInput, CustomEndpointsSnapshot } from "../../types";
import { Field, Option, Select, TextInput } from "../../components/Field";
import Modal from "../../components/Modal";
import { useConfirm, useToast } from "../../components/ui";
import { ProviderSecretField } from "../keys/ProviderCredentialFields";
import {
  createEndpointMutationSession,
  endpointOutcomeReferences as outcomeReferences,
  isEndpointMutationComplete,
  type EndpointController,
  type EndpointMutationOutcome,
} from "./endpoint-controller";
import {
  getModelOperationRecoverySnapshot,
  modelOperationRecoveryBlocks,
  subscribeModelOperationRecovery,
} from "./model-operation-recovery";
import styles from "./CustomEndpointsPanel.module.css";
import { endpointMutationNotice } from "./endpoint-mutation-state";
import { useSlowPending } from "./useSlowPending";

const slugify = (raw: string) =>
  raw
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .toLowerCase();

const API_LABELS: Record<string, string> = {
  chat_completions: "OpenAI Chat Completions",
  "openai-completions": "OpenAI Chat Completions",
  codex_responses: "OpenAI Responses API",
  "openai-responses": "OpenAI Responses API",
  anthropic_messages: "Anthropic Messages",
  "anthropic-messages": "Anthropic Messages",
  "openai-chatgpt-responses": "ChatGPT Responses",
  "google-generative-ai": "Google Gemini API",
  "google-vertex": "Google Vertex AI",
  "github-copilot": "GitHub Copilot",
  "bedrock-converse-stream": "Amazon Bedrock Converse",
  ollama: "Ollama",
  "azure-openai-responses": "Azure OpenAI Responses",
};

function fetchableUrl(raw: string): boolean {
  try {
    const url = new URL(raw.trim());
    return Boolean(url.protocol.startsWith("http") && url.host);
  } catch {
    return false;
  }
}

export default function EndpointModal({
  open,
  controller,
  snapshot,
  endpoint,
  onClose,
  onOpenChangeComplete,
  onSaved,
  onSnapshot,
  onActivation,
}: {
  open: boolean;
  controller: EndpointController;
  snapshot: CustomEndpointsSnapshot;
  /** null = 新增；有值 = 编辑该端点 */
  endpoint: CustomEndpoint | null;
  onClose: () => void;
  onOpenChangeComplete: (open: boolean) => void;
  onSaved: (snapshot?: CustomEndpointsSnapshot) => void;
  onSnapshot?: (snapshot: CustomEndpointsSnapshot) => void;
  onActivation?: (activation?: { kind: string; available?: boolean } | null) => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const confirm = useConfirm();
  const editing = Boolean(endpoint);
  const form = snapshot.form;
  const formalOperations = form?.singleModelMutations === true || form?.configurationDraft === true;
  const modelRecovery = useSyncExternalStore(subscribeModelOperationRecovery, () =>
    getModelOperationRecoverySnapshot(controller.backend),
  );
  const nameIsProviderId = form?.nameIsProviderId === true;
  const providerIdReadOnly = editing && form?.providerIdEditable !== true;
  const nameReadOnly = editing && form?.nameEditable === false;
  const canRevealKey = Boolean(endpoint?.canRevealApiKey && controller.revealApiKey);
  const canClearKey = Boolean(endpoint?.canClearApiKey && controller.clearApiKey);
  const firstModelIsDefault = form?.firstModelIsDefault !== false;
  const allowPrimaryRemoval = form?.allowPrimaryModelRemoval === true;
  const apiOptions = form?.apiOptions ?? [];

  const [baseUrl, setBaseUrl] = useState(endpoint?.baseUrl ?? "");
  const suggestion = editing
    ? undefined
    : controller.suggestCreationDefaults?.(baseUrl, snapshot.endpoints);
  const autoSetup = suggestion !== undefined;
  const [creationId] = useState(() =>
    autoSetup ? providerOperationId("endpoint-create") : undefined,
  );
  const [nameOverride, setName] = useState(endpoint?.name);
  const name = nameOverride ?? suggestion?.name ?? "";
  const [id, setId] = useState(endpoint?.id ?? "");
  const [idTouched, setIdTouched] = useState(editing);
  const providerId =
    nameIsProviderId || idTouched ? id.trim() : slugify(nameOverride ?? "") || suggestion?.id || "";
  const endpointName = nameIsProviderId ? providerId : name.trim();
  const providerIdInvalid = Boolean(providerId) && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(providerId);
  const [apiKey, setApiKey] = useState("");
  const [baseHash] = useState(form?.configRevision);
  const [keyEditing, setKeyEditing] = useState(false);
  const keyBeforeEdit = useRef("");
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [revealing, setRevealing] = useState(false);
  const [api, setApi] = useState(endpoint?.api ?? form?.defaultApi ?? apiOptions[0] ?? "");
  const [apiChanged, setApiChanged] = useState(false);
  // null means follow discovery until the first explicit change, including deselecting all.
  const [selection, setSelected] = useState<string[] | null>(() =>
    autoSetup ? null : [...new Set(endpoint?.models ?? [])],
  );
  const [suggested, setSuggested] = useState<string[]>([]);
  const chosen = selection ?? suggested;
  const [fetched, setFetched] = useState<string[]>([]);
  const [fetching, setFetching] = useState(false);
  const [fetchNote, setFetchNote] = useState<string | { translationKey: string } | null>(null);
  const [manual, setManual] = useState("");
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const slowSave = useSlowPending(saving || clearing);
  const [mutationOutcome, setMutationOutcome] = useState<EndpointMutationOutcome | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const primaryUsage = (mutationOutcome?.recovery?.baseline ?? endpoint)?.primaryModelUsage ?? [];
  const selected = allowPrimaryRemoval
    ? chosen
    : [...new Set([...chosen, ...primaryUsage.map((usage) => usage.modelId)])];
  const primaryOwners = (usage: (typeof primaryUsage)[number]) => [
    ...(usage.isDefault ? [t("models.settings.endpoints.primaryDefaultScope")] : []),
    ...usage.agentIds,
  ];
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const fetchEpoch = useRef(0);
  const revealEpoch = useRef(0);
  const mutationEpoch = useRef(0);
  const saveSession = useMemo(
    () => ({
      current: createEndpointMutationSession(controller.backend, editing ? "edit" : "create"),
    }),
    [controller, editing],
  );
  const clearSession = useMemo(
    () => createEndpointMutationSession(controller.backend, "clear-key"),
    [controller],
  );

  const inputForRequest = (): CustomEndpointInput => {
    const input: CustomEndpointInput = {
      id: providerId || undefined,
      ...(creationId ? { creationId } : {}),
      name: endpointName,
      baseUrl: baseUrl.trim(),
      model: selected[0] ?? "",
      models: selected,
      discoverModels: false,
    };
    if (apiKey.trim()) input.apiKey = apiKey.trim();
    if (form?.configurationDraft) {
      input.credentialScope = "provider";
      input.baseHash = baseHash;
    }
    // An unchanged edit preserves the saved mode; Hermes uses an explicit empty mode for auto-detect.
    if (apiChanged || (api && !editing)) input.api = api;
    return input;
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    const epoch = ++fetchEpoch.current;
    setFetched([]);
    setSuggested([]);
    if (autoSetup) setSelected(null);
    setFetchNote(null);
    if (!open || form?.configurationDraft || !fetchableUrl(baseUrl)) {
      setFetching(false);
      return;
    }
    const abort = new AbortController();
    const timer = window.setTimeout(async () => {
      setFetching(true);
      setFetchNote(null);
      try {
        const request = inputForRequest();
        if (apiOptions.length > 0) request.api = api;
        request.name = request.name || "endpoint";
        request.model = "";
        const result = await controller.validate(request, abort.signal);
        if (epoch !== fetchEpoch.current) return;
        setFetched(result.models ?? []);
        if (autoSetup && result.ok) setSuggested(result.suggestedModels ?? []);
        if (result.code === "catalog_after_save") {
          setFetchNote({ translationKey: "models.settings.endpoints.fetchCatalogAfterSave" });
        } else if (!result.ok) {
          const translationKey =
            result.code === "authentication_failed"
              ? "models.settings.endpoints.fetchAuthFailed"
              : "models.settings.endpoints.fetchFailed";
          setFetchNote(
            result.code ? { translationKey } : result.message || { translationKey: "common.error" },
          );
        } else if (!result.models?.length) {
          setFetchNote({ translationKey: "models.settings.endpoints.fetchEmpty" });
        }
      } catch (error) {
        if (epoch !== fetchEpoch.current || abort.signal.aborted) return;
        setFetchNote(error instanceof Error ? error.message : String(error));
      } finally {
        if (epoch === fetchEpoch.current) setFetching(false);
      }
    }, 700);
    return () => {
      fetchEpoch.current += 1;
      window.clearTimeout(timer);
      abort.abort();
    };
    // name/selected/id 不触发目录探测；它们不改变远端连接身份。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller, open, baseUrl, apiKey, api, apiChanged, autoSetup, form?.configurationDraft]);

  useEffect(
    () => () => {
      fetchEpoch.current += 1;
      revealEpoch.current += 1;
      mutationEpoch.current += 1;
      controller.release?.(saveSession.current);
      controller.release?.(clearSession);
    },
    [clearSession, controller, saveSession],
  );

  const chips = useMemo(
    () => [...new Set([...fetched, ...selected, ...primaryUsage.map((usage) => usage.modelId)])],
    [fetched, selected, primaryUsage],
  );
  const visibleChips = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return chips;
    return chips.filter((model) => model.toLowerCase().includes(normalized));
  }, [chips, query]);

  const toggle = (model: string) => {
    if (!allowPrimaryRemoval && primaryUsage.some((usage) => usage.modelId === model)) return;
    setSelected(
      chosen.includes(model)
        ? chosen.filter((candidate) => candidate !== model)
        : [...chosen, model],
    );
  };

  const addManual = () => {
    const model = manual.trim();
    if (!model) return;
    setSelected(chosen.includes(model) ? chosen : [...chosen, model]);
    setManual("");
  };

  const noteOutcome = (outcome: EndpointMutationOutcome) => {
    if (outcome.activation) onActivation?.(outcome.activation);
  };

  const retainIncomplete = (outcome: EndpointMutationOutcome) => {
    setMutationOutcome(outcome);
    setMutationError(null);
    if (outcome.snapshot) onSnapshot?.(outcome.snapshot);
    toast.error(t("models.settings.endpoints.operationIncomplete"));
  };

  const finishOutcome = (outcome: EndpointMutationOutcome, successMessage: string): boolean => {
    noteOutcome(outcome);
    if (outcome.status === "applied" && outcome.configSaved === true) {
      setMutationOutcome(null);
      setMutationError(null);
      setApiKey("");
      controller.release?.(
        outcome.operationId === clearSession.rootOperationId ? clearSession : saveSession.current,
      );
      toast.success(
        outcome.operationId === clearSession.rootOperationId
          ? successMessage
          : t("models.settings.endpoints.nativeSaveOk"),
      );
      if (outcome.warnings?.length) toast.info(outcome.warnings.join("；"));
      else if (outcome.sync === "pending") toast.info(t("models.dirManagedRefreshFailed"));
      onSaved(outcome.snapshot);
      return true;
    }
    if (!isEndpointMutationComplete(outcome)) {
      retainIncomplete(outcome);
      return false;
    }
    setMutationOutcome(null);
    setMutationError(null);
    if (outcome.snapshot.warnings?.length) toast.error(outcome.snapshot.warnings.join("; "));
    else toast.success(successMessage);
    setApiKey("");
    controller.release?.(
      outcome.operationId === clearSession.rootOperationId ? clearSession : saveSession.current,
    );
    onSaved(outcome.snapshot);
    return true;
  };

  const recoveryLocked = mutationOutcome?.recovery?.locked === true;
  const recoveryNeedsSecret = mutationOutcome?.recovery?.needsSecret === true;
  const recoverySession =
    mutationOutcome?.operationId === clearSession.rootOperationId
      ? clearSession
      : saveSession.current;
  const canRetry =
    recoveryLocked &&
    mutationOutcome?.recovery?.retryable !== false &&
    Boolean(controller.retry) &&
    (!recoveryNeedsSecret || Boolean(apiKey.trim()));
  const pendingOriginal =
    formalOperations &&
    !modelRecovery.advisory &&
    (!modelRecovery.storageVerified ||
      (modelRecovery.required &&
        (modelRecovery.journal !== "ready" ||
          modelRecovery.operations.some(
            (row) => row.providerKey === providerId || row.providerKey === endpoint?.id,
          ))));
  const canSave = Boolean(
    !(formalOperations && recoveryLocked) &&
      !pendingOriginal &&
      !saving &&
      !clearing &&
      (recoveryLocked
        ? canRetry
        : endpointName &&
          (!autoSetup || providerId) &&
          !providerIdInvalid &&
          baseUrl.trim() &&
          (selected.length > 0 || form?.allowEmptyModels === true)),
  );

  const confirmBlockedModelRemoval = async (
    outcome: EndpointMutationOutcome,
    epoch: number,
  ): Promise<{ outcome: EndpointMutationOutcome; cancelled: boolean }> => {
    const confirmed = new Set<string>();
    while (epoch === mutationEpoch.current) {
      const blocked = outcome.recovery?.blockedRemoval;
      if (!blocked || !controller.confirmBlockedRemoval || confirmed.has(blocked.operationId))
        break;
      const approved = await confirm({
        title: t("models.settings.endpoints.removeModelTitle"),
        message: (
          <div>
            <p>
              {t("models.settings.endpoints.removeModelConfirm", {
                name: (blocked.modelIds ?? [blocked.modelId]).join("、"),
              })}
            </p>
            {outcomeReferences(outcome).some((reference) =>
              reference.referenceKey?.endsWith(".model.primary"),
            ) && <p>{t("models.settings.endpoints.removePrimaryModelConfirm")}</p>}
            {outcomeReferences(outcome).length > 0 && (
              <ul className={styles.referenceList}>
                {outcomeReferences(outcome).map((reference, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                  <li key={`${reference.store}:${reference.referenceKey ?? ""}:${index}`}>
                    <span className="mono">{reference.store}</span>
                    {reference.referenceKey && (
                      <>
                        {" "}
                        · <span className="mono">{reference.referenceKey}</span>
                      </>
                    )}
                    {reference.scope && <> · {reference.scope}</>}
                    {reference.agent && <> · {reference.agent}</>}
                    {reference.profile && <> · {reference.profile}</>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ),
        confirmLabel: t("models.settings.endpoints.removeModelContinue"),
        danger: true,
      });
      if (!approved) return { outcome, cancelled: true };
      if (epoch !== mutationEpoch.current) break;
      confirmed.add(blocked.operationId);
      outcome = await controller.confirmBlockedRemoval(saveSession.current, blocked.operationId);
    }
    return { outcome, cancelled: false };
  };

  const doSave = async () => {
    if (!canSave) return;
    const epoch = ++mutationEpoch.current;
    const activeController = controller;
    setSaving(true);
    setMutationError(null);
    // A new editable submission is a new intent. Only recovery retries retain
    // the previous operation identity, even if earlier children already applied.
    if (
      !recoveryLocked &&
      (!mutationOutcome ||
        mutationOutcome.recovery?.locked === false ||
        mutationOutcome.operationId === clearSession.rootOperationId)
    ) {
      controller.release?.(saveSession.current);
      saveSession.current = createEndpointMutationSession(
        controller.backend,
        editing ? "edit" : "create",
      );
    }
    try {
      const first =
        recoveryLocked && controller.retry
          ? await controller.retry(
              recoverySession,
              recoveryNeedsSecret ? { apiKey: apiKey.trim() } : undefined,
            )
          : await measureTelemetry(
              "model_save",
              controller.backend,
              () =>
                controller.save(
                  inputForRequest(),
                  saveSession.current,
                  mutationOutcome?.recovery?.baseline ?? endpoint ?? undefined,
                ),
              (result) =>
                result.status === "applied" || result.configSaved === true
                  ? "success"
                  : result.recovery?.locked
                    ? null
                    : "error",
            );
      if (epoch !== mutationEpoch.current || activeController !== controller) return;
      const { outcome, cancelled } =
        recoverySession.kind === "clear-key"
          ? { outcome: first, cancelled: false }
          : await confirmBlockedModelRemoval(first, epoch);
      if (epoch !== mutationEpoch.current || activeController !== controller) return;
      if (cancelled) {
        noteOutcome(outcome);
        const zeroWrite = outcome.steps.every(
          (step) => step.status === "blocked" && step.stage === "preflight",
        );
        if (zeroWrite) controller.release?.(saveSession.current);
        setMutationOutcome(zeroWrite ? null : outcome);
        setMutationError(null);
        return;
      }
      finishOutcome(
        outcome,
        t(
          recoverySession.kind === "clear-key"
            ? "models.settings.endpoints.clearKeyOk"
            : "models.settings.endpoints.saveOk",
        ),
      );
    } catch (error) {
      if (epoch !== mutationEpoch.current || activeController !== controller) return;
      const message = error instanceof Error ? error.message : String(error);
      setMutationError(message);
      toast.error(message);
    } finally {
      if (epoch === mutationEpoch.current && activeController === controller) setSaving(false);
    }
  };

  const doReveal = async () => {
    if (revealing) return;
    if (revealedKey !== null) {
      revealEpoch.current += 1;
      setRevealedKey(null);
      return;
    }
    if (apiKey.trim()) {
      setRevealedKey(apiKey.trim());
      return;
    }
    if (!endpoint || !controller.revealApiKey) return;
    const epoch = ++revealEpoch.current;
    const abort = new AbortController();
    setRevealing(true);
    try {
      const value = await controller.revealApiKey(endpoint, abort.signal);
      if (epoch === revealEpoch.current && value !== null) setRevealedKey(value);
    } catch (error) {
      if (!abort.signal.aborted && epoch === revealEpoch.current) {
        toast.error(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (epoch === revealEpoch.current) setRevealing(false);
    }
  };

  const doClear = async () => {
    if (!endpoint || !controller.clearApiKey || clearing || pendingOriginal) return;
    const guardEpoch = mutationEpoch.current;
    const approved = await confirm({
      title: t("models.settings.endpoints.clearKeyTitle", { name: endpoint.name }),
      message: t(
        form?.configurationDraft
          ? "models.dirClearProviderKeyMessage"
          : "models.settings.endpoints.clearKeyConfirm",
        { name: endpoint.name },
      ),
      confirmLabel: t("models.settings.endpoints.clearKey"),
      danger: true,
    });
    if (
      !approved ||
      guardEpoch !== mutationEpoch.current ||
      (formalOperations && modelOperationRecoveryBlocks(controller.backend, endpoint.id))
    )
      return;
    const epoch = ++mutationEpoch.current;
    const activeController = controller;
    setClearing(true);
    setMutationError(null);
    try {
      const outcome = await controller.clearApiKey(
        endpoint,
        clearSession,
        form?.configurationDraft ? { credentialScope: "provider", baseHash } : undefined,
      );
      if (epoch !== mutationEpoch.current || activeController !== controller) return;
      finishOutcome(outcome, t("models.settings.endpoints.clearKeyOk"));
    } catch (error) {
      if (epoch !== mutationEpoch.current || activeController !== controller) return;
      const message = error instanceof Error ? error.message : String(error);
      setMutationError(message);
      toast.error(message);
    } finally {
      if (epoch === mutationEpoch.current && activeController === controller) setClearing(false);
    }
  };

  const references = mutationOutcome ? outcomeReferences(mutationOutcome) : [];
  const apiLabel = (value: string) =>
    value
      ? Object.hasOwn(API_LABELS, value)
        ? API_LABELS[value]
        : value
      : t("models.settings.endpoints.apiAuto");
  const protocolChoices = apiOptions.includes(api) ? apiOptions : [api, ...apiOptions];
  const apiProtocolField = apiOptions.length > 0 && (
    <Field label={t("models.settings.endpoints.apiProtocol")}>
      {apiOptions.length === 1 ? (
        <p className={styles.fixedProtocol} role="note">
          {t("models.settings.endpoints.apiFixed", { protocol: apiLabel(apiOptions[0]) })}
        </p>
      ) : (
        <Select
          value={api}
          disabled={recoveryLocked}
          onChange={(value) => {
            setApi(value);
            setApiChanged(true);
          }}
        >
          {protocolChoices.map((option) => (
            <Option key={option} value={option}>
              {apiLabel(option)}
            </Option>
          ))}
        </Select>
      )}
    </Field>
  );

  const requestClose = () => {
    mutationEpoch.current += 1;
    controller.release?.(saveSession.current);
    controller.release?.(clearSession);
    setApiKey("");
    setRevealedKey(null);
    onClose();
  };

  return (
    <Modal
      open={open}
      title={
        editing ? t("models.settings.endpoints.formEdit") : t("models.settings.endpoints.formAdd")
      }
      onClose={requestClose}
      onOpenChangeComplete={onOpenChangeComplete}
      width={720}
      dismissible={!saving && !clearing}
      footer={
        <>
          <button
            type="button"
            className="btn-secondary"
            disabled={saving || clearing}
            onClick={requestClose}
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={!canSave}
            onClick={() => void doSave()}
          >
            {saving
              ? t("common.saving")
              : recoveryLocked
                ? t("models.settings.endpoints.retryMutation")
                : t("common.save")}
          </button>
        </>
      }
    >
      <div className={styles.modalGrid}>
        {!nameIsProviderId && (
          <Field label={t("models.settings.endpoints.name")}>
            <TextInput
              value={name}
              autoComplete="off"
              placeholder="openai"
              disabled={nameReadOnly || recoveryLocked}
              onChange={(event) => {
                setName(event.target.value);
                if (!idTouched) setId(slugify(event.target.value));
              }}
            />
          </Field>
        )}
        <Field
          label={t("models.settings.endpoints.providerId")}
          error={providerIdInvalid ? t("models.settings.endpoints.idInvalid") : undefined}
        >
          <TextInput
            value={providerId}
            spellCheck={false}
            autoComplete="off"
            placeholder={nameIsProviderId ? "openai" : undefined}
            disabled={providerIdReadOnly || recoveryLocked}
            aria-invalid={providerIdInvalid || undefined}
            title={providerIdReadOnly ? t("models.settings.endpoints.idLocked") : undefined}
            onChange={(event) => {
              setIdTouched(true);
              setId(nameIsProviderId ? event.target.value : slugify(event.target.value));
            }}
          />
        </Field>
        {form?.configurationDraft && editing && providerId !== endpoint?.id && (
          <p className="ui-hint">{t("models.settings.endpoints.nativeRenameHint")}</p>
        )}
        {nameIsProviderId && apiProtocolField}
        <Field label={t("models.settings.endpoints.url")}>
          <TextInput
            value={baseUrl}
            spellCheck={false}
            autoComplete="off"
            placeholder="https://api.example.com/v1"
            disabled={recoveryLocked}
            onChange={(event) => setBaseUrl(event.target.value)}
          />
        </Field>
        <Field
          label={t("models.settings.endpoints.apiKey")}
          hint={
            controller.backend === "shoggoth" && endpoint?.hasApiKey
              ? t("models.settings.endpoints.keepSavedApiKey")
              : undefined
          }
        >
          <ProviderSecretField
            secret={{
              value: null,
              configured: Boolean(
                apiKey.trim() || endpoint?.hasApiKey || endpoint?.apiKeyStatusUnknown,
              ),
              preview: apiKey.trim()
                ? apiKey.trim().length >= 10
                  ? `${apiKey.trim().slice(0, 4)}...${apiKey.trim().slice(-4)}`
                  : "••••••"
                : endpoint?.apiKeyStatusUnknown && !endpoint.hasApiKey
                  ? t("models.dirNativeKeyStatusUnknown")
                  : endpoint?.apiKeyPreview || t("models.settings.endpoints.apiKeySet"),
              placeholder: t("models.settings.endpoints.apiKeyOptional"),
              ariaLabel: t("models.settings.endpoints.apiKey"),
            }}
            editValue={keyEditing || recoveryNeedsSecret ? apiKey : null}
            revealedValue={revealedKey}
            busy={
              saving ||
              clearing ||
              revealing ||
              pendingOriginal ||
              (recoveryLocked && !recoveryNeedsSecret)
            }
            editDisabled={
              form?.canEditApiKey === false ||
              pendingOriginal ||
              (recoveryLocked && !recoveryNeedsSecret)
            }
            canReveal={Boolean(apiKey.trim()) || canRevealKey}
            canClear={canClearKey || (!endpoint?.hasApiKey && Boolean(apiKey.trim()))}
            clearLabel={t("models.settings.endpoints.clearKey")}
            onBeginEdit={() => {
              revealEpoch.current += 1;
              setRevealedKey(null);
              keyBeforeEdit.current = apiKey;
              setKeyEditing(true);
            }}
            onChange={setApiKey}
            onSave={() => {
              if (!apiKey.trim()) return;
              setApiKey(apiKey.trim());
              setKeyEditing(false);
            }}
            onCancel={() => {
              setApiKey(keyBeforeEdit.current);
              setKeyEditing(false);
            }}
            onReveal={() => void doReveal()}
            onClear={() => {
              if (endpoint?.hasApiKey) void doClear();
              else {
                setApiKey("");
                setRevealedKey(null);
              }
            }}
          />
        </Field>
        {!nameIsProviderId && apiProtocolField}
      </div>

      {(pendingOriginal || (form?.singleModelMutations === true && recoveryLocked)) && (
        <div className={styles.recoveryBox} role="status" data-endpoint-original-operation-lock>
          <p>{t("models.dirManagedPending")}</p>
        </div>
      )}

      {slowSave && (
        <p className={styles.recoveryNote} role="status">
          {t("models.savingSlow")}
        </p>
      )}

      {(mutationOutcome || mutationError) && (
        <div className={styles.recoveryBox} role="status">
          <strong>{t("models.settings.endpoints.recoveryTitle")}</strong>
          {mutationError ? (
            <p>{mutationError}</p>
          ) : (
            mutationOutcome && (
              <>
                <p>
                  {t("models.settings.endpoints.mutationIncomplete", {
                    status: mutationOutcome.status,
                    code: mutationOutcome.code ?? mutationOutcome.recovery?.code ?? "—",
                    stage: mutationOutcome.stage ?? mutationOutcome.recovery?.stage ?? "—",
                  })}
                </p>
                <p>{t(`models.settings.endpoints.${endpointMutationNotice(mutationOutcome)}`)}</p>
                {mutationOutcome.code === "primary_model_in_use" && (
                  <p>{t("models.settings.endpoints.primaryModelInUse")}</p>
                )}
                {references.length > 0 && (
                  <ul className={styles.referenceList}>
                    {references.map((reference, index) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                      <li key={`${reference.store}:${reference.referenceKey ?? ""}:${index}`}>
                        <span className="mono">{reference.store}</span>
                        {reference.referenceKey && (
                          <>
                            {" "}
                            · <span className="mono">{reference.referenceKey}</span>
                          </>
                        )}
                        {reference.scope && <> · {reference.scope}</>}
                        {reference.agent && <> · {reference.agent}</>}
                        {reference.profile && <> · {reference.profile}</>}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )
          )}
        </div>
      )}

      <div className={styles.modelsBlock}>
        <div className={styles.modelsHead}>
          <span className={styles.modelsLabel}>{t("models.settings.endpoints.modelsLabel")}</span>
          {fetched.length > 20 && (
            <button
              type="button"
              className={`${styles.searchBtn} ${searchOpen ? styles.searchBtnOn : ""}`}
              title={t("models.settings.endpoints.searchTitle")}
              aria-label={t("models.settings.endpoints.searchTitle")}
              aria-expanded={searchOpen}
              onClick={() => {
                setSearchOpen((open) => {
                  if (open) setQuery("");
                  return !open;
                });
              }}
            >
              <IconSearch />
            </button>
          )}
        </div>
        <p className={styles.modelsHint}>
          {t(
            autoSetup
              ? "models.settings.endpoints.autoSetupHint"
              : form?.configurationDraft
                ? "models.settings.endpoints.nativeModelsHint"
                : firstModelIsDefault
                  ? "models.settings.endpoints.modelsHint"
                  : "models.settings.endpoints.modelsHintNoDefault",
          )}
        </p>
        {searchOpen && (
          <TextInput
            autoFocus
            value={query}
            spellCheck={false}
            autoComplete="off"
            placeholder={t("models.settings.endpoints.searchPlaceholder")}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setQuery("");
                setSearchOpen(false);
              }
            }}
          />
        )}
        {fetching && <p className={styles.fetchNote}>{t("models.settings.endpoints.fetching")}</p>}
        {!fetching && fetchNote && (
          <p className={styles.fetchNote}>
            {typeof fetchNote === "string" ? fetchNote : t(fetchNote.translationKey)}
          </p>
        )}
        {visibleChips.length > 0 && (
          <div className={styles.chips}>
            {visibleChips.map((model) => {
              const selectedModel = selected.includes(model);
              const usage = primaryUsage.find((item) => item.modelId === model);
              return (
                <button
                  type="button"
                  key={model}
                  className={`${styles.chip} ${selectedModel ? styles.chipOn : ""} ${usage ? styles.chipPrimary : ""}`}
                  aria-pressed={selectedModel}
                  disabled={recoveryLocked || (!allowPrimaryRemoval && Boolean(usage))}
                  title={
                    usage
                      ? t("models.settings.endpoints.primaryModelFor", {
                          agents: primaryOwners(usage).join("、"),
                        })
                      : undefined
                  }
                  onClick={() => toggle(model)}
                >
                  {model}
                  {usage && (
                    <span className={styles.chipDefault}>
                      {t("models.settings.endpoints.primaryBadge")}
                    </span>
                  )}
                  {firstModelIsDefault && selectedModel && selected[0] === model && (
                    <span className={styles.chipDefault}>
                      {t("models.settings.endpoints.defaultBadge")}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
        {query.trim() && visibleChips.length === 0 && (
          <p className={styles.fetchNote}>{t("models.settings.endpoints.searchNoMatch")}</p>
        )}
        <div className={styles.manualRow}>
          <TextInput
            value={manual}
            spellCheck={false}
            autoComplete="off"
            placeholder={t("models.settings.endpoints.manualPlaceholder")}
            disabled={recoveryLocked}
            onChange={(event) => setManual(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") addManual();
            }}
          />
          <button
            type="button"
            className="btn-secondary btn-md"
            disabled={recoveryLocked || !manual.trim()}
            onClick={addManual}
          >
            {t("models.settings.endpoints.manualAdd")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
