import { IconPlus } from "./ActionIcons";
import { useTranslation } from "react-i18next";
import s from "../pages/ConnectorsPage.module.css";

export default function ConnectorAddButton({
  name,
  onClick,
  disabled,
}: {
  name: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const label = `${t("mcpConnectors.add")} ${name}`;
  return (
    <button
      type="button"
      data-icon-button=""
      className={`btn-secondary ${s.serviceAdd}`}
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
    >
      <IconPlus />
    </button>
  );
}
