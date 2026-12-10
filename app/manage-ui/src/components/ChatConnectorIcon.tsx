import { lazy, Suspense, type ComponentProps } from "react";
import type McpConnectorIconComponent from "./McpConnectorIcon";
import { mcpIconFallback } from "../lib/mcpConnectorIcons";
import s from "./McpConnectorIcon.module.css";

const McpConnectorIcon = lazy(() => import("./McpConnectorIcon"));

// An ordinary chat has no connector artwork. Keep the card's name, actions and
// icon footprint visible while the first pending request loads the bundled logos.
export default function ChatConnectorIcon(props: ComponentProps<typeof McpConnectorIconComponent>) {
  const fallback = mcpIconFallback(props.name, props.identity);
  return (
    <Suspense
      fallback={
        <span className={s.icon} data-tone={fallback.tone} aria-hidden="true">
          {fallback.initials}
        </span>
      }
    >
      <McpConnectorIcon {...props} />
    </Suspense>
  );
}
