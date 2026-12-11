"use strict";
// 群聊单一机制的存储规则：真实 SQLite GroupChatStore，不启动驱动或模型。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { GroupChatStore } = require("../app/agent-service/group-chat-store");

function fixture(t, names = ["Chief", "写手", "程序员"]) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "grs-")));
  fs.chmodSync(root, 0o700);
  let clock = 1_000;
  const store = new GroupChatStore({ paths: { stateDir: path.join(root, "state"), trustedRoot: root }, now: () => clock }).open();
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const { groupId } = store.createGroup({ operationId: "create", name: "小团队", purpose: "",
    members: names.map((name, index) => ({ backendId: "shoggoth", agentId: `agent-${index}`, profileId: `profile-${index}`, displayName: name })) });
  const view = () => store.getGroup(groupId);
  const memberId = (name) => view().members.find(member => member.displayName === name).id;
  const fence = store.advanceDriverFence();
  let sends = 0;
  const send = (body, extra = {}) => store.appendUserMessage({ groupId, clientMessageId: `c${++sends}`, body, mentionMemberIds: [], ...extra });
  const claim = () => store.claimNext(groupId, fence);
  const run = (claimed) => {
    const sessionKey = `session-${claimed.member.id}`;
    if (!claimed.binding.sessionKey) store.bindSession({ groupId, memberId: claimed.member.id, sessionKey, fence });
    return store.recordRun({ opportunityId: claimed.opportunity.id, runId: `run-${claimed.opportunity.id}`, sessionKey, fence });
  };
  const finish = (claimed, text, status = "completed") => store.completeTurn({ opportunityId: claimed.opportunity.id, fence, status, text });
  const bodies = () => store.listMessages({ groupId, limit: 100 }).messages.map(message =>
    message.author.kind === "system" ? `[${message.system.eventType}]` : `${message.author.kind === "user" ? "用户"
      : view().members.find(member => member.id === message.author.memberId).displayName}: ${message.body}`);
  return { store, groupId, view, memberId, fence, send, claim, run, finish, bodies, tick: (ms) => { clock += ms; } };
}

test("a delayed retry keeps the original request, its surrounding context and recent updates within the normal limit", t => {
  const f = fixture(t);
  const member = f.view().members.find(row => row.id !== f.view().group.ownerMemberId);
  const target = { groupId: f.groupId, ownerScope: f.store.getOwnerScope(), memberId: member.id, profileId: member.profileId };
  const report = text => f.store.publishCronReply({ target, profileId: member.profileId, jobId: "report", runId: text, text });
  for (let i = 0; i < 12; i++) report(`report ${i}`);
  const { message } = f.send("Stop this report", { mentionMemberIds: [member.id] });
  const failed = f.claim();
  f.run(failed);
  f.finish(failed, "", "failed");
  for (let i = 0; i < 30; i++) report(`update ${i}`);
  f.store.retryMember({ groupId: f.groupId, memberId: member.id, operationId: "retry-report" });
  const retry = f.claim();
  assert.equal(retry.earlier.length, 8);
  assert.equal(retry.earlier.at(-1).body, "report 11");
  assert.equal(retry.current[0].id, message.id);
  assert.equal(retry.current.at(-1).body, "update 29");
  assert.equal(retry.earlier.length + retry.current.length, 24);
  assert.equal(retry.omitted + 24, f.store.listMessages({ groupId: f.groupId, limit: 100 }).messages.length);
});

test("adding a batch with one free slot rolls back the roster, revision and history", t => {
  const f = fixture(t, Array.from({ length: 31 }, (_, i) => `Member ${i}`));
  const before = f.view(), history = f.bodies();
  assert.throws(() => f.store.addMembers({ groupId: f.groupId, expectedRosterRevision: before.group.rosterRevision,
    members: [
      { backendId: "openclaw", agentId: "claw", profileId: null, displayName: "OpenClaw" },
      { backendId: "hermes", agentId: "hermes", profileId: null, displayName: "Hermes" },
    ] }), { code: "GROUP_CHAT_MEMBER_LIMIT" });
  assert.deepEqual(f.view(), before);
  assert.deepEqual(f.bodies(), history);
});

