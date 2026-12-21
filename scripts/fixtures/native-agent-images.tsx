import React from "react";
import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router-dom";
import ChatPage from "../../app/manage-ui/src/pages/ChatPage";
import LocalFileLinks from "../../app/manage-ui/src/components/LocalFileLinks";
import { NavigationGuardProvider } from "../../app/manage-ui/src/lib/navigation-guard";
import { FALLBACK_BACKEND_DESCRIPTORS } from "../../app/manage-ui/src/lib/backends";
import { UiProvider } from "../../app/manage-ui/src/components/ui";
import ScrollbarProvider from "../../app/manage-ui/src/components/ScrollbarProvider";
import { toSanitizedMarkdownHtml } from "../../app/manage-ui/src/lib/markdown";
import i18n from "../../app/manage-ui/src/i18n";

const state = window as any;
const { key, otherKey, agentId, history } = state.imageFixture;
const backendId = "shoggoth";
const sessions = [key, otherKey].map((sessionKey, index) => ({
  key: sessionKey,
  agentId,
  agentName: "原生 Agent 图片验证",
  backendId,
  updatedAt: Date.now(),
  displayName: index ? "另一个会话" : "图片回复",
  kind: "direct",
}));
const reads: string[] = [];
localStorage.clear();
localStorage.setItem("shoggoth.chat.sessions.v1", JSON.stringify(sessions));
localStorage.setItem("shoggoth.chat.lastActive.v1", key);
localStorage.setItem("shoggoth.chat.immersive.v1", "0");
window.location.hash = `/chat?session=${encodeURIComponent(key)}`;
class FixtureSocket {
  static OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  constructor() {
    setTimeout(() => this.onopen?.(), 0);
  }
  send(data: string) {
    const request = JSON.parse(data);
    let payload: any = {};
    if (request.method === "sessions.list") payload = { sessions, hasMore: false };
    if (request.method === "agents.list")
      payload = { agents: [{ id: agentId, name: sessions[0].agentName, backendId }] };
    if (request.method === "chat.history") {
      reads.push(request.params.sessionKey);
      payload = {
        messages: request.params.sessionKey === key ? history : [],
        hasMore: false,
        nextCursor: null,
        sourceId: "fixture-native-images",
      };
    }
    setTimeout(
      () =>
        this.onmessage?.({
          data: JSON.stringify({ type: "res", id: request.id, ok: true, payload }),
        }),
      0,
    );
  }
  close() {
    this.readyState = 3;
  }
}
state.WebSocket = FixtureSocket;
const originalFetch = window.fetch.bind(window);
state.fetch = async (url: unknown, init?: RequestInit) => {
  const pathname = String(url);
  if (
    pathname.startsWith("/__api/sessions/image?") ||
    pathname === "/__api/sessions/locate-file" ||
    pathname === "/__api/host/reveal-path" ||
    pathname.startsWith("data:")
  )
    return originalFetch(pathname, init);
  const payload = pathname.includes("/chat/capabilities")
    ? { attachments: { image: { maxBytes: 10485760 } }, slash: false }
    : pathname.startsWith("/__api/agents?")
      ? { agents: [{ id: agentId, name: sessions[0].agentName, backendId }] }
      : pathname.startsWith("/__api/group-chats")
        ? { groups: [] }
        : pathname.includes("/__api/connectors/") || pathname.includes("/__api/mcp")
          ? { items: [], requests: [], servers: [] }
          : pathname.includes("/__api/status")
            ? { backends: [{ id: backendId, connected: true, info: { readyAgentIds: [agentId] } }] }
            : pathname.includes("/__api/backends")
              ? {
                  backends: FALLBACK_BACKEND_DESCRIPTORS.filter(({ id }) => id === backendId).map(
                    (item) => ({ ...item, surfaces: { ...item.surfaces, runtimeBindings: false } }),
                  ),
                }
              : pathname === "/__api/config"
                ? { config: { disabledBackends: [] } }
                : pathname.includes("/runtime-models")
                  ? {
                      runtimes: [],
                      models: [],
                      selection: {
                        bindingId: null,
                        runtime: null,
                        model: null,
                        canSwitch: false,
                        revision: 0,
                      },
                      capabilities: {
                        attachments: { image: { maxBytes: 10485760 } },
                        slash: false,
                      },
                    }
                  : pathname.includes("/__api/models?")
                    ? { models: [] }
                    : pathname.includes("/archive")
                      ? { archive: { supported: false, segments: [] } }
                      : {};
  return new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } });
};
window.addEventListener("error", (event) => {
  console.error(event.error?.stack || event.message);
});
window.addEventListener("unhandledrejection", (event) => {
  console.error(event.reason?.stack || String(event.reason));
});
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const wait = async (predicate: () => unknown, label: string) => {
  const deadline = Date.now() + 7000;
  while (!predicate()) {
    if (Date.now() > deadline)
      throw Error(
        `Timeout: ${label}; reads=${JSON.stringify(reads)}, images=${images().length}, loaded=${images().filter(loaded).length}, thread=${(document.querySelector(".chat-thread")?.innerHTML || "").slice(0, 500)}`,
      );
    await pause(25);
  }
};
const check = (value: unknown, label: string) => {
  if (!value) throw Error(label);
};
const images = () =>
  Array.from(
    (
      document.querySelector('[data-testid="immersive-chat"]') ??
      document.querySelector(".chat-thread") ??
      document
    ).querySelectorAll<HTMLImageElement>(
      "img.markdown-inline-image, .chat-att-row img, img[class*='attThumb']",
    ),
  ).filter((image) => image.getClientRects().length > 0);
