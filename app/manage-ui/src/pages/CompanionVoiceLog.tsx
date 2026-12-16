import { Fragment, type ReactNode } from "react";
import type { VoiceTurn } from "../lib/desktop-companion";

// Keep the same compact, plain-text bubbles when a live caption becomes a
// saved row or when the panel reopens. Identical spoken phrases can recur.
export function companionMessages<
  T extends {
    canonicalSourceEventId?: string;
    ts?: number;
    role: string;
    parts: { type: string; text?: string }[];
  },
>(messages: T[], live: VoiceTurn[]) {
  const turns = new Map(live.map((turn) => [turn.id, { ...turn }]));
  const chat = messages.filter((message) => {
    const match = /^companion-voice-(user|assistant)-([a-f0-9-]{36})$/.exec(
      message.canonicalSourceEventId ?? "",
    );
    if (!match || match[1] !== message.role) return true;
    const id = match[2];
    const turn = turns.get(id) ?? {
      id,
      startedAt: message.ts ?? 0,
      model: "",
      question: "",
      answer: "",
    };
    const text = message.parts
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("");
    if (message.role === "user") turn.question = text;
    else turn.answer = text;
    turns.set(id, turn);
    return false;
  });
  return { chat, turns: [...turns.values()].sort((a, b) => a.startedAt - b.startedAt) };
}

// Split at user boundaries so a task's cards and final reply stay together.
export function companionLog<
  T extends { item: { role: string; ts?: number; msgs: { canonicalSourceEventId?: string }[] } },
>(groups: T[], turns: VoiceTurn[], render: (batch: T[]) => ReactNode, zh: boolean) {
  const rows: ReactNode[] = [];
  let latest = 0,
    start = 0,
    voice = 0;
  function appendChat(end: number) {
    if (start >= end) return;
    rows.push(<Fragment key={"chat-" + start}>{render(groups.slice(start, end))}</Fragment>);
    start = end;
  }
  function appendVoice(turn: VoiceTurn) {
    const question = !turn.delegated && turn.question.trim();
    const answer = turn.answer.trim();
    if (!question && !answer) return;
    if (!turn.delegated) latest = rows.length;
    const source =
      (turn.model ? turn.model + " · " : "") + (zh ? "实时对话" : "Real-time conversation");
    const interrupted = turn.interrupted && (
      <span data-voice-source>{zh ? "（已中断）" : " (Interrupted)"}</span>
    );
    rows.push(
      <div
        key={turn.id}
        data-companion-voice={turn.id}
        data-direct={turn.delegated ? undefined : true}
        title={source}
      >
        {question && (
          <div className="chat-group is-user">
            <div className="chat-group__stack">
              <div className="chat-bubble" data-selectable-text>
                {question}
                {!answer && interrupted}
              </div>
            </div>
          </div>
        )}
        {answer && (
          <div className="chat-group is-assistant">
            <div className="chat-group__stack">
              <div className="chat-bubble" data-selectable-text>
                {answer}
                {interrupted}
              </div>
            </div>
          </div>
        )}
      </div>,
    );
  }
  const owners = new Map<string, number>();
  let lastUser = -1;
  groups.forEach(({ item }, index) => {
    if (item.role !== "user") return;
    lastUser = index;
    for (const msg of item.msgs)
      if (msg.canonicalSourceEventId) owners.set(msg.canonicalSourceEventId, index);
  });
  groups.forEach(({ item }, index) => {
    if (item.role !== "user") return;
    while (voice < turns.length) {
      const turn = turns[voice];
      const owner = turn.userEventId ? owners.get(turn.userEventId) : undefined;
      if (owner !== undefined ? owner >= index : turn.startedAt >= (item.ts ?? 0)) break;
      appendChat(index);
      appendVoice(turn);
      voice++;
    }
    if (index === lastUser) {
      appendChat(index);
      latest = rows.length;
    }
  });
  appendChat(groups.length);
  while (voice < turns.length) appendVoice(turns[voice++]);
  return { earlier: rows.slice(0, latest), latest: rows.slice(latest) };
}
