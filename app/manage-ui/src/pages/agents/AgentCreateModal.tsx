import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, createAgent, getAgentCreationModels } from "../../api/client";
import { Field, Switch, TextInput } from "../../components/Field";
import Modal, { ModalSection } from "../../components/Modal";
import { useToast } from "../../components/ui";
import { classifyAgentCreateError } from "../../lib/agent-create-error";
import { avatarPresetPng, uploadAvatar } from "../../lib/avatar";
import {
  lifecycleOperation,
  retainLifecycleOperation,
  type LifecycleRetryOperation,
} from "../../lib/agentLifecycleOperation";
import { measureTelemetry } from "../../lib/productTelemetry";
import { useAvatarPresetLibrary } from "../../lib/useAvatarPresetLibrary";
import { usePageCache } from "../../lib/usePageCache";
import type { AgentCreationModel, BackendDescriptor } from "../../types";
import ChatModelMenu from "../ChatModelMenu";
import AgentCreateIdentity, {
  CREATE_AVATAR_PRESET_COUNT,
  type CreateAvatar,
} from "./AgentCreateIdentity";
import form from "./AgentCreateModal.module.css";
import s from "../AgentsPage.module.css";

function emptyCreateDraft() {
  return {
    name: "",
    model: null as AgentCreationModel | null,
    cloneFromDefault: true,
    noSkills: false,
  };
}

