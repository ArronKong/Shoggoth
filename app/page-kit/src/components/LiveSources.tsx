import React, { createContext, useContext } from "react";
import { useGrokTheme } from "../theme";
import type { LiveSource, SourceJson, SourceStampProps } from "../types";

type Entries = Record<string, LiveSource<SourceJson>>;
const LiveSourcesContext = createContext<Entries>({});
const empty: LiveSource<null> = { value: null, asOf: "", fresh: false };

export function useSource<T = SourceJson>(id: string): LiveSource<T | null> {
  const entries = useContext(LiveSourcesContext);
  return (Object.hasOwn(entries, id) ? entries[id] : empty) as LiveSource<T | null>;
}

export function refreshSources(ids: readonly string[]): void {
  if (window.parent !== window && ids.length > 0) {
    window.parent.postMessage(
      { type: "shoggoth-page:refresh-sources", ids: Array.from(new Set(ids)) },
      "*",
    );
  }
}

type Anchor = { element: Element; top: number };
export class PageLiveSources extends React.Component<
  { connected: boolean; children: React.ReactNode },
  { entries: Entries },
  Anchor[]
> {
  state = {
    entries: JSON.parse(
      document.getElementById("spk-source-snapshot")?.textContent || "{}",
    ) as Entries,
  };
  onMessage = (event: MessageEvent) => {
    if (event.source !== window.parent || event.data?.type !== "shoggoth-page:sources") return;
    const entries = event.data.entries;
    if (entries && typeof entries === "object" && !Array.isArray(entries))
      this.setState({ entries });
  };
  componentDidMount() {
    if (this.props.connected) window.addEventListener("message", this.onMessage);
  }
  componentWillUnmount() {
    window.removeEventListener("message", this.onMessage);
  }
  getSnapshotBeforeUpdate(_props: unknown, previous: { entries: Entries }): Anchor[] {
    if (!window.scrollY || previous.entries === this.state.entries) return [];
    const toc = document.querySelector(".spk-toc")?.getBoundingClientRect();
    const y = toc && toc.top <= 1 ? Math.ceil(toc.bottom) + 17 : 1;
    let element = document.elementFromPoint(window.innerWidth / 2, y);
    if (!element?.closest(".spk-section")) {
      // The reading line can fall in the gap above a heading or between sections.
      element =
        Array.from(document.querySelectorAll(".spk-section")).find((section) => {
          const bounds = section.getBoundingClientRect();
          return bounds.bottom > y && bounds.top < window.innerHeight;
        }) ?? element;
    }
    const anchors: Anchor[] = [];
    while (element && !element.matches(".spk-page-body, .spk-page, body, html")) {
      anchors.push({ element, top: element.getBoundingClientRect().top });
      element = element.parentElement;
    }
    return anchors;
  }
  componentDidUpdate(_props: unknown, _state: unknown, anchors: Anchor[]) {
    const anchor = anchors.find(
      ({ element }) => element.isConnected && element.getClientRects().length,
    );
    if (anchor) {
      const change = anchor.element.getBoundingClientRect().top - anchor.top;
      if (Math.abs(change) >= 1) window.scrollBy({ top: change, behavior: "instant" });
    }
  }
  render() {
    return (
      <LiveSourcesContext.Provider value={this.state.entries}>
        {this.props.children}
      </LiveSourcesContext.Provider>
    );
  }
}

export function SourceStamp({
  source,
  visible = false,
}: SourceStampProps): React.JSX.Element | null {
  const theme = useGrokTheme();
  if (!visible) return null;
  const asOf =
    source.asOf && Number.isFinite(Date.parse(source.asOf))
      ? new Date(source.asOf).toLocaleString(document.documentElement.lang || undefined)
      : source.asOf;
  const label = source.updating
    ? "正在更新…"
    : source.error
      ? source.asOf
        ? `更新失败 · 保留 ${asOf} 的数据`
        : "暂时无法获取数据"
      : source.fresh
        ? `已更新 · ${asOf}`
        : source.asOf
          ? `快照时间 · ${asOf}`
          : "静态快照";
  return (
    <div style={{ fontSize: 12, color: theme.text.tertiary }} title={source.error || source.asOf}>
      {label}
    </div>
  );
}
