import { useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  bundledExtensions,
  contextExtension,
  exampleExtension,
  tableExtension,
  nativeExtensions,
  validateExtension,
  type ExtensionList,
  type ExtensionManifest,
} from "../api/nativeExtensions";
import { Switch } from "../components/Field";
import ExtensionMeter from "./ExtensionMeter";
import ExtensionApp from "./ExtensionApp";
import McpConnectorIcon from "../components/McpConnectorIcon";
import Modal from "../components/Modal";
import { PageHead } from "../components/PageHead";
import { useConfirm, useToast } from "../components/ui";
import { useNavigationGuard, useNavigationRequest } from "../lib/navigation-guard";
import { useRegisterPageLoading, useRegisterPageRefresh } from "../lib/page-refresh";
import { usePageCache } from "../lib/usePageCache";
import c from "./ConnectorsPage.module.css";
import s from "./ExtensionsPage.module.css";

type Preview = { manifest: ExtensionManifest; file?: string; revision: number };
type Dialog = { id: string; digest: string } | Preview;

// Only exact copies of bundled packages get localized labels and native icons.
const sampleJson = JSON.stringify(exampleExtension);
const tableJson = JSON.stringify(tableExtension);
const contextJson = JSON.stringify(contextExtension);
const isMeter = (manifest: ExtensionManifest) => JSON.stringify(manifest) === contextJson;
function sampleCopy(manifest: ExtensionManifest, text: string, language: string) {
  if (![sampleJson, tableJson, contextJson].includes(JSON.stringify(manifest))) return text;
  return text.split(" / ")[language.startsWith("zh") ? 0 : 1] || text;
}

function PluginIcon({ manifest }: { manifest: ExtensionManifest }) {
  if (isMeter(manifest))
    return (
      <span className={`${s.tableIcon} ${s.meterIcon}`} aria-hidden="true">
        <svg
          aria-hidden="true"
          width="26"
          height="26"
          viewBox="0 0 26 26"
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
        >
          <circle cx="13" cy="13" r="9.5" opacity=".32" strokeWidth="3.5" />
          <path d="M13 3.5a9.5 9.5 0 1 1-9.5 9.5" strokeWidth="3.5" />
          <path d="M13 13 6.7 6.7" strokeWidth="2" />
          <circle cx="13" cy="13" r="1.75" fill="currentColor" />
        </svg>
      </span>
    );
  if (JSON.stringify(manifest) === tableJson)
    return (
      <span className={s.tableIcon} data-mcp-icon="native-extension:table-kit" aria-hidden="true">
        <svg
          aria-hidden="true"
          width="26"
          height="26"
          viewBox="0 0 26 26"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
        >
          <rect x="2.75" y="3.75" width="20.5" height="18.5" rx="3" />
          <path d="M3 9.5h20M3 15.75h20M10.5 9.5V22" />
          <path d="M3 9V7q0-3 3-3h14q3 0 3 3v2Z" fill="currentColor" stroke="none" />
        </svg>
      </span>
    );
  return (
    <McpConnectorIcon
      name={manifest.name}
      identity={`native-extension:${manifest.id}`}
      iconId="native-extension"
    />
  );
}