const normalChatVisible = () =>
  !document.querySelector('[data-testid="immersive-chat"]') &&
  !!document.querySelector(".chat-thread")?.getClientRects().length;
const loaded = (image: HTMLImageElement) => image.complete && image.naturalWidth > 0;
async function checkGallery(source: HTMLImageElement) {
  const message = source.closest("[data-message-key], [data-immersive-message]")!;
  const sources = [
    ...new Set(
      images()
        .filter((image) => message.contains(image))
        .map((image) => image.src),
    ),
  ];
  const start = sources.indexOf(source.src);
  check(sources.length >= 2 && start >= 0, "inline and MEDIA images belong to one reply");
  const at = (index: number) =>
    document.querySelector<HTMLImageElement>(".chat-lightbox__img")?.src === sources[index] &&
    document.querySelector(".chat-lightbox__count")?.textContent ===
      `${index + 1} / ${sources.length}`;
  await wait(() => at(start), "viewer opens at the clicked image, with repeated URLs counted once");
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
  await wait(() => at((start + 1) % sources.length), "next inline or MEDIA image");
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
  await wait(() => at(start), "return to the clicked image");
}
const snapshot = () =>
  images().map((image) => ({
    alt: image.alt,
    loaded: loaded(image),
    width: image.getBoundingClientRect().width,
    naturalWidth: image.naturalWidth,
    scoped: new URL(image.src).searchParams.get("key") === key,
  }));
