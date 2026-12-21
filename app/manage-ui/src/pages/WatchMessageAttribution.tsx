import { useTranslation } from "react-i18next";
import type { WatchMessageDetails } from "../types";
import { watchSourceHref } from "../lib/watchMessage";
import styles from "./WatchMessageAttribution.module.css";

export default function WatchMessageAttribution({
  details,
  sourcesOnly,
  immersive,
  bodyOnly,
}: {
  details: WatchMessageDetails;
  sourcesOnly?: boolean;
  bodyOnly?: boolean;
  immersive?: boolean;
}) {
  const { t } = useTranslation();
  const body = details.quotedBody && (
    <blockquote className={styles.original} data-watch-original="" data-selectable-text dir="auto">
      {details.quotedBody.text}
    </blockquote>
  );
  if (bodyOnly)
    return (
      <>
        {body}
        {details.supplementOf && (
          <div className={styles.attribution} data-immersive={immersive || undefined}>
            <span className={styles.supplement}>{t("chat.followUp.execution.supplement")}</span>
          </div>
        )}
      </>
    );
  if (details.action === "agent_run" && !details.sources.length && !details.supplementOf)
    return body ?? null;
  return (
    <>
      {body}
      <dl
        className={styles.attribution}
        data-watch-attribution=""
        data-immersive={immersive || undefined}
      >
        {details.action === "agent_run"
          ? details.supplementOf && (
              <dd className={styles.supplement}>{t("chat.followUp.execution.supplement")}</dd>
            )
          : !sourcesOnly && (
              <>
                <dt>{t("dashboard.watchHit")}</dt>
                <dd>{details.title || "—"}</dd>
              </>
            )}
        {(details.action !== "agent_run" || !!details.sources.length) && (
          <>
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
          </>
        )}
      </dl>
    </>
  );
}
