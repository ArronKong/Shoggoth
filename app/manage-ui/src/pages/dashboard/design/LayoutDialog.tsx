import { IconClose } from "../../../components/ActionIcons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import Modal from "../../../components/Modal";
import { Field, Select, Option, TextInput, TextArea } from "../../../components/Field";
import FilterTabs from "../../../components/FilterTabs";
import { isPageSpec, limits, type Card, type PageSpec, type Section } from "./pageSpec";
import { starterPages } from "./designState";
import styles from "./LayoutDialog.module.css";

export default function LayoutDialog({
  page,
  onSave,
  onClose,
  onRestore,
  onReset,
}: {
  page: PageSpec;
  onSave: (next: PageSpec) => void;
  onClose: () => void;
  onRestore?: () => void;
  onReset?: () => void;
}) {
  const { t } = useTranslation();
  const tr = (key: string) => t(`dashboard.design.${key}`);
  const [title, setTitle] = useState(page.title);
  const [description, setDescription] = useState(page.description ?? "");
  const [rows, setRows] = useState(page.sections);
  const cards = rows.flatMap((row) => row.components);
  const draft: PageSpec = {
    registryVersion: page.registryVersion,
    title: title.trim(),
    description: description.trim() || undefined,
    sections: rows,
  };
  const valid = isPageSpec(draft);
  const presets = starterPages(t);
  const additions: Card[] = [
    ...presets.initial.sections.flatMap((row) => row.components),
    { use: "Metric", props: { source: "completed" } },
    { use: "Metric", props: { source: "failed" } },
    presets.usage.sections[1].components[0],
    ...presets.focus.sections[0].components,
    { use: "Note", props: { title: tr("addNote"), text: tr("note") } },
  ];
  const available = additions.filter(
    (card) =>
      card.use === "Note" ||
      card.use === "Checklist" ||
      !cards.some(
        (c) =>
          c.use === card.use &&
          (c.use !== "Metric" || (card.use === "Metric" && c.props.source === card.props.source)),
      ),
  );
  function name(card: Card) {
    switch (card.use) {
      case "Metric":
        return t(
          "dashboard." +
            {
              tokens: "kpiTodayTokens",
              cost: "kpiTodayCost",
              completed: "kpiRunsOk",
              failed: "kpiRunsFail",
            }[card.props.source],
        );
      case "TaskBoard":
        return t("dashboard.taskBoard");
      case "ActivityFeed":
        return t("dashboard.feedTitle");
      case "Artifacts":
        return t("dashboard.artifactsTitle");
      default:
        return card.props.title;
    }
  }
  function move(i: number, step: number) {
    const next = rows.slice();
    [next[i], next[i + step]] = [next[i + step], next[i]];
    setRows(next);
  }
  function update(i: number, patch: Partial<Section>) {
    setRows((previous) =>
      previous
        .map((row, index) => (index === i ? { ...row, ...patch } : row))
        .filter((row) => row.components.length),
    );
  }
  function add(index: string, rowIndex?: number) {
    const card = available[Number(index)];
    if (!card || !index) return;
    if (rowIndex !== undefined) {
      update(rowIndex, { layout: "equal", components: [...rows[rowIndex].components, card] });
      return;
    }
    let n = rows.length + 1;
    while (rows.some((row) => row.id === "row-" + n)) n++;
    setRows([...rows, { id: "row-" + n, components: [card] }]);
  }
  function picker(rowIndex?: number) {
    const label = tr(rowIndex === undefined ? "add" : "addCard");
    return (
      <Select value="" title={label} onChange={(index) => add(index, rowIndex)}>
        <Option value="" disabled>
          ＋ {label}
        </Option>
        {available.map((card, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
          <Option key={i} value={String(i)}>
            {name(card)}
          </Option>
        ))}
      </Select>
    );
  }

  return (
    <Modal
      open
      title={tr("layout")}
      onClose={onClose}
      width={640}
      footer={
        <>
          <button type="button" className="btn-subtle btn-md" onClick={onClose}>
            {tr("cancel")}
          </button>
          <button
            type="button"
            className="btn-primary btn-md"
            disabled={!valid}
            onClick={() => onSave(draft)}
          >
            {tr("save")}
          </button>
        </>
      }
    >
      <div className={styles.form}>
        <Field label={tr("pageName")}>
          <TextInput
            value={title}
            maxLength={limits.title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </Field>
        <Field label={tr("description")}>
          <TextInput
            value={description}
            maxLength={limits.description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>
        {rows.map((row, i) => (
          <section key={row.id} className={styles.row}>
            <div className={styles.controls}>
              <span>{i + 1}</span>
              <button
                type="button"
                title={tr("up")}
                aria-label={tr("up")}
                disabled={!i}
                onClick={() => move(i, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                title={tr("down")}
                aria-label={tr("down")}
                disabled={i === rows.length - 1}
                onClick={() => move(i, 1)}
              >
                ↓
              </button>
              {row.components.length > 1 && (
                <button
                  type="button"
                  title={tr("swap")}
                  aria-label={tr("swap")}
                  onClick={() => update(i, { components: row.components.slice().reverse() })}
                >
                  ⇄
                </button>
              )}
              {row.components.length < limits.perRow && cards.length < limits.cards && (
                <div className={styles.picker}>{picker(i)}</div>
              )}
              {row.components.length === 2 && (
                <div className={styles.width}>
                  <Select
                    value={row.layout ?? "equal"}
                    title={tr("width")}
                    onChange={(layout) => update(i, { layout: layout as Section["layout"] })}
                  >
                    {["equal", "wide-left", "wide-right"].map((value) => (
                      <Option key={value} value={value}>
                        {tr(value)}
                      </Option>
                    ))}
                  </Select>
                </div>
              )}
            </div>
            <div className={styles.cards} data-layout={row.layout}>
              {row.components.map((card, j) => {
                const replace = (next: Card) =>
                  update(i, { components: row.components.map((c, k) => (k === j ? next : c)) });
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                  <div key={j} className={styles.cell}>
                    <div className={styles.label}>
                      <span>{name(card)}</span>
                      <button
                        type="button"
                        aria-label={tr("remove") + " " + name(card)}
                        disabled={cards.length === 1}
                        onClick={() =>
                          update(i, {
                            components: row.components.filter((_, k) => j !== k),
                            layout: "equal",
                          })
                        }
                      >
                        <IconClose size={18} />
                      </button>
                    </div>
                    {card.use === "UsageTrend" && (
                      <FilterTabs
                        value={card.props.metric}
                        ariaLabel={name(card)}
                        items={[
                          { value: "tokens", label: t("usage.thTokens") },
                          { value: "cost", label: t("usage.totalCost") },
                        ]}
                        onChange={(metric) =>
                          replace({
                            ...card,
                            props: { ...card.props, metric: metric === "cost" ? "cost" : "tokens" },
                          })
                        }
                      />
                    )}
                    {card.use === "ActivityFeed" && (
                      <FilterTabs
                        value={card.props.filter}
                        ariaLabel={name(card)}
                        items={[
                          { value: "all", label: t("dashboard.filterAll") },
                          { value: "cron", label: t("dashboard.filterCron") },
                          { value: "inspiration", label: t("dashboard.filterInspiration") },
                        ]}
                        onChange={(filter) =>
                          replace({
                            ...card,
                            props: {
                              filter:
                                filter === "cron" || filter === "inspiration" ? filter : "all",
                            },
                          })
                        }
                      />
                    )}
                    {(card.use === "Note" || card.use === "Checklist") && (
                      <>
                        <TextInput
                          aria-label={tr("cardName")}
                          maxLength={limits.title}
                          value={card.props.title}
                          onChange={(e) =>
                            replace({
                              ...card,
                              props: { ...card.props, title: e.target.value },
                            } as Card)
                          }
                        />
                        <TextArea
                          rows={3}
                          aria-label={tr("change")}
                          maxLength={
                            card.use === "Note" ? limits.text : limits.items * (limits.cell + 1)
                          }
                          value={
                            card.use === "Note" ? card.props.text : card.props.items.join("\n")
                          }
                          onChange={(e) =>
                            replace(
                              card.use === "Note"
                                ? { ...card, props: { ...card.props, text: e.target.value } }
                                : {
                                    ...card,
                                    props: { ...card.props, items: e.target.value.split("\n") },
                                  },
                            )
                          }
                        />
                        {card.use === "Checklist" && <small>{tr("items")}</small>}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
        {rows.length < limits.sections && cards.length < limits.cards && picker()}
        {!valid && <span role="alert">{tr("invalidLayout")}</span>}
        <div className={styles.links}>
          {onRestore && (
            <button type="button" className="btn-subtle btn-sm" onClick={onRestore}>
              {tr("restore")}
            </button>
          )}
          {onReset && (
            <button type="button" className="btn-subtle btn-sm" onClick={onReset}>
              {tr("reset")}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
