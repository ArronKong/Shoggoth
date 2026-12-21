import {
  IconCheck,
  IconChevronDown,
  IconPencil,
  IconSend,
  IconTrash,
} from "../components/ActionIcons";
import { ChatBubbleGlyph } from "../components/ChatBubbleGlyph";
import styles from "./InspirationStatusIcon.module.css";

export default function InspirationActionIcon({
  name,
  className,
  filled = false,
  toolbar = false,
}: {
  name:
    | "favorite"
    | "archive"
    | "edit"
    | "arrow"
    | "chevron"
    | "check"
    | "session"
    | "delete"
    | "send";
  className?: string;
  filled?: boolean;
  toolbar?: boolean;
}) {
  // Keep the exported favorite glyph in the stage filter and on note cards.
  if (name === "favorite" && !toolbar)
    return (
      <span
        className={[styles.favorite, className].filter(Boolean).join(" ")}
        data-inspiration-icon="favorite"
        data-filled={filled || undefined}
        aria-hidden="true"
      />
    );
  const props = { className, size: 20, "data-inspiration-icon": name };
  switch (name) {
    case "delete":
      return <IconTrash {...props} />;
    case "send":
      return <IconSend {...props} />;
    case "edit":
      return <IconPencil {...props} />;
    case "chevron":
      return <IconChevronDown {...props} />;
    case "check":
      return <IconCheck {...props} />;
  }
  if (name === "session" || name === "favorite") {
    return (
      <svg
        className={className}
        data-inspiration-icon={name}
        viewBox="0 0 24 24"
        width="20"
        height="20"
        fill={filled ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        {name === "session" ? (
          <ChatBubbleGlyph />
        ) : (
          <path d="m12 3.3 2.8 5.7 6.3.9-4.6 4.5 1.1 6.3-5.6-3-5.6 3 1.1-6.3L2.9 9.9l6.3-.9z" />
        )}
      </svg>
    );
  }
  const paths = {
    archive: "M7 13v12a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V13M5 7h22v6H5ZM12 18h8",
    arrow: "M6 16h20m-8-8 8 8-8 8",
  };
  return (
    <svg
      className={className}
      viewBox="0 0 32 32"
      width="20"
      height="20"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.55"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={paths[name]} />
    </svg>
  );
}
