import type { ComponentPropsWithoutRef, ReactNode, Ref } from "react";
import styles from "./ChatPageArtifact.module.css";

type Props = ComponentPropsWithoutRef<"article"> & {
  cardRef?: Ref<HTMLElement>;
  openerRef?: Ref<HTMLButtonElement>;
  title: string;
  kind: string;
  actionLabel: string;
  actionDescription?: string;
  onOpen: () => void;
  webPage?: boolean;
  children: ReactNode;
};

export default function ChatArtifactCard({
  cardRef,
  openerRef,
  title,
  kind,
  actionLabel,
  actionDescription,
  onOpen,
  webPage,
  children,
  className,
  ...articleProps
}: Props) {
  return (
    <article
      {...articleProps}
      ref={cardRef}
      className={[styles.card, className].filter(Boolean).join(" ")}
      aria-label={title}
    >
      <div className={styles.thumbnail} aria-hidden="true" {...{ inert: "" }}>
        {children}
      </div>
      <button
        ref={openerRef}
        className={styles.openCard}
        type="button"
        aria-label={actionLabel}
        aria-description={actionDescription}
        aria-haspopup="dialog"
        onClick={onOpen}
      >
        <span className={styles.pageIcon} aria-hidden="true">
          {webPage ? (
            <svg width="26" height="26" viewBox="0 0 26 26" fill="none" aria-hidden="true">
              <rect
                x="2.5"
                y="4.5"
                width="21"
                height="17"
                rx="3"
                stroke="currentColor"
                opacity=".6"
                strokeWidth="1.5"
              />
              <path d="M3 9h20" stroke="currentColor" opacity=".4" />
              <circle cx="6" cy="6.8" r=".8" fill="var(--ui-focus)" />
              <path
                d="M7 13h12M7 16.5h7"
                stroke="var(--ui-focus)"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          ) : (
            <svg width="24" height="30" viewBox="0 0 24 30" fill="none" aria-hidden="true">
              <path
                d="M4 5h16M4 10h9"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                opacity=".32"
              />
              <path d="M4 26h16" stroke="currentColor" strokeLinecap="round" opacity=".18" />
              <path
                d="M4 23L9.5 18.5 14 21 20 15"
                stroke="var(--ui-focus)"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          )}
        </span>
        <span className={styles.caption}>
          <span className={styles.title}>{title}</span>
          <span className={styles.kind}>{kind}</span>
        </span>
      </button>
    </article>
  );
}
