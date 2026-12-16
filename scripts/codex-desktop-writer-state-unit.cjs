"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  crypto = require("node:crypto");
const {
  CodexDesktopWriterObserver,
  validateWriterState,
} = require("../app/agent-service/codex-desktop-writer-state");
async function setup(runCase) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "shg-writer-state-"))),
    id = crypto.randomUUID(),
    directory = path.join(home, "thread-writer-locks"),
    file = path.join(directory, id + ".lock");
  fs.mkdirSync(directory);
  fs.writeFileSync(file, "");
  try {
    await runCase({ home, id, file, uid: process.getuid() });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}
const fixtureRun =
  (file, uid, executable, parent = 1) =>
  async (binary) => ({
    stdout:
      binary === "/usr/sbin/lsof"
        ? `p123\nccodex\nu${uid}\nf12\nau\ntREG\nn${file}\n`
        : `123 ${parent} ${uid} ${executable}\n`,
    stderr: "",
  });
test("Desktop writer is busy with closed public fields", () =>
  setup(async ({ home, id, file, uid }) => {
    const observer = new CodexDesktopWriterObserver({
      platform: "darwin",
      uid,
      servicePid: 55,
      now: () => 1234,
      run: fixtureRun(
        file,
        uid,
        "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
      ),
    });
    const state = (await observer.observe(home, [id])).get(id);
    assert.deepEqual(state, { state: "busy", owner: "codex-desktop", checkedAt: 1234 });
    assert.deepEqual(validateWriterState(state), state);
    assert.equal(JSON.stringify(state).includes(file), false);
  }));
test("another native client gets a distinct owner", () =>
  setup(async ({ home, id, file, uid }) => {
    const observer = new CodexDesktopWriterObserver({
      platform: "darwin",
      uid,
      run: fixtureRun(file, uid, "/opt/native/codex"),
    });
    assert.equal((await observer.observe(home, [id])).get(id).owner, "codex-client");
  }));
test("a native child of this Service remains available", () =>
  setup(async ({ home, id, file, uid }) => {
    const observer = new CodexDesktopWriterObserver({
      platform: "darwin",
      uid,
      servicePid: 55,
      run: fixtureRun(file, uid, "/opt/native/codex", 55),
    });
    assert.deepEqual(
      { ...(await observer.observe(home, [id])).get(id), checkedAt: 0 },
      { state: "available", owner: "shoggoth", checkedAt: 0 },
    );
  }));
test("an empty stale lock file is not an occupied session", () =>
  setup(async ({ home, id, uid }) => {
    const observer = new CodexDesktopWriterObserver({
      platform: "darwin",
      uid,
      run: async () => {
        throw Object.assign(new Error(), { code: 1, stdout: "", stderr: "" });
      },
    });
    assert.equal((await observer.observe(home, [id])).get(id).state, "available");
  }));
test("probe failure is unknown, not available", () =>
  setup(async ({ home, id, uid }) => {
    const observer = new CodexDesktopWriterObserver({
      platform: "darwin",
      uid,
      run: async () => {
        throw Error("private path and error");
      },
    });
    assert.equal((await observer.observe(home, [id])).get(id).state, "unknown");
  }));
test("linked lock paths are unknown and never inspected", () =>
  setup(async ({ home, id, file, uid }) => {
    fs.unlinkSync(file);
    fs.symlinkSync(path.join(home, "unrelated"), file);
    let calls = 0;
    const observer = new CodexDesktopWriterObserver({
      platform: "darwin",
      uid,
      run: async () => {
        calls++;
        throw Error();
      },
    });
    assert.equal((await observer.observe(home, [id])).get(id).state, "unknown");
    assert.equal(calls, 0);
  }));
test("writer release is observed after the bounded cache expires", () =>
  setup(async ({ home, id, file, uid }) => {
    let at = 0,
      busy = true,
      calls = 0;
    const native = fixtureRun(file, uid, "/Applications/Codex.app/Contents/Resources/codex");
    const observer = new CodexDesktopWriterObserver({
      platform: "darwin",
      uid,
      now: () => at,
      run: async (binary) => {
        calls++;
        if (!busy && binary === "/usr/sbin/lsof") return { stdout: "", stderr: "" };
        return native(binary);
      },
    });
    assert.equal((await observer.observe(home, [id])).get(id).state, "busy");
    busy = false;
    at = 1000;
    assert.equal((await observer.observe(home, [id])).get(id).state, "busy");
    assert.equal(calls, 2);
    at = 2001;
    assert.equal((await observer.observe(home, [id])).get(id).state, "available");
  }));
test("closed status rejects path/PID injection and contradictory ownership", () => {
  assert.throws(() => validateWriterState({ state: "busy", owner: "shoggoth", checkedAt: 0 }));
  assert.throws(() =>
    validateWriterState({ state: "busy", owner: "codex-desktop", checkedAt: 0, pid: 123 }),
  );
  assert.throws(() =>
    validateWriterState({ state: "unknown", owner: "codex-desktop", checkedAt: 0 }),
  );
});
