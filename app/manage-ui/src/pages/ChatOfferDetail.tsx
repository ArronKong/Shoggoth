import { useTranslation } from "react-i18next";
import { DetailRow, ModalSection } from "../components/Modal";
import type { ProductFollowUp, ProductOfferDetail } from "../types";
import styles from "./ChatFollowUps.module.css";

export function offerIssue({ state, reason }: Pick<ProductFollowUp, "state" | "reason">) {
  if (reason === "FOLLOW_UP_DISABLED") return "disabled";
  if (reason === "offer_verification_pending") return "review";
  if (reason === "offer_anomalous") return "anomalous";
  return state === "waiting" && reason ? "unverified" : null;
}

export function formatMoney(
  language: string,
  currency: string,
  currencyDisplay: "code" | "symbol" = "code",
) {
  const format = new Intl.NumberFormat(language, { style: "currency", currency, currencyDisplay });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 0;
  const scale = 10n ** BigInt(digits);
  // Preserve the exact minor units even for amounts near Number.MAX_SAFE_INTEGER.
  return (amount: number) => {
    const minor = BigInt(amount);
    if (currencyDisplay === "symbol" && minor % scale === 0n) {
      return format
        .formatToParts(minor / scale)
        .filter((part) => !["decimal", "fraction"].includes(part.type))
        .map((part) => part.value)
        .join("");
    }
    return format
      .formatToParts(minor / scale)
      .map((part) =>
        part.type === "fraction" ? String(minor % scale).padStart(digits, "0") : part.value,
      )
      .join("");
  };
}

export default function ChatOfferDetail({
  item,
  formatDeadline,
}: {
  item: ProductOfferDetail;
  formatDeadline: (at: number) => string;
}) {
  const { t, i18n } = useTranslation();
  const {
    sku,
    seller,
    condition,
    priceBasis,
    eligibility,
    currency,
    shippingCountry,
    op,
    target,
    history,
  } = item.offer;
  const { count, firstAt, lastAt, lastAmount, minAmount, maxAmount } = history;
  const money = formatMoney(i18n.language, currency);
  const time = (at: number) =>
    new Date(at).toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short" });
  const region =
    shippingCountry &&
    new Intl.DisplayNames([i18n.language], { type: "region" }).of(shippingCountry);
  return (
    <>
      <DetailRow label={t("chat.followUp.offer.target")}>
        {t(`chat.followUp.offer.${op}`, { amount: money(target) })}
      </DetailRow>
      <DetailRow label={t("chat.followUp.offer.seller")}>{seller}</DetailRow>
      <DetailRow label="SKU">
        {sku} · {t(`chat.followUp.offer.condition.${condition}`)}
      </DetailRow>
      <DetailRow label={t("chat.followUp.offer.basis")}>
        {t(`chat.followUp.offer.price.${priceBasis}`)}
        {eligibility && ` · ${eligibility}`}
        {" · "}
        {region
          ? t("chat.followUp.offer.shipping", { region })
          : t("chat.followUp.offer.excludingShipping")}
      </DetailRow>
      {item.deadlineAt != null && (
        <DetailRow label={t("chat.followUp.deadline")}>{formatDeadline(item.deadlineAt)}</DetailRow>
      )}
      <ModalSection title={t("chat.followUp.offer.history")}>
        {count > 0 &&
        firstAt != null &&
        lastAt != null &&
        lastAmount != null &&
        minAmount != null &&
        maxAmount != null ? (
          <>
            <dl className={styles.samples}>
              <div>
                <dt>{t("chat.followUp.offer.latest")}</dt>
                <dd>{money(lastAmount)}</dd>
              </div>
              {count > 1 && (
                <>
                  <div>
                    <dt>{t("chat.followUp.offer.low")}</dt>
                    <dd>{money(minAmount)}</dd>
                  </div>
                  <div>
                    <dt>{t("chat.followUp.offer.high")}</dt>
                    <dd>{money(maxAmount)}</dd>
                  </div>
                </>
              )}
            </dl>
            <div className={styles.next}>
              {t("chat.followUp.offer.observed", { count })} · {time(firstAt)}
              {firstAt !== lastAt && ` – ${time(lastAt)}`}
            </div>
            <div className={styles.hint}>{t("chat.followUp.offer.sampleLimit")}</div>
          </>
        ) : (
          <div className={styles.next}>{t("chat.followUp.offer.empty")}</div>
        )}
      </ModalSection>
    </>
  );
}
