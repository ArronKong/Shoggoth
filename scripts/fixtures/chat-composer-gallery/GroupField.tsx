import { useId, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import GroupChatComposerInput, {
  type GroupComposerInputHandle,
} from "../../../app/manage-ui/src/pages/GroupChatComposerInput";
import GroupMemberAvatar from "../../../app/manage-ui/src/pages/GroupMemberAvatar";
import { GroupMentionAvatarStack } from "../../../app/manage-ui/src/pages/GroupChatMention";
import {
  replaceGroupDraftText,
  type GroupDraftText,
} from "../../../app/manage-ui/src/lib/groupMentions";
import type { GroupChatMember } from "../../../app/manage-ui/src/types";
import groupStyles from "../../../app/manage-ui/src/pages/GroupChatPanel.module.css";
import { members, type Scene } from "./scenes";

const membersById = new Map(members.map((member) => [member.id, member]));
type MentionTarget = "prefill" | { start: number; end: number; query: string };

export function GroupField({
  scene,
  value,
  onChange,
  onSubmit,
}: {
  scene: Scene;
  value: GroupDraftText;
  onChange(value: GroupDraftText): void;
  onSubmit(): void;
}) {
  const { t } = useTranslation();
  const input = useRef<GroupComposerInputHandle>(null);
  const id = useId();
  const [prefill, setPrefill] = useState<{ memberId: string | null; text: string } | null>(
    scene.mention === "prefill" ? { memberId: members[0].id, text: `@${members[0].handle}` } : null,
  );
  const [target, setTarget] = useState<MentionTarget | null>(
    scene.mention === "menu" ? { start: 0, end: 1, query: "" } : null,
  );
  const [index, setIndex] = useState(0);
  const query = target && target !== "prefill" ? target.query : "";
  const candidates = [...members, null].filter(
    (member) =>
      !query ||
      (member ? `${member.handle} ${member.displayName}` : "all 全体成员")
        .toLowerCase()
        .includes(query),
  );
  const highlighted = Math.min(index, candidates.length - 1);
  const open = Boolean(target && candidates.length && !scene.closed);

  function choose(member: GroupChatMember | null) {
    if (!target) return;
    const token = `@${member?.handle ?? "all"}`;
    const memberId = member?.id ?? null;
    if (target === "prefill") setPrefill({ memberId, text: token });
    else {
      const text = token + " ";
      onChange(
        replaceGroupDraftText(value, target.start, target.end, text, {
          length: token.length,
          memberId,
        }),
      );
      requestAnimationFrame(() => input.current?.moveCaret(target.start + text.length));
    }
    setTarget(null);
    input.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" && target) setTarget(null);
    else if (open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      const direction = event.key === "ArrowDown" ? 1 : -1;
      setIndex((highlighted + direction + candidates.length) % candidates.length);
    } else if (open && (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)))
      choose(candidates[highlighted]);
    else if (event.key === "Enter" && !event.shiftKey) onSubmit();
    else return;
    event.preventDefault();
  }

  return (
    <>
      {open && (
        <div
          id={id}
          className={`chat-composer-menu-surface chat-mention-menu ${groupStyles.mentionMenu}`}
          data-preview-floating
          role="listbox"
          aria-label={t("groupChat.composer.mention")}
          onMouseDown={(event) => event.preventDefault()}
        >
          <div className="model-menu__list">
            {candidates.map((member, row) => (
              <button
                type="button"
                key={member?.id ?? "all"}
                id={`${id}-${row}`}
                role="option"
                tabIndex={-1}
                aria-selected={row === highlighted}
                className={`model-menu__item${row === highlighted ? " is-active" : ""}`}
                onMouseEnter={() => setIndex(row)}
                onClick={() => choose(member)}
              >
                {member ? (
                  <GroupMemberAvatar member={member} className={groupStyles.memberAvatar} />
                ) : (
                  <GroupMentionAvatarStack members={members} />
                )}
                <span className="model-menu__name">
                  {member?.displayName ?? t("groupChat.target.all")}
                </span>
                <span className={groupStyles.mentionHandle}>@{member?.handle ?? "all"}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <GroupChatComposerInput
        ref={input}
        value={value}
        prefill={prefill}
        members={membersById}
        mentionableMembers={members}
        label={t("groupChat.composer.message")}
        disabled={Boolean(scene.closed)}
        menuId={id}
        activeOption={open ? `${id}-${highlighted}` : undefined}
        onChange={(draft, selection, removedPrefill, composing) => {
          onChange(draft);
          if (removedPrefill) setPrefill(null);
          if (composing) return;
          const match = /(?:^|\s)@([\w-]*)$/u.exec(draft.text.slice(0, selection.end));
          const start = selection.end - (match?.[1].length ?? 0) - 1;
          const insideToken = draft.mentions.some(
            (span) => span.start <= start && span.end >= selection.end,
          );
          setIndex(0);
          setTarget(
            match && !insideToken
              ? { start, end: selection.end, query: match[1].toLowerCase() }
              : null,
          );
        }}
        onOpenMention={(mention) => {
          setIndex(0);
          setTarget(
            mention === "prefill"
              ? "prefill"
              : { start: mention.start, end: mention.end, query: "" },
          );
        }}
        onKeyDown={onKeyDown}
        onPaste={() => {}}
        onDismissMenu={() => setTarget(null)}
      />
    </>
  );
}
