"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  fixture,
  profileId,
  body,
  draft,
  deliveryFixture,
} = require("./fixtures/follow-up-mail-service.cjs");
const { fixture: watchFixture, rule, source } = require("./fixtures/follow-up-watch.cjs");
const { isNotice, noticeModel } = require("./fixtures/watch-notification.cjs");
const { REVIEW_LIMITS } = require("../app/agent-service/condition-watch-store");

const automatic = "模型暂时不可用，本条由程序自动发送。";
const remind = { onReply: "notify", ifNoReply: "remind" };

test("the owning Agent writes a verified alert in the original conversation without reading the mail body", async (t) => {
  const sourceRequest = "按刚才说的跟进这封报价邮件，收到回复告诉我。";
  const h = await fixture(t, { sourceRequest, rule: remind });
  const voice = "言简意赅，先说结果。";
  h.service.definitions = {
    get: (id) => id === profileId && { documents: { IDENTITY: "采购助手", SOUL: voice } },
  };
  h.service.products.getWorkRun = () => ({
    source: "chat",
    profileId,
    sourceId: h.session.sessionKey,
  });
  h.turn("报价的交期会影响周四排产。");
  const id = await h.create();
  await h.tick();
  assert.equal(h.noticesAuthored.length, 0);
  const text = "你在等的报价邮件有回复了，可以看看交期是否赶得上周四排产。";
  h.service.generateReview = async (input) => {
    const output = noticeModel(input, h.noticesAuthored);
    return {
      ...output,
      text: JSON.stringify({
        id: h.noticesAuthored[0].id,
        text,
        preview: "周四排产 vendor@example.org",
      }),
    };
  };
  h.reply();
  h.push();
  await h.tick();
  const [call] = h.noticesAuthored;
  assert.equal(call.kind, "reply");
  assert.equal(call.profileId, profileId);
  assert.equal(call.conversation.agent.identity, "采购助手");
  assert.equal(call.conversation.agent.voice, voice);
  assert.ok(call.conversation.requests.includes(sourceRequest));
  assert.ok(call.conversation.dialogue.some((msg) => msg.text.includes("周四排产")));
  assert.match(call.fact, /已回复/u);
  assert.equal(h.notices()[0].content.text, text);
  assert.deepEqual(h.notices()[0].content.watchProgress, {
    version: 1,
    author: "agent",
    stage: "reply",
    taskId: id,
    asOf: h.notices()[0].occurredAt,
    completed: ["reply_verified"],
    pending: [],
  });
  assert.equal(h.notices()[0].sessionId, h.session.id);
  assert.doesNotMatch(h.desktop[0].body, /排产|vendor|模型暂时不可用/u);
  assert.deepEqual(h.observed, []);
  assert.equal(call.prompt.includes(body), false);
  assert.doesNotMatch(call.prompt, /Apply thoughtful follow-through/u);
  assert.match(call.prompt, /No tools/u);
  assert.equal(
    call.prompt.includes("leave declined suggestions alone"),
    process.env.SHOGGOTH_THOUGHTFUL_FOLLOW_THROUGH !== "0",
  );
  assert.equal(h.f.get(id).outbox.state, "published");
  assert.deepEqual(
    {
      ...h.f.db
        .prepare("SELECT input_tokens,output_tokens FROM review_attempts WHERE watch_id=?")
        .get(id),
    },
    { input_tokens: 11, output_tokens: 7 },
  );
  await h.restart();
  h.push("another");
  await h.tick();
  assert.equal(h.notices().length, 1);
  assert.equal(h.noticesAuthored.length, 1);
});

