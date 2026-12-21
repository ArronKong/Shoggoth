import type { TFunction } from "i18next";
import { isPageSpec, registryVersion, type Card, type PageSpec } from "./pageSpec";

const key = "shoggoth.dashboard.design.v1";
const maxVersions = 12;

export interface Revision {
  page: PageSpec;
  checks?: Checks;
  request?: string;
  reply?: string;
  agent?: string;
}
export type Checks = Record<string, string[]>;
export interface DesignState {
  versions: Revision[];
  cursor: number;
  applied: PageSpec | null;
  active: boolean;
  checks: Checks;
  agent?: string;
}
export const blank: DesignState = {
  versions: [],
  cursor: -1,
  applied: null,
  active: false,
  checks: {},
};

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const validChecks = (checks: unknown) =>
  object(checks) &&
  Object.values(checks).every(
    (items) => Array.isArray(items) && items.every((s) => typeof s === "string"),
  );
const small = (value: unknown) =>
  value === undefined || (typeof value === "string" && value.length <= 4000);

export function readDesign(): DesignState | null {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return blank;
    if (raw.length > 1024 * 1024) return null;
    const state = JSON.parse(raw);
    if (
      object(state) &&
      Array.isArray(state.versions) &&
      state.versions.length <= maxVersions &&
      state.versions.every(
        (v) =>
          object(v) &&
          isPageSpec(v.page) &&
          (v.checks === undefined || validChecks(v.checks)) &&
          small(v.request) &&
          small(v.reply) &&
          small(v.agent),
      ) &&
      Number.isInteger(state.cursor) &&
      typeof state.cursor === "number" &&
      state.cursor >= 0 &&
      state.cursor < state.versions.length &&
      typeof state.active === "boolean" &&
      (isPageSpec(state.applied) || (!state.active && state.applied === null)) &&
      validChecks(state.checks) &&
      small(state.agent)
    )
      return state as unknown as DesignState;
  } catch {
    /* Keep an incompatible or corrupt record until the user explicitly clears it. */
  }
  return null;
}

export function saveDesign(state: DesignState) {
  if (state === blank) localStorage.removeItem(key);
  else localStorage.setItem(key, JSON.stringify(state));
}

export function addRevision(
  state: DesignState,
  revision: Revision,
  initial: PageSpec,
): DesignState {
  const past = state.versions.length
    ? state.versions.slice(0, state.cursor + 1)
    : [{ page: initial }];
  const checks = keepChecks(revision.page, revision.checks ?? past.at(-1)?.checks ?? {});
  const versions = [...past, { ...revision, checks }].slice(-maxVersions);
  return { ...state, versions, cursor: versions.length - 1 };
}

export function updateChecks(state: DesignState, checks: Checks): DesignState {
  const versions = state.versions.slice();
  const current = versions[state.cursor];
  versions[state.cursor] = { ...current, checks: keepChecks(current.page, checks) };
  return { ...state, versions };
}

export function checkId(card: Extract<Card, { use: "Checklist" }>, occurrence: number) {
  return JSON.stringify([card.props.title, occurrence]);
}

// Reordering a checklist preserves completed items. Renamed and removed items never inherit checks.
export function keepChecks(page: PageSpec, checks: Checks): Checks {
  const result: Checks = {};
  const counts = new Map<string, number>();
  for (const card of page.sections.flatMap((row) => row.components)) {
    if (card.use !== "Checklist") continue;
    const occurrence = counts.get(card.props.title) ?? 0;
    counts.set(card.props.title, occurrence + 1);
    const id = checkId(card, occurrence);
    if (checks[id]) result[id] = card.props.items.filter((item) => checks[id].includes(item));
  }
  return result;
}

export function starterPages(
  t: TFunction,
): Record<"initial" | "work" | "usage" | "focus", PageSpec> {
  const tokens: Card = { use: "Metric", props: { source: "tokens" } };
  const cost: Card = { use: "Metric", props: { source: "cost" } };
  const tasks: Card = { use: "TaskBoard", props: {} };
  const feed: Card = { use: "ActivityFeed", props: { filter: "all" } };
  const files: Card = { use: "Artifacts", props: {} };
  const shortcuts: Card = {
    use: "Shortcuts",
    props: {
      title: t("dashboard.design.shortcuts"),
      targets: ["chat", "inspirations", "cron", "agents"],
    },
  };
  const trend: Card = {
    use: "UsageTrend",
    props: { title: t("dashboard.design.trend"), metric: "tokens" },
  };
  const checklist: Card = {
    use: "Checklist",
    props: {
      title: t("dashboard.design.checklist"),
      items: [1, 2, 3].map((i) => t(`dashboard.design.item${i}`)),
    },
  };
  return {
    initial: {
      registryVersion,
      title: t("dashboard.title"),
      description: t("dashboard.subtitle"),
      sections: [
        { id: "metrics", components: [tokens, cost, tasks] },
        { id: "today", layout: "wide-left", components: [feed, files] },
      ],
    },
    work: {
      registryVersion,
      title: t("dashboard.design.work"),
      sections: [
        { id: "overview", components: [tasks, shortcuts] },
        { id: "today", layout: "wide-left", components: [feed, files] },
      ],
    },
    usage: {
      registryVersion,
      title: t("dashboard.design.usage"),
      sections: [
        { id: "metrics", components: [tokens, cost] },
        { id: "trend", components: [trend] },
        { id: "tasks", components: [tasks, shortcuts] },
      ],
    },
    focus: {
      registryVersion,
      title: t("dashboard.design.focus"),
      sections: [
        { id: "plan", components: [checklist, shortcuts] },
        { id: "activity", components: [feed] },
      ],
    },
  };
}
