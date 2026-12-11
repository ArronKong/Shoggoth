const itemIdPattern = /^[a-f0-9]{16}$/;

export function readChecklistProgress(prefix: string): Record<string, boolean> {
  const progress: Record<string, boolean> = {};
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue;
      const id = key.slice(prefix.length);
      if (!itemIdPattern.test(id)) continue;
      const value = localStorage.getItem(key);
      if (value === "1" || value === "0") progress[id] = value === "1";
    }
  } catch {
    /* The reader still supports in-memory progress when storage is unavailable. */
  }
  return progress;
}

export function checklistStoragePrefix(pageId: string, revision: number) {
  return `shoggoth.page.checklist.v1.${pageId}:${revision}:`;
}

export function recordChecklistChange(
  progress: Record<string, boolean>,
  prefix: string | undefined,
  id: unknown,
  checked: unknown,
) {
  if (typeof id !== "string" || !itemIdPattern.test(id) || typeof checked !== "boolean") return;
  progress[id] = checked;
  // Each item owns a key so independent changes from two readers both survive.
  try {
    if (prefix) localStorage.setItem(prefix + id, checked ? "1" : "0");
  } catch {
    /* Keep the in-memory choice. */
  }
}
