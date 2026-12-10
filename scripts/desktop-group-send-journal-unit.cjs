#!/usr/bin/env node
"use strict";
const assert = require("node:assert/strict"), fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { DesktopGroupSendJournalStore } = require("../app/desktop-group-send-journal-store");
const { CHANNEL, registerDesktopGroupSendJournalIpc } = require("../app/desktop-group-send-journal-ipc");
const tests = [], test = (name, run) => tests.push({ name, run });
const compose = text => ({ text, mentionIds: [], replyTo: null, replyTask: null, requestRef: null, newRequest: false, summaryMemberId: "", files: [] });
const input = (id = "original") => ({ clientMessageId: id, ownerScope: "owner", body: "A", mentions: [], expectedPolicyVersion: 1 });
const scope = { ownerScope: "owner", groupId: "g" };
// Same quote snapshot the group composer saves (GroupChatPanel), after the bridge's JSON copy.
const quoteOf = message => JSON.parse(JSON.stringify({ id: message.id, groupId: message.groupId, seq: message.seq, threadId: message.threadId,
  author: message.author, body: message.body, mentions: message.mentions, createdAt: message.createdAt, origin: message.origin, attachments: message.attachments }));
async function fixture(options = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "shoggoth-group-native-journal-"))); fs.chmodSync(root, 0o700);
  const store = new DesktopGroupSendJournalStore({ userDataRoot: root, ...options }); await store.open();
  const save = (text, revision = 1, expectedStorageRevision = 0) => store.saveComposer({ ...scope, draftId: "draft", revision, composer: compose(text), expectedStorageRevision });
  const prepare = draft => store.prepare({ ...scope, inputSnapshot: input(), draft });
  return { root, store, save, prepare, file: path.join(root,"group-send-journal/journal.json"), async cleanup() { await store.close(); fs.rmSync(root,{recursive:true,force:true}); } };
}
test("recipient locks survive native storage and old ACKs preserve a changed recipient", async () => {
  const f = await fixture(); let reopened;
  try {
    const original = { ...compose("same text"), sendTarget: { target: { kind: "member", memberId: "b" }, manual: true, afterSeq: null } };
    const saved = await f.store.saveComposer({ ...scope, draftId: "target", revision: 1, composer: original, expectedStorageRevision: 0 });
    const record = await f.store.prepare({ ...scope, draft: saved, inputSnapshot: { ...input(), body: original.text, mentions: ["b"] } });
    const changed = { ...original, sendTarget: { target: { kind: "all" }, manual: true, afterSeq: null } };
    await f.store.saveComposer({ ...scope, draftId: "target", revision: 2, composer: changed, expectedStorageRevision: saved.storageRevision });
    await f.store.accepted({ record, message: { id: "ack", groupId: "g", seq: 5 }, discussionId: "d" });
    await f.store.close(); reopened = new DesktopGroupSendJournalStore({ userDataRoot: f.root }); await reopened.open();
    assert.deepEqual((await reopened.read(scope)).draft.composer, changed);
    assert.deepEqual((await reopened.read(scope)).sends[0].inputSnapshot.mentions, ["b"], "retry/lookup keeps the original recipient");
    for (const lock of [{ target: { kind: "owner" }, manual: false, afterSeq: 5 }, { target: { kind: "all" }, manual: true, afterSeq: null }, null]) {
      const row = await reopened.saveComposer({ ...scope, draftId: `valid-${JSON.stringify(lock)}`, revision: 1,
        composer: { ...compose("saved"), sendTarget: lock }, expectedStorageRevision: 0 });
      assert.deepEqual(row.composer.sendTarget, lock);
    }
    for (const lock of [{}, { target: { kind: "member" }, manual: true, afterSeq: null },
      { target: { kind: "owner", memberId: "b" }, manual: true, afterSeq: null },
      { target: { kind: "all" }, manual: "yes", afterSeq: null },
      { target: { kind: "owner" }, manual: false, afterSeq: -1 }]) {
      assert.throws(() => reopened.saveComposer({ ...scope, draftId: "invalid", revision: 1,
        composer: { ...compose("saved"), sendTarget: lock }, expectedStorageRevision: 0 }), { code: "GROUP_JOURNAL_INVALID" });
    }
    const legacy = await reopened.saveComposer({ ...scope, draftId: "legacy", revision: 1, composer: compose("old draft"), expectedStorageRevision: 0 });
    assert.equal(Object.hasOwn(legacy.composer, "sendTarget"), false, "legacy composer fields remain valid");
  } finally { await reopened?.close(); await f.cleanup(); }
});
test("selected inline mentions survive reopening and stay attached to the original send draft", async () => {
  const f = await fixture(); let reopened;
  try {
    const text = "say @b and @Everyone";
    const composer = { ...compose(text), excerptRefs: [{ id: "selected-passage", comment: "Compare the two proposals" }], mentionIds: ["b"], mentionSpans: [
      { start: 4, end: 6, memberId: "b" }, { start: 11, end: text.length, memberId: null },
    ] };
    const draft = await f.store.saveComposer({ ...scope, draftId: "mentions", revision: 1, composer, expectedStorageRevision: 0 });
    await f.store.prepare({ ...scope, draft, inputSnapshot: { ...input(), body: text, mentions: ["b"] } });
    await f.store.close(); reopened = new DesktopGroupSendJournalStore({ userDataRoot: f.root }); await reopened.open();
    const saved = await reopened.read(scope);
    assert.deepEqual(saved.draft.composer, composer);
    assert.deepEqual(saved.sends[0].composerSnapshot.mentionSpans, composer.mentionSpans);
    assert.deepEqual(saved.sends[0].composerSnapshot.excerptRefs, composer.excerptRefs);
    const overlapping = { ...composer, mentionSpans: [...composer.mentionSpans, composer.mentionSpans[0]] };
    assert.throws(() => reopened.saveComposer({ ...scope, draftId: "invalid", revision: 1, composer: overlapping,
      expectedStorageRevision: 0 }), { code: "GROUP_JOURNAL_INVALID" });
  } finally { await reopened?.close(); await f.cleanup(); }
});
test("quoted member replies keep their origin, including late results, through native draft persistence", async () => {
  const { createFixture } = require("./fixtures/group-store-fixture.cjs");
  const cleanups = [], group = createFixture({ after: callback => cleanups.push(callback) });
  const f = await fixture(); let reopened;
  try {
    group.send("请给出一条固定结论。", { mentionMemberIds: [group.roster[1].id] });
    const claim = group.store.claimNext(group.groupId, group.fence);
    group.store.bindSession({ groupId: group.groupId, memberId: claim.member.id, sessionKey: "session-quote", fence: group.fence });
    group.store.recordRun({ opportunityId: claim.opportunity.id, runId: "run-quote", sessionKey: "session-quote", fence: group.fence });
    group.store.releaseTurn({ opportunityId: claim.opportunity.id, fence: group.fence, reason: "working" });
    group.store.completeTurn({ opportunityId: claim.opportunity.id, fence: group.fence, status: "completed", text: "固定结论：2+2=4。" });
    const history = await group.service.handle("group.history", { groupId: group.groupId, afterSeq: null, beforeSeq: null, limit: 50 });
    const message = history.messages.find(row => row.author.kind === "member");
    assert.equal(message.origin.late, true, "a result finished after giving up the floor is a late result");
    const value = { ...compose("引用这条结果补充。"), replyTo: quoteOf(message) };
    const saved = await f.store.saveComposer({ ...scope, draftId: "quote", revision: 1, composer: value, expectedStorageRevision: 0 });
    assert.deepEqual(saved.composer.replyTo.origin, message.origin);
    await f.store.close(); reopened = new DesktopGroupSendJournalStore({ userDataRoot: f.root }); await reopened.open();
    assert.deepEqual((await reopened.read(scope)).draft.composer.replyTo.origin, message.origin);
    for (const origin of [{ ...message.origin, late: "true" }, { ...message.origin, partial: 1 }, { ...message.origin, requestRevision: 0 }, { ...message.origin, credential: "refused" }]) {
      assert.throws(() => reopened.saveComposer({ ...scope, draftId: "bad", revision: 1, composer: { ...value, replyTo: { ...value.replyTo, origin } }, expectedStorageRevision: 0 }), { code: "GROUP_JOURNAL_INVALID" });
    }
  } finally { await reopened?.close(); await f.cleanup(); for (const cleanup of cleanups.reverse()) await cleanup(); }
});
test("quoting a member's streamed reply saves the draft and asks that member, not the owner", async () => {
  const { createFixture } = require("./fixtures/group-store-fixture.cjs");
  const cleanups = [], group = createFixture({ after: callback => cleanups.push(callback) });
  const f = await fixture();
  try {
    const owner = group.view().group.ownerMemberId, b = group.roster.find(member => member.id !== owner);
    group.send("B 来负责这件事。", { mentionMemberIds: [b.id] });
    const claim = group.store.claimNext(group.groupId, group.fence);
    assert.equal(claim.member.id, b.id);
    group.store.bindSession({ groupId: group.groupId, memberId: b.id, sessionKey: "session-b", fence: group.fence });
    group.store.recordRun({ opportunityId: claim.opportunity.id, runId: "run-b", sessionKey: "session-b", fence: group.fence });
    const question = "收到。想确认一下：截止时间是哪天？";
    group.store.syncTurnMessages({ opportunityId: claim.opportunity.id, fence: group.fence, runId: "run-b", messages: [{ id: "item-b", text: question, pending: true }] });
    group.store.completeTurn({ opportunityId: claim.opportunity.id, fence: group.fence, status: "completed", text: question });
    const history = await group.service.handle("group.history", { groupId: group.groupId, afterSeq: null, beforeSeq: null, limit: 50 });
    const message = history.messages.find(row => row.author.kind === "member" && row.author.memberId === b.id);
    assert.equal(message.origin.textItemId, "item-b", "live member replies carry their text item identity");
    assert.equal(message.origin.streaming, false);
    const value = { ...compose("周五。"), replyTo: quoteOf(message) };
    const saved = await f.store.saveComposer({ ...scope, draftId: "quote-b", revision: 1, composer: value, expectedStorageRevision: 0 });
    assert.deepEqual(saved.composer.replyTo.origin, message.origin);
    for (const origin of [{ ...message.origin, textItemId: "" }, { ...message.origin, textItemId: 7 }, { ...message.origin, streaming: "false" }]) {
      assert.throws(() => f.store.saveComposer({ ...scope, draftId: "bad", revision: 1, composer: { ...value, replyTo: { ...value.replyTo, origin } }, expectedStorageRevision: 0 }), { code: "GROUP_JOURNAL_INVALID" });
    }
    group.send("周五。", { replyToSeq: message.seq });
    assert.equal(group.store.claimNext(group.groupId, group.fence).member.id, b.id, "a quote without @ goes to the quoted member");
  } finally { await f.cleanup(); for (const cleanup of cleanups.reverse()) await cleanup(); }
});
for (const source of ["cron", "watch"]) {
  test(`quoting a ${source} delivery survives reopening and sends once to the publishing member`, async () => {
    const { createFixture } = require("./fixtures/group-store-fixture.cjs");
    const cleanups = [], group = createFixture({ after: callback => cleanups.push(callback) });
    const f = await fixture();
    let reopened;
    try {
      const member = group.roster.find(row => row.id !== group.view().group.ownerMemberId);
      const scope = { groupId: group.groupId, ownerScope: group.store.getOwnerScope() };
      const target = { ...scope, memberId: member.id, profileId: member.profileId };
      const text = "Today's report";
      if (source === "cron") group.store.publishCronReply({ target, profileId: member.profileId, jobId: "job", runId: "run", text });
      else group.store.publishWatchReply({ target, watchId: "watch", eventId: "event", text });
      const history = await group.service.handle("group.history", { groupId: group.groupId, limit: 50 });
      const message = history.messages.find(row => row.body === text);
      const reply = { ...compose("Stop tracking this."), replyTo: quoteOf(message) };
      const save = { ...scope, draftId: "quote", revision: 1, expectedStorageRevision: 0, composer: reply };
      for (const key of source === "cron" ? ["cronJobId"] : ["watchId", "watchEventId"]) {
        assert.throws(() => f.store.saveComposer({ ...save, composer: { ...reply, replyTo: {
          ...reply.replyTo, origin: { ...message.origin, [key]: 42 },
        } } }), { code: "GROUP_JOURNAL_INVALID" });
      }
      const draft = await f.store.saveComposer(save);
      await f.store.prepare({ ...scope, draft, inputSnapshot: { ...input(), ownerScope: scope.ownerScope,
        body: reply.text, replyTo: message.seq, attachments: [] } });
      await f.store.close();
      reopened = new DesktopGroupSendJournalStore({ userDataRoot: f.root });
      await reopened.open();
      const saved = await reopened.read(scope);
      assert.deepEqual(saved.draft.composer.replyTo.origin, message.origin);
      const [record] = saved.sends;
      const submit = () => group.service.handle("group.send", { groupId: group.groupId, ...record.inputSnapshot });
      const sent = await submit();
      assert.equal(sent.message.replyTo.messageId, message.id);
      assert.equal((await submit()).duplicate, true);
      const { id, groupId, seq } = sent.message;
      await reopened.accepted({ record, message: { id, groupId, seq }, discussionId: sent.discussionId });
      assert.equal((await reopened.read(scope)).sends[0].phase, "observed");
      assert.equal(group.store.claimNext(group.groupId, group.fence).member.id, member.id);
    } finally { await reopened?.close(); await f.cleanup(); for (const cleanup of cleanups.reverse()) await cleanup(); }
  });
}
test("private durable frozen payload, close/reopen and multiwindow CAS", async () => {
  const f = await fixture(); try {
    const draft = await f.save("A"); const payload = input(); const preparing = f.store.prepare({ ...scope, inputSnapshot: payload, draft }); payload.mentions.push("mutated");
    const original = await preparing; assert.deepEqual(original.inputSnapshot.mentions, []);
    const race = await Promise.allSettled([f.save("B one",2,draft.storageRevision),f.save("B two",2,draft.storageRevision)]);
    assert.equal(race.filter(row=>row.status==="fulfilled").length,1); assert.equal(race.find(row=>row.status==="rejected").reason.code,"GROUP_DRAFT_CONFLICT");
    assert.equal(fs.statSync(path.dirname(f.file)).mode&0o7777,0o700); assert.equal(fs.statSync(f.file).mode&0o7777,0o600);
    await f.store.close(); const next = new DesktopGroupSendJournalStore({userDataRoot:f.root});await next.open();
    const recovered = await next.read(scope);assert.equal(recovered.sends[0].clientMessageId,"original");assert.match(recovered.draft.composer.text,/^B (one|two)$/);await next.close();
  }finally{await f.cleanup()}
});
test("oversized local attachments keep their reference in the persisted group draft and send", async () => {
  const f = await fixture(); let reopened;
  try {
    const attachment = { id: "local-attachment", name: "large.pdf", mimeType: "application/pdf", size: 50 * 1024 * 1024 + 1, local: true };
    const composer = { ...compose(""), files: [{ id: attachment.id, name: attachment.name, status: "ready", attachment }] };
    const draft = await f.store.saveComposer({ ...scope, draftId: "local-draft", revision: 1, composer, expectedStorageRevision: 0 });
    const record = await f.store.prepare({ ...scope, draft, inputSnapshot: { ...input(), body: "", attachments: [attachment] } });
    await f.store.close(); reopened = new DesktopGroupSendJournalStore({ userDataRoot: f.root }); await reopened.open();
    const saved = await reopened.read(scope);
    assert.deepEqual(saved.draft.composer.files[0].attachment, attachment);
    assert.deepEqual(saved.sends[0].inputSnapshot.attachments, [attachment]);
    assert.equal(saved.sends[0].payloadDigest, record.payloadDigest);
    assert.throws(() => reopened.prepare({ ...scope, draft, inputSnapshot: { ...input(), attachments: [{ ...attachment, path: "/private/file.pdf" }] } }),
      { code: "GROUP_JOURNAL_INVALID" });
  } finally { await reopened?.close(); await f.cleanup(); }
});
test("exact acceptance keeps later draft and late errors cannot downgrade confirmation", async()=>{
  const f=await fixture();try{const draft=await f.save("A"),record=await f.prepare(draft);await f.save("B",2,draft.storageRevision);
    await assert.rejects(f.store.accepted({record,message:{id:"wrong",groupId:"other",seq:2},discussionId:"d"}),{code:"GROUP_SEND_LOOKUP_IDENTITY_MISMATCH"});
    const accepted=await f.store.accepted({record,message:{id:"canonical",groupId:"g",seq:2},discussionId:"d"});assert.equal(accepted.draft.composer.text,"B");
    const late=await f.store.update({record,patch:{phase:"needs_verification",lastError:"late"}});assert.equal(late.phase,"observed");assert.equal(late.acceptedMessageId,"canonical");
    await assert.rejects(f.store.prepare({...scope,inputSnapshot:{...input(),body:"changed"},draft}),{code:"GROUP_SEND_PAYLOAD_CONFLICT"});
  }finally{await f.cleanup()}
});
test("a detached new-request snapshot never replaces the current composer on recovery",async()=>{
  const f=await fixture();try{const current=await f.save("draft B"),detached=await f.store.saveComposer({...scope,draftId:"fork",revision:0,composer:compose("original A"),expectedStorageRevision:0,detached:true});
    const fork=await f.store.prepare({...scope,inputSnapshot:{...input("fork-id"),body:"original A",requestMode:"new"},draft:detached});
    assert.equal((await f.store.read(scope)).draft.draftId,current.draftId);await f.store.close();
    const next=new DesktopGroupSendJournalStore({userDataRoot:f.root});try{await next.open();assert.equal((await next.read(scope)).draft.composer.text,"draft B");
      await next.accepted({record:fork,message:{id:"fork-message",groupId:"g",seq:4},discussionId:"new-discussion"});assert.equal((await next.read(scope)).draft.composer.text,"draft B");
    }finally{await next.close()}
  }finally{await f.cleanup()}
});
test("bounded storage retains originals and ENOSPC before commit preserves input",async()=>{
  const fileSystem=Object.create(fs);let fail=false;fileSystem.writeSync=(...args)=>{if(fail)throw Object.assign(Error("full"),{code:"ENOSPC"});return fs.writeSync(...args)};
  const f=await fixture({fs:fileSystem,limits:{records:1}});try{const draft=await f.save("A");await f.prepare(draft);const original=fs.readFileSync(f.file);
    await assert.rejects(f.store.prepare({...scope,inputSnapshot:input("second"),draft}),{code:"GROUP_JOURNAL_FULL"});assert.deepEqual(fs.readFileSync(f.file),original);
    fail=true;await assert.rejects(f.save("B",2,draft.storageRevision),{code:"GROUP_JOURNAL_WRITE_FAILED"});fail=false;
    assert.equal((await f.store.read(scope)).draft.composer.text,"A");assert.deepEqual(fs.readFileSync(f.file),original);
  }finally{await f.cleanup()}
});
test("replacement/uncertain write fences later operations and independent reopen revalidates disk",async()=>{
  const fileSystem=Object.create(fs);let uncertain=false;fileSystem.renameSync=(...args)=>{const result=fs.renameSync(...args);if(uncertain)throw Object.assign(Error("post rename failure"),{code:"EIO"});return result};
  const f=await fixture({fs:fileSystem});try{const draft=await f.save("A");uncertain=true;await assert.rejects(f.save("B",2,draft.storageRevision),{code:"GROUP_JOURNAL_COMMIT_UNKNOWN"});
    await assert.rejects(f.store.read(scope),{code:"GROUP_JOURNAL_UNAVAILABLE"});await f.store.close();uncertain=false;
    const next=new DesktopGroupSendJournalStore({userDataRoot:f.root});await next.open();assert.equal((await next.read(scope)).draft.composer.text,"B");await next.close();
  }finally{await f.cleanup()}
});
test("single writer, symlink and malformed metadata refuse unsafe storage",async()=>{
  const f=await fixture();try{const overlap=new DesktopGroupSendJournalStore({userDataRoot:f.root});await assert.rejects(overlap.open(),{code:"GROUP_JOURNAL_ALREADY_OPEN"});await overlap.close();
    assert.throws(()=>f.store.saveComposer({...scope,draftId:"d",revision:1,composer:{...compose("A"),credential:"hidden"},expectedStorageRevision:0}),{code:"GROUP_JOURNAL_INVALID"});
    const file=fs.readFileSync(f.file);await f.store.close();fs.unlinkSync(f.file);const outside=path.join(f.root,"external.json");fs.writeFileSync(outside,file,{mode:0o600});fs.symlinkSync(outside,f.file);
    const next=new DesktopGroupSendJournalStore({userDataRoot:f.root});await assert.rejects(next.open(),{code:"GROUP_JOURNAL_UNSAFE_PATH"});await next.close();assert.deepEqual(fs.readFileSync(outside),file);
  }finally{await f.cleanup()}
});
test("legacy adoption preserves original IDs, requires fresh verification and cannot replace Main's newer draft",async()=>{
  const f=await fixture();try{const draft=await f.save("A"),record=await f.prepare(draft);await f.store.close();
    const otherRoot=fs.realpathSync(fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),"shoggoth-group-journal-import-"))),other=new DesktopGroupSendJournalStore({userDataRoot:otherRoot});
    try{await other.open();await other.importLegacy({sends:[record],drafts:[draft]});assert.equal((await other.read(scope)).sends[0].phase,"needs_verification");
      const saved=await other.saveComposer({...scope,draftId:"draft",revision:2,composer:compose("B"),expectedStorageRevision:draft.storageRevision});await other.importLegacy({sends:[record],drafts:[draft]});assert.equal((await other.read(scope)).draft.storageRevision,saved.storageRevision);
    }finally{await other.close();fs.rmSync(otherRoot,{recursive:true,force:true})}
  }finally{await f.cleanup()}
});
test("corrupt Main records retain scoped original text through a read-only recovery IPC", async () => {
  const f = await fixture(); let damaged, registration;
  try {
    const snapshot = await f.save("draft B"), record = await f.prepare(snapshot); await f.store.close();
    const state = JSON.parse(fs.readFileSync(f.file, "utf8")); state.sends[0].phase = "broken";
    state.sends.push({ ...record, ownerScope: "foreign", key: JSON.stringify(["foreign", "g", record.clientMessageId]), inputSnapshot: { ...record.inputSnapshot, body: "foreign-only-text" } });
    fs.writeFileSync(f.file, JSON.stringify(state) + "\n", { mode: 0o600 }); const original = fs.readFileSync(f.file);
    damaged = new DesktopGroupSendJournalStore({ userDataRoot: f.root }); await assert.rejects(damaged.open(), { code: "GROUP_JOURNAL_CORRUPT" });
    const handlers = new Map(), notifications = [], frame = { url: "http://127.0.0.1:4999/" };
    const webContents = { mainFrame: frame, isDestroyed: () => false, send: (...args) => notifications.push(args) };
    const window = { webContents, isDestroyed: () => false }, event = { sender: webContents, senderFrame: frame };
    registration = registerDesktopGroupSendJournalIpc({ ipcMain: { handle: (name, fn) => handlers.set(name, fn), removeHandler: name => handlers.delete(name) },
      getMainWindow: () => window, getUiOrigin: () => frame.url, getAuthorityScope: async () => "owner", lookupSend: () => { throw Error("unexpected lookup"); },
      getStore: async ({ readonlyRecovery } = {}) => { if (!readonlyRecovery) throw Object.assign(Error("corrupt"), { code: "GROUP_JOURNAL_CORRUPT" }); return damaged; } });
    const invoke = value => handlers.get(CHANNEL)(event, { method: "recover", value });
    const result = await invoke({ ...scope, offset: 0, snapshotDigest: null }); assert.equal(result.ok, true);
    assert.equal(result.value.readOnly, true); assert.deepEqual(result.value.items.map(item => item.text), ["A", "draft B"]);
    assert.equal(result.value.items.every(item => item.unverified === true && !("inputSnapshot" in item) && !("attachmentRefs" in item)), true);
    assert.doesNotMatch(JSON.stringify(result.value), /foreign-only-text/); assert.equal(notifications.length, 0);
    assert.equal((await invoke({ ...scope, ownerScope: "foreign", offset: 0, snapshotDigest: null })).error.code, "GROUP_JOURNAL_OWNER_CHANGED");
    assert.equal((await invoke({ ...scope, offset: 0, snapshotDigest: null, repair: true })).error.code, "GROUP_JOURNAL_INVALID");
    await assert.rejects(damaged.read(scope), { code: "GROUP_JOURNAL_UNAVAILABLE" });
    assert.equal(damaged.mode, "failed"); assert.deepEqual(fs.readFileSync(f.file), original);
  } finally { registration?.dispose(); await damaged?.close(); await f.cleanup(); }
});
test("recovery pages bind the unchanged private original and never parse a damaged JSON prefix", async () => {
  const f = await fixture(); let damaged;
  try {
    const draft = await f.save("saved"), record = await f.prepare(draft); await f.store.close();
    const state = JSON.parse(fs.readFileSync(f.file, "utf8"));
    state.sends = Array.from({ length: 25 }, (_, i) => ({ ...record, clientMessageId: "original-" + i, key: JSON.stringify(["owner", "g", "original-" + i]), phase: "broken", inputSnapshot: { ...record.inputSnapshot, body: "text " + i } }));
    fs.writeFileSync(f.file, JSON.stringify(state) + "\n"); damaged = new DesktopGroupSendJournalStore({ userDataRoot: f.root });
    await assert.rejects(damaged.open(), { code: "GROUP_JOURNAL_CORRUPT" });
    const first = await damaged.recover({ ...scope, offset: 0, snapshotDigest: null }); assert.equal(first.items.length, 20); assert.equal(first.nextOffset, 20);
    const second = await damaged.recover({ ...scope, offset: first.nextOffset, snapshotDigest: first.snapshotDigest }); assert.equal(second.items.length, 6); assert.equal(second.hasMore, false);
    state.sends[0].inputSnapshot.body = "changed source"; fs.writeFileSync(f.file, JSON.stringify(state) + "\n");
    await assert.rejects(damaged.recover({ ...scope, offset: first.nextOffset, snapshotDigest: first.snapshotDigest }), { code: "GROUP_JOURNAL_RECOVERY_CHANGED" });
    const malformed = Buffer.from('{"version":1,"sends":[{"body":"cannot trust a JSON prefix"}'); fs.writeFileSync(f.file, malformed);
    await assert.rejects(damaged.recover({ ...scope, offset: 0, snapshotDigest: null }), { code: "GROUP_JOURNAL_RECOVERY_UNAVAILABLE" }); assert.deepEqual(fs.readFileSync(f.file), malformed);
    fs.unlinkSync(f.file); const other = path.join(f.root, "outside.json"); fs.writeFileSync(other, JSON.stringify(state), { mode: 0o600 }); fs.symlinkSync(other, f.file);
    await assert.rejects(damaged.recover({ ...scope, offset: 0, snapshotDigest: null }), { code: "GROUP_JOURNAL_UNSAFE_PATH" });
  } finally { await damaged?.close(); await f.cleanup(); }
});
test("IPC verifies exact main frame, current authority and accepted receipts through readonly lookup",async()=>{
  const f=await fixture(),handlers=new Map(),calls=[];let owner="owner",found=false,origin="http://127.0.0.1:4999/",alive=true;
  const frame={url:origin},webContents={mainFrame:frame,isDestroyed:()=>!alive,send:()=>{}},window={webContents,isDestroyed:()=>!alive},event={sender:webContents,senderFrame:frame};
  const ipc=registerDesktopGroupSendJournalIpc({ipcMain:{handle:(key,value)=>handlers.set(key,value),removeHandler:key=>handlers.delete(key)},getMainWindow:()=>window,getUiOrigin:()=>origin,getStore:()=>f.store,
    getAuthorityScope:async()=>{calls.push("scope readonly");return owner},lookupSend:async request=>{calls.push("lookup readonly");return found?{status:"found",ownerScope:"owner",groupId:"g",clientMessageId:request.clientMessageId,payloadMatches:true,payloadDigest:request.payloadDigest,message:{id:"canonical",groupId:"g",seq:3,author:{kind:"user"}},discussionId:"d"}:{status:"not_found"}}});
  const invoke=(method,value,caller=event)=>handlers.get(CHANNEL)(caller,{method,value});
  try{const snapshot=(await invoke("saveComposer",{...scope,draftId:"draft",revision:1,composer:compose("A"),expectedStorageRevision:0})).value;
    const record=(await invoke("prepare",{...scope,inputSnapshot:input(),draft:snapshot})).value;const before=fs.readFileSync(f.file);
    const untrusted=await invoke("read",scope,{...event,senderFrame:{url:origin}});assert.equal(untrusted.error.code,"GROUP_JOURNAL_CALLER_REQUIRED");
    assert.equal((await invoke("update",{record,patch:{phase:"observed"}})).error.code,"GROUP_JOURNAL_INVALID");
    assert.equal((await invoke("accepted",{record,message:{id:"forged",groupId:"g",seq:999},discussionId:"fake"})).error.code,"GROUP_SEND_LOOKUP_UNVERIFIED");assert.deepEqual(fs.readFileSync(f.file),before);
    found=true;const accepted=await invoke("accepted",{record,message:{id:"forged",groupId:"g",seq:999},discussionId:"fake"});assert.equal(accepted.value.record.acceptedMessageId,"canonical");assert.equal(accepted.value.draft.composer.text,"");
    owner="other-owner";assert.equal((await invoke("read",scope)).error.code,"GROUP_JOURNAL_OWNER_CHANGED");
    frame.url="https://external.invalid/";assert.equal((await invoke("read",scope)).error.code,"GROUP_JOURNAL_CALLER_REQUIRED");assert.equal(calls.every(value=>value.endsWith("readonly")),true);
  }finally{ipc.dispose();await f.cleanup()}
});
test("bounded storage evicts oldest terminal records at MAX_SENDS=1000 in deterministic order", async () => {
  const { groupSendPayloadDigest } = require("../app/group-send-payload");
  const f = await fixture();
  let reopened;
  try {
    const savedDraft = await f.save("active draft");
    await f.store.close();
    const baseTime = Date.now() - 60_000;
    const makeRecord = (id, { phase = "observed", createdAt, lastCheckedAt }) => {
      const inp = input(id);
      return {
        journalVersion: 1, key: JSON.stringify([scope.ownerScope, scope.groupId, id]),
        ownerScope: scope.ownerScope, groupId: scope.groupId, clientMessageId: id,
        payloadDigest: groupSendPayloadDigest({ groupId: scope.groupId, ...inp }),
        inputSnapshot: inp, draftId: savedDraft.draftId, draftRevision: savedDraft.revision,
        composerSnapshot: savedDraft.composer, attachmentRefs: [], phase, revision: 2,
        createdAt, lastCheckedAt, lastError: null,
        acceptedMessageId: phase === "observed" ? `msg-${id}` : null,
        acceptedSeq: phase === "observed" ? 1 : null, discussionId: null,
      };
    };
    // Seed 1000 terminal records with deterministic tie-break ordering:
    // 1) tie-a and tie-b share lastCheckedAt and createdAt -> tie-a evicted first (key asc)
    // 2) created-older has same lastCheckedAt as tie-a/tie-b but smaller createdAt -> evicted even earlier
    // 3) rejected-null has lastCheckedAt: null, createdAt even older -> evicted very first
    const sends = [
      makeRecord("tie-b", { phase: "observed", createdAt: baseTime + 10, lastCheckedAt: baseTime + 50 }),
      makeRecord("tie-a", { phase: "observed", createdAt: baseTime + 10, lastCheckedAt: baseTime + 50 }),
      makeRecord("created-older", { phase: "observed", createdAt: baseTime + 5, lastCheckedAt: baseTime + 50 }),
      makeRecord("rejected-null", { phase: "rejected", createdAt: baseTime + 1, lastCheckedAt: null }),
    ];
    for (let i = 4; i < 1000; i++) {
      sends.push(makeRecord(`term-${String(i).padStart(4, "0")}`, { phase: "observed", createdAt: baseTime + 100 + i, lastCheckedAt: baseTime + 100 + i }));
    }
    const state = JSON.parse(fs.readFileSync(f.file, "utf8"));
    state.sends = sends;
    fs.writeFileSync(f.file, `${JSON.stringify(state)}\n`, { mode: 0o600 });

    reopened = new DesktopGroupSendJournalStore({ userDataRoot: f.root });
    await reopened.open();
    assert.equal((await reopened.read(scope)).sends.length, 1000);

    // Prepare 3 new sends: should evict rejected-null, created-older, tie-a in exact order, keeping tie-b.
    for (const id of ["new-1", "new-2", "new-3"]) {
      const prepared = await reopened.prepare({ ...scope, inputSnapshot: input(id), draft: savedDraft });
      assert.equal(prepared.clientMessageId, id);
    }
    const after = await reopened.read(scope);
    assert.equal(after.sends.length, 1000);
    const ids = new Set(after.sends.map(row => row.clientMessageId));
    assert.equal(ids.has("rejected-null"), false, "oldest terminal (lastCheckedAt ?? createdAt) evicted first");
    assert.equal(ids.has("created-older"), false, "createdAt tie-breaker evicted second");
    assert.equal(ids.has("tie-a"), false, "lexicographical key tie-breaker evicted third");
    assert.equal(ids.has("tie-b"), true, "later key retained");
    assert.equal(ids.has("new-1") && ids.has("new-2") && ids.has("new-3"), true, "all new sends persisted");
  } finally { await reopened?.close(); await f.cleanup(); }
});
test("bounded storage evicts only oldest terminal records on byte-limit overflow and protects non-terminal records", async () => {
  const { groupSendPayloadDigest } = require("../app/group-send-payload");
  const byteLimit = 14000;
  const f = await fixture({ limits: { records: 20, bytes: byteLimit, entryBytes: 8000 } });
  let reopened;
  try {
    const savedDraft = await f.save("protected draft");
    await f.store.close();
    const baseTime = Date.now() - 30_000;
    const makeRow = (id, phase, bodySize, ts) => {
      const inp = { ...input(id), body: "x".repeat(bodySize) };
      return {
        journalVersion: 1, key: JSON.stringify([scope.ownerScope, scope.groupId, id]),
        ownerScope: scope.ownerScope, groupId: scope.groupId, clientMessageId: id,
        payloadDigest: groupSendPayloadDigest({ groupId: scope.groupId, ...inp }),
        inputSnapshot: inp, draftId: savedDraft.draftId, draftRevision: savedDraft.revision,
        composerSnapshot: savedDraft.composer, attachmentRefs: [], phase, revision: 1,
        createdAt: ts, lastCheckedAt: phase === "observed" ? ts : null, lastError: null,
        acceptedMessageId: phase === "observed" ? `m-${id}` : null,
        acceptedSeq: phase === "observed" ? 1 : null, discussionId: null,
      };
    };
    const state = JSON.parse(fs.readFileSync(f.file, "utf8"));
    state.sends = [
      makeRow("term-old-1", "observed", 2500, baseTime + 1),
      makeRow("term-old-2", "rejected", 2500, baseTime + 2),
      makeRow("nonterm-submitting", "submitting", 1500, baseTime + 3),
      makeRow("nonterm-verify", "needs_verification", 1500, baseTime + 4),
      makeRow("term-newest", "observed", 1500, baseTime + 5),
    ];
    fs.writeFileSync(f.file, `${JSON.stringify(state)}\n`, { mode: 0o600 });

    reopened = new DesktopGroupSendJournalStore({ userDataRoot: f.root, limits: { records: 20, bytes: byteLimit, entryBytes: 8000 } });
    await reopened.open();
    // Adding a 3500-byte send exceeds 14000 bytes -> must evict term-old-1 (and term-old-2 if needed), never non-terminal records.
    await reopened.prepare({ ...scope, inputSnapshot: { ...input("new-large"), body: "y".repeat(3500) }, draft: savedDraft });
    const after = await reopened.read(scope);
    const ids = new Set(after.sends.map(row => row.clientMessageId));
    assert.equal(ids.has("term-old-1"), false, "oldest large terminal evicted");
    assert.equal(ids.has("nonterm-submitting"), true, "submitting record protected");
    assert.equal(ids.has("nonterm-verify"), true, "needs_verification record protected");
    assert.equal(ids.has("new-large"), true, "new send committed");
    assert.equal(after.draft.composer.text, "protected draft", "draft protected");
    assert.ok(fs.statSync(f.file).size <= byteLimit + 1);

    // Now try adding a send so large that even after evicting all remaining terminal records, non-terminal records + new send exceed byteLimit.
    const beforeFail = fs.readFileSync(f.file);
    await assert.rejects(reopened.prepare({ ...scope, inputSnapshot: { ...input("too-big-total"), body: "z".repeat(6500) }, draft: savedDraft }), { code: "GROUP_JOURNAL_FULL" });
    assert.deepEqual(fs.readFileSync(f.file), beforeFail, "disk file unchanged on fail-closed GROUP_JOURNAL_FULL");
  } finally { await reopened?.close(); await f.cleanup(); }
});
(async()=>{for(const {name,run} of tests){await run();console.log("PASS "+name)}console.log(`desktop group send journal: ${tests.length}/${tests.length}; Provider / group execution calls 0`)})().catch(error=>{console.error(error);process.exitCode=1});
