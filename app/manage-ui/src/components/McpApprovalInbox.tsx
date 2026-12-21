import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  listMcpApprovals, listMcpConnectors, listMcpSubjects, formatMcpError, resolveMcpApproval,
  MCP_CHANGE_EVENT, type McpApproval, type McpServer, type McpSubject,
} from "../api/mcpConnectors";
import { canResolveMcpApproval, isDeferredWrite, mcpApprovalDisplay, mcpApprovalMatchesConversation, mcpApprovalPrompt } from "../lib/mcpConnectorUi";
import { CardShell } from "../pages/WatchMessageCard";
import cardStyles from "../pages/WatchMessageCard.module.css";
import ChatApprovalCard from "../pages/ChatApprovalCard";
import { useMcpApprovalTarget } from "./McpApprovalTarget";
import Modal from "./Modal";
import "../pages/ChatPromptCard.css";
import s from "../pages/ConnectorsPage.module.css";
import styles from "./McpApprovalInbox.module.css";

interface DeferredWriteBridge {
  resolve(input: { requestId: string; argumentDigest: string; approved: boolean }): Promise<{ ok: true } | { ok: false; code: string }>;
}

function desktopWriteBridge() {
  type Host = { deferredWrite?: DeferredWriteBridge };
  const host = window as Window & { openclawDesktop?: Host; companionPanel?: Host };
  return host.openclawDesktop?.deferredWrite ?? host.companionPanel?.deferredWrite;
}

function filePreview(approval: McpApproval): { file_path: string; content: string } | null {
  try {
    const args: unknown = JSON.parse(approval.argumentsPreview);
    if (!args || typeof args !== "object" || !("file_path" in args) || !("content" in args)) return null;
    if (isDeferredWrite(approval) && Object.keys(args).sort().join(",") === "content,file_path"
      && typeof args.file_path === "string" && typeof args.content === "string") return { file_path: args.file_path, content: args.content };
  } catch { /* A malformed or incomplete preview cannot be approved. */ }
  return null;
}

