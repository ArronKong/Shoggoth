import { useLayoutEffect, type ReactNode } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { IconClose } from "../../components/ActionIcons";
import { useTranslation } from "react-i18next";
import styles from "./ImmersiveOverlay.module.css";

// 沉浸模式共享玻璃浮层壳（cron/kanban/档案三面板复用）：右侧竖版玻璃面板 +
// 点外关闭背板。Esc 关闭由 Base UI Dialog 接管（ImmersiveChat 的 Escape 监听
// 会识别 role="dialog"[aria-modal="true"] 并让位）。面板本体挂 data-glass-panel
// 参与 WebGL 折射，GL 不可用时靠 backdrop-filter 毛玻璃兜底。
export default function ImmersiveOverlay({ title, heading, onClose, children }: {
  title: string; heading?: ReactNode; onClose: () => void; children: ReactNode;
}) {
  const { t } = useTranslation();

  useLayoutEffect(() => {
    const opener = document.activeElement;
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected && document.activeElement !== opener) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  return (
    <Dialog.Root
      open
      modal
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className={styles.backdrop} />
        <Dialog.Popup className={styles.panel} aria-modal="true" data-glass-panel>
          <div className={styles.head}>
            {heading ? (
              <>
                <Dialog.Title className={styles.srOnly}>{title}</Dialog.Title>
                {heading}
              </>
            ) : (
              <Dialog.Title className={styles.title}>{title}</Dialog.Title>
            )}
            <Dialog.Close className={styles.close} aria-label={t("common.close")} title={t("common.close")}>
              <IconClose size={18} />
            </Dialog.Close>
          </div>
          <div className={heading ? `${styles.body} ${styles.tabbed}` : styles.body}>{children}</div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
