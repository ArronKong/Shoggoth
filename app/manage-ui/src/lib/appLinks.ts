// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;
const RETIRED_PAGE_STUDIO_PATH = /^\/pages\/?(?:[?#]|$)/iu;
const LOCAL_APP_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function isRetiredPageStudioHref(href: string, currentHref?: string): boolean {
  const raw = href.trim();
  if (RETIRED_PAGE_STUDIO_PATH.test(raw.replace(/^#/, ""))) return true;
  try {
    const target = new URL(raw, currentHref);
    const retiredHash = RETIRED_PAGE_STUDIO_PATH.test(target.hash.slice(1));
    const retiredPath = RETIRED_PAGE_STUDIO_PATH.test(target.pathname);
    if (!retiredHash && !retiredPath) return false;
    if (currentHref && target.origin === new URL(currentHref).origin) return true;
    // Historical Page receipts can contain an absolute URL on the App's old port.
    return (
      retiredHash &&
      target.pathname === "/" &&
      target.hash.includes("?id=") &&
      target.protocol === "http:" &&
      LOCAL_APP_HOSTS.has(target.hostname)
    );
  } catch {
    return false;
  }
}

export function managedAgentFileFromHref(href: string, currentHref: string) {
  try {
    const current = new URL(currentHref);
    const target = new URL(href, current);
    if (target.origin !== current.origin || !/^https?:$/u.test(target.protocol)) return null;
    const match = /^\/__api\/agents\/([^/]+)\/managed-files\/([a-f0-9]{64})\/content$/u.exec(
      target.pathname,
    );
    const backend = target.searchParams.get("backend");
    return match && backend
      ? { agentId: decodeURIComponent(match[1]), fileId: match[2], backend }
      : null;
  } catch {
    return null;
  }
}

/** Return a safe HashRouter route when a link targets this App origin. */
export function internalAppHashFromHref(href: string, currentHref: string): string | null {
  const rawHref = href.trim();
  if (!rawHref || CONTROL_CHARACTER_PATTERN.test(rawHref)) return null;
  if (rawHref.startsWith("#/")) return rawHref;
  try {
    const current = new URL(currentHref);
    const target = new URL(rawHref, current);
    if (target.origin !== current.origin) return null;
    if (target.hash.startsWith("#/")) return target.hash;
    // Existing inspiration reminders can link to the page without the router hash.
    if (
      !target.hash &&
      target.pathname === "/inspirations" &&
      (target.protocol === "http:" || target.protocol === "https:")
    ) {
      return `#${target.pathname}${target.search}`;
    }
  } catch {
    // Malformed URLs are not App routes.
  }
  return null;
}
