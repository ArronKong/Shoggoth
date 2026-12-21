"use strict";

const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  { randomUUID } = require("node:crypto");
const { fixture, A } = require("./fixtures/memory-repair-fixture.cjs");
const { workspaceMemoryRefs } = require("../app/agent-service/memory-workspace");
const { core } = require("../app/agent-service/shoggoth-memory/host.cjs");
const { memoryFactText } = require("../app/agent-service/shoggoth-memory/document-templates.cjs");
const { renderMemoryEntry } = require("../app/agent-service/shoggoth-memory/migration.cjs");
const { MemorySearchIndex } = require("../app/agent-service/shoggoth-memory/search-index.cjs");

async function projectFixture(t) {
  const f = await fixture(t, {
    sharedUserProfile: true,
    memorySearch: { sources: ["memory"], provider: "none" },
  });
  const dirs = [f.workspace, path.join(f.root, "other"), path.join(f.root, "unrelated")];
  for (const dir of dirs.slice(1)) fs.mkdirSync(dir, { mode: 0o700 });
  const input = (i) => ({
    profileId: A,
    workspace: dirs[i],
    maxSensitivity: "private",
    record: false,
  });
  const save = (i, content) =>
    f.owner.propose({
      ...input(i),
      scope: "project",
      classification: "explicit",
      content,
      sourceRefs: [`user-edit:${randomUUID()}`, ...workspaceMemoryRefs(dirs[i], "project")],
    });
  return { ...f, input, save, index: f.owner.host(A).searchIndex };
}

for (const order of ["alternating", "grouped"])
  test(`project entries stay searchable and isolated after ${order} writes`, async (t) => {
    const { owner, save, input, modelCalls } = await projectFixture(t);
    const facts = [
      { query: "海报主色", answers: ["项目的海报主色为栗红。", "项目的海报主色为柠檬黄。"] },
      { query: "样书数量", answers: ["项目的样书数量为十本。", "项目的样书数量为三十本。"] },
    ];
    const writes = facts.flatMap((fact) =>
      fact.answers.map((answer, project) => ({ answer, project })),
    );
    if (order === "grouped") writes.sort((a, b) => a.project - b.project);
    for (const { project, answer } of writes) await save(project, answer);
    const entries = owner.activeFileEntries(A, "MEMORY.md");
    for (const { query, answers } of facts)
      for (const i of [0, 1, 2]) {
        const { results, items } = await owner.searchOwnMemory({
          ...input(i),
          query,
          minScore: 0,
          maxResults: 60,
        });
        const exposed = [...results.map((r) => r.snippet), ...items.map((item) => item.content)];
        for (const fact of facts)
          for (const j of [0, 1]) {
            if (i !== j)
              assert.ok(
                !exposed.some((text) => text.includes(fact.answers[j])),
                "no foreign answer in snippets or full records",
              );
          }
        if (i === 2) continue;
        const hit = results.find((row) => row.snippet.includes(answers[i]));
        assert.ok(hit);
        assert.doesNotMatch(hit.snippet, /shoggoth-memory-entry/u);
        const [entry] = entries.filter((item) => item.content === answers[i]);
        assert.deepEqual([hit.startLine, hit.endLine], [entry.startLine + 1, entry.endLine - 1]);
        assert.ok(items.some((item) => item.id === entry.id));
        assert.throws(
          () => owner.getFile({ ...input(1 - i), path: hit.path, from: hit.startLine, lines: 1 }),
          { code: "MEMORY_NOT_FOUND" },
        );
      }
    // Real mixed ranges still require permission for every record, even if
    // only the opening marker of the second record is included.
    const first = entries.find((item) => item.content === facts[0].answers[0]);
    const other = entries.find((item) => item.content === facts[0].answers[1]);
    assert.throws(
      () =>
        owner.getFile({
          ...input(0),
          path: first.memoryPath,
          from: first.startLine + 1,
          lines: other.startLine - first.startLine,
        }),
      { code: "MEMORY_NOT_FOUND" },
    );
    let proofs;
    const lookup = { ...input(0), query: facts[0].query, minScore: 0 };
    const before = await owner.searchOwnMemory(lookup, (ids) => {
      proofs = ids;
    });
    const verify = () =>
      owner.withMemoryReadView(A, () =>
        owner.assertOwnToolReadCurrent(lookup, before, "memory_search", {}, proofs),
      );
    verify();
    await owner.delete({
      profileId: A,
      id: first.id,
      operationId: randomUUID(),
      reason: "forgotten",
    });
    assert.throws(verify, { code: "MEMORY_REVISION_CONFLICT" });
    assert.ok(
      !(await owner.searchOwnMemory(lookup)).results.some((row) =>
        row.snippet.includes(first.content),
      ),
    );
    assert.ok(
      (await owner.searchOwnMemory({ ...lookup, ...input(1) })).results.some((row) =>
        row.snippet.includes(other.content),
      ),
    );
    assert.equal(modelCalls(), 0);
  });

