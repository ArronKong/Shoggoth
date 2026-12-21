import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ComponentProps,
  type ComponentType,
} from "react";
import { listBackgroundTasks } from "../api/client";
import type {
  BackgroundTask,
  ChatSelectionAnchor,
  GroupChatMember,
  GroupChatMessage,
} from "../types";
import type BackgroundTaskCard from "./chat-background-task/BackgroundTaskCard";
import type BackgroundTaskModal from "./chat-background-task/BackgroundTaskModal";
import type { BackgroundTaskConversationProps } from "./chat-background-task/BackgroundTaskModal";

export interface GroupBackgroundChatComponents {
  Card: typeof BackgroundTaskCard;
  Modal: ComponentType<ComponentProps<typeof BackgroundTaskModal>>;
  Conversation: ComponentType<BackgroundTaskConversationProps>;
  approval?: { sessionKey: string; taskId: string };
}

type MemberChat = BackgroundTask & { selection: ChatSelectionAnchor };
type ChatList = { revision: number; tasks: MemberChat[] };
type OpenChat = {
  scope: string;
  sessionKey: string;
  eventId?: string;
  taskId: string;
  opening?: { selection: ChatSelectionAnchor; text: string };
};

// Keep one request per distinct author, independent of group refreshes, paging and new messages.
function MemberChatList({
  sessionKey,
  revision,
  onLoaded,
}: {
  sessionKey: string;
  revision: number;
  onLoaded(sessionKey: string, tasks: MemberChat[]): void;
}) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve baseline hook dependencies
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const result = await listBackgroundTasks(sessionKey, controller.signal);
        if (controller.signal.aborted) return;
        const tasks = result.tasks.filter((task): task is MemberChat => !!task.selection);
        onLoaded(sessionKey, tasks);
        if (
          tasks.some((task) =>
            [
              "starting",
              "queued",
              "running",
              "stopping",
              "waiting_approval",
              "waiting_input",
            ].includes(task.status),
          )
        ) {
          timer = setTimeout(load, 4000);
        }
      } catch {
        if (!controller.signal.aborted) timer = setTimeout(load, 20_000);
      }
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [sessionKey, revision, onLoaded]);
  return null;
}

