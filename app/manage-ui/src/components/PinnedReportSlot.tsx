import { useLayoutEffect, useRef, type RefObject } from "react";

export interface PinnedReportHost {
  pageId: string;
  title: string;
  revision: number;
  frame: RefObject<HTMLIFrameElement>;
  slot: HTMLElement;
  backendId: string;
  agentId: string;
  sessionKey?: string;
  eventId?: string;
  part?: number;
}

export type RegisterPinnedReport = (host: PinnedReportHost | null) => void;

export async function readPageChat(pageId: string, revision: number, signal: AbortSignal) {
  const params = new URLSearchParams({
    id: pageId,
    revision: String(revision),
    metadata: "1",
    chat: "1",
  });
  const response = await fetch(`/__api/pages/detail?${params}`, { signal, cache: "no-store" });
  const result = response.ok ? await response.json() : null;
  const chat = result?.chat;
  if (
    signal.aborted ||
    result?.page?.id !== pageId ||
    result.page.revision !== revision ||
    typeof chat?.backendId !== "string" ||
    !chat.backendId ||
    typeof chat.agentId !== "string" ||
    !chat.agentId
  )
    return;
  const { backendId, agentId, sessionKey, eventId, part } = chat;
  if (
    sessionKey != null &&
    (typeof sessionKey !== "string" ||
      !sessionKey.startsWith(`agent:${agentId}:`) ||
      typeof eventId !== "string" ||
      !eventId ||
      !Number.isSafeInteger(part) ||
      part < 0)
  )
    return;
  return { backendId, agentId, sessionKey, eventId, part };
}

// Keep the reader independent of ChatPage loading and connection state. Only a
// server-verified publication can select a chat. Never persist this in a pin.
export function PinnedReportSlot({
  pageId,
  title,
  revision,
  frame,
  register,
}: {
  pageId: string;
  title: string;
  revision: number;
  frame: RefObject<HTMLIFrameElement>;
  register: RegisterPinnedReport;
}) {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    void readPageChat(pageId, revision, controller.signal)
      .then((chat) => {
        if (chat && !controller.signal.aborted && slot.current) {
          register({ pageId, title, revision, frame, slot: slot.current, ...chat });
        }
      })
      .catch(() => {
        /* The report remains readable when chat is unavailable. */
      });
    return () => {
      controller.abort();
      register(null);
    };
  }, [pageId, title, revision, frame, register]);
  return <div ref={slot} style={{ display: "contents" }} />;
}