function exportSample(manifest: ExtensionManifest) {
  const file = new Blob([JSON.stringify(manifest, null, 2) + "\n"], { type: "application/json" });
  const link = document.createElement("a");
  link.download = `${manifest.id}.shoggoth.json`;
  link.href = URL.createObjectURL(file);
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export default function ExtensionsPage() {
  const { t, i18n } = useTranslation();
  const { extensionId } = useParams();
  const requestNavigation = useNavigationRequest();
  const navigate = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const picker = useRef<HTMLInputElement>(null);
  const list = usePageCache("native-extensions", () => nativeExtensions.list(), {
    loadingOnEmptyRefresh: true,
  });
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState(false);
  const { data, error } = list;
  const preview = dialog && "manifest" in dialog ? dialog : undefined;
  const detail = dialog && "id" in dialog ? dialog : undefined;
  const current = data?.items.find(
    (item) => item.manifest.id === (detail?.id ?? preview?.manifest.id),
  );
  const manifest =
    preview?.manifest ?? (detail?.digest === current?.digest ? current?.manifest : undefined);
  const app = data?.items.find((item) => item.manifest.id === extensionId);
  const locked = busy || !!error || !data;
  const close = () => setDialog(null);
  const manage = (id: string, digest: string) => setDialog({ id, digest });
  const openApp = (id: string) => {
    if (requestNavigation(`/extensions/${id}`)) close();
  };
  useNavigationGuard({ busy, dirty: false, onDiscard: close });
  useRegisterPageRefresh("/extensions", list.refresh);
  useRegisterPageLoading("/extensions", list.loading);

  const importFile = async (file: File) => {
    if (!data || locked) return;
    setBusy(true);
    try {
      if (file.size > 16 * 1024) throw new Error(t("nativeExtensions.tooLarge"));
      let value: unknown;
      try {
        value = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()),
        );
      } catch {
        throw new Error(t("nativeExtensions.invalid"));
      }
      const incoming = validateExtension(value);
      if (detail && incoming.id !== detail.id)
        throw new Error(t("nativeExtensions.wrongId", { id: detail.id }));
      const prior = data.items.find((item) => item.manifest.id === incoming.id);
      if (
        prior &&
        incoming.version.localeCompare(prior.manifest.version, "en", { numeric: true }) <= 0
      ) {
        throw new Error(t("nativeExtensions.newer", { version: prior.manifest.version }));
      }
      setDialog({ manifest: incoming, file: file.name, revision: data.revision });
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : t("nativeExtensions.invalid"));
    } finally {
      setBusy(false);
    }
  };

  const mutate = async (action: () => Promise<ExtensionList>, message?: string) => {
    if (locked || !manifest) return;
    setBusy(true);
    try {
      const result = await action();
      list.replace(result);
      const installed = result.items.find((item) => item.manifest.id === manifest.id);
      if (installed && preview && !current) {
        close();
        navigate(`/extensions/${installed.manifest.id}`);
      } else if (installed) {
        manage(installed.manifest.id, installed.digest);
      } else {
        close();
        if (extensionId) navigate("/extensions", { replace: true });
      }
      if (message) toast.success(message);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : t("nativeExtensions.failed"));
      await list.refresh();
    } finally {
      setBusy(false);
    }
  };
  const assign = (ids: string[]) => {
    if (data && current)
      void mutate(() => nativeExtensions.assign(current.manifest.id, ids, data.revision));
  };
  const rollback = async () => {
    if (!current?.previousVersion || !data) return;
    const {
      manifest: { id, name },
      previousVersion: version,
    } = current;
    if (
      await confirm({
        title: t("nativeExtensions.rollbackTitle", { name }),
        message: t("nativeExtensions.rollbackHint", { version }),
        confirmLabel: t("nativeExtensions.rollback", { version }),
        focusCancel: true,
      })
    ) {
      await mutate(
        () => nativeExtensions.rollback(id, data.revision),
        t("nativeExtensions.rolledBack", { version }),
      );
    }
  };
  const uninstall = async () => {
    if (!current || !data) return;
    const { id, name } = current.manifest;
    if (
      await confirm({
        title: t("nativeExtensions.removeTitle", { name }),
        message: t("nativeExtensions.removeHint"),
        confirmLabel: t("nativeExtensions.remove"),
        danger: true,
        focusCancel: true,
      })
    ) {
      await mutate(
        () => nativeExtensions.remove(id, data.revision),
        t("nativeExtensions.removed", { name }),
      );
    }
  };

  const installed = new Map(data?.items.map((item) => [item.manifest.id, item]));
  const sections = [
    {
      title: t("nativeExtensions.installed"),
      packages: data?.items.map((item) => item.manifest) ?? [],
    },
    {
      title: t("nativeExtensions.bundled"),
      packages: bundledExtensions.filter((m) => !installed.has(m.id)),
    },
  ];
  const warning = data && !data.available && (
    <p role="status" className={c.notice}>
      {t("nativeExtensions.unavailable")}
    </p>
  );
  const retry = error && (
    <p className={c.error} role="alert">
      {t("nativeExtensions.loadFailed")} {error}{" "}
      <button type="button" className={c.textButton} onClick={() => void list.refresh()}>
        {t("common.retry")}
      </button>
    </p>
  );
  const stale = preview && preview.revision !== data?.revision;
  const previewHint = current
    ? t("nativeExtensions.updateHint", {
        name: current.manifest.name,
        version: current.manifest.version,
      })
    : t("nativeExtensions.review");

  const back = (
    <button
      type="button"
      className="btn-subtle btn-md"
      disabled={busy}
      onClick={() => requestNavigation("/extensions")}
    >
      {t("nativeExtensions.back")}
    </button>
  );

  return (
    <div className="page management-page management-page--scroll-card">
      {extensionId ? (
        <>
          <PageHead
            title={
              app ? (
                <span className={s.appTitle}>
                  <PluginIcon manifest={app.manifest} />
                  {app.manifest.name}
                </span>
              ) : (
                t("nav.extensions")
              )
            }
            subtitle={app && sampleCopy(app.manifest, app.manifest.description, i18n.language)}
            actions={
              <>
                {back}
                {app && (
                  <button
                    type="button"
                    className="btn-subtle btn-md"
                    disabled={busy}
                    onClick={() => manage(app.manifest.id, app.digest)}
                  >
                    {t("nativeExtensions.settings")}
                  </button>
                )}
              </>
            }
          />
          {retry}
          {warning}
          {app && data && isMeter(app.manifest) ? (
            <ExtensionMeter
              agents={data.agents}
              revision={data.revision}
              available={data.available && !error}
              version={app.manifest.version}
            />
          ) : app && data ? (
            <ExtensionApp
              key={app.digest}
              manifest={app.manifest}
              revision={data.revision}
              localize={(text) => sampleCopy(app.manifest, text, i18n.language)}
              disabled={locked || !data.available}
              busy={busy}
              setBusy={setBusy}
            />
          ) : (
            !error && (
              <p role="status" className={c.muted}>
                {t(data ? "nativeExtensions.notInstalled" : "common.loading")}
              </p>
            )
          )}
        </>
      ) : (
        <>
          <PageHead
            title={t("nav.extensions")}
            subtitle={
              data?.items.length
                ? t("nativeExtensions.stats", {
                    total: data.items.length,
                    active: data.items.filter((item) => item.profileIds.length).length,
                  })
                : t("nativeExtensions.subtitle")
            }
            actions={
              <>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={locked}
                  onClick={() => picker.current?.click()}
                >
                  {t("nativeExtensions.import")}
                </button>
              </>
            }
          />
          <div className="management-page__scroll-card">
            {retry}
            {warning}
            {list.loading && !data && (
              <p role="status" className={c.muted}>
                {t("common.loading")}
              </p>
            )}
            {data && (
              <>
                {sections.map(
                  ({ title, packages }) =>
                    packages.length > 0 && (
                      <section key={title} className={s.section}>
                        <div className={c.sectionHeading}>
                          <h2>{title}</h2>
                          <span className={c.count}>{packages.length}</span>
                        </div>
                        {packages.map((m) => {
                          const item = installed.get(m.id);
                          return (
                            <article key={m.id} className={s.row}>
                              <div className={s.identity}>
                                <PluginIcon manifest={m} />
                                <div className={s.copy}>
                                  <div className={s.summary}>
                                    <h3>{m.name}</h3>
                                    <span className={s.version}>v{m.version}</span>
                                  </div>
                                  <p>{sampleCopy(m, m.description, i18n.language)}</p>
                                </div>
                              </div>
                              {item ? (
                                <>
                                  <span
                                    className={c.status}
                                    data-state={
                                      item.profileIds.length && data.available
                                        ? "ready"
                                        : "disabled"
                                    }
                                  >
                                    {item.profileIds.length
                                      ? t("nativeExtensions.enabled", {
                                          count: item.profileIds.length,
                                        })
                                      : t("nativeExtensions.disabled")}
                                  </span>
                                  <button
                                    type="button"
                                    className="btn-subtle btn-md"
                                    aria-label={`${t("nativeExtensions.manage")} ${m.name}`}
                                    onClick={() => manage(m.id, item.digest)}
                                  >
                                    {t("nativeExtensions.manage")}
                                  </button>
                                  <button
                                    type="button"
                                    className="btn-primary btn-md"
                                    aria-label={`${t("nativeExtensions.open")} ${m.name}`}
                                    disabled={busy}
                                    onClick={() => openApp(m.id)}
                                  >
                                    {t("nativeExtensions.open")}
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  className="btn-primary btn-md"
                                  disabled={locked}
                                  onClick={() =>
                                    setDialog({ manifest: m, revision: data.revision })
                                  }
                                >
                                  {t(
                                    m === exampleExtension
                                      ? "nativeExtensions.preview"
                                      : "nativeExtensions.previewInstall",
                                  )}
                                </button>
                              )}
                            </article>
                          );
                        })}
                      </section>
                    ),
                )}
                <div className={`${s.row} ${s.developer}`}>
                  <div className={s.copy}>
                    <h3>{t("nativeExtensions.developer")}</h3>
                    <p>{t("nativeExtensions.developerHint")}</p>
                  </div>
                  <button
                    type="button"
                    className="btn-subtle btn-md"
                    onClick={() => exportSample(exampleExtension)}
                  >
                    {t("nativeExtensions.download")}
                  </button>
                </div>
              </>
            )}
          </div>
        </>
      )}
      <input
        hidden
        type="file"
        accept=".json,application/json"
        ref={picker}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void importFile(file);
        }}
      />
      <Modal
        open={!!manifest}
        variant="connector"
        width={640}
        onClose={close}
        dismissible={!busy}
        title={
          manifest && (
            <span>
              <PluginIcon manifest={manifest} />
              {manifest.name}
            </span>
          )
        }
        subtitle={manifest && `${manifest.id} · v${manifest.version}`}
        footer={
          manifest &&
          data && (
            <div className={c.flowFooter}>
              {preview ? (
                <>
                  <p>{stale ? t("nativeExtensions.changed") : previewHint}</p>
                  <div className={c.flowFooterActions}>
                    {!preview.file && (
                      <button
                        type="button"
                        className="btn-subtle btn-sm"
                        onClick={() => exportSample(manifest)}
                      >
                        {t("nativeExtensions.exportFile")}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-subtle btn-sm"
                      disabled={busy}
                      onClick={close}
                    >
                      {t("common.cancel")}
                    </button>
                    <button
                      type="button"
                      className="btn-primary btn-sm"
                      disabled={locked || stale}
                      onClick={() =>
                        void mutate(
                          () => nativeExtensions.install(manifest, preview.revision),
                          current
                            ? t("nativeExtensions.updated", { version: manifest.version })
                            : t("nativeExtensions.installedToast", { name: manifest.name }),
                        )
                      }
                    >
                      {t(current ? "nativeExtensions.confirmUpdate" : "nativeExtensions.install")}
                    </button>
                  </div>
                </>
              ) : (
                current && (
                  <>
                    <button
                      type="button"
                      className="btn-danger btn-sm"
                      disabled={locked}
                      onClick={() => void uninstall()}
                    >
                      {t("nativeExtensions.remove")}
                    </button>
                    <div className={c.flowFooterActions}>
                      {current.previousVersion && (
                        <button
                          type="button"
                          className="btn-subtle btn-sm"
                          disabled={locked}
                          onClick={() => void rollback()}
                        >
                          {t("nativeExtensions.rollback", { version: current.previousVersion })}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        disabled={locked}
                        onClick={() => picker.current?.click()}
                      >
                        {t("nativeExtensions.update")}
                      </button>
                      {!extensionId && (
                        <button
                          type="button"
                          className="btn-primary btn-sm"
                          disabled={busy}
                          onClick={() => openApp(current.manifest.id)}
                        >
                          {t("nativeExtensions.open")}
                        </button>
                      )}
                    </div>
                  </>
                )
              )}
            </div>
          )
        }
      >
        {manifest && data && (
          <div className={c.detail} key={detail?.digest || "preview"}>
            {retry}
            {warning}
            <section className={c.connectionPanel}>
              {preview && (
                <p className={s.notice}>
                  {t("nativeExtensions.source")} ·{" "}
                  {preview.file ? (
                    <>
                      {t("nativeExtensions.local")} · <bdi>{preview.file}</bdi>
                    </>
                  ) : (
                    t("nativeExtensions.sample")
                  )}
                </p>
              )}
              <p>{sampleCopy(manifest, manifest.description, i18n.language)}</p>
              <h3 className={s.access}>{t("nativeExtensions.access")}</h3>
              <p>{t("nativeExtensions.permissions")}</p>
              {isMeter(manifest) && <p>{t("nativeExtensions.contextAccess")}</p>}
            </section>
            {!preview && current && (
              <section className={c.capabilities}>
                <div className={c.capabilityHeading}>
                  <h3>{t("nativeExtensions.agents")}</h3>
                  {!!current.profileIds.length && (
                    <button
                      className={c.textButton}
                      type="button"
                      disabled={locked}
                      onClick={() => assign([])}
                    >
                      {t("nativeExtensions.stop")}
                    </button>
                  )}
                </div>
                <p className={s.notice}>
                  {t(
                    data.agents.length ? "nativeExtensions.grantHint" : "nativeExtensions.noAgents",
                  )}
                </p>
                <div className={s.agentList}>
                  {data.agents.map((agent) => {
                    const checked = current.profileIds.includes(agent.id);
                    const name = data.agents.some(
                      (other) => other.id !== agent.id && other.name === agent.name,
                    )
                      ? `${agent.name} · ${agent.id}`
                      : agent.name;
                    return (
                      <div className={s.agent} key={agent.id}>
                        <span className={s.agentName} title={agent.id}>
                          {name}
                        </span>
                        <Switch
                          checked={checked}
                          disabled={locked || (!data.available && !checked)}
                          ariaLabel={t("nativeExtensions.enableFor", { name })}
                          onChange={(on) =>
                            assign(
                              on
                                ? [...current.profileIds, agent.id]
                                : current.profileIds.filter((id) => id !== agent.id),
                            )
                          }
                        />
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
            <section className={c.capabilities}>
              <div className={c.capabilityHeading}>
                <h3>
                  {t("nativeExtensions.tools")} · {manifest.tools.length}
                </h3>
              </div>
              {manifest.tools.map((entry) => (
                <div key={entry.name} className={s.tool}>
                  <div className={s.copy}>
                    <strong>{entry.name}</strong>
                    <p>{sampleCopy(manifest, entry.description, i18n.language)}</p>
                  </div>
                  <details>
                    <summary>{t("nativeExtensions.inspect")}</summary>
                    <pre className={s.code}>{JSON.stringify(entry.inputSchema, null, 2)}</pre>
                    <pre className={s.code}>{entry.source}</pre>
                  </details>
                </div>
              ))}
            </section>
          </div>
        )}
      </Modal>
    </div>
  );
}