state.runFixture = async () => {
  await wait(
    () => reads.includes(key) && images().length === 6 && images().every(loaded),
    "six native reply images load including relative image link",
  );
  const normal = snapshot();
  check(
    normal.every((image) => image.scoped),
    "every local image carries the native session identity",
  );
  check(
    normal.every((image) => image.width <= Math.min(420, window.innerWidth)),
    "images fit the normal viewport",
  );
  const relativeLink = document.querySelector<HTMLAnchorElement>(
    ".chat-thread a[data-session-file]",
  );
  check(
    relativeLink &&
      relativeLink.getAttribute("href") === "#" &&
      !relativeLink.target &&
      relativeLink.textContent === "1.jpg" &&
      relativeLink.title === "images/1.jpg",
    "relative image link renders as an in-app Finder reveal link instead of a broken loopback URL",
  );
  const linkedThumb = document.querySelector<HTMLImageElement>(
    '.chat-thread [data-chat-session-image]:not([hidden]) img[alt="1.jpg"]',
  );
  check(
    linkedThumb && loaded(linkedThumb),
    "relative image link displays a loaded thumbnail preview",
  );
  linkedThumb!.closest("button")!.click();
  await wait(
    () => document.querySelector(".chat-lightbox__img"),
    "clicking linked image thumbnail opens the viewer",
  );
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await wait(() => !document.querySelector(".chat-lightbox"), "Escape closes linked image viewer");
  const initialHash = window.location.hash;
  relativeLink!.click();
  await pause(80);
  check(
    window.location.hash === initialHash,
    "clicking relative image link reveals without navigating",
  );
  const source = images().find((image) => image.alt === "宽图")!;
  source.scrollIntoView({ block: "center" });
  source.click();
  await wait(() => document.querySelector(".chat-lightbox__img"), "click opens the image viewer");
  check(
    (document.querySelector(".chat-lightbox__img") as HTMLImageElement).src === source.src,
    "image viewer uses the exact clicked source",
  );
  await checkGallery(source);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await wait(() => !document.querySelector(".chat-lightbox"), "Escape closes the image viewer");
  window.location.hash = `/chat?session=${encodeURIComponent(otherKey)}`;
  await wait(
    () => reads.includes(otherKey) && images().length === 0,
    "switching sessions removes the previous images",
  );
  window.location.hash = `/chat?session=${encodeURIComponent(key)}`;
  await wait(
    () => images().length === 6 && images().every(loaded),
    "cached and reloaded history restores the images",
  );
  const enter = document.querySelector<HTMLButtonElement>(
    `button[title='${i18n.t("chat.immersiveEnter")}']`,
  )!;
  enter.click();
  await wait(
    () => !normalChatVisible() && images().length === 6 && images().every(loaded),
    "immersive reply images load",
  );
  const immersive = snapshot();
  check(
    immersive.every((image) => image.width <= Math.min(380, window.innerWidth)),
    "images fit the immersive viewport",
  );
  images()
    .find((image) => image.alt === "宽图")!
    .click();
  await wait(
    () => document.querySelector(".chat-lightbox__img"),
    "immersive click opens the image viewer",
  );
  await checkGallery(images().find((image) => image.alt === "宽图")!);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await wait(
    () => !document.querySelector(".chat-lightbox"),
    "immersive Escape closes the image viewer",
  );
  const a = toSanitizedMarkdownHtml("![image](./relative.png)", true, {
    backendId,
    sessionKey: key,
  });
  const b = toSanitizedMarkdownHtml("![image](./relative.png)", true, {
    backendId,
    sessionKey: otherKey,
  });
  check(
    a !== b && a.includes(encodeURIComponent(key)) && b.includes(encodeURIComponent(otherKey)),
    "Markdown cache is isolated by session",
  );
  const remote = toSanitizedMarkdownHtml("![remote](https://images.example.test/image.png)");
  check(
    remote.includes("<img") && remote.includes('referrerpolicy="no-referrer"'),
    "HTTPS images are renderable without referrers",
  );
  for (const href of [
    "javascript:alert(1)",
    "file://evil.test/a.png",
    "//evil.test/a.png",
    "data:text/html;base64,PHNjcmlwdD4=",
  ])
    check(
      !toSanitizedMarkdownHtml(`![unsafe](<${href}>)`, true, {
        backendId,
        sessionKey: key,
      }).includes("<img"),
      "unsafe image sources stay inert",
    );
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await wait(normalChatVisible, "return to normal chat");
  return {
    passed: true,
    viewport: window.innerWidth,
    normal,
    immersive,
    checks: [
      "local/URL/relative/MEDIA images",
      "Chinese paths with spaces and parentheses",
      "real HTTP image bytes",
      "normal and immersive zoom/Escape",
      "session switching and history restore",
      "session-scoped Markdown cache",
      "HTTPS images and safe schemes",
      "responsive image bounds",
    ],
  };
};
createRoot(document.getElementById("root")!).render(
  <HashRouter>
    <NavigationGuardProvider>
      <UiProvider>
        <LocalFileLinks />
        <ScrollbarProvider />
        <ChatPage />
      </UiProvider>
    </NavigationGuardProvider>
  </HashRouter>,
);
document.getElementById("run-checks")!.onclick = async () => {
  const status = document.getElementById("status")!;
  try {
    status.textContent = JSON.stringify(await state.runFixture());
  } catch (error) {
    status.textContent = String(error);
  }
};