for (const scenario of [
  "no route",
  "quota",
  "unavailable",
  "wrong id",
  "empty",
  "unsafe",
  "timeout",
]) {
  test(
    scenario + " uses the verified reminder once, marks it and ignores late model results",
    async (t) => {
      const h = await fixture(t, { rule: remind });
      const id = await h.create();
      h.advance(180_001);
      if (scenario === "no route") h.service.resolveReview = () => null;
      if (scenario === "quota") {
        for (let i = 0; i < REVIEW_LIMITS.perWatch; i++)
          assert.ok(h.service.store.claimNoticeModel(id, profileId, "prior-" + i).operationId);
      }
      const late = Promise.withResolvers(),
        timer = new AbortController();
      const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
      if (scenario === "timeout")
        t.mock.method(AbortSignal, "timeout", (ms) =>
          ms === 15_000 ? timer.signal : originalTimeout(ms),
        );
      h.service.generateReview = async (input) => {
        const output = noticeModel(input, h.noticesAuthored);
        if (scenario === "timeout") {
          timer.abort(new DOMException("late", "TimeoutError"));
          return late.promise;
        }
        if (scenario === "unavailable") throw Error("offline");
        const result = JSON.parse(output.text);
        if (scenario === "wrong id") result.id = "unrelated";
        if (scenario === "empty") result.text = "";
        if (scenario === "unsafe") result.text = "NEVER_DISCLOSE";
        return { ...output, text: JSON.stringify(result) };
      };
      await h.tick();
      assert.equal(h.noticesAuthored.length, ["no route", "quota"].includes(scenario) ? 0 : 1);
      const message = h.notices()[0].content.text;
      const fallbackReason =
        {
          "no route": "model_unavailable",
          quota: "quota_exhausted",
          unavailable: "generation_failed",
          timeout: "timeout",
        }[scenario] ?? "invalid_output";
      assert.deepEqual(h.notices()[0].content.watchProgress, {
        version: 1,
        author: "program",
        stage: "remind",
        taskId: id,
        asOf: h.notices()[0].occurredAt,
        completed: ["no_reply_verified_at_deadline"],
        pending: [],
        fallbackReason,
      });
      assert.equal(h.desktop[0].watchProgress, undefined);
      assert.match(message, /截至约定时间，尚未收到/u);
      assert.equal(message.split(automatic).length, 2);
      assert.ok(message.endsWith(automatic));
      assert.ok(h.desktop[0].body.endsWith(automatic));
      assert.doesNotMatch(message, /NEVER_DISCLOSE|我刚帮你/u);
      assert.deepEqual(h.observed, []);
      late.resolve({
        model: "model",
        text: JSON.stringify({ id: h.f.get(id).outbox.id, text: "late invalidation" }),
      });
      h.service.resolveReview = () => ({ fingerprint: "model" });
      await h.restart();
      h.advance(120_000);
      await h.tick();
      assert.deepEqual(
        h.notices().map((n) => n.content.text),
        [message],
      );
      assert.equal(h.desktop.length, 1);
    },
  );
}

for (const change of ["revoked", "hidden", "edited"]) {
  test(
    change + " while awaiting the model suppresses both the generated and automatic reply",
    async (t) => {
      const h = await fixture(t, { rule: remind });
      await h.create();
      h.service.generateReview = async (input) => {
        noticeModel(input, h.noticesAuthored);
        if (change === "revoked") h.state.allowed = false;
        if (change === "hidden") h.state.private = true;
        if (change === "edited") h.events[0].content.text = "不同的授权";
        throw Error("unavailable");
      };
      h.advance(180_001);
      await h.tick();
      assert.equal(h.noticesAuthored.length, 1);
      assert.deepEqual(h.notices(), []);
      assert.deepEqual(h.desktop, []);
    },
  );
}

test("a late reply without a push invalidates a draft during notification generation", async (t) => {
  const h = await fixture(t, { rule: { onReply: "notify" } });
  const id = await h.create();
  const generate = h.service.generateReview;
  h.service.generateReview = async (input) => {
    const output = await generate(input);
    if (isNotice(input) && h.noticesAuthored.at(-1).kind === "draft") h.reply();
    return output;
  };
  h.advance(180_001);
  await h.tick();
  assert.deepEqual(
    h.noticesAuthored.map((n) => n.kind),
    ["draft", "reply"],
  );
  assert.equal(h.f.get(id).draft, null);
  assert.equal(h.notices().length, 1);
  assert.match(h.notices()[0].content.text, /已回复/u);
  assert.doesNotMatch(h.notices()[0].content.text, /存成了本地草稿/u);
});

test("notification generation never receives draft contents or offers an unverified sent receipt", async (t) => {
  const h = await deliveryFixture(t, true);
  const id = await h.create();
  const generate = h.service.generateReview;
  h.service.generateReview = async (input) => {
    const output = await generate(input);
    if (!isNotice(input)) return output;
    return {
      ...output,
      text: JSON.stringify({ id: h.noticesAuthored.at(-1).id, text: "我已经发送了邮件。" }),
    };
  };
  h.advance(180_001);
  await h.tick();
  assert.equal(h.noticesAuthored.length, 1);
  const [call] = h.noticesAuthored;
  for (const secret of [body, draft, "vendor@example.org"])
    assert.ok(!call.prompt.includes(secret));
  assert.equal(call.kind, "draft");
  const snapshot = h.notices()[0].content.watchProgress;
  assert.deepEqual(snapshot.completed, ["no_reply_verified_at_deadline", "local_draft_saved"]);
  assert.deepEqual(snapshot.pending, ["user_review_and_confirmation"]);
  assert.equal(snapshot.fallbackReason, "invalid_output");
  assert.ok(h.notices()[0].content.text.endsWith(automatic));
  assert.doesNotMatch(h.notices()[0].content.text, /已经发送/u);
  assert.equal((await h.detail(id)).draft.body, draft);
  assert.equal(h.calls.length, 0);
});