test("member removal retains two active members and stale revisions cannot bypass the minimum", t => {
  const f = fixture(t), revision = f.view().group.rosterRevision;
  f.store.removeMember({ groupId: f.groupId, memberId: f.memberId("程序员"), expectedRosterRevision: revision });
  assert.equal(f.view().members.filter(member => member.state === "active").length, 2);
  assert.equal(f.view().group.rosterRevision, revision + 1);
  const before = f.view(), messages = f.bodies();
  assert.throws(() => f.store.removeMember({ groupId: f.groupId, memberId: f.memberId("写手"), expectedRosterRevision: revision }),
    { code: "GROUP_CHAT_REVISION_CONFLICT" });
  assert.throws(() => f.store.removeMember({ groupId: f.groupId, memberId: f.memberId("写手"), expectedRosterRevision: revision + 1 }),
    { code: "GROUP_CHAT_MEMBER_LIMIT" });
  assert.deepEqual(f.view(), before);
  assert.deepEqual(f.bodies(), messages, "refusal does not append a member-removed notice");
  f.store.close(); f.store.open();
  assert.deepEqual(f.view(), before, "only the successful three-to-two removal is persisted");
});

test("refusing removal from a two-member group leaves the owner's running turn untouched", t => {
  const f = fixture(t, ["Chief", "写手"]);
  f.send("继续当前工作"); const turn = f.claim(); f.run(turn);
  const before = f.view(), opportunity = f.store.getOpportunity(turn.opportunity.id), messages = f.bodies();
  assert.throws(() => f.store.removeMember({ groupId: f.groupId, memberId: turn.member.id,
    expectedRosterRevision: before.group.rosterRevision }), { code: "GROUP_CHAT_MEMBER_LIMIT" });
  assert.deepEqual(f.view(), before, "owner, revision, membership and active turn stay unchanged");
  assert.deepEqual(f.store.getOpportunity(turn.opportunity.id), opportunity, "refusal does not stop the member's execution");
  assert.deepEqual(f.bodies(), messages);
  f.finish(turn, "工作已完成");
  assert.equal(f.bodies().at(-1), "Chief: 工作已完成");
});

test("a full group can replace its owner in one roster transaction", t => {
  const f = fixture(t, Array.from({ length: 32 }, (_, i) => `Member ${i}`));
  f.send("Continue the current work"); const turn = f.claim(); f.run(turn);
  const before = f.view(), history = f.bodies(), opportunity = f.store.getOpportunity(turn.opportunity.id);
  const request = { groupId: f.groupId, ownerScope: before.ownerScope, expectedRosterRevision: before.group.rosterRevision,
    removeMemberIds: [turn.member.id] };
  assert.throws(() => f.store.updateMembers({ ...request, addMembers: [before.members[1]] }), { code: "GROUP_CHAT_MEMBER_DUPLICATE" });
  assert.deepEqual(f.view(), before);
  assert.deepEqual(f.store.getOpportunity(turn.opportunity.id), opportunity, "rollback also restores the original turn");
  assert.deepEqual(f.bodies(), history);

  const addMembers = [{ backendId: "openclaw", agentId: "replacement", profileId: null, displayName: "Replacement" }];
  const result = f.store.updateMembers({ ...request, addMembers });
  const after = f.view();
  assert.deepEqual(result.aborts.map(item => item.id), [turn.opportunity.id]);
  assert.equal(after.members.filter(member => member.state === "active").length, 32);
  assert.equal(after.group.ownerMemberId, before.members[1].id);
  assert.equal(after.group.rosterRevision, before.group.rosterRevision + 2);
  assert.deepEqual(f.bodies(), [...history, "[member_removed]", "[member_added]"]);
  assert.throws(() => f.store.updateMembers({ ...request, addMembers }), { code: "GROUP_CHAT_REVISION_CONFLICT" });
  f.store.close(); f.store.open();
  assert.deepEqual(f.view(), after, "only the complete replacement persists");
});

