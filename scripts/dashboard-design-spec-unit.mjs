import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";

const root = path.resolve(import.meta.dirname, "../app/manage-ui");
const require = createRequire(path.join(root, "package.json"));
const { buildSync } = require("esbuild");
const source = buildSync({
  stdin: {
    contents: 'export * from "./pageSpec"; export * from "./designState";',
    resolveDir: path.join(root, "src/pages/dashboard/design"),
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  write: false,
}).outputFiles[0].text;
const module = { exports: {} };
let saved = null;
const localStorage = {
  getItem: () => saved,
  setItem: (_, value) => {
    saved = value;
  },
  removeItem: () => {
    saved = null;
  },
};
vm.runInNewContext(source, { module, TextEncoder, localStorage });
const {
  isPageSpec,
  parseDesignReply,
  blank,
  starterPages,
  addRevision,
  updateChecks,
  checkId,
  saveDesign,
  readDesign,
} = module.exports;
const templates = starterPages((key) => key);
for (const page of Object.values(templates)) assert.ok(isPageSpec(page));
const [first, second] = require("../../scripts/fixtures/dashboard-design-replies.json");
for (const { reply, page } of [first, second, { reply: "Which projects?", page: null }]) {
  const json = JSON.stringify({ reply, page });
  assert.equal(JSON.stringify(parseDesignReply(json)), json);
  assert.equal(JSON.stringify(parseDesignReply("```json\n" + json + "\n```")), json);
}
const testPage = (...components) => ({ ...first.page, sections: [{ id: "plan", components }] });
const table = {
  use: "Table",
  props: { title: "Projects", columns: ["Name", "Team"], rows: [["App", "Design"]] },
};
const note = { use: "Note", props: { title: "Goal", text: "Design\nReview" } };
const todo = first.page.sections[1].components[1];
const metric = first.page.sections[0].components[0];
assert.ok(isPageSpec(testPage(table, note, todo)));
for (const page of [
  { ...first.page, registryVersion: "2" },
  { ...first.page, style: {} },
  { ...first.page, title: " " },
  { ...first.page, sections: [...first.page.sections, first.page.sections[0]] },
  { ...first.page, sections: [{ id: "a", layout: "wide-left", components: [note] }] },
  testPage(),
  testPage(metric, metric),
  testPage(note, note, note, note),
  testPage({ use: "constructor", props: {} }),
  testPage({ use: "Iframe", props: {} }),
  testPage({ ...note, props: { ...note.props, onClick: "alert(0)" } }),
  testPage({ use: "Shortcuts", props: { title: "Links", targets: ["https://example.org"] } }),
  testPage({ use: "ActivityFeed", props: { filter: "private" } }),
  testPage({ ...table, props: { ...table.props, rows: [["Name"]] } }),
  testPage({ ...todo, props: { title: "Today", items: ["A", "A"] } }),
  testPage({
    ...table,
    props: {
      ...table.props,
      columns: ["a", "b", "c"],
      rows: Array(30).fill(Array(3).fill("表".repeat(160))),
    },
  }),
]) {
  assert.equal(isPageSpec(page), false, JSON.stringify(page).slice(0, 100));
  assert.throws(() => parseDesignReply(JSON.stringify({ reply: "OK", page })));
}
assert.throws(() => parseDesignReply('{"reply":"ok","page":null,"code":"run"}'));
const key = checkId(todo, 0);
let state = addRevision(blank, first, templates.initial);
state = updateChecks(state, { [key]: [todo.props.items[0], "not a task"] });
state = addRevision(state, second, templates.initial);
assert.equal(state.versions.at(-1).checks[key].length, 1);
state = addRevision({ ...state, cursor: 1 }, { page: templates.usage }, templates.initial);
assert.equal(state.versions.length, 3);
assert.equal(state.versions.at(-1).checks[key], undefined);
assert.equal(state.versions[1].checks[key][0], todo.props.items[0]);
for (let i = 0; i < 15; i++) state = addRevision(state, first, templates.initial);
saveDesign(state);
assert.equal(readDesign().versions.length, 12);
assert.equal(readDesign().cursor, 11);
for (const malformed of [
  "{",
  JSON.stringify({ ...state, cursor: -1 }),
  JSON.stringify({ ...state, active: true }),
  JSON.stringify({ ...state, applied: { ...second.page, script: true } }),
]) {
  saved = malformed;
  assert.equal(readDesign(), null);
  assert.equal(saved, malformed);
}
saveDesign(blank);
assert.equal(readDesign(), blank);
console.log(
  "PASS Dashboard PageSpec, component limits, edit history, checkbox progress, corrupt and reset storage",
);
