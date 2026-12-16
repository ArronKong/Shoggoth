import { useTranslation } from "react-i18next";
import { DetailRow, ModalSection } from "../components/Modal";
import type { InvestigationFollowUp, InvestigationFollowUpDetail } from "../types";
import styles from "./ChatFollowUps.module.css";

export function investigationState({
  state,
  reason,
}: Pick<InvestigationFollowUp, "state" | "reason">) {
  if (reason === "WATCH_BUDGET_EXHAUSTED" || reason === "FOLLOW_UP_DISABLED") return "paused";
  if (reason === "WATCH_SOURCE_DENIED" || reason === "WATCH_EVIDENCE_INCOMPLETE")
    return "needs_attention";
  return state;
}

export function investigationReason(reason: string | null) {
  switch (reason) {
    case "waiting_for_checks":
    case "waiting_for_file":
    case "waiting_for_stability":
    case "already_observed":
    case "review_ready":
    case "file_ready":
    case "WATCH_BUDGET_EXHAUSTED":
    case "WATCH_SOURCE_DENIED":
    case "WATCH_EVIDENCE_INCOMPLETE":
    case "FOLLOW_UP_DISABLED":
      return reason;
    default:
      return null;
  }
}

export default function ChatInvestigationDetail({
  item,
  status,
  next,
  formatDeadline,
}: {
  item: InvestigationFollowUpDetail;
  status: string;
  next: string;
  formatDeadline: (at: number) => string;
}) {
  const { t, i18n } = useTranslation();
  const translate = (key: string) => t("chat.followUp.investigation." + key);
  const { investigation } = item;
  const {
    resource,
    mode,
    requiredChecks,
    version,
    wakes,
    calls,
    reviews,
    maxWakes,
    maxCalls,
    maxReviews,
  } = investigation;
  const count = new Intl.NumberFormat(i18n.language);
  return (
    <>
      <DetailRow label={t("chat.followUp.target")}>{item.name}</DetailRow>
      <DetailRow label={translate(item.kind)}>
        <bdi>{resource}</bdi>
      </DetailRow>
      <DetailRow label={t("chat.followUp.status")}>
        {status} · {next}
      </DetailRow>
      <DetailRow label={translate("modeLabel")}>{translate(`mode.${mode}`)}</DetailRow>
      <DetailRow label={translate("version")}>
        {version ? <code title={version}>{version.slice(0, 12)}</code> : translate("noVersion")}
      </DetailRow>
      {requiredChecks.length > 0 && (
        <DetailRow label={translate("requiredChecks")}>
          {requiredChecks.map((check) => (
            <bdi key={check} style={{ display: "block" }}>
              {check}
            </bdi>
          ))}
        </DetailRow>
      )}
      {item.deadlineAt != null && (
        <DetailRow label={t("chat.followUp.deadline")}>{formatDeadline(item.deadlineAt)}</DetailRow>
      )}
      <ModalSection title={translate("budget")}>
        <dl className={styles.samples}>
          {(
            [
              ["wakes", wakes, maxWakes],
              ["calls", calls, maxCalls],
              ["reviews", reviews, maxReviews],
            ] as const
          ).map(([label, used, limit]) => (
            <div key={label}>
              <dt>{translate(label)}</dt>
              <dd>
                {t("chat.followUp.investigation.quota", {
                  used: count.format(used),
                  limit: count.format(limit),
                })}
              </dd>
            </div>
          ))}
        </dl>
      </ModalSection>
    </>
  );
}