test("a plain message goes to the owner alone; members speak one at a time", (t) => {
  const f = fixture(t);
  assert.equal(f.view().group.ownerMemberId, f.memberId("Chief"), "first member owns the group without built-in Shoggoth");
  f.send("帮我写一篇博客");
  const owner = f.claim();
  assert.equal(owner.member.displayName, "Chief");
  assert.equal(owner.note, "New user message");
  assert.equal(f.claim(), null, "nobody else speaks while the owner holds the floor");
  f.run(owner);
  f.finish(owner, "我先想想，(pass) 不是这个意思");
  assert.equal(f.claim(), null, "the owner's reply without @ ends the round");
  assert.deepEqual(f.bodies(), ["用户: 帮我写一篇博客", "Chief: 我先想想，(pass) 不是这个意思"]);
});

test("response facts persist with only the final message, including a passed released turn", t => {
  const metadata = { models: ["actual"], modelSource: "reported", usage: { inputTokens: 12, outputTokens: 3 } };
  const f = fixture(t); f.send("请回答"); const first = f.claim(); f.run(first);
  f.store.releaseTurn({ opportunityId: first.opportunity.id, fence: f.fence, reason: "working", text: "先给出这段。" });
  const prior = f.store.listMessages({ groupId: f.groupId, limit: 100 }).messages.at(-1);
  assert.equal(prior.responseMetadata, undefined);
  f.store.completeTurn({ opportunityId: first.opportunity.id, fence: f.fence, status: "completed", text: "先给出这段。", responseMetadata: metadata });
  const after = f.store.listMessages({ groupId: f.groupId, limit: 100 }).messages.at(-1);
  assert.deepEqual(after.responseMetadata, metadata);
  assert.equal(after.id, prior.id); assert.equal(after.seq, prior.seq); assert.equal(after.createdAt, prior.createdAt);
  f.store.close(); f.store.open();
  assert.deepEqual(f.store.listMessages({ groupId: f.groupId, limit: 100 }).messages.at(-1).responseMetadata, metadata);
  f.send("第二问"); const next = f.claim(); f.run(next);
  f.store.completeTurn({ opportunityId: next.opportunity.id, fence: f.fence, status: "completed", text: "第二答", responseMetadata: { ...metadata, privateAccount: "secret" } });
  assert.equal(f.store.listMessages({ groupId: f.groupId, limit: 100 }).messages.at(-1).responseMetadata, undefined);
});

test("@ in a reply inserts the callee next; it sees what was said before it and its place in the order", (t) => {
  const f = fixture(t);
  f.send("帮我写一篇博客");
  const owner = f.claim();
  f.run(owner);
  f.finish(owner, "@写手 先出骨架，@程序员 再说技术栈");
  const writer = f.claim();
  assert.equal(writer.member.displayName, "写手");
  assert.equal(writer.note, "Chief invited you");
  assert.deepEqual(writer.order.map(slot => slot.status), ["posted", "speaking", null]);
  assert.equal(writer.position, 1);
  assert.deepEqual(writer.current.map(message => message.body), ["帮我写一篇博客", "@写手 先出骨架，@程序员 再说技术栈"]);
  f.run(writer);
  f.finish(writer, "骨架三段。@程序员 顺手说下部署方式");
  const coder = f.claim();
  assert.equal(coder.member.displayName, "程序员");
  assert.equal(coder.opportunity.calledBy, f.memberId("写手"), "the waiting slot moved up and now answers the writer");
  assert.deepEqual(coder.order.map(slot => slot.status), ["posted", "posted", "speaking"]);
  f.run(coder);
  f.finish(coder, "(pass)");
  assert.equal(f.claim(), null);
  assert.equal(f.store.listMessages({ groupId: f.groupId }).messages.length, 3, "a pass posts nothing");
});