export function useGroupBackgroundChats(
  scope: string,
  currentScope: () => boolean,
  messages: GroupChatMessage[],
  members: Map<string, GroupChatMember>,
  components?: GroupBackgroundChatComponents,
) {
  const [opened, setOpened] = useState<OpenChat | null>(null);
  const [lists, setLists] = useState(() => new Map<string, ChatList>());
  const enabled = !!components;
  const { authors, sources } = useMemo(() => {
    const authors = new Map<string, { sessionKey: string; name: string }>();
    const sources = new Set<string>();
    if (!enabled) return { authors, sources };
    for (const message of messages) {
      if (message.author.kind !== "member" || message.origin?.streaming) continue;
      const member = members.get(message.author.memberId);
      if (
        member?.backgroundChatKey &&
        member.state === "active" &&
        !member.agentMissing &&
        member.groupId === message.groupId
      ) {
        authors.set(message.id, { sessionKey: member.backgroundChatKey, name: member.displayName });
        sources.add(member.backgroundChatKey);
      }
    }
    return { authors, sources };
  }, [messages, members, enabled]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve baseline hook dependencies
  useEffect(() => {
    setLists((previous) => (previous.size ? new Map() : previous));
  }, [scope]);
  const onLoaded = useCallback(
    (key: string, tasks: MemberChat[]) => {
      if (!currentScope()) return;
      setLists((previous) => {
        const prior = previous.get(key);
        if (!tasks.length && !prior?.tasks.length) return previous;
        return new Map(previous).set(key, { tasks, revision: prior?.revision ?? 0 });
      });
    },
    [currentScope],
  );
  const refresh = (key: string) => {
    if (!currentScope()) return;
    setLists((previous) => {
      const prior = previous.get(key);
      return new Map(previous).set(key, {
        tasks: prior?.tasks ?? [],
        revision: (prior?.revision ?? 0) + 1,
      });
    });
  };
  const { tasks, byMessage } = useMemo(() => {
    const tasks: MemberChat[] = [],
      byMessage = new Map<string, MemberChat[]>();
    for (const [key, list] of lists)
      for (const task of list.tasks) {
        const id = task.selection.eventId;
        if (authors.get(id)?.sessionKey !== key) continue;
        tasks.push(task);
        if (!byMessage.has(id)) byMessage.set(id, []);
        byMessage.get(id)!.push(task);
      }
    return { tasks, byMessage };
  }, [lists, authors]);
  const open = (eventId: string, taskId: string, opening?: OpenChat["opening"]) => {
    const author = authors.get(eventId);
    if (author && currentScope())
      setOpened({ scope, sessionKey: author.sessionKey, eventId, taskId, opening });
  };
  const onAsk = (selection: ChatSelectionAnchor, text: string) =>
    open(selection.eventId, "", { selection, text });
  const onOpenBackgroundChat = (taskId: string) => {
    const task = tasks.find((item) => item.taskId === taskId);
    if (task) open(task.selection.eventId, taskId);
  };
  const cards = (eventId: string) => {
    const rows = byMessage.get(eventId);
    if (!rows || !components) return null;
    return (
      <div className="chat-group__stack chat-background-cards" data-chat-background-cards>
        {rows.map((task) => (
          <components.Card
            key={task.taskId}
            task={task}
            sourceSessionKey={authors.get(eventId)?.sessionKey}
            onOpen={() => open(eventId, task.taskId)}
          />
        ))}
      </div>
    );
  };
  // Approvals can refer to a message older than the loaded group history.
  const approval = components?.approval;
  const approvalMember =
    approval &&
    Array.from(members.values()).find((m) => m.backgroundChatKey === approval.sessionKey);
  const approvalReady = !!approvalMember;
  useEffect(() => {
    if (approval && approvalReady && currentScope()) setOpened({ scope, ...approval });
  }, [approval, approvalReady, scope, currentScope]);
  const author =
    opened?.scope !== scope
      ? null
      : opened.eventId
        ? authors.get(opened.eventId)
        : approvalMember && {
            name: approvalMember.displayName,
            sessionKey: approvalMember.backgroundChatKey,
          };
  const visible = !!opened && author?.sessionKey === opened.sessionKey;
  useEffect(() => {
    if (!visible) setOpened(null);
  }, [visible]);
  const panel = (
    <>
      {Array.from(sources, (key) => (
        <MemberChatList
          key={key}
          sessionKey={key}
          revision={lists.get(key)?.revision ?? 0}
          onLoaded={onLoaded}
        />
      ))}
      {components && opened && visible && author && (
        <Suspense fallback={null}>
          <components.Modal
            key={opened.taskId || "opening"}
            sessionKey={opened.sessionKey}
            taskId={opened.taskId}
            agentName={author.name}
            opening={opened.opening}
            sideChat
            initialFocus={!!opened.opening}
            revision={0}
            Conversation={components.Conversation}
            onStarted={(task) => {
              if (!currentScope()) return;
              refresh(opened.sessionKey);
              setOpened((previous) =>
                previous === opened
                  ? { ...opened, taskId: task.taskId, opening: undefined }
                  : previous,
              );
            }}
            onChanged={() => refresh(opened.sessionKey)}
            onClose={() => {
              refresh(opened.sessionKey);
              setOpened((previous) => (previous === opened ? null : previous));
            }}
          />
        </Suspense>
      )}
    </>
  );
  return {
    authors,
    visible,
    panel,
    cards,
    selection: { backgroundTasks: tasks, onOpenBackgroundChat, onAsk },
  };
}
