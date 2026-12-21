import { useTranslation } from "react-i18next";
import styles from "./ChatWelcomeView.module.css";

interface StarterPromptItem {
  id: string;
  title: string;
  description: string;
  prompt: string;
}

export function ChatSetupBanner({ onOpenSetup }: { onOpenSetup: () => void }) {
  const { t } = useTranslation();
  return (
    <div className={styles.bannerWrap} role="region" aria-label={t("chat.setupBannerTitle")}>
      <div className={styles.banner}>
        <div className={styles.bannerInfo}>
          <svg
            className={styles.bannerIcon}
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="6.25" />
            <path d="M8 7.25v3.5" strokeLinecap="round" />
            <circle cx="8" cy="5.1" r="0.7" fill="currentColor" stroke="none" />
          </svg>
          <span className={styles.bannerText}>{t("chat.setupBannerTitle")}</span>
        </div>
        <button type="button" className={styles.bannerAction} onClick={onOpenSetup}>
          {t("chat.setupBannerAction")}
        </button>
      </div>
    </div>
  );
}

export default function ChatWelcomeView({
  showSetupBanner,
  onOpenSetup,
  onPickPrompt,
}: {
  showSetupBanner?: boolean;
  onOpenSetup?: () => void;
  onPickPrompt: (prompt: string) => void;
}) {
  const { t } = useTranslation();

  const prompts: StarterPromptItem[] = [
    {
      id: "explain",
      title: t("chat.starterPrompts.explainTitle"),
      description: t("chat.starterPrompts.explainDesc"),
      prompt: t("chat.starterPrompts.explainPrompt"),
    },
    {
      id: "review",
      title: t("chat.starterPrompts.reviewTitle"),
      description: t("chat.starterPrompts.reviewDesc"),
      prompt: t("chat.starterPrompts.reviewPrompt"),
    },
    {
      id: "spec",
      title: t("chat.starterPrompts.specTitle"),
      description: t("chat.starterPrompts.specDesc"),
      prompt: t("chat.starterPrompts.specPrompt"),
    },
    {
      id: "notes",
      title: t("chat.starterPrompts.notesTitle"),
      description: t("chat.starterPrompts.notesDesc"),
      prompt: t("chat.starterPrompts.notesPrompt"),
    },
  ];

  return (
    <div className={styles.root} data-chat-welcome>
      {showSetupBanner && onOpenSetup ? <ChatSetupBanner onOpenSetup={onOpenSetup} /> : null}
      <div className={styles.center}>
        <h1 className={styles.heading}>{t("chat.welcomeTitle")}</h1>
        <div className={styles.grid}>
          {prompts.map((item) => (
            <button
              key={item.id}
              type="button"
              className={styles.card}
              onClick={() => onPickPrompt(item.prompt)}
            >
              <span className={styles.cardTitle}>{item.title}</span>
              <span className={styles.cardDesc}>{item.description}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