test("only the owner's @all calls everyone; a plain message allows ten total turns", (t) => {
  const f = fixture(t);
  f.send("开会");
  const owner = f.claim(); f.run(owner); f.finish(owner, "@all 各说一句");
  const a = f.claim(); assert.equal(a.member.displayName, "写手");
  f.run(a); f.finish(a, "@all 我也叫大家");
  const b = f.claim(); assert.equal(b.member.displayName, "程序员", "a member's @all is ignored");
  f.run(b); f.finish(b, "@写手 你再说");
  const again = f.claim(); assert.equal(again.member.displayName, "写手");
  f.run(again); f.finish(again, "@程序员 你也再说");
  const third = f.claim(); assert.equal(third.member.displayName, "程序员");
  f.run(third); f.finish(third, "@写手 再来");
  const names = ["Chief", "写手", "程序员", "写手", "程序员"];
  for (let index = names.length; index < 10; index++) {
    const turn = f.claim();
    assert.ok(turn, "a peer can call a member that has already spoken twice");
    const expected = index % 2 ? "写手" : "程序员";
    assert.equal(turn.member.displayName, expected);
    names.push(turn.member.displayName);
    f.run(turn); f.finish(turn, `@${expected === "写手" ? "程序员" : "写手"} 继续`);
  }
  assert.equal(f.claim(), null, "one opening speaker allows ten total turns");
  assert.equal(names.length, 10);
});

test("a three-member opening allows thirty turns, with ten turns per member including the opening", (t) => {
  const f = fixture(t);
  f.send("@all 开会");
  const names = [];
  const cycle = ["Chief", "写手", "程序员"];
  for (let index = 0; index < 30; index++) {
    const turn = f.claim();
    assert.ok(turn);
    assert.equal(turn.member.displayName, cycle[index % 3]);
    names.push(turn.member.displayName);
    f.run(turn);
    f.finish(turn, `@${cycle[(index + 1) % 3]} 继续`);
  }
  assert.equal(f.claim(), null, "the thirty-first turn is never started");
  for (const name of cycle) assert.equal(names.filter(member => member === name).length, 10);
});

test("new user openings add ten-turn budgets without resetting anyone's per-round count", (t) => {
  const f = fixture(t);
  f.send("开会");
  let turn = f.claim();
  f.run(turn);
  f.send("@Chief 再补充一次");
  f.send("@程序员 也请补充");
  const names = [];
  for (let index = 0; index < 20; index++) {
    if (index) { turn = f.claim(); assert.ok(turn); f.run(turn); }
    assert.equal(turn.member.displayName, index % 2 ? "写手" : "Chief");
    names.push(turn.member.displayName);
    f.finish(turn, `@${index % 2 ? "Chief" : "写手"} 继续`);
  }
  const coder = f.claim();
  assert.equal(coder.member.displayName, "程序员", "the two repeating members have each spoken ten times");
  f.run(coder); f.finish(coder, "@Chief 还要补充吗");
  assert.equal(f.claim(), null, "the extra budget cannot admit an eleventh turn for the owner");
  assert.equal(names.filter(name => name === "Chief").length, 10);
  assert.equal(names.filter(name => name === "写手").length, 10);
});

test("a member that starts working gives up the floor; its result comes back later and the caller answers", (t) => {
  const f = fixture(t);
  f.send("帮我把博客写好");
  const owner = f.claim(); f.run(owner); f.finish(owner, "@写手 写初稿，@程序员 给技术栈");
  const writer = f.claim(); f.run(writer);
  const released = f.store.releaseTurn({ opportunityId: writer.opportunity.id, reason: "working", fence: f.fence, text: "我来写初稿。" });
  assert.equal(released.changed, true);
  const coder = f.claim();
  assert.equal(coder.member.displayName, "程序员", "the next speaker starts while the writer keeps working");
  assert.deepEqual(coder.working.map(item => item.memberId), [f.memberId("写手")]);
  assert.deepEqual(coder.order.map(slot => slot.status), ["posted", "working", "speaking"]);
  f.run(coder); f.finish(coder, "Astro + Tailwind。");
  assert.equal(f.claim(), null, "round is over; the writer is still working in the background");
  f.tick(60_000);
  f.finish(writer, "我来写初稿。\n\n初稿写好了：……");
  const back = f.claim();
  assert.equal(back.member.displayName, "Chief", "the owner asked for the work and answers its result");
  assert.equal(back.note, "写手 finished the work you assigned");
  assert.deepEqual(f.bodies(), ["用户: 帮我把博客写好", "Chief: @写手 写初稿，@程序员 给技术栈", "写手: 我来写初稿。",
    "程序员: Astro + Tailwind。", "写手: 初稿写好了：……"], "the already-posted opening is not repeated");
});

