import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import i18n from "../../src/i18n";
import { NavigationGuardProvider } from "../../src/lib/navigation-guard";
import { UiProvider } from "../../src/components/ui";
import ScrollbarProvider from "../../src/components/ScrollbarProvider";
import ChatToast from "../../src/components/ChatToast";
import { scenes, type Scene, type SceneId } from "./catalog";
import { advanced, agentId, backendId, groupId, ownerScope, sessionKey } from "./sampleData";
import { installPreviewTransport } from "./transport";
import { openGroup, openScene, waitForChat } from "./openScene";
import "../../src/styles.css";
import "../../src/manage-skin.css";
import "../../src/debug-overrides.css";

type SampleGroup = Awaited<ReturnType<typeof installPreviewTransport>>["group"];

function isolateThumbnailScrolling() {
  document.body.inert = true;
  const nativeScrollIntoView = Element.prototype.scrollIntoView;
  type LocalScrollOptions = ScrollIntoViewOptions & { container: "nearest" };
  let supportsNearestContainer = false;
  const probe: LocalScrollOptions = {
    get container(): "nearest" {
      supportsNearestContainer = true;
      return "nearest";
    },
  };
  nativeScrollIntoView.call(document.createElement("div"), probe);
  Element.prototype.scrollIntoView = function (options) {
    // A thumbnail can open a menu as it enters the viewport. A native
    // scrollIntoView can otherwise continue out of the iframe into the gallery.
    if (!supportsNearestContainer) return;
    const alignment: ScrollIntoViewOptions | undefined =
      typeof options === "boolean" ? { block: options ? "start" : "end" } : options;
    const local: LocalScrollOptions = { ...alignment, container: "nearest", behavior: "instant" };
    nativeScrollIntoView.call(this, local);
  };
}

function PreviewError({ message }: { message: string }) {
  return (
    <aside
      role="alert"
      style={{
        position: "fixed",
        zIndex: 100000,
        top: 12,
        left: 12,
        right: 12,
        padding: 12,
        border: "1px solid var(--ui-border)",
        borderRadius: 8,
        color: "var(--ui-text)",
        background: "var(--ui-surface)",
      }}
    >
      <strong>浮层未打开</strong>
      <div>{message}</div>
    </aside>
  );
}

async function loadSampleOverlay(id: SceneId, group: SampleGroup) {
  // Mount retained components directly and keep the transient copy feedback
  // on screen long enough for styling.
  switch (id) {
    case "copy-toast":
      // biome-ignore lint/correctness/noComponentHookFactories: preview scene component factory
      return function CopyFeedback({ close }: { close(): void }) {
        const conversation = document.querySelector(".chat-conv");
        return (
          conversation &&
          createPortal(
            <ChatToast
              notice={{ text: i18n.t("chat.copied"), kind: "success" }}
              onDismiss={close}
            />,
            conversation,
          )
        );
      };
    case "session-advanced": {
      const { default: SessionAdvancedModal } = await import(
        "../../src/pages/chat-session-advanced/SessionAdvancedModal"
      );
      // biome-ignore lint/correctness/noComponentHookFactories: preview scene component factory
      return function Retained({ close }: { close(): void }) {
        return (
          <SessionAdvancedModal
            open
            backendId={backendId}
            agentId={agentId}
            sessionKey={sessionKey}
            initialDescription={advanced}
            onClose={close}
          />
        );
      };
    }
    case "session-rename": {
      const { default: ChatSessionRenameModal } = await import(
        "../../src/pages/ChatSessionRenameModal"
      );
      // biome-ignore lint/correctness/noComponentHookFactories: preview scene component factory
      return function Retained({ close }: { close(): void }) {
        return (
          <ChatSessionRenameModal
            target={{ key: sessionKey, label: "聊天体验走查" }}
            onClose={close}
            onSubmit={async () => true}
          />
        );
      };
    }
    case "group-search": {
      const { default: GroupChatSearch } = await import("../../src/pages/GroupChatSearch");
      // biome-ignore lint/correctness/noComponentHookFactories: preview scene component factory
      return function Retained({ close }: { close(): void }) {
        return <GroupChatSearch view={group} onClose={close} onOpenMessage={close} />;
      };
    }
    case "group-journal": {
      const { default: GroupChatJournalRecovery } = await import(
        "../../src/pages/GroupChatJournalRecovery"
      );
      // biome-ignore lint/correctness/noComponentHookFactories: preview scene component factory
      return function Retained({ close }: { close(): void }) {
        return (
          <GroupChatJournalRecovery groupId={groupId} ownerScope={ownerScope} onClose={close} />
        );
      };
    }
  }
}

