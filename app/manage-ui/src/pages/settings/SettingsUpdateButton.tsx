import { useTranslation } from "react-i18next";

export default function SettingsUpdateButton({
  label,
  busy,
  accessibleName,
  title,
  onClick,
}: {
  label: string;
  busy: boolean;
  accessibleName: string;
  title?: string;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="btn-secondary settings-cli-update"
      disabled={busy}
      aria-busy={busy || undefined}
      aria-label={busy ? t("settings.cliUpdating") : accessibleName}
      title={busy ? undefined : title}
      onClick={onClick}
    >
      <span className="settings-cli-update-label">{label}</span>
      {busy && (
        <span className="settings-cli-update-progress">
          <span className="ui-activity-indicator" aria-hidden="true" />
          {t("settings.cliUpdating")}
        </span>
      )}
    </button>
  );
}