test("work the user asked for directly is left for the user; approvals release the floor", (t) => {
  const f = fixture(t);
  f.send("@程序员 跑一下测试");
  const coder = f.claim(); f.run(coder);
  f.store.releaseTurn({ opportunityId: coder.opportunity.id, reason: "working", fence: f.fence, text: "" });
  f.finish(coder, "测试全过。");
  assert.equal(f.claim(), null, "nobody is asked to answer the user's own request");
  f.send("@写手 改一下标题");
  const writer = f.claim(); f.run(writer);
  const waiting = f.store.markWaiting({ opportunityId: writer.opportunity.id,
    interaction: { request: { requestId: "approve-1", kind: "runtime_approval" } } });
  assert.equal(waiting.changed, true);
  assert.equal(f.view().activeTurns[0].releasedReason, "approval");
  f.send("@Chief 你看看");
  assert.equal(f.claim().member.displayName, "Chief", "the floor is free while the writer waits for approval");
});

test("a member called while still busy answers after its current work, without holding the floor", (t) => {
  const f = fixture(t);
  f.send("@程序员 部署一下");
  const coder = f.claim(); f.run(coder);
  f.store.releaseTurn({ opportunityId: coder.opportunity.id, reason: "working", fence: f.fence, text: "开始部署。" });
  f.send("@Chief 安排一下发布");
  const owner = f.claim(); f.run(owner); f.finish(owner, "@程序员 部署完顺便发个公告");
  assert.equal(f.claim(), null, "the busy coder's new turn waits for its current work");
  assert.equal(f.view().queuedMemberIds[0], f.memberId("程序员"));
  f.finish(coder, "部署好了。");
  const later = f.claim();
  assert.equal(later.member.displayName, "程序员");
  assert.equal(later.opportunity.floor, false, "it does not take the floor back");
  f.run(later); f.finish(later, "公告发了。");
  const back = f.claim();
  assert.equal(back.member.displayName, "Chief", "the owner called it and answers its result");
});

test("a user message during a round joins the round before the next speaker", (t) => {
  const f = fixture(t);
  f.send("@all 各说一句");
  const owner = f.claim(); f.run(owner);
  f.send("@程序员 你先说");
  f.finish(owner, "我先说：好。");
  const next = f.claim();
  assert.equal(next.member.displayName, "程序员", "the user's call moved the coder up");
  assert.equal(next.note, "The user invited you");
  assert.deepEqual(next.current.map(message => message.body), ["@all 各说一句", "@程序员 你先说", "我先说：好。"]);
});

test("a failed owner hands a plain message to the next member; timeouts and stops leave a light line", (t) => {
  const f = fixture(t);
  f.send("在吗");
  const owner = f.claim(); f.run(owner);
  f.finish(owner, null, "failed");
  const next = f.claim();
  assert.equal(next.member.displayName, "写手");
  f.store.requestAbort({ opportunityId: next.opportunity.id, reason: "GROUP_TURN_TIMEOUT" });
  f.run(next); f.finish(next, null, "canceled");
  assert.equal(f.claim(), null, "the fallback happens once");
  assert.deepEqual(f.bodies(), ["用户: 在吗", "[turn_failed]", "[turn_failed]"]);
  f.send("@程序员 跑一下");
  const coder = f.claim(); f.run(coder);
  const { aborts } = f.store.stopMember({ groupId: f.groupId, memberId: coder.member.id });
  assert.equal(aborts.length, 1);
  f.finish(coder, null, "canceled");
  assert.equal(f.bodies().at(-1), "[turn_stopped]");
});