export default function McpApprovalInbox({ embedded = false }: { embedded?: boolean }) {
  const { t } = useTranslation(); const location = useLocation(); const tr = (key: string) => t(`mcpConnectors.${key}`);
  const companion = location.pathname === "/desktop-companion";
  const enabled = embedded || location.pathname !== "/connectors";
  const destination = useMcpApprovalTarget();
  const target = !embedded && (companion || location.pathname === "/chat") ? destination : null;
  const [items, setItems] = useState<McpApproval[]>([]), [selected, setSelected] = useState<McpApproval | null>(null);
  const [subjects, setSubjects] = useState<McpSubject[]>([]), [servers, setServers] = useState<McpServer[]>([]);
  const [busy, setBusy] = useState<string | null>(null), [error, setError] = useState<{ id: string; message: string } | null>(null);
  const [now, setNow] = useState(Date.now);
  const current = useRef(items); current.current = items;
  const targetRef = useRef(target); targetRef.current = target;
  const mounted = useRef(false), submitting = useRef(false), sequence = useRef(0);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController(); let loading = false;
    const read = async () => {
      setNow(Date.now());
      if (loading || document.visibilityState === "hidden") return;
      loading = true; const ticket = ++sequence.current;
      try {
        const result = await listMcpApprovals(controller.signal);
        if (!controller.signal.aborted && ticket === sequence.current) setItems(result.items);
      } catch { /* Keep pending requests on a temporary transport error. */ }
      finally { loading = false; }
    };
    const readNames = async () => {
      try {
        const [subjectRes, connectorRes] = await Promise.all([
          listMcpSubjects(controller.signal).catch(() => null),
          listMcpConnectors(controller.signal).catch(() => null),
        ]);
        if (controller.signal.aborted) return;
        if (subjectRes?.items) setSubjects(subjectRes.items);
        if (connectorRes?.servers) setServers(connectorRes.servers);
      } catch { /* Friendly names are best-effort; fallback to display/id. */ }
    };
    const onMcpChange = () => { void read(); void readNames(); };
    void read(); void readNames();
    const timer = setInterval(() => void read(), 2000);
    window.addEventListener(MCP_CHANGE_EVENT, onMcpChange);
    return () => { controller.abort(); clearInterval(timer); window.removeEventListener(MCP_CHANGE_EVENT, onMcpChange); };
  }, [enabled]);

  const subjectByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const subject of subjects) {
      if (subject.label?.trim()) map.set(`${subject.backendId}:${subject.agentId}`, subject.label.trim());
    }
    return map;
  }, [subjects]);

  const serverById = useMemo(() => {
    const map = new Map<string, string>();
    for (const server of servers) {
      if (server.name?.trim()) map.set(server.id, server.name.trim());
    }
    return map;
  }, [servers]);

  const friendlyAgent = (approval: McpApproval) =>
    subjectByKey.get(`${approval.backendId}:${approval.agentId}`) || approval.agentId;

  const friendlyConnector = (approval: McpApproval) => {
    const display = mcpApprovalDisplay(approval, t);
    if (approval.serverId && display.serverName === approval.serverId && serverById.has(approval.serverId)) {
      return serverById.get(approval.serverId)!;
    }
    return display.serverName;
  };

  const decide = async (approval: McpApproval, choice: string) => {
    if (submitting.current || !["once", "deny"].includes(choice)) return;
    const id = mcpApprovalPrompt(approval, t).id;
    const latest = current.current.find(item => item.requestId === approval.requestId);
    if (!canResolveMcpApproval(approval, latest)) { setError({ id, message: tr("approvalExpired") }); return; }
    submitting.current = true; setBusy(id); setError(null);
    try {
      if (isDeferredWrite(approval)) {
        const bridge = desktopWriteBridge();
        if (!bridge || !belongsHere(approval)) throw { code: "MCP_EXTERNAL_APPROVAL_UNAVAILABLE" };
        const result = await bridge.resolve({ requestId: approval.requestId, argumentDigest: approval.argumentDigest, approved: choice === "once" });
        if (!result.ok) {
          if (result.code === "USER_CANCELED") return;
          throw result;
        }
      } else {
        await resolveMcpApproval(approval.requestId, approval.argumentDigest, choice === "once");
      }
      if (mounted.current) {
        // Fence a list read that began before this exact request was resolved.
        sequence.current++;
        const resolvedAt = Date.now();
        const isInline = (item: McpApproval) => !!targetRef.current && mcpApprovalMatchesConversation(item, targetRef.current.conversation);
        const prevOther = companion ? [] : current.current.filter(item => (item.expiresAt === null || item.expiresAt > resolvedAt) && !isInline(item));
        const prevIndex = prevOther.findIndex(item => item.requestId === approval.requestId);
        const remainingItems = current.current.filter(item => item.requestId !== approval.requestId);
        const nextOther = companion ? [] : remainingItems.filter(item => (item.expiresAt === null || item.expiresAt > resolvedAt) && !isInline(item));
        const nextSelected = nextOther.length > 0
          ? nextOther[Math.min(Math.max(prevIndex, 0), nextOther.length - 1)]
          : null;
        setItems(remainingItems);
        setSelected(previous => previous?.requestId === approval.requestId ? nextSelected : previous);
      }
    } catch (value) { if (mounted.current) setError({ id, message: formatMcpError(value, t) }); }
    finally { submitting.current = false; if (mounted.current) setBusy(null); }
  };
  if (!enabled) return null;
  const pending = items.filter(item => item.expiresAt === null || item.expiresAt > now);
  const belongsHere = (item: McpApproval) => !!target && mcpApprovalMatchesConversation(item, target.conversation);
  const inline = pending.filter(belongsHere), other = companion ? [] : pending.filter(item => !belongsHere(item));
  const selectedIndex = selected ? other.findIndex(item => canResolveMcpApproval(selected, item, now)) : -1;
  const selectedCurrent = selectedIndex >= 0 ? other[selectedIndex] : null;
  const card = (approval: McpApproval, agentName?: string, inModal = false) => {
    const entry = mcpApprovalPrompt(approval, t);
    const resolvedAgent = agentName || friendlyAgent(approval);
    if (isDeferredWrite(approval)) {
      if (!belongsHere(approval)) return <p key={entry.id}>{tr("fileOriginal")}</p>;
      const file = filePreview(approval);
      return <div key={entry.id} data-mcp-approval={approval.requestId} className={styles.file}
        data-deferred-approval={approval.requestId} data-deferred-session={approval.sessionId} data-deferred-agent={approval.agentId}>
        <CardShell kind="file" title={tr("createFile")} immersive={!!target?.immersive && belongsHere(approval)}>
          {file ? <>
            <dl className={cardStyles.envelope}>
              <dt>{tr("filePath")}</dt><dd dir="ltr">{file.file_path}</dd>
            </dl>
            <pre aria-label={tr("fileContent")} tabIndex={0} className={cardStyles.body}>{file.content}</pre>
            <p>{tr("fileHint")}</p>
          </> : <p role="alert">{tr("approvalExpired")}</p>}
          {!desktopWriteBridge() && <p role="status">{tr("fileDesktop")}</p>}
          {error?.id === entry.id && <p role="alert">{error.message}</p>}
          <footer className={cardStyles.actions}>
            {approval.expiresAt !== null && <span className={cardStyles.notes}>
              {t("mcpConnectors.expires", { time: new Date(approval.expiresAt).toLocaleString() })}</span>}
            <span className={cardStyles.spacer} />
            <button type="button" disabled={!!busy || !desktopWriteBridge()}
              onClick={event => { if (event.isTrusted) void decide(approval, "deny"); }}>{tr("fileDeny")}</button>
            <button type="button" className={cardStyles.primary} disabled={!file || !!busy || !desktopWriteBridge()}
              onClick={event => { if (event.isTrusted) void decide(approval, "once"); }}>{tr("fileAllow")}</button>
          </footer>
        </CardShell>
      </div>;
    }
    return <div key={entry.id} data-mcp-approval={approval.requestId}>
      <ChatApprovalCard entry={entry} agentName={resolvedAgent} submitting={busy !== null}
        onChoose={choice => void decide(approval, choice)}>
        <pre className="chat-prompt__cmd">{approval.argumentsPreview}</pre>
        {approval.expiresAt !== null && <div className="chat-prompt__desc">{t("mcpConnectors.expires", { time: new Date(approval.expiresAt).toLocaleString() })}</div>}
        <details className={styles.techDetails}>
          <summary>{tr("technicalDetails")}</summary>
          <dl className={styles.techList}>
            <div><dt>{tr("techBackend")}</dt><dd>{approval.backendId}</dd></div>
            <div><dt>{tr("techAgent")}</dt><dd>{approval.agentId}</dd></div>
            {approval.serverId && <div><dt>{tr("techServer")}</dt><dd>{approval.serverId}</dd></div>}
            <div><dt>{tr("techTool")}</dt><dd>{approval.toolName}</dd></div>
            <div><dt>{tr("techRequest")}</dt><dd>{approval.requestId}</dd></div>
            {approval.sessionId && <div><dt>{tr("techSession")}</dt><dd>{approval.sessionId}</dd></div>}
          </dl>
        </details>
      </ChatApprovalCard>
      {inModal && other.length > 1 && <p className={styles.autoAdvanceHint}>{tr("queueAutoAdvanceHint")}</p>}
      {error?.id === entry.id && <p className={s.error} role="alert">{error.message}</p>}
    </div>;
  };
  const modalActions = selectedCurrent ? (
    <div className={styles.queueNav}>
      <span className={styles.queueCount} data-testid="approval-queue-count">
        {t("mcpConnectors.queueProgress", { current: selectedIndex + 1, total: other.length })}
      </span>
      {other.length > 1 && <>
        <button
          type="button"
          className={styles.queueBtn}
          aria-label={tr("previousRequest")}
          disabled={busy !== null || selectedIndex <= 0}
          onClick={() => { if (selectedIndex > 0) { setSelected(other[selectedIndex - 1]); setError(null); } }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 3.5 5.5 8 10 12.5" /></svg>
        </button>
        <button
          type="button"
          className={styles.queueBtn}
          aria-label={tr("nextRequest")}
          disabled={busy !== null || selectedIndex >= other.length - 1}
          onClick={() => { if (selectedIndex < other.length - 1) { setSelected(other[selectedIndex + 1]); setError(null); } }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" /></svg>
        </button>
      </>}
    </div>
  ) : undefined;
  return <>
    {target && inline.length > 0 && createPortal(<div className={target.immersive ? styles.immersive : "chat-group is-assistant"}>
      <div className={target.immersive ? undefined : "chat-group__stack"}>
      {inline.map(item => card(item, target.agentName))}
    </div></div>, target.element)}
    {other.length > 0 && (embedded ? <section className={s.section}><div className={s.sectionHeading}><h2>{tr("approvals")}</h2><span className={s.count}>{other.length}</span></div>{other.map(item => { const display = mcpApprovalDisplay(item, t); return <div key={item.requestId} className={s.accountRow}><div className={s.accountLabel}><strong>{display.title}</strong><small>{friendlyAgent(item)} · {friendlyConnector(item)}</small></div><button className={s.button} type="button" onClick={() => { setSelected(item); setError(null); }}>{tr("reviewApproval")}</button></div>; })}</section> : <button type="button" className={styles.notice} onClick={() => { setSelected(other[0]); setError(null); }}>{t("mcpConnectors.pendingApprovals", { count: other.length })}</button>)}
    <Modal open={!!selectedCurrent} onClose={() => { if (!submitting.current) setSelected(null); }} dismissible={!busy}
      title={tr("reviewApproval")}
      subtitle={selectedCurrent ? t("mcpConnectors.requestedBy", { agent: friendlyAgent(selectedCurrent), connector: friendlyConnector(selectedCurrent) }) : undefined}
      actions={modalActions}
      width={680} className={s.modal}>{selectedCurrent ? card(selectedCurrent, undefined, true) : null}</Modal>
  </>;
}
