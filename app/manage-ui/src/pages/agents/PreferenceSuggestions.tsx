import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { decideMemoryPreference, listMemoryPreferences } from "../../api/client";
import type { MemoryPreference } from "../../types";
import { useToast } from "../../components/ui";
import s from "./AgentMemoryEditor.module.css";

type Props = { backend: string; agent: string; revision?: number; onSaved: () => void };
type Draft = { id: string; revision: string; text: string; scope: "workspace" | "user" };

export default function PreferenceSuggestions({ backend, agent, revision, onSaved }: Props) {
  const { t } = useTranslation();
  const toast = useToast();
  const [items, setItems] = useState<MemoryPreference[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const mounted = useRef(false);
  const operation = useRef<{ key: string; id: string } | null>(null);
  const evidenceId = draft?.id;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    let disposed = false,
      generation = 0;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      clearTimeout(timer);
      const ticket = ++generation;
      if (document.hidden || busy) {
        setItems([]);
        setDraft(null);
        return;
      }
      try {
        const page = await listMemoryPreferences(backend, agent, evidenceId);
        if (disposed || ticket !== generation) return;
        setItems(page.items);
        setDraft((current) =>
          current &&
          page.items.some((row) => row.id === current.id && row.revision === current.revision)
            ? current
            : null,
        );
        if (page.enabled && page.items.length) timer = setTimeout(read, evidenceId ? 2000 : 10000);
      } catch {
        if (disposed || ticket !== generation) return;
        setItems([]);
        setDraft(null);
        setError(t("nativeMemory.preferenceChanged"));
      }
    };
    void read();
    document.addEventListener("visibilitychange", read);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", read);
    };
  }, [backend, agent, revision, evidenceId, refresh, busy, t]);

  const decide = async (item: MemoryPreference, confirm: boolean) => {
    if (busy || (confirm && !draft)) return;
    const key = JSON.stringify([item.id, item.revision, confirm, draft?.text, draft?.scope]);
    if (operation.current?.key !== key) operation.current = { key, id: crypto.randomUUID() };
    const common = {
      id: item.id,
      expectedRevision: item.revision,
      operationId: operation.current.id,
    };
    setBusy(true);
    setError("");
    setItems([]);
    setDraft(null);
    try {
      await decideMemoryPreference(
        backend,
        agent,
        confirm && draft
          ? { ...common, action: "confirm", scope: draft.scope, content: draft.text.trim() }
          : { ...common, action: "ignore", scope: null, content: null },
      );
      if (!mounted.current) return;
      operation.current = null;
      toast.success(t(confirm ? "agents.memorySaved" : "nativeMemory.ignored"));
      if (confirm) onSaved();
    } catch {
      if (mounted.current) setError(t("nativeMemory.preferenceChanged"));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  if (!items.length && !error && !busy) return null;
  return (
    <section className={s.candidates} aria-label={t("nativeMemory.suggestions")}>
      <div className={s.candidateHeading}>
        <h3>{t("nativeMemory.suggestions")}</h3>
      </div>
      <p className={s.hint}>{t("nativeMemory.suggestionHint")}</p>
      {busy && <p role="status">{t("common.loading")}</p>}
      {error && (
        <p className={s.error} role="alert">
          {error}{" "}
          <button
            type="button"
            onClick={() => {
              setError("");
              setRefresh((n) => n + 1);
            }}
          >
            {t("common.refresh")}
          </button>
        </p>
      )}
      {items.map((item) => {
        const editing =
          draft?.id === item.id && draft.revision === item.revision && item.evidence.length > 0;
        return (
          <article key={item.id} className={s.preference}>
            <div className={s.meta} title={item.workspace}>
              {t("nativeMemory.preferenceCount", { count: item.count })} ·{" "}
              {/[/\\]workspaces[/\\][a-f0-9-]{36}$/iu.test(item.workspace)
                ? t("nativeMemory.agentHome")
                : item.workspace.split(/[/\\]/u).filter(Boolean).slice(-2).join("/") ||
                  t("nativeMemory.onlyWorkspace")}
            </div>
            {editing && draft ? (
              <>
                <textarea
                  className={s.text}
                  value={draft.text}
                  maxLength={256}
                  aria-label={t("nativeMemory.preferenceText")}
                  onChange={(e) => setDraft({ ...draft, text: e.target.value })}
                />
                <div className={s.detail}>
                  {item.evidence.map((row) => (
                    <blockquote key={row.eventId}>
                      <small>
                        {row.day} · {t("nativeMemory.sourceSession")} {row.sessionId.slice(-8)}
                      </small>
                      <div>{row.quote}</div>
                    </blockquote>
                  ))}
                </div>
                <div className={s.actions}>
                  <select
                    aria-label={t("nativeMemory.scope")}
                    value={draft.scope}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        scope: e.target.value === "user" ? "user" : "workspace",
                      })
                    }
                  >
                    <option value="workspace">{t("nativeMemory.onlyWorkspace")}</option>
                    <option value="user">{t("nativeMemory.allWorkspaces")}</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      setItems([]);
                      setDraft(null);
                    }}
                  >
                    {t("common.cancel")}
                  </button>
                  <button
                    type="button"
                    className={s.confirmPreference}
                    disabled={!draft.text.trim()}
                    onClick={() => void decide(item, true)}
                  >
                    {t("nativeMemory.confirmPreference")}
                  </button>
                </div>
              </>
            ) : (
              <>
                <p>{item.content}</p>
                <div className={s.actions}>
                  <button type="button" onClick={() => void decide(item, false)}>
                    {t("nativeMemory.ignore")}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setDraft({
                        id: item.id,
                        revision: item.revision,
                        text: item.content,
                        scope: "workspace",
                      })
                    }
                  >
                    {t("nativeMemory.viewEvidence")}
                  </button>
                </div>
              </>
            )}
          </article>
        );
      })}
    </section>
  );
}