test("member stop releases the floor immediately and freezes already visible text without accepting late output", t => {
  const f = fixture(t); f.send("@all 依次核对");
  const owner = f.claim(), original = f.run(owner);
  const input = { opportunityId: original.id, runId: original.runId, fence: f.fence };
  f.store.syncTurnMessages({ ...input, messages: [{ id: "opening", text: "停止前已经看见的内容", pending: true }] });
  const stopped = f.store.stopMember({ groupId: f.groupId, memberId: owner.member.id });
  assert.equal(stopped.aborts.length, 1);
  assert.equal(f.view().activeTurns.find(turn => turn.memberId === owner.member.id).floor, false);
  assert.equal(f.store.getOpportunity(original.id).state, "running", "runtime cleanup remains tracked, without inventing an exit");
  assert.equal(f.store.getOpportunity(original.id).releasedReason, "stopped");
  assert.equal(f.bodies().at(-1), "[turn_stopped]", "the speech-stop notice is published at acceptance");
  const visible = f.store.listMessages({ groupId: f.groupId, limit: 100 }).messages.find(message => message.author.kind === "member");
  assert.equal(visible.origin.streaming, false);
  f.store.stopMember({ groupId: f.groupId, memberId: owner.member.id });
  assert.equal(f.bodies().filter(body => body === "[turn_stopped]").length, 1, "repeated stop is idempotent");
  const next = f.claim(); assert.equal(next.member.displayName, "写手");
  assert.equal(next.working.some(item => item.memberId === owner.member.id), false, "stopped speech is not described as ongoing work");
  assert.equal(next.order.find(item => item.memberId === owner.member.id).status, "stopped");
  f.store.completeTurn({ ...input, status: "completed", text: "迟到的最终结果", replyMessages: [
    { id: "opening", text: "停止前已经看见的内容加上停止后的增量", pending: false },
    { id: "late", text: "停止后才到的消息", pending: false },
  ] });
  const after = f.store.listMessages({ groupId: f.groupId, limit: 100 }).messages;
  assert.equal(after.find(message => message.id === visible.id).body, visible.body);
  assert.equal(after.filter(message => message.author.kind === "member").length, 1);
  assert.equal(f.bodies().filter(body => body === "[turn_stopped]").length, 1);
});

test("stopping the group clears the queue and aborts background work", (t) => {
  const f = fixture(t);
  f.send("@all 各说一句");
  const owner = f.claim(); f.run(owner);
  f.store.releaseTurn({ opportunityId: owner.opportunity.id, reason: "working", fence: f.fence });
  const writer = f.claim(); f.run(writer);
  const stopped = f.store.stopDiscussion({ groupId: f.groupId });
  assert.deepEqual(stopped.aborts.map(turn => turn.memberId).sort(), [owner.member.id, writer.member.id].sort());
  f.finish(owner, "迟到的话"); f.finish(writer, "也迟到了");
  assert.equal(f.claim(), null);
  assert.deepEqual(f.view().queuedMemberIds, []);
  assert.deepEqual(f.bodies(), ["用户: @all 各说一句"], "stopped turns post nothing");
});

test("a fresh session sees the latest messages including its own; later turns see only others' news", (t) => {
  const f = fixture(t);
  f.send("第一句");
  const owner = f.claim();
  assert.deepEqual(owner.current.map(message => message.body), ["第一句"]);
  f.run(owner); f.finish(owner, "@写手 你说");
  const writer = f.claim(); f.run(writer); f.finish(writer, "@Chief 好的");
  const ownerAgain = f.claim();
  assert.deepEqual(ownerAgain.current.map(message => message.body), ["好的".replace(/^/u, "@Chief ")],
    "the owner's session already has the first line and its own reply");
  assert.equal(ownerAgain.spokeThisRound, true);
});

