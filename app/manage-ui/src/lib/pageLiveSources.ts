import type { LiveSource, SourceJson } from "../../../page-kit/src/types";

export type SourceBinding = { id: string; refreshSeconds: number };
export type SourceValues = Record<string, LiveSource<SourceJson>>;

export function connectPageSources(
  frame: Window,
  pageId: string,
  revision: number,
  bindings: SourceBinding[],
) {
  const entries: SourceValues = Object.create(null);
  const running = new Map<string, Promise<void>>();
  const due = new Map<string, number>();
  const lastManual = new Map<string, number>();
  const controller = new AbortController();
  const publish = () => frame.postMessage({ type: "shoggoth-page:sources", entries }, "*");

  async function read({ id, refreshSeconds }: SourceBinding) {
    const previous = entries[id] ?? { value: null, asOf: "", fresh: false };
    entries[id] = { ...previous, updating: true };
    publish();
    try {
      const response = await fetch("/__api/pages/source", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: pageId, revision, sourceId: id }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (controller.signal.aborted) return;
      if (result.ok && Object.hasOwn(result, "value") && typeof result.asOf === "string") {
        entries[id] = { value: result.value, asOf: result.asOf, fresh: true };
      } else {
        entries[id] = {
          ...(result.clear ? { value: null, asOf: "" } : previous),
          fresh: false,
          updating: false,
          error: result.error || "Data source unavailable",
        };
      }
    } catch {
      if (controller.signal.aborted) return;
      entries[id] = {
        ...previous,
        fresh: false,
        updating: false,
        error: "Data source unavailable",
      };
    } finally {
      running.delete(id);
      due.set(id, Date.now() + refreshSeconds * 1000);
    }
    publish();
  }

  function refresh(ids?: string[], automatic = false) {
    if (document.hidden || controller.signal.aborted) return Promise.resolve([]);
    return Promise.all(
      bindings
        .filter((b) => !ids || ids.includes(b.id))
        .map((binding) => {
          const pending = running.get(binding.id);
          if (pending) return pending;
          if (automatic && (due.get(binding.id) ?? 0) > Date.now()) return undefined;
          if (!automatic) {
            if (Date.now() - (lastManual.get(binding.id) ?? 0) < 1000) return undefined;
            lastManual.set(binding.id, Date.now());
          }
          const task = read(binding);
          running.set(binding.id, task);
          return task;
        }),
    );
  }
  const check = () => {
    void refresh(undefined, true);
  };
  const onRequest = (event: MessageEvent) => {
    if (event.source !== frame || event.data?.type !== "shoggoth-page:refresh-sources") return;
    const ids = event.data.ids;
    if (Array.isArray(ids) && ids.length <= 8 && ids.every((id) => typeof id === "string"))
      void refresh(ids);
  };
  window.addEventListener("message", onRequest);
  document.addEventListener("visibilitychange", check);
  const timer = window.setInterval(check, 1000);
  check();
  return {
    entries,
    refresh,
    close() {
      controller.abort();
      frame.postMessage({ type: "shoggoth-page:sources", entries: {} }, "*");
      window.clearInterval(timer);
      window.removeEventListener("message", onRequest);
      document.removeEventListener("visibilitychange", check);
    },
  };
}

export function snapshotPageSources(html: string, entries: SourceValues) {
  const snapshot = Object.fromEntries(
    Object.entries(entries)
      .filter(([, source]) => source.asOf)
      .map(([id, { value, asOf }]) => [id, { value, asOf, fresh: false }]),
  );
  const json = JSON.stringify(snapshot).replace(/</g, "\\u003c");
  return html.replace(
    '<script id="spk-source-snapshot" type="application/json">{}</script>',
    () => '<script id="spk-source-snapshot" type="application/json">' + json + "</script>",
  );
}
