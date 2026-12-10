import { useTranslation } from "react-i18next";
import styles from "./SetupBanner.module.css";

export default function SetupBanner({
  onConfigure,
  onDismiss,
}: {
  onConfigure: () => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();

  return (
    <div
      className={styles.banner}
      data-setup-banner="true"
      role="region"
      aria-label={t("setup.configureShoggoth")}
    >
      <p className={styles.message}>{t("settings.shoggothNoProvider")}</p>
      <div className={styles.actions}>
        <button
          type="button"
          className={`btn-dark btn-sm ${styles.primaryBtn}`}
          onClick={onConfigure}
        >
          {t("setup.configureModel")}
        </button>
        <button
          type="button"
          className={`btn-subtle btn-sm ${styles.dismissBtn}`}
          onClick={onDismiss}
        >
          {t("setup.skip")}
        </button>
      </div>
    </div>
  );
}