test("turn_failed persists sanitized upstream failure details and strips secrets, stacks, and grant tokens", (t) => {
  const f = fixture(t);
  f.send("@写手 试试");
  const writer = f.claim(); f.run(writer);
  f.store.completeTurn({
    opportunityId: writer.opportunity.id, fence: f.fence, status: "failed", errorCode: "RUNTIME_TURN_FAILED",
    failure: {
      message: "Authorization: Bearer secret-token-value\nContact alice@example.com /Users/alice/secret.key\nProvider denied\n    at secretFn (/Users/alice/app.js:9:1)",
      httpStatus: 401, upstreamCode: "invalid_api_key", stack: "private stack",
    },
  });
  const failed = f.store.listMessages({ groupId: f.groupId, limit: 20 }).messages
    .find(message => message.system?.eventType === "turn_failed");
  assert.equal(failed.system.errorCode, "RUNTIME_TURN_FAILED");
  assert.equal(failed.system.failure.httpStatus, 401);
  assert.equal(failed.system.failure.upstreamCode, "invalid_api_key");
  assert.equal(JSON.stringify(failed.system.failure).includes("secret-token-value"), false);
  assert.equal(JSON.stringify(failed.system.failure).includes("alice@example.com"), false);
  assert.equal(JSON.stringify(failed.system.failure).includes("secret.key"), false);
  assert.equal(JSON.stringify(failed.system.failure).includes("private stack"), false);
});

test("member removal and group stop release the floor, freeze streaming replies without duplicate turn_stopped, and preserve memberBusy", (t) => {
  const f = fixture(t);
  f.send("@写手 @程序员 依次回答");
  const writer = f.claim(), original = f.run(writer);
  const input = { opportunityId: original.id, runId: original.runId, fence: f.fence };
  f.store.syncTurnMessages({ ...input, messages: [{ id: "partial-1", text: "移除前可见内容", pending: true }] });
  const beforeRevision = f.view().group.messageRevision;
  const removed = f.store.removeMember({ groupId: f.groupId, memberId: writer.member.id,
    expectedRosterRevision: f.view().group.rosterRevision });
  assert.equal(removed.aborts.length, 1);
  assert.equal(removed.aborts[0].released, true);
  assert.equal(removed.aborts[0].releasedReason, "stopped");
  assert.equal(f.store.getOpportunity(original.id).state, "running");
  assert.equal(f.view().activeTurns.find(turn => turn.opportunityId === original.id).floor, false);
  assert.equal(f.bodies().filter(body => body === "[turn_stopped]").length, 0, "removal does not emit duplicate turn_stopped");
  const frozen = f.store.listMessages({ groupId: f.groupId, limit: 100 }).messages.find(m => m.author.kind === "member");
  assert.equal(frozen.origin.streaming, false);
  assert.ok(f.view().group.messageRevision > beforeRevision);
  // Healthy member claims the floor immediately even while removed member's hung run is still running.
  const coder = f.claim();
  assert.equal(coder.member.displayName, "程序员");
  const coderRun = f.run(coder);
  f.store.syncTurnMessages({ opportunityId: coderRun.id, runId: coderRun.runId, fence: f.fence,
    messages: [{ id: "coder-1", text: "全群停止前内容", pending: true }] });
  const stopped = f.store.stopDiscussion({ groupId: f.groupId });
  const coderAbort = stopped.aborts.find(turn => turn.id === coderRun.id);
  assert.equal(coderAbort.released, true);
  assert.equal(coderAbort.releasedReason, "stopped");
  assert.equal(f.store.getOpportunity(coderRun.id).state, "running");
  assert.equal(f.bodies().filter(body => body === "[turn_stopped]").length, 0, "group stop does not emit duplicate turn_stopped");
  const coderMsg = f.store.listMessages({ groupId: f.groupId, limit: 100 }).messages
    .find(m => m.origin?.opportunityId === coderRun.id);
  assert.equal(coderMsg.origin.streaming, false);
  // Next user message can schedule healthy Chief, while still-running coder stays busy.
  f.send("@Chief @程序员 新消息");
  const chief = f.claim();
  assert.equal(chief.member.displayName, "Chief");
  f.run(chief); f.finish(chief, "Chief 回复");
  // Coder is still busy so claimNext puts coder's turn into busy inbox (released: true, state: queued) and does not claim it.
  assert.equal(f.claim(), null);
  assert.equal(f.store.getOpportunity(coderRun.id).state, "running");
  // Once coder's stopped run ends, coder can claim its queued follow-up turn.
  f.finish(coder, "迟到内容");
  const coderNext = f.claim();
  assert.equal(coderNext.member.displayName, "程序员");
});

