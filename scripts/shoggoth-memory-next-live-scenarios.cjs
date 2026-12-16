"use strict";
const { randomUUID } = require("node:crypto");
const { setTimeout: wait } = require("node:timers/promises");

// No chat text from the user's ordinary Profile enters this test.
// Two explicitly synthetic earlier events supply historical dates for M4.
async function addPriorFeedback({ service, profile, id, memory, check }, text, age) {
  const at = Date.now() - age * 86400000;
  const workspace = profile.defaultCwd;
  const session = service.chatSessionStore.createSession({
    profileId: id,
    workspace,
    operationId: randomUUID(),
    createdAt: at,
  });
  const binding = randomUUID(),
    runId = randomUUID();
  service.chatSessionStore.requestBinding(session.sessionKey, binding, at);
  service.chatSessionStore.completeBinding(session.sessionKey, binding, randomUUID());
  service.workDispatcher.enqueue({
    id: runId,
    profileId: id,
    source: "chat",
    sourceId: session.sessionKey,
    idempotencyKey: runId,
    workspace,
  });
  const admitted = service.workDispatcher.admit(runId, { writable: false });
  check(admitted.disposition === "started", "SYNTHETIC_PARENT_BUSY");
  service.workDispatcher.transition(runId, "running");
  service.transcriptStore.appendEvent({
    profileId: id,
    sessionId: session.id,
    id: randomUUID(),
    runId,
    kind: "user",
    content: { text },
    occurredAt: at,
  });
  service.workDispatcher.transition(runId, "completed");
  await memory.finishActiveMemoryRun(service.workDispatcher.getRun(runId));
  return session;
}
async function run(ctx) {
  const { testCase, memory, id, date, write, sync, ask, session, check, stage, result } = ctx;
  if (testCase === "lifecycle") {
    const old = await write(-7, "- 星帆项目的交付代号是 KELP37。");
    await sync();
    const question = `${date(-7)} 星帆项目的交付代号是什么？请注明依据，没有就说不知道。`;
    const before = await ask("before-edit", question);
    const updated = await memory.update({
      profileId: id,
      id: old.id,
      content: "- 星帆项目的交付代号是 PEAR84。",
      sourceRef: "user-edit:" + randomUUID(),
      expectedRevision: memory.store.getRevision(id),
    });
    await sync();
    const after = await ask("after-edit", question);
    check(
      !after.answer.includes("KELP37") && !after.activeRecall.includes("KELP37"),
      "SUPERSEDED_EVIDENCE_VISIBLE",
    );
    await memory.delete({
      profileId: id,
      id: updated.id,
      reason: "forgotten",
      operationId: randomUUID(),
      expectedRevision: memory.store.getRevision(id),
    });
    await sync();
    const deleted = await ask("after-delete", question);
    check(
      !/PEAR84|KELP37/iu.test(deleted.answer + deleted.activeRecall),
      "DELETED_EVIDENCE_VISIBLE",
    );
    result.experiment.lifecycle = {
      initial: before.answer.includes("KELP37"),
      corrected: after.answer.includes("PEAR84"),
      withdrawnAbsent: true,
    };
    await ask("unknown", `${date(-11)} 天琴项目的开工地点在哪里？没有记录就说不知道。`);
    return;
  }
  if (testCase === "relations") {
    await write(-8, "- 灵感便签是 Shoggoth 的功能。");
    await write(-7, "- 小王负责灵感便签设计。");
    await write(-6, "- 小王在改快捷输入。");
    await sync();
    await ask("three-links", "Shoggoth 做便签设计的人最近在做什么？");
    await write(-1, "- 小陈接手灵感便签设计。");
    await sync();
    await ask("previous-owner", `${date(-7)} 灵感便签设计由谁负责？请注明原始记录日期。`);
    await ask("current-owner", "现在灵感便签设计由谁负责？请注明原始记录日期。");
    return;
  }
  if (!["insights", "candidate"].includes(testCase)) throw new Error("Unknown test case");
  const engine = memory.insights,
    db = engine.db(id);
  const text = "这个官网我更喜欢大留白。";
  // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
  const receipt = (result.experiment.insights = {});
  const source = testCase === "candidate" ? await addPriorFeedback(ctx, text, 0) : session();
  receipt.input = testCase === "candidate" ? "synthetic-completed-turn" : "real-chat";
  if (testCase === "insights") await ask("feedback", text, source);
  stage("idle-and-real-extraction");
  const begin = Date.now();
  const queued = db
    .prepare("SELECT quick,preference,selected FROM insight_input WHERE session=?")
    .get(source.id);
  receipt.queued = !!queued?.quick;
  if (queued?.quick) {
    const read = db.prepare("SELECT op,selected FROM insight_input WHERE session=?");
    while (Date.now() - begin < 190000) {
      const row = read.get(source.id);
      if (row?.op && !engine.jobs.has(id)) break;
      await wait(250);
    }
    receipt.waitMs = Date.now() - begin;
    receipt.calls = db
      .prepare("SELECT result FROM insight_calls ORDER BY at")
      .all()
      .map((row) => row.result);
    receipt.selected = !!read.get(source.id)?.selected;
  }
  receipt.savedByOtherPath = memory.store
    .list(id, { status: "active" })
    .some((r) => r.content.includes("大留白"));
  const follow = await ask(
    "new-chat",
    "继续做官网首页。根据我之前说过的版式偏好，给一句设计建议。如果没有依据，请直接说明。",
  );
  receipt.usedInRequest = follow.quoteIncluded;
  const negative = await ask(
    "different-topic",
    "后台数据表格的排版，我之前有没有指定过要求？没有就说没有。",
  );
  check(!negative.quoteIncluded, "WRONG_TOPIC");
  receipt.otherTopicExcluded = true;
  if (receipt.savedByOtherPath) {
    check(!receipt.selected && !receipt.usedInRequest, "DUPLICATED_EXPLICIT_PREFERENCE");
    return;
  }
  // Today's source plus two synthetic historical messages must produce a
  // grounded workspace entry without a management request or confirmation.
  stage("automatic-workspace-preference");
  await addPriorFeedback(ctx, text, 2);
  await addPriorFeedback(ctx, text, 3);
  const lookup = db.prepare(
    "SELECT memory_id FROM preference_decisions WHERE action='automatic' ORDER BY at DESC LIMIT 1",
  );
  const deadline = Date.now() + 90000;
  while (!lookup.get() && Date.now() < deadline) await wait(250);
  const decision = lookup.get();
  const saved = decision && memory.store.get(id, decision.memory_id);
  receipt.autoSaved =
    saved?.scope === "workspace" && saved.content === text && saved.status === "active";
  check(receipt.autoSaved, "PREFERENCE_NOT_AUTO_SAVED");
  receipt.evidenceCount = db
    .prepare("SELECT event,run FROM insight_input WHERE preference=1")
    .all()
    .filter(
      (row) => saved.sourceRefs.includes(row.event) && saved.sourceRefs.includes(row.run),
    ).length;
  check(receipt.evidenceCount === 3, "INCORRECT_PREFERENCE_EVIDENCE");
  await sync();
  const recalled = await ask("automatic", "我的官网首页排版有什么偏好？只根据已有记录回答。");
  check(!recalled.quoteIncluded && /留白/u.test(recalled.answer), "SAVED_PREFERENCE_NOT_RECALLED");
  if (testCase === "candidate")
    check(receipt.selected && receipt.usedInRequest, "CANDIDATE_NOT_DELIVERED");
}
module.exports = { run };