test("only the owner with obsolete managed chunks rebuilds on an unchanged source", async (t) => {
  const { owner, save, input, index, B } = await projectFixture(t);
  const first = await save(0, "The telescope lens is amber.");
  await save(1, "The telescope lens is violet.");
  const original = index.prepareSourceChunks;
  index.prepareSourceChunks = function (relative, kind, read, options) {
    if (relative !== "MEMORY.md") return original.call(this, relative, kind, read, options);
    return core.prepareMemoryIndexChunks({
      entry: { path: relative, mtimeMs: read.mtime },
      source: kind,
      content: memoryFactText(relative, read.text),
      pathClassification: { curatedRoot: true, originClass: "agent" },
      chunking: this.settings.chunking,
      hardMaxInputTokens: 8000,
    }).chunks;
  };
  await index.sync({ force: true });
  index.prepareSourceChunks = original;
  const bytes = owner.store.readFile(A, "MEMORY.md");
  const chunks = () =>
    index.db.prepare("SELECT text FROM memory_index_chunks WHERE path='MEMORY.md'").all();
  assert.ok(
    chunks().some(
      (row) => row.text.includes(first.content) && row.text.includes("<!-- shoggoth-memory-entry:"),
    ),
  );
  index.db.prepare("DELETE FROM memory_index_meta WHERE key='shoggoth-managed-entry-policy'").run();
  const found = await owner.searchOwnMemory({ ...input(0), query: "telescope lens", minScore: 0 });
  assert.ok(found.results.some((row) => row.snippet.includes(first.content)));
  assert.ok(chunks().every((row) => !row.text.includes("shoggoth-memory-entry")));
  assert.equal(owner.store.readFile(A, "MEMORY.md"), bytes);
  assert.equal(
    index.db
      .prepare("SELECT value FROM memory_index_meta WHERE key='shoggoth-managed-entry-policy'")
      .get().value,
    "1",
  );
  const other = owner.host(B).searchIndex;
  await other.sync();
  other.db.prepare("DELETE FROM memory_index_meta WHERE key='shoggoth-managed-entry-policy'").run();
  const { resolved, stamp } = other.resolveSettings();
  other.configurePublication(resolved, stamp);
  assert.equal(
    other.needsRebuild,
    false,
    "an existing index without managed records remains valid",
  );
});

test("long bodies retain native annotations, handwritten text and physical line coordinates", () => {
  const key = workspaceMemoryRefs("/isolated/project", "project")[0];
  const entry = renderMemoryEntry({
    id: "long",
    scope: "project",
    sourceRefs: [key],
    content: "Telescope <!-- importance:9 -->\n" + "continued ".repeat(90),
  });
  const text = `- Before\n${entry}- After\n`;
  const index = { settings: { chunking: { tokens: 32, overlap: 8 } } };
  const chunks = MemorySearchIndex.prototype.prepareSourceChunks.call(
    index,
    "MEMORY.md",
    "memory",
    { text, mtime: 1 },
  );
  assert.equal(chunks[0].text, "- Before");
  assert.equal(chunks.at(-1).text.trim(), "- After");
  assert.equal(chunks.at(-1).startLine, 6);
  const body = chunks.slice(1, -1);
  assert.ok(body.length > 1);
  for (const chunk of body) {
    assert.deepEqual([chunk.entryStartLine, chunk.entryEndLine], [3, 4]);
    assert.ok(chunk.startLine >= 3 && chunk.endLine <= 4);
    assert.equal(chunk.projectKey, key);
    assert.equal(chunk.importance, 9);
    assert.equal(chunk.hash, core.hashText(chunk.text));
    assert.equal(chunk.embeddingInput.text, chunk.text);
  }
});
