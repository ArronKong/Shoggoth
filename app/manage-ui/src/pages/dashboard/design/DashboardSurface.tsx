import { lazy, Suspense, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { PageHead } from "../../../components/PageHead";
import PillTabs from "../../../components/PillTabs";
import { useUi } from "../../../components/ui";
import type { UnifiedAgent } from "../../../types";
import { blank, readDesign, saveDesign, updateChecks, type DesignState } from "./designState";
import type { DashboardSlots } from "./DesignCanvas";

const DesignCanvas = lazy(() => import("./DesignCanvas"));
const DesignEditor = lazy(() => import("./DesignEditor"));

export default function DashboardSurface({
  agents,
  slots,
  alerts,
  children,
}: {
  agents: UnifiedAgent[] | undefined;
  slots: DashboardSlots;
  alerts: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { toast, confirm } = useUi();
  const [stored, setStored] = useState(readDesign);
  const [editing, setEditing] = useState(false);
  const state = stored ?? blank;
  const page = state.active ? state.applied : null;
  // 暂时只在编辑器回归测试中开放编辑入口。损坏的本地数据仍可清除。
  const showDesignAction = !stored || import.meta.env?.MODE === "dashboard-design-test";
  const save = (next: DesignState) => {
    try {
      saveDesign(next);
      setStored(next);
      return true;
    } catch {
      toast.error(t("dashboard.design.storageError"));
      return false;
    }
  };
  const reset = async () => {
    if (
      (await confirm({
        title: t("dashboard.design.resetTitle"),
        message: t("dashboard.design.resetBody"),
        confirmLabel: t("dashboard.design.resetConfirm"),
        danger: true,
        focusCancel: true,
      })) &&
      save(blank)
    )
      setEditing(false);
  };
  const loading = <div role="status">{t("common.loading")}</div>;
  if (editing)
    return (
      <Suspense fallback={loading}>
        <DesignEditor
          agents={agents}
          slots={slots}
          state={state}
          save={save}
          reset={reset}
          exit={() => setEditing(false)}
          alerts={alerts}
        />
      </Suspense>
    );

  return (
    <>
      <PageHead
        title={page ? page.title : t("dashboard.title")}
        subtitle={page ? page.description : t("dashboard.subtitle")}
        actions={
          state.applied || showDesignAction ? (
            <>
              {state.applied && (
                <PillTabs
                  value={page ? "mine" : "default"}
                  ariaLabel={t("dashboard.design.mode")}
                  items={["default", "mine"].map((value) => ({
                    value,
                    label: t(`dashboard.design.${value}`),
                  }))}
                  onChange={(value) => save({ ...state, active: value === "mine" })}
                />
              )}
              {showDesignAction && (
                <button
                  className="btn-secondary btn-md"
                  type="button"
                  onClick={() => (stored ? setEditing(true) : void reset())}
                >
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 20 20"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M3 5.5h6m4 0h4M3 14.5h3m4 0h7" />
                    <circle cx="11" cy="5.5" r="2" />
                    <circle cx="8" cy="14.5" r="2" />
                  </svg>
                  {t(
                    !stored
                      ? "dashboard.design.reset"
                      : state.versions.length
                        ? "dashboard.design.edit"
                        : "dashboard.design.customize",
                  )}
                </button>
              )}
            </>
          ) : null
        }
      />
      {!stored && (
        <div role="alert" className="dash-error">
          {t("dashboard.design.invalidData")}
        </div>
      )}
      {alerts}
      {page ? (
        <Suspense fallback={loading}>
          <DesignCanvas
            page={page}
            slots={slots}
            checks={state.checks}
            onCheck={(checks) => {
              const draft = state.versions[state.cursor];
              save(updateChecks({ ...state, checks }, { ...draft.checks, ...checks }));
            }}
          />
        </Suspense>
      ) : (
        children
      )}
    </>
  );
}