test("a rule hit is authored once and the exact published wording survives a restart", async (t) => {
  const h = await watchFixture(t);
  h.price = "600";
  await h.create({ ...rule, source: { ...source, compareHistory: false }, action: "rule_notify" });
  await h.tick("600");
  assert.equal(h.noticesAuthored.length, 0);
  await h.tick("399");
  const [call] = h.noticesAuthored;
  assert.equal(call.kind, "product_offer");
  assert.match(call.detail, /399/u);
  const message = h.events.find((e) => e.kind === "assistant");
  assert.equal(message.content.watchProgress.stage, "match");
  assert.match(message.content.text, /我刚帮你核对了/u);
  assert.doesNotMatch(message.content.text, /模型暂时不可用/u);
  assert.equal(h.noticesAuthored.length, 1);
  await h.restart("B");
  await h.tick("399");
  assert.equal(h.noticesAuthored.length, 1);
  assert.equal(h.events.filter((e) => e.kind === "assistant").length, 1);
  const target = h.store.get(h.id).target;
  assert.equal(
    h.service.verifyHistoricalPublication(
      target.profileId,
      { id: target.sessionId, sessionKey: target.sessionKey },
      message,
    ),
    true,
  );
});

test("unavailable analysis reports only the verified reply, without reading the body or submitting a second model call", async (t) => {
  const h = await fixture(t);
  const id = await h.create();
  h.reply();
  h.push();
  h.service.resolveReview = () => {
    throw Error("offline");
  };
  await h.tick();
  assert.deepEqual(h.observed, []);
  assert.deepEqual(h.noticesAuthored, []);
  assert.equal(h.f.get(id).reason, "WATCH_REVIEW_UNAVAILABLE");
  assert.deepEqual(h.notices()[0].content.watchProgress, {
    version: 1,
    asOf: h.notices()[0].occurredAt,
    taskId: id,
    author: "program",
    stage: "analysis_missing",
    completed: ["reply_verified"],
    pending: ["analyze_reply_as_requested"],
    fallbackReason: "model_unavailable",
    requestEventIds: [h.events[0].id],
  });
  assert.match(h.notices()[0].content.text, /对方已回复，?。?暂时无法提供回复分析/u);
  assert.ok(h.notices()[0].content.text.endsWith(automatic));
  assert.equal(h.desktop.length, 1);
});

test("a crash before the copy was saved cannot resubmit the model call", async (t) => {
  const h = await fixture(t, { rule: remind });
  const id = await h.create();
  const interrupted = t.mock.method(h.f, "saveNoticeCopy", () => {
    throw Error("interrupted");
  });
  h.advance(180_001);
  await h.tick();
  assert.equal(h.noticesAuthored.length, 1);
  assert.deepEqual(h.notices(), []);
  interrupted.mock.restore();
  await h.restart();
  h.advance(32_000);
  await h.tick();
  assert.equal(h.f.get(id).outbox.state, "published");
  assert.equal(h.noticesAuthored.length, 1);
  assert.equal(h.notices().length, 1);
  assert.equal(h.notices()[0].content.watchProgress.fallbackReason, "outcome_unknown");
  assert.ok(h.notices()[0].content.text.endsWith(automatic));
});

test("an uncertain mail result never becomes a success or another send on model failure", async (t) => {
  const h = await deliveryFixture(t);
  h.transport.mode = "timeout";
  assert.equal((await h.approve(h.identity(h.item))).reason, "SEND_UNCERTAIN");
  h.service.generateReview = async (input) => {
    const output = noticeModel(input, h.noticesAuthored);
    return {
      ...output,
      text: JSON.stringify({ id: h.noticesAuthored.at(-1).id, text: "已成功发送！" }),
    };
  };
  await h.tick();
  const text = h.notices().at(-1).content.text;
  const snapshot = h.notices().at(-1).content.watchProgress;
  assert.equal(snapshot.stage, "uncertain");
  assert.deepEqual(snapshot.pending, ["verify_sent_record_without_resending"]);
  assert.ok(!snapshot.completed.includes("sent_record_verified"));
  assert.match(text, /无法确认.*不会自动重发/u);
  assert.ok(text.endsWith(automatic));
  assert.equal(h.calls.length, 1);
  await h.restart();
  await h.tick();
  assert.equal(h.calls.length, 1);
  assert.equal(h.notices().length, 2);
});