export async function renderScene(id: string) {
  const root = createRoot(document.getElementById("root")!);
  const scene = scenes.find((item) => item[1] === id);
  if (!scene) {
    root.render(<PreviewError message="未找到这个预览场景" />);
    return;
  }
  const params = new URLSearchParams(location.search);
  document.documentElement.dataset.theme = params.get("theme") === "dark" ? "dark" : "light";
  if (params.has("thumbnail")) isolateThumbnailScrolling();
  document.documentElement.dataset.previewStatus = "loading";
  document.title = scene[2];
  try {
    const { group } = await installPreviewTransport(scene);
    const [
      { default: ChatPage },
      { groupSendJournal },
      { previewJournal },
      SampleOverlay,
      approval,
    ] = await Promise.all([
      import("../../src/pages/ChatPage"),
      import("../../src/lib/groupSendJournal"),
      import("../../../../scripts/fixtures/group-message-stop-preview-journal"),
      loadSampleOverlay(scene[1], group),
      scene[1] === "connector-approval" ? import("../../src/components/McpApprovalInbox") : null,
    ]);
    Object.assign(groupSendJournal, previewJournal, {
      async recover() {
        return {
          ownerScope,
          groupId,
          snapshotDigest: "a".repeat(64),
          readOnly: true,
          skipped: 0,
          collectionTruncated: false,
          hasMore: false,
          nextOffset: null,
          items: [
            {
              kind: "draft",
              id: "preview-draft",
              text: "请把深色模式和窄窗口的走查结果也加进来。",
              attachmentNames: ["浮层走查清单.md"],
              truncated: false,
              unverified: true,
            },
          ],
        };
      },
    });
    await i18n.changeLanguage("zh-CN");
    const ApprovalInbox = approval?.default;
    // biome-ignore lint/correctness/noComponentHookFactories: preview scene component factory
    function SceneView({ scene }: { scene: Scene }) {
      const [error, setError] = useState("");
      const [showOverlay, setShowOverlay] = useState(false);
      useEffect(() => {
        const launch = async () => {
          if (SampleOverlay) {
            // Render the group behind its detached dialog, so its focus trap
            // cannot swallow the action that switches to the group.
            if (scene[0] === "group") await openGroup();
            else if (scene[1] === "copy-toast") await waitForChat();
            setShowOverlay(true);
          }
          await openScene(scene);
        };
        void launch().then(
          () => {
            document.documentElement.dataset.previewStatus = "ready";
          },
          (cause) => {
            document.documentElement.dataset.previewStatus = "error";
            setError(cause instanceof Error ? cause.message : String(cause));
          },
        );
      }, [scene]);
      return (
        <MemoryRouter initialEntries={["/chat"]}>
          <NavigationGuardProvider>
            <UiProvider>
              <ScrollbarProvider />
              <div className="app">
                {ApprovalInbox && (
                  <div data-preview-approval style={{ display: "contents" }}>
                    <ApprovalInbox />
                  </div>
                )}
                <main className="content">
                  <ChatPage />
                </main>
                {SampleOverlay && showOverlay && (
                  <SampleOverlay close={() => setShowOverlay(false)} />
                )}
              </div>
              {error && <PreviewError message={error} />}
            </UiProvider>
          </NavigationGuardProvider>
        </MemoryRouter>
      );
    }
    root.render(<SceneView scene={scene} />);
  } catch (error) {
    document.documentElement.dataset.previewStatus = "error";
    root.render(<PreviewError message={error instanceof Error ? error.message : String(error)} />);
  }
}
