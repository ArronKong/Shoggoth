import { useState } from "react";
import { useTranslation } from "react-i18next";
import { followUpDesktop } from "../api/client";
import Modal from "../components/Modal";
import type { GmailReplyPermission } from "../types";
import styles from "./FollowUpGmailPermissions.module.css";

export default function FollowUpGmailPermissions({
  backend,
  agentId,
}: {
  backend: string;
  agentId: string;
}) {
  const { t, i18n } = useTranslation();
  const [accounts, setAccounts] = useState<GmailReplyPermission[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [canGrant, setCanGrant] = useState(false);
  const [notice, setNotice] = useState<"failed" | "enabled" | "revoked" | null>(null);
  const bridge = followUpDesktop();
  if (!bridge?.sendAccounts || !bridge.permission) return null;
  const identity = { backend, agentId };
  const scope = (row?: GmailReplyPermission) =>
    JSON.stringify([backend, agentId, "gmail", row?.account, row && !row.email, row?.revision]);
  const act = async (row?: GmailReplyPermission) => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const result = row
        ? await bridge.permission!({
            ...identity,
            account: row.account,
            revision: row.revision,
            enable: !row.email,
          })
        : await bridge.sendAccounts!(identity);
      if (result.ok) {
        setAccounts(result.accounts);
        setCanGrant(result.canGrant);
        if (row) {
          setNotice(row.email ? "revoked" : "enabled");
          window.dispatchEvent(new CustomEvent("follow-up-permission", { detail: identity }));
        }
      } else if (result.code !== "USER_CANCELED") setNotice("failed");
    } catch {
      setNotice("failed");
    } finally {
      setBusy(false);
    }
  };
  const title = t("chat.followUp.sendPermission.title");
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        disabled={busy}
        className={styles.trigger}
        data-follow-up-scope={scope()}
        data-follow-up-gmail-permissions=""
        onClick={(event) => {
          if (event.isTrusted) void act();
        }}
      >
        {busy && !accounts ? t("common.loading") : title}
      </button>
      <Modal
        title={title}
        subtitle={<span className={styles.hint}>{t("chat.followUp.sendPermission.hint")}</span>}
        width={520}
        open={accounts !== null || notice === "failed"}
        dismissible={!busy}
        onClose={() => {
          setAccounts(null);
          setNotice(null);
        }}
      >
        <div className={styles.accounts}>
          {accounts?.length === 0 && <p>{t("chat.followUp.sendPermission.empty")}</p>}
          {!!accounts?.length && !canGrant && (
            <p>{t("chat.followUp.sendPermission.unavailable")}</p>
          )}
          {accounts?.map((row) => (
            <div key={row.account} className={styles.account}>
              <div>
                <strong dir="ltr">{row.email ?? row.account}</strong>
                {row.email && <span dir="ltr">{row.account}</span>}
                <span>
                  {row.expiresAt
                    ? t("chat.followUp.sendPermission.until", {
                        time: new Date(row.expiresAt).toLocaleString(i18n.language, {
                          dateStyle: "medium",
                          timeStyle: "short",
                        }),
                      })
                    : t("chat.followUp.sendPermission.off")}
                </span>
              </div>
              <button
                type="button"
                disabled={busy || (!row.email && !canGrant)}
                className={row.email ? "btn-secondary btn-md" : "btn-primary btn-md"}
                data-follow-up-scope={scope(row)}
                data-follow-up-gmail-permission={row.account}
                onClick={(event) => {
                  if (event.isTrusted) void act(row);
                }}
              >
                {t(
                  row.email
                    ? "chat.followUp.sendPermission.revoke"
                    : "chat.followUp.sendPermission.enable",
                )}
              </button>
            </div>
          ))}
          {notice && (
            <p role={notice === "failed" ? "alert" : "status"}>
              {t(`chat.followUp.sendPermission.${notice}`)}
            </p>
          )}
        </div>
      </Modal>
    </>
  );
}
