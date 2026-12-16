import { useCallback, useEffect, useRef, useState } from "react";
import { getSelfUpdates, getVersions, runSelfUpdate } from "../../api/client";
import type { BackendSelfUpdate, BackendVersionStatus } from "../../types";

let lastVersions: BackendVersionStatus[] = [];

// The service retains its last result across launches. Only report failures
// from a request or a running → finished transition observed in this dialog.
function applyResults(failed: string[], finished: BackendSelfUpdate[]) {
  const ids = new Set(failed);
  for (const row of finished) {
    if (row.status?.ok === false) ids.add(row.id);
    else ids.delete(row.id);
  }
  return [...ids];
}

export function useBackendUpdates(open: boolean) {
  const [versions, setVersions] = useState(() => lastVersions);
  const [updates, setUpdates] = useState<BackendSelfUpdate[]>([]);
  const [pending, setPending] = useState<string[]>([]);
  const [failed, setFailed] = useState<string[]>([]);
  const active = useRef(false);
  const previous = useRef<BackendSelfUpdate[]>([]);
  const starting = useRef(new Set<string>());
  const versionsRead = useRef(0);
  const statusRead = useRef(0);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      ++versionsRead.current;
      ++statusRead.current;
    };
  }, []);

  // Closing can be reversed before the dialog's exit animation unmounts it.
  useEffect(() => {
    if (!open && failed.length) setFailed([]);
  }, [open, failed.length]);

  const readVersions = useCallback(async (signal?: AbortSignal) => {
    const ticket = ++versionsRead.current;
    try {
      const next = await getVersions(signal);
      if (!active.current || ticket !== versionsRead.current) return;
      lastVersions = next;
      setVersions(next);
    } catch {
      /* Keep the last version snapshot during a connection loss. */
    }
  }, []);

  const readStatuses = useCallback(
    async (signal?: AbortSignal) => {
      const ticket = ++statusRead.current;
      try {
        const next = await getSelfUpdates(signal);
        if (!active.current || ticket !== statusRead.current) return;
        const finished = next.filter(
          (row) =>
            !row.status?.running &&
            previous.current.some((old) => old.id === row.id && old.status?.running),
        );
        previous.current = next;
        if (finished.length) {
          setFailed((ids) => applyResults(ids, finished));
          await readVersions(signal);
        }
        if (active.current && ticket === statusRead.current) setUpdates(next);
      } catch {
        /* An active update keeps polling across a transient error. */
      }
    },
    [readVersions],
  );

  const refresh = useCallback(
    (signal?: AbortSignal) => {
      void readVersions(signal);
      void readStatuses(signal);
    },
    [readVersions, readStatuses],
  );

  const running = updates.some((row) => row.status?.running);
  useEffect(() => {
    if (!running) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await readStatuses();
      if (!stopped) timer = setTimeout(poll, 1200);
    };
    timer = setTimeout(poll, 1200);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [running, readStatuses]);

  const start = async (id: string, action: "update" | "repair") => {
    if (
      starting.current.has(id) ||
      previous.current.some((row) => row.id === id && row.status?.running)
    )
      return;
    starting.current.add(id);
    setPending([...starting.current]);
    setFailed((ids) => ids.filter((key) => key !== id));
    try {
      const result = await runSelfUpdate(id, { action });
      if (!active.current) return;
      if (!result?.supported || !result.status) throw new Error("Update unavailable");
      ++statusRead.current;
      previous.current = [...previous.current.filter((row) => row.id !== id), result];
      setUpdates(previous.current);
      if (!result.status.running) {
        setFailed((ids) => applyResults(ids, [result]));
        await readVersions();
      }
    } catch {
      if (active.current) {
        setFailed((ids) => [...ids, id]);
        void readStatuses();
      }
    } finally {
      starting.current.delete(id);
      if (active.current) setPending([...starting.current]);
    }
  };
  return { versions, updates, pending, failed, refresh, start };
}