export default function AgentCreateModal({
  descriptor,
  onClose,
  onCreated,
}: {
  descriptor: BackendDescriptor;
  onClose(): void;
  onCreated(id: string | null, avatarSaved?: boolean): void | Promise<void>;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const backend = descriptor.id;
  const hasAgentHarness = descriptor.surfaces.agentHarness === true;
  const canChooseModel = descriptor.surfaces.runtimeBindings === true || backend === "openclaw";
  const [open, setOpen] = useState(true);
  const submitting = useRef(false);
  const catalog = usePageCache(
    `agents:creation-models:${backend}`,
    () => getAgentCreationModels(backend),
    { enabled: false, loadingOnEmptyRefresh: true },
  );
  const modelLabelId = useId();
  const [createDraft, setCreateDraft] = useState(emptyCreateDraft);
  const [createNameConflict, setCreateNameConflict] = useState<string | null>(null);
  const createNameErrorId = useId();
  const createNameInvalid = createNameConflict === createDraft.name;
  const [modelRejected, setModelRejected] = useState(false);
  const selected = createDraft.model;
  const [savingCreate, setSavingCreate] = useState(false);
  const presets = useAvatarPresetLibrary(CREATE_AVATAR_PRESET_COUNT);
  const [chosenAvatar, setChosenAvatar] = useState<CreateAvatar | null>(null);
  const defaultPresetId =
    presets.library && presets.library !== "unavailable"
      ? presets.library.initialPresetId
      : undefined;
  const avatar: CreateAvatar | null =
    chosenAvatar ?? (defaultPresetId ? { kind: "preset", id: defaultPresetId } : null);
  const waitingForPreset = !avatar && presets.library === null;
  const [preparingAvatar, setPreparingAvatar] = useState(false);
  const [avatarReadFailed, setAvatarReadFailed] = useState(false);
  const [pendingAvatar, setPendingAvatar] = useState<{ agentId: string; png: Blob } | null>(null);
  const locked = savingCreate || preparingAvatar || !!pendingAvatar;
  const createOperationRef = useRef<LifecycleRetryOperation | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    createOperationRef.current = null;
  }, [backend, createDraft]);

  const dismiss = () => {
    setOpen(false);
    if (pendingAvatar) void onCreated(pendingAvatar.agentId);
  };
  const saveAvatar = async (agentId: string, png: Blob) => {
    try {
      await uploadAvatar(agentId, png);
      return true;
    } catch {
      setPendingAvatar({ agentId, png });
      return false;
    }
  };
  const finish = (id: string | null, avatarSaved = false) => {
    toast.success(t("agents.created"));
    setOpen(false);
    void Promise.resolve(onCreated(id, avatarSaved)).catch((error) => toast.error(String(error)));
  };
  const saveCreate = async () => {
    if (
      submitting.current ||
      preparingAvatar ||
      waitingForPreset ||
      !descriptor.agentLifecycle?.create ||
      modelRejected
    )
      return;
    submitting.current = true;
    setSavingCreate(true);
    try {
      if (pendingAvatar) {
        if (await saveAvatar(pendingAvatar.agentId, pendingAvatar.png))
          finish(pendingAvatar.agentId, true);
        return;
      }
      if (!createDraft.name.trim()) throw new Error(t("agents.nameRequired"));
      let png = avatar?.kind === "upload" ? avatar.png : null;
      if (avatar?.kind === "preset") {
        setAvatarReadFailed(false);
        try {
          png = await avatarPresetPng(avatar.id);
        } catch {
          setAvatarReadFailed(true);
          return;
        }
      }
      const target = JSON.stringify([
        backend,
        createDraft.name.trim(),
        selected?.runtimeAccountId,
        selected?.provider,
        selected?.id,
        selected?.modelProviderRef,
      ]);
      const operation =
        createOperationRef.current?.target === target
          ? createOperationRef.current
          : lifecycleOperation("agent-create", target);
      createOperationRef.current = operation;
      const spec = hasAgentHarness
        ? {
            name: createDraft.name.trim(),
            ...(selected?.runtimeAccountId
              ? {
                  initialModel: {
                    runtimeAccountId: selected.runtimeAccountId,
                    model: selected.id,
                    modelProviderRef: selected.modelProviderRef,
                  },
                }
              : {}),
          }
        : backend === "openclaw"
          ? {
              name: createDraft.name.trim(),
              model: selected
                ? selected.provider
                  ? `${selected.provider}/${selected.id}`
                  : selected.id
                : undefined,
            }
          : {
              name: createDraft.name,
              cloneFromDefault: createDraft.cloneFromDefault,
              noSkills: createDraft.noSkills,
            };
      const created = await measureTelemetry("agent_create", backend, () =>
        createAgent(backend, {
          ...spec,
          operationId: operation.operationId,
          createdAt: operation.createdAt,
        }),
      );
      createOperationRef.current = null;
      const createdId =
        created && typeof created === "object" && "id" in created && typeof created.id === "string"
          ? created.id
          : null;
      if (png && createdId && !(await saveAvatar(createdId, png))) return;
      if (png && !createdId) toast.error(t("agents.avatarMissingId"));
      finish(createdId, Boolean(png && createdId));
    } catch (e) {
      if (!hasAgentHarness || !retainLifecycleOperation(e)) createOperationRef.current = null;
      if (e instanceof ApiError && e.code === "AGENT_CREATE_MODEL_UNAVAILABLE") {
        setModelRejected(true);
        void catalog.refresh().catch(() => {});
        return;
      }
      if (e instanceof ApiError && e.code === "AGENT_NAME_CONFLICT") {
        setCreateNameConflict(createDraft.name);
        return;
      }
      const message = e instanceof Error ? e.message : String(e);
      const kind = classifyAgentCreateError(backend, createDraft.name, message);
      toast.error(kind ? t(`agents.createError.${kind}`) : message);
    } finally {
      submitting.current = false;
      setSavingCreate(false);
    }
  };

  return (
    <Modal
      open={open}
      dismissible={!savingCreate}
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen) onClose();
      }}
      onClose={dismiss}
      title={t("agents.createTitle")}
      width={512}
      className={form.panel}
      bodyClassName={form.body}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={dismiss} disabled={savingCreate}>
            {t(pendingAvatar ? "common.close" : "common.cancel")}
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={saveCreate}
            disabled={
              savingCreate ||
              preparingAvatar ||
              waitingForPreset ||
              modelRejected ||
              !createDraft.name.trim()
            }
          >
            {t(
              pendingAvatar
                ? savingCreate
                  ? "common.saving"
                  : "agents.retryAvatar"
                : savingCreate
                  ? "agents.creating"
                  : "agents.create",
            )}
          </button>
        </>
      }
    >
      <AgentCreateIdentity
        avatar={avatar}
        presets={presets}
        locked={locked}
        onPreparing={setPreparingAvatar}
        onChange={(choice) => {
          setChosenAvatar(choice);
          setAvatarReadFailed(false);
        }}
      >
        <Field
          label={t("agents.name")}
          error={
            createNameInvalid ? (
              <span className={s.nameError}>{t("agents.nameConflict")}</span>
            ) : undefined
          }
          errorId={createNameErrorId}
        >
          <TextInput
            value={createDraft.name}
            disabled={locked}
            onChange={(e) => {
              setCreateNameConflict(null);
              setCreateDraft({ ...createDraft, name: e.target.value });
            }}
            placeholder={t("agents.agentNamePlaceholder")}
            aria-invalid={createNameInvalid || undefined}
            aria-describedby={createNameInvalid ? createNameErrorId : undefined}
          />
        </Field>
      </AgentCreateIdentity>
      {avatarReadFailed && (
        <span className="field-error" role="alert">
          {t("chat.avatarPicker.imageFailed")}
        </span>
      )}
      {pendingAvatar && (
        <span className="field-error" role="alert">
          {t("agents.createdAvatarFailed")}
        </span>
      )}
      {canChooseModel && (
        <div className="field">
          <span id={modelLabelId} className="field-label">
            {t("agents.defaultModel")}
          </span>
          <div
            className={`${s.modelPicker} ${s.defaultModelPicker} ${form.modelField}`}
            data-placeholder={selected ? undefined : true}
          >
            <ChatModelMenu
              labelledBy={modelLabelId}
              portalInDialog
              popupBoundary="viewport"
              models={catalog.error ? [] : (catalog.data?.models ?? [])}
              runtimeGroups={hasAgentHarness ? catalog.data?.runtimes : undefined}
              activeModel={selected?.id ?? ""}
              activeProvider={selected?.provider}
              activeBindingId={selected?.bindingId}
              activeModelProviderRef={selected?.modelProviderRef}
              triggerLabel={selected?.name || t("agents.chooseDefaultModel")}
              emptyLabel={selected ? t("common.clear") : undefined}
              disabled={locked}
              loading={catalog.loading}
              loadError={!!catalog.error}
              onRefresh={() => {
                void catalog.refresh().catch(() => {});
              }}
              onSelect={(id, provider, bindingId, modelProviderRef) => {
                const choice = catalog.data?.models.find(
                  (row) =>
                    row.id === id &&
                    row.provider === provider &&
                    row.bindingId === bindingId &&
                    row.modelProviderRef === modelProviderRef,
                );
                if (id && (!choice || (hasAgentHarness && !choice.runtimeAccountId))) return;
                setCreateDraft({ ...createDraft, model: choice ?? null });
                setModelRejected(false);
              }}
            />
          </div>
          {modelRejected && (
            <span className="field-error" role="alert">
              {t("agents.defaultModelUnavailable")}
            </span>
          )}
        </div>
      )}
      {!hasAgentHarness && backend !== "openclaw" && (
        <ModalSection title={t("agents.createOptions")}>
          <div>
            <Switch
              checked={createDraft.cloneFromDefault}
              disabled={locked}
              onChange={(v) =>
                // Hermes 侧 clone 与 no_skills 互斥（克隆本身会复制源 profile 的
                // skills），同时开会被 400 挡回来——这里就让它们互斥。
                setCreateDraft({
                  ...createDraft,
                  cloneFromDefault: v,
                  noSkills: v ? false : createDraft.noSkills,
                })
              }
              label={t("agents.cloneFromDefault")}
            />
            <p className="switch-hint">{t("agents.cloneFromDefaultHint")}</p>
          </div>
          <div>
            <Switch
              checked={createDraft.noSkills}
              disabled={locked}
              onChange={(v) =>
                setCreateDraft({
                  ...createDraft,
                  noSkills: v,
                  cloneFromDefault: v ? false : createDraft.cloneFromDefault,
                })
              }
              label={t("agents.noSkills")}
            />
            <p className="switch-hint">{t("agents.noSkillsHint")}</p>
          </div>
        </ModalSection>
      )}
    </Modal>
  );
}
