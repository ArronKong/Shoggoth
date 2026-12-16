import React, { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import type { ChecklistProps } from "../types";
import { renderRichInline } from "./Shell";

type Progress = Record<string, boolean>;
const ChecklistContext = createContext<{
  progress: Progress;
  change: (id: string, checked: boolean) => void;
} | null>(null);

export function PageChecklists({
  connected,
  children,
}: {
  connected: boolean;
  children: React.ReactNode;
}) {
  const [progress, setProgress] = useState<Progress>(() =>
    JSON.parse(document.getElementById("spk-checklist-snapshot")?.textContent || "{}"),
  );

  useLayoutEffect(() => {
    if (!connected) return;
    const restore = (event: MessageEvent) => {
      if (
        event.source === window.parent &&
        event.data?.type === "shoggoth-page:checklist-progress"
      ) {
        // A reader may already have clicked while the parent's initial snapshot was in transit.
        setProgress((local) => ({ ...event.data.progress, ...local }));
      }
    };
    window.addEventListener("message", restore);
    return () => window.removeEventListener("message", restore);
  }, [connected]);

  function change(id: string, checked: boolean) {
    setProgress((local) => ({ ...local, [id]: checked }));
    if (connected)
      window.parent.postMessage({ type: "shoggoth-page:checklist-change", id, checked }, "*");
  }
  return (
    <ChecklistContext.Provider value={{ progress, change }}>{children}</ChecklistContext.Provider>
  );
}

// Scope identical labels to their list, including in older Pages without explicit section IDs.
function listLocation(list: HTMLElement) {
  const path: number[] = [];
  let node = list;
  while (node.parentElement && !node.matches("section[id], .spk-page")) {
    path.push(Array.prototype.indexOf.call(node.parentElement.children, node));
    node = node.parentElement;
  }
  return JSON.stringify([node.id, path]);
}

function itemKey(location: string, text: string, occurrence: number) {
  const value = JSON.stringify([location, text, occurrence]);
  // FNV-1a keeps the reader's storage keys bounded and free of Page text.
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < value.length; i++) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(value.charCodeAt(i))) * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, "0");
}

export function Checklist({ items }: ChecklistProps): React.JSX.Element {
  const reader = useContext(ChecklistContext);
  const list = useRef<HTMLDivElement>(null);
  const [location, setLocation] = useState("");
  useLayoutEffect(() => {
    if (list.current) setLocation(listLocation(list.current));
  }, []);
  const occurrences = new Map<string, number>();
  return (
    // biome-ignore lint/a11y/useSemanticElements: preserve baseline DOM element structure
    <div ref={list} className="spk-checklist" role="list">
      {items.map((item) => {
        const occurrence = occurrences.get(item.text) ?? 0;
        occurrences.set(item.text, occurrence + 1);
        const id = itemKey(location, item.text, occurrence);
        return (
          // biome-ignore lint/a11y/useSemanticElements: preserve baseline DOM element structure
          <div key={id} role="listitem">
            <label className="spk-check-row">
              <span className="spk-check-left">
                <input
                  className="spk-check-input"
                  type="checkbox"
                  checked={reader ? (reader.progress[id] ?? !!item.done) : undefined}
                  defaultChecked={reader ? undefined : !!item.done}
                  onChange={(event) => reader?.change(id, event.currentTarget.checked)}
                />
                <span className="spk-check-box" aria-hidden="true">
                  <svg
                    aria-hidden="true"
                    width="12"
                    height="12"
                    viewBox="0 0 12 12"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <path d="M2.5 6.2L5 8.7L9.5 3.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </span>
                <span className="spk-check-text">{renderRichInline(item.text)}</span>
              </span>
              {item.meta ? <span className="spk-check-meta">{item.meta}</span> : null}
            </label>
          </div>
        );
      })}
    </div>
  );
}
