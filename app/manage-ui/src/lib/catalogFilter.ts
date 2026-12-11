import type { UnifiedSkill } from "../types";

export type SkillStatusFilter = "" | "on" | "off";

const MAX_SKILL_QUERY_BYTES = 256;
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/gu;
const utf8Encoder = new TextEncoder();

/**
 * Strip ASCII control characters, ensure valid UTF-16, and truncate on Unicode
 * code-point boundaries to stay within the server's 256-byte UTF-8 limit.
 */
export function sanitizeSkillQuery(raw: string): string {
  const cleaned = raw.replace(CONTROL_CHARS_RE, "");
  const maybeWellFormed = cleaned as string & { toWellFormed?: () => string };
  const wellFormed = typeof maybeWellFormed.toWellFormed === "function" ? maybeWellFormed.toWellFormed() : cleaned;
  if (utf8Encoder.encode(wellFormed).byteLength <= MAX_SKILL_QUERY_BYTES) return wellFormed;

  let out = "";
  let bytes = 0;
  for (const ch of wellFormed) {
    const chBytes = utf8Encoder.encode(ch).byteLength;
    if (bytes + chBytes > MAX_SKILL_QUERY_BYTES) break;
    out += ch;
    bytes += chBytes;
  }
  return out;
}

/**
 * Client-side filter for external skill backends (OpenClaw / Hermes), matching
 * the same fields as the native backend querySkillManagementCatalog.
 */
export function matchesExternalSkill(
  skill: Pick<UnifiedSkill, "name" | "title" | "description" | "category" | "enabled">,
  query: string,
  status: SkillStatusFilter,
): boolean {
  if ((status === "on" && !skill.enabled) || (status === "off" && skill.enabled)) return false;
  const term = query.trim().toLowerCase();
  if (!term) return true;
  return (
    skill.name.toLowerCase().includes(term) ||
    (skill.title || "").toLowerCase().includes(term) ||
    (skill.description || "").toLowerCase().includes(term) ||
    (skill.category || "").toLowerCase().includes(term)
  );
}

/**
 * Case-insensitive substring match for connector catalog entries across
 * localized name, description, brand ID, registry name, and developer.
 */
export function matchesConnectorQuery(
  fields: ReadonlyArray<string | undefined | null>,
  query: string,
): boolean {
  const term = query.trim().toLowerCase();
  if (!term) return true;
  return fields.some((field) => typeof field === "string" && field.toLowerCase().includes(term));
}
