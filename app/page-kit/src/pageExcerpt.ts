// A layout check for stale offsets when a live Page is reopened. DOM ranges
// and the user's selection can differ in whitespace across block boundaries.
// Never use this value to identify a conversation or authorize an action.
export function pageExcerptKey(text: string) {
  const plain = text.replace(/\s/gu, "");
  let hash = 2166136261;
  for (let i = 0; i < plain.length; i++) hash = Math.imul(hash ^ plain.charCodeAt(i), 16777619);
  return plain.length + ":" + (hash >>> 0);
}
