export interface SessionListRow {
  key?: string;
  updatedAt?: number | null;
}

// A list response can be authoritative for one backend and partial for another
// (for example OpenClaw is live while Hermes dashboards are still starting).
// Fresh rows always win by key; only absent rows from explicitly incomplete
// partitions survive from the previous snapshot.
export function mergeIncompleteSessionRows<T extends SessionListRow>(
  previous: T[],
  next: T[],
  incompleteBackends: Set<string>,
  backendOfRow: (row: T) => string,
): T[] {
  if (!incompleteBackends.size) return next;
  const have = new Set(next.map((row) => row?.key));
  const kept = previous.filter(
    (row) => row?.key && !have.has(row.key) && incompleteBackends.has(backendOfRow(row)),
  );
  if (!kept.length) return next;
  return [...next, ...kept].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

// A backend may list only a main placeholder for one offline Agent while
// returning a complete inventory for every other Agent, before status arrives.
export function retainOfflineAgentSessions<T extends SessionListRow & { agentOffline?: boolean }>(
  previous: T[],
  next: T[],
  ownerOf: (row: T) => string,
): T[] {
  const offline = new Set(next.filter((row) => row.agentOffline).map(ownerOf));
  if (!offline.size) return next;
  const cached = new Map(
    previous.filter((row) => offline.has(ownerOf(row))).map((row) => [row.key, row]),
  );
  const rows = next.map((row) => {
    const old = cached.get(row.key);
    cached.delete(row.key);
    if (!old || !row.agentOffline || ownerOf(old) !== ownerOf(row)) return row;
    return {
      ...row,
      ...old,
      agentOffline: true,
      updatedAt: Math.max(old.updatedAt ?? 0, row.updatedAt ?? 0),
    };
  });
  for (const row of cached.values()) rows.push({ ...row, agentOffline: true });
  return rows.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}
