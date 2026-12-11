import { useCallback, useEffect, useMemo, useState } from "react";
import type { InspirationGrowthResult } from "../types";

type Failure = InspirationGrowthResult["failures"][number];
const READ_KEY = "shoggoth.inspiration.notices.read.v1";
const VIEWED_KEY = "shoggoth.inspiration.notices.viewed.v1";
const EMPTY_FAILURES: Failure[] = [];
const signatureOf = (failure: Failure) =>
  JSON.stringify([failure.runId, failure.attempts, failure.errorCode]);

function restoreNotices(key: string): Map<string, string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) || "[]");
    if (Array.isArray(stored))
      return new Map(
        stored.filter(
          (entry): entry is [string, string] =>
            Array.isArray(entry) &&
            entry.length === 2 &&
            entry.every((value) => typeof value === "string"),
        ),
      );
  } catch {
    /* Storage may be unavailable; viewing notices still works. */
  }
  return new Map();
}

export function useInspirationNoticeBadge(failures = EMPTY_FAILURES, open = false) {
  const [read, setRead] = useState(() => restoreNotices(READ_KEY));
  const [viewed, setViewed] = useState(() => restoreNotices(VIEWED_KEY));
  // A notice the user clicked through leaves the list until that idea fails
  // again with a different run or error.
  const visible = useMemo(
    () => failures.filter((failure) => viewed.get(failure.ideaId) !== signatureOf(failure)),
    [failures, viewed],
  );
  // A retry can fail again on the same idea without changing the list's size.
  // Track its execution and error, rather than acknowledging a total count.
  const unread = useMemo(
    () =>
      visible
        .map((failure) => [failure.ideaId, signatureOf(failure)] as const)
        .filter(([id, signature]) => read.get(id) !== signature),
    [visible, read],
  );
  const markRead = useCallback(() => {
    if (!unread.length) return;
    const next = new Map(read);
    for (const [id, signature] of unread) next.set(id, signature);
    setRead(next);
    try {
      localStorage.setItem(READ_KEY, JSON.stringify([...next]));
    } catch {
      /* Keep the current page's read state when storage is unavailable. */
    }
  }, [read, unread]);

  // Updates shown while the list is open have already been seen, including
  // the refresh triggered by opening it.
  useEffect(() => {
    if (open) markRead();
  }, [open, markRead]);
  const markViewed = useCallback(
    (failure: Failure) => {
      const next = new Map(viewed);
      next.set(failure.ideaId, signatureOf(failure));
      setViewed(next);
      try {
        localStorage.setItem(VIEWED_KEY, JSON.stringify([...next]));
      } catch {
        /* Keep the current page's viewed state when storage is unavailable. */
      }
    },
    [viewed],
  );
  return { failures: visible, unreadCount: open ? 0 : unread.length, markRead, markViewed };
}
