import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getAgentRuntimeBindings, getRuntimeStatuses, setAgentDefaultBinding } from "../api/client";
import { usePageCache } from "../lib/usePageCache";
import { isVisibleRuntime } from "../lib/runtimeVisibility";
import { Field, Option, Select } from "./Field";
import { useToast } from "./ui";
import styles from "./AgentRuntimeBindings.module.css";

export default function AgentDefaultRuntime({
  backend,
  agentId,
  onChanged,
}: {
  backend: string;
  agentId: string;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const cache = usePageCache(`agent:bindings:${backend}:${agentId}`, () =>
    getAgentRuntimeBindings(backend, agentId),
  );
  const status = usePageCache("agent:connected-runtimes", getRuntimeStatuses);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const snapshot = cache.data;
  const connected =
    status.data?.filter(
      (runtime) =>
        runtime.enabled &&
        runtime.releaseEnabled &&
        runtime.installation === "available" &&
        runtime.readiness !== "incompatible",
    ) || [];
  const bindings =
    snapshot?.bindings.filter(
      (binding) =>
        isVisibleRuntime(binding.runtime) &&
        (binding.id === snapshot.defaultBindingId ||
          (binding.enabled &&
            (binding.runtimeAccountId === "shoggoth-internal-codex-default-v1" ||
              connected.some((runtime) => runtime.runtimeAccountId === binding.runtimeAccountId)) &&
            snapshot.availability?.find((entry) => entry.bindingId === binding.id)?.available !==
              false)),
    ) || [];
  bindings.sort(
    (a, b) =>
      Number(b.id === snapshot?.defaultBindingId) - Number(a.id === snapshot?.defaultBindingId),
  );
  const choices = bindings.filter(
    (binding, index) =>
      bindings.findIndex((other) => other.runtimeAccountId === binding.runtimeAccountId) === index,
  );
  const visibleDefaultBindingId =
    choices.find((binding) => binding.id === snapshot?.defaultBindingId)?.id ?? "";
  const runtimeName = (binding: (typeof choices)[number]) =>
    binding.label ||
    (binding.runtimeAccountId === "shoggoth-internal-codex-default-v1"
      ? t("agents.codexHarnessRuntime")
      : binding.runtimeAccountId === "native-codex-default-v1"
        ? t("agents.codexCliRuntime")
        : status.data?.find((runtime) => runtime.runtimeAccountId === binding.runtimeAccountId)
            ?.name || binding.runtimeAccountId);
  const select = async (bindingId: string) => {
    if (!snapshot || pendingRef.current || bindingId === snapshot.defaultBindingId) return;
    pendingRef.current = true;
    setPending(true);
    try {
      const next = await setAgentDefaultBinding(backend, agentId, bindingId, {
        revision: snapshot.revision,
      });
      cache.replace(next);
      onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
      await cache.refresh();
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };
  return (
    <section className={styles.card} aria-busy={pending}>
      <Field label={t("agents.defaultRuntime")} hint={t("agents.defaultRuntimeHint")}>
        <Select
          title={t("agents.defaultRuntime")}
          value={visibleDefaultBindingId}
          disabled={pending || cache.loading || status.loading || !!cache.error || !!status.error}
          onChange={(bindingId) => void select(bindingId)}
        >
          {choices.map((binding) => (
            <Option key={binding.id} value={binding.id}>
              {runtimeName(binding)}
            </Option>
          ))}
        </Select>
      </Field>
      {snapshot?.availability?.some(
        (entry) =>
          entry.bindingId === snapshot.defaultBindingId && entry.reason === "runtime-not-installed",
      ) && (
        <p className={styles.error} role="status">
          {t("agents.sessionRuntimeNotInstalled")}
        </p>
      )}
      {status.data?.some(
        (runtime) =>
          runtime.runtimeAccountId ===
            choices.find((binding) => binding.id === snapshot?.defaultBindingId)
              ?.runtimeAccountId && runtime.readiness === "incompatible",
      ) && (
        <p className={styles.error} role="status">
          {t("settings.runtimeIncompatible")}
        </p>
      )}
      {(cache.error || status.error) && (
        <p className={styles.error} role="alert">
          {t("agents.sessionRuntimeLoadFailed")}{" "}
          <button
            type="button"
            className="ui-cbtn ui-cbtn--sm"
            onClick={() => {
              void cache.refresh();
              void status.refresh();
            }}
          >
            {t("settings.retry")}
          </button>
        </p>
      )}
    </section>
  );
}
