import GroupMemberAvatar from "./GroupMemberAvatar";
import type { GroupChatView } from "../types";
import styles from "./GroupChatPanel.module.css";

/** 群头像：两人横叠、三人三角、四人及以上四角叠放；沿用真实成员头像。 */
export function GroupChatAvatar({ view, className }: { view: GroupChatView; className?: string }) {
  const shown = view.members.filter((member) => member.state === "active").slice(0, 4);
  return (
    <span
      className={`${styles.groupAvatar}${className ? ` ${className}` : ""}`}
      data-group-avatar-count={shown.length}
      aria-hidden="true"
    >
      {shown.map((member) => (
        <GroupMemberAvatar key={member.id} member={member} className={styles.groupAvatarItem} />
      ))}
    </span>
  );
}
