import type {
  CustomEndpoint,
  ShoggothProviderConfiguration,
  ShoggothProviderSnapshot,
} from "../types";

export function endpointDefaults(raw: string, endpoints: CustomEndpoint[]) {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { id: "", name: "" };
  }
  if (!["http:", "https:"].includes(url.protocol) || !url.host) return { id: "", name: "" };
  const host = url.host;
  const base =
    host
      .replace(/[^A-Za-z0-9_-]+/g, "-")
      .replace(/^[-_]+|[-_]+$/g, "")
      .toLowerCase()
      .slice(0, 120) || "custom-endpoint";
  const ids = new Set(endpoints.map((endpoint) => endpoint.id));
  const names = new Set(endpoints.map((endpoint) => endpoint.name));
  let id = base,
    name = host;
  for (let n = 2; ids.has(id) || names.has(name); n++) {
    id = `${base}-${n}`;
    name = `${host} ${n}`;
  }
  return { id, name };
}

export function providerOperationId(prefix: string): string {
  return `${prefix}-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
}

export function profileProviderId(
  kind: ShoggothProviderConfiguration["provider"]["kind"],
  snapshot: ShoggothProviderSnapshot | null,
): string {
  const profile = snapshot?.profile;
  if (!profile || profile.isDefault) return `provider-${kind}`;
  let hash = 0x811c9dc5;
  for (const point of profile.id) {
    hash ^= point.codePointAt(0) || 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const prefix = `provider-${kind}-`;
  const suffix = `-${hash.toString(16).padStart(8, "0")}`;
  return `${prefix}${profile.id.slice(0, 128 - prefix.length - suffix.length)}${suffix}`;
}