test("requeue cancels aborted, removed-member, and cancelled-round turns; cancelOrphanedQueuedTurns cleans wedged queues", (t) => {
  const f = fixture(t);
  f.send("@写手 @程序员 讨论");
  const writer = f.claim();
  // Stop discussion before runId is recorded (pre-dispatch abort).
  f.store.stopDiscussion({ groupId: f.groupId });
  assert.equal(f.store.requeue({ opportunityId: writer.opportunity.id }), null);
  assert.equal(f.store.getOpportunity(writer.opportunity.id).state, "cancelled");
  assert.deepEqual(f.view().queuedMemberIds, []);
  // Simulate a pre-existing wedged DB with an unreleased queued turn in a cancelled round.
  f.send("@写手 再试");
  const again = f.claim();
  f.store.stopDiscussion({ groupId: f.groupId });
  const wedged = f.store.getOpportunity(again.opportunity.id);
  Object.assign(wedged, { state: "queued", floor: false, released: false, abortReason: null });
  f.store.db.prepare("UPDATE opportunities SET state='queued', data=? WHERE id=?").run(JSON.stringify(wedged), wedged.id);
  assert.deepEqual(f.view().queuedMemberIds, [again.member.id]);
  const cleaned = f.store.cancelOrphanedQueuedTurns();
  assert.deepEqual(cleaned, [f.groupId]);
  assert.equal(f.store.getOpportunity(wedged.id).state, "cancelled");
  assert.deepEqual(f.view().queuedMemberIds, []);
});

test("bindSession with opportunityId atomically writes turn.sessionKey without clearing freshSession", (t) => {
  const f = fixture(t);
  f.send("@写手 第一轮");
  const writer = f.claim();
  assert.equal(writer.opportunity.sessionKey, null);
  assert.equal(writer.opportunity.freshSession, true);
  f.store.bindSession({ groupId: f.groupId, memberId: writer.member.id, sessionKey: "session-first",
    opportunityId: writer.opportunity.id, fence: f.fence });
  const updated = f.store.getOpportunity(writer.opportunity.id);
  assert.equal(updated.sessionKey, "session-first");
  assert.equal(updated.freshSession, true);
  assert.equal(f.store.getDiscussionBinding(f.groupId, writer.member.id).sessionKey, "session-first");
});

test("completeTurn preserves result recovery.since and allows explicit failure to trigger ownerFallback", (t) => {
  const f = fixture(t);
  f.send("普通消息");
  const owner = f.claim(); f.run(owner);
  f.finish(owner, "   ", "completed");
  const firstRecovery = f.store.getOpportunity(owner.opportunity.id).recovery;
  assert.equal(firstRecovery.type, "result");
  assert.equal(firstRecovery.reason, "GROUP_TURN_RESULT_EMPTY");
  f.tick(30_000);
  f.finish(owner, "", "completed");
  assert.equal(f.store.getOpportunity(owner.opportunity.id).recovery.since, firstRecovery.since,
    "repeated empty completion does not reset recovery.since");
  f.store.completeTurn({ opportunityId: owner.opportunity.id, fence: f.fence, status: "failed",
    errorCode: "GROUP_TURN_RESULT_EMPTY" });
  const failed = f.store.getOpportunity(owner.opportunity.id);
  assert.equal(failed.state, "failed");
  assert.equal(failed.errorCode, "GROUP_TURN_RESULT_EMPTY");
  assert.equal(failed.recovery, null);
  const fallback = f.claim();
  assert.equal(fallback.member.displayName, "写手", "explicit failure triggers owner fallback");
});

