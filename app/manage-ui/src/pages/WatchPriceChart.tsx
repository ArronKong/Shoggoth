import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ProductOfferDetail } from "../types";
import { formatMoney } from "./ChatOfferDetail";
import styles from "./WatchMessageCard.module.css";

type Offer = ProductOfferDetail["offer"];
type Point = NonNullable<Offer["history"]["points"]>[number];

// Cubic Hermite tangents vanish at extrema. The stroke cannot invent a
// higher or lower quote than either end of a segment.
function curve(ys: number[], dx: number) {
  const deltas = ys.slice(1).map((v, i) => v - ys[i]);
  const tangent = ys.map((_, i) => {
    const left = deltas[i - 1],
      right = deltas[i];
    return left * right > 0 ? (2 * left * right) / (left + right) : 0;
  });
  return ys
    .slice(1)
    .reduce(
      (path, y, i) =>
        path +
        " C" +
        [
          dx * (i + 1 / 3),
          ys[i] + tangent[i] / 3,
          dx * (i + 2 / 3),
          y - tangent[i + 1] / 3,
          dx * (i + 1),
          y,
        ].join(" "),
      "M0 " + ys[0],
    );
}

function Trend({
  points,
  target,
  describe,
}: {
  points: Point[];
  target: number;
  describe: (point: Point) => string;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [selected, select] = useState<number>();
  const last = points.length - 1;
  const index = Math.min(selected ?? last, last);
  const dx = 500 / last;
  const values = points.map((p) => p.amount);
  const low = Math.min(target, ...values),
    high = Math.max(target, ...values);
  const y = (amount: number) => (high === low ? 49 : 14 + 70 * ((high - amount) / (high - low)));
  const ys = values.map(y);
  const path = curve(ys, dx);
  const label = describe(points[index]);
  return (
    <div className={styles.trend}>
      <svg
        className={styles.curve}
        viewBox="0 0 500 100"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
            <stop stopColor="currentColor" stopOpacity=".2" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={path + " L500 100 H0Z"} fill={"url(#" + id + ")"} />
        <path
          d={"M0 " + y(target) + "h500"}
          stroke="currentColor"
          strokeOpacity=".5"
          strokeDasharray="4 5"
        />
        <path d={path} stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" fill="none" />
        <path
          d={"M" + dx * index + " " + ys[index] + "V100"}
          stroke="currentColor"
          strokeOpacity=".5"
          strokeDasharray="3 4"
        />
      </svg>
      <span
        className={styles.dot}
        style={{ left: (index / last) * 100 + "%", top: ys[index] + "%" }}
      />
      <input
        type="range"
        min={0}
        max={last}
        value={index}
        aria-label={t("chat.followUp.card.prices")}
        aria-valuetext={label}
        onChange={(event) => select(Number(event.target.value))}
        onPointerMove={(event) => {
          const { left, width } = event.currentTarget.getBoundingClientRect();
          if (width)
            select(Math.round(Math.max(0, Math.min(1, (event.clientX - left) / width)) * last));
        }}
        onPointerLeave={(event) => {
          if (!event.currentTarget.matches(":focus-visible")) select(undefined);
        }}
        onFocus={() => select(index)}
        onBlur={() => select(undefined)}
      />
      {selected != null && <output className={styles.tip}>{label}</output>}
    </div>
  );
}

export default function WatchPriceChart({ offer }: { offer: Offer }) {
  const { t, i18n } = useTranslation();
  const { history, currency, target, op, seller, sku } = offer;
  const { count, points, lastAmount, minAmount, maxAmount, lastAt } = history;
  const money = formatMoney(i18n.language, currency, "symbol");
  const time = (at: number) =>
    new Date(at).toLocaleString(i18n.language, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  return (
    <div className={styles.record} data-watch-prices="">
      <div className={styles.recordTitle}>
        <strong title={sku}>{seller}</strong>
        <span title={t("chat.followUp.offer.sampleLimit")}>
          {t("chat.followUp.card.quoteCount", { count })}
        </span>
      </div>
      {count && lastAmount != null && minAmount != null && maxAmount != null && lastAt != null ? (
        <>
          <div className={styles.price}>
            <strong>{money(lastAmount)}</strong>
            {t("chat.followUp.card.latestPrice")}
            <span>
              {t("chat.followUp.card.target")} {op === "lt" ? "<" : "≤"} {money(target)}
            </span>
          </div>
          {points && points.length > 1 && (
            <Trend
              points={points}
              target={target}
              describe={(point) => time(point.observedAt) + " · " + money(point.amount)}
            />
          )}
          <div className={styles.foot}>
            <span>
              {t("chat.followUp.card.low")} {money(minAmount)}
            </span>
            <span>
              {t("chat.followUp.card.high")} {money(maxAmount)}
            </span>
            <time>{t("chat.followUp.card.updated", { time: time(lastAt) })}</time>
          </div>
        </>
      ) : (
        <p>{t("chat.followUp.offer.empty")}</p>
      )}
    </div>
  );
}
