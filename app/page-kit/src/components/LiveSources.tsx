import React, { createContext, useContext } from "react";
import { useGrokTheme } from "../theme";
import type { LiveSource, SourceJson, SourceStampProps } from "../types";

export const LiveSourcesContext = createContext<Record<string, LiveSource<SourceJson>>>({});

export function useSource<T = SourceJson>(id: string): LiveSource<T> {
  const map = useContext(LiveSourcesContext);
  const entry = map[id];
  if (entry) return entry as LiveSource<T>;
  return {
    value: null as unknown as T,
    asOf: new Date().toISOString(),
    fresh: false,
    error: "静态快照模式未配置实时数据源",
  };
}

export function refreshSources(_ids: readonly string[]): void {
  // Handled by host bridge when live sources are configured.
}

export function SourceStamp({ source, visible = false }: SourceStampProps): React.JSX.Element | null {
  const theme = useGrokTheme();
  if (!visible) return null;
  const label = source.updating
    ? "正在更新…"
    : source.fresh
      ? `已更新 · ${source.asOf}`
      : `快照时间 · ${source.asOf}`;
  return (
    <div style={{ fontSize: 12, color: theme.text.tertiary }} title={source.asOf}>
      {label}
    </div>
  );
}
