import { useTranslation } from "react-i18next";
import type { WatchMessageDetails } from "../types";
import { watchSourceHref } from "../lib/watchMessage";
import styles from "./WatchMessageAttribution.module.css";

export default function WatchMessageAttribution({
  details,
  sourcesOnly,
  immersive,
}: {
  details: WatchMessageDetails;
  sourcesOnly?: boolean;
  immersive?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <dl
      className={styles.attribution}
      data-watch-attribution=""
      data-immersive={immersive || undefined}
    >
      {!sourcesOnly && (
        <>
          <dt>{t("dashboard.watchHit")}</dt>
          <dd>{details.title || "—"}</dd>
        </>
      )}
      <dt>{t("chat.watchMessage.source")}</dt>
      <dd>
        {details.sources.length
          ? details.sources.map((source, index) => {
              const href = watchSourceHref(source.href);
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                <div key={index}>
                  {href ? (
                    <a href={href} title={href} target="_blank" rel="noreferrer">
                      {source.label}
                    </a>
                  ) : (
                    source.label
                  )}
                  {source.detail && <span> · {source.detail}</span>}
                </div>
              );
            })
          : "—"}
      </dd>
    </dl>
  );
}
