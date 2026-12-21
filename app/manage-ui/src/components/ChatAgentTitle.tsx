import AgentAvatar from "./AgentAvatar";
import styles from "./ChatAgentTitle.module.css";

export default function ChatAgentTitle({
  name,
  context,
  agentId,
  avatarVersion,
}: {
  name?: string;
  context?: string;
  agentId?: string;
  avatarVersion?: number;
}) {
  return (
    <span className={styles.title} data-chat-agent-title>
      {agentId && !context && (
        <AgentAvatar
          className={styles.avatar}
          agentId={agentId}
          name={name}
          version={avatarVersion}
        />
      )}
      {name && (
        <span className={styles.name} title={name}>
          {name}
        </span>
      )}
      {context && <span className={styles.context}>{context}</span>}
    </span>
  );
}
