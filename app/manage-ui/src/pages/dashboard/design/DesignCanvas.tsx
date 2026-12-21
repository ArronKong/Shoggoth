import type { ReactNode } from "react";
import { ChecklistCard, NoteCard, ShortcutsCard, TableCard, UsageTrendCard } from "./ContentCards";
import { checkId, type Checks } from "./designState";
import type { Card, PageSpec } from "./pageSpec";
import styles from "./DesignCanvas.module.css";

export interface DashboardSlots {
  metrics: Record<"tokens" | "cost" | "completed" | "failed", ReactNode>;
  tasks: ReactNode;
  activity: (filter: "" | "cron" | "inspiration") => ReactNode;
  artifacts: ReactNode;
  days: Array<{ date: string; tokens: number; cost: number | null }>;
  usageLoading: boolean;
}

export default function DesignCanvas({
  page,
  slots,
  checks,
  onCheck,
}: {
  page: PageSpec;
  slots: DashboardSlots;
  checks: Checks;
  onCheck: (next: Checks) => void;
}) {
  const counts = new Map<string, number>();
  function render(card: Card) {
    switch (card.use) {
      case "Metric":
        return slots.metrics[card.props.source];
      case "TaskBoard":
        return slots.tasks;
      case "ActivityFeed":
        return slots.activity(card.props.filter === "all" ? "" : card.props.filter);
      case "Artifacts":
        return slots.artifacts;
      case "UsageTrend":
        return (
          <UsageTrendCard
            key={card.props.metric}
            {...card.props}
            days={slots.days}
            loading={slots.usageLoading}
          />
        );
      case "Shortcuts":
        return <ShortcutsCard {...card.props} />;
      case "Table":
        return (
          <TableCard key={JSON.stringify([card.props.title, card.props.columns])} {...card.props} />
        );
      case "Note":
        return <NoteCard {...card.props} />;
      case "Checklist": {
        const index = counts.get(card.props.title) ?? 0;
        counts.set(card.props.title, index + 1);
        const id = checkId(card, index);
        return (
          <ChecklistCard
            key={id}
            {...card.props}
            checked={checks[id] ?? []}
            onChange={(next) => onCheck({ ...checks, [id]: next })}
          />
        );
      }
    }
  }
  return (
    <div className={styles.canvas} data-dashboard-design={page.registryVersion}>
      {page.sections.map((row) => (
        <div
          className={styles.row}
          key={row.id}
          data-section={row.id}
          data-columns={row.components.length}
          data-layout={row.layout ?? "equal"}
        >
          {row.components.map((card, i) => (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
              key={card.use + i}
              data-ds={card.use}
              data-ds-slot="Content"
              className={
                card.use === "ActivityFeed" || card.use === "Artifacts" ? "dash-columns" : undefined
              }
            >
              {render(card)}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
