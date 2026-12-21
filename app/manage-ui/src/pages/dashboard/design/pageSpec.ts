import registry from "../../../../../dashboard-components.json";

export type Card =
  | { use: "Metric"; props: { source: "tokens" | "cost" | "completed" | "failed" } }
  | { use: "TaskBoard" | "Artifacts"; props: Record<string, never> }
  | { use: "ActivityFeed"; props: { filter: "all" | "cron" | "inspiration" } }
  | { use: "UsageTrend"; props: { title: string; metric: "tokens" | "cost" } }
  | { use: "Shortcuts"; props: { title: string; targets: string[] } }
  | { use: "Checklist"; props: { title: string; items: string[] } }
  | { use: "Note"; props: { title: string; text: string } }
  | { use: "Table"; props: { title: string; columns: string[]; rows: string[][] } };

export type Section = {
  id: string;
  layout?: "equal" | "wide-left" | "wide-right";
  components: Card[];
};
export type PageSpec = {
  registryVersion: string;
  title: string;
  description?: string;
  sections: Section[];
};
export type DesignReply = { reply: string; page: PageSpec | null };
export const { limits, registryVersion } = registry;
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const only = (obj: object, keys: string[]) => Object.keys(obj).every((key) => keys.includes(key));
const line = (v: unknown, max: number): v is string =>
  typeof v === "string" &&
  v.length <= max &&
  !!v.trim() &&
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character regex
  !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(v);
const list = (v: unknown, max: number): v is string[] =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.length <= max &&
  v.every((s) => line(s, limits.cell)) &&
  new Set(v).size === v.length;

function validProp(kind: string | string[], value: unknown, props: Record<string, unknown>) {
  if (Array.isArray(kind)) return typeof value === "string" && kind.includes(value);
  switch (kind) {
    case "title":
      return line(value, limits.title);
    case "text":
      return line(value, limits.text);
    case "targets":
      return (
        list(value, registry.targets.length) &&
        value.every((target) => registry.targets.includes(target))
      );
    case "items":
      return list(value, limits.items);
    case "columns":
      return list(value, limits.columns);
    case "rows": {
      const columns = props.columns;
      return (
        Array.isArray(columns) &&
        Array.isArray(value) &&
        value.length > 0 &&
        value.length <= limits.rows &&
        value.every(
          (row) =>
            Array.isArray(row) &&
            row.length === columns.length &&
            row.every((cell) => cell === "" || line(cell, limits.cell)),
        )
      );
    }
    default:
      return false;
  }
}

function validCard(value: unknown): value is Card {
  if (
    !record(value) ||
    !only(value, ["use", "props"]) ||
    typeof value.use !== "string" ||
    !Object.hasOwn(registry.components, value.use)
  )
    return false;
  const schema = registry.components[value.use as Card["use"]].props;
  const props = value.props;
  return (
    record(props) &&
    only(props, Object.keys(schema)) &&
    Object.entries(schema).every(([key, kind]) => validProp(kind, props[key], props))
  );
}

// Check model responses, manual layouts and restored versions at the same boundary.
export function isPageSpec(value: unknown): value is PageSpec {
  if (
    !record(value) ||
    !only(value, ["registryVersion", "title", "description", "sections"]) ||
    value.registryVersion !== registryVersion ||
    !line(value.title, limits.title) ||
    (value.description !== undefined && !line(value.description, limits.description)) ||
    !Array.isArray(value.sections) ||
    !value.sections.length ||
    value.sections.length > limits.sections
  )
    return false;
  const ids = new Set<string>(),
    sources = new Set<string>();
  let count = 0;
  for (const section of value.sections) {
    if (
      !record(section) ||
      !only(section, ["id", "layout", "components"]) ||
      typeof section.id !== "string" ||
      !/^[a-z][a-z0-9-]{0,47}$/.test(section.id) ||
      ids.has(section.id) ||
      !Array.isArray(section.components) ||
      !section.components.length ||
      section.components.length > limits.perRow
    )
      return false;
    ids.add(section.id);
    if (
      section.layout !== undefined &&
      (typeof section.layout !== "string" ||
        !registry.layouts.includes(section.layout) ||
        (section.layout !== "equal" && section.components.length !== 2))
    )
      return false;
    for (const card of section.components) {
      if (!validCard(card) || ++count > limits.cards) return false;
      if (
        card.use === "Note" ||
        card.use === "Checklist" ||
        card.use === "Table" ||
        card.use === "Shortcuts"
      )
        continue;
      const key = card.use === "Metric" ? card.props.source : card.use;
      if (sources.has(key)) return false;
      sources.add(key);
    }
  }
  return new TextEncoder().encode(JSON.stringify(value)).length <= 32 * 1024;
}

export function parseDesignReply(text: string): DesignReply {
  const trimmed = text.trim();
  const json = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1] ?? trimmed;
  const result: unknown = JSON.parse(json);
  if (
    !record(result) ||
    !only(result, ["reply", "page"]) ||
    !line(result.reply, 4000) ||
    (result.page !== null && !isPageSpec(result.page))
  )
    throw new Error("Invalid Dashboard PageSpec");
  return { reply: result.reply, page: result.page };
}
