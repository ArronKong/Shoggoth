"use strict";

const { randomUUID } = require("node:crypto");
const { workspaceMemoryRef } = require("../memory-workspace");
const { serviceError } = require("../security");
const { hostCorrectionEvent } = require("../host-memory-commands");
const { UI_WRITE_ORIGIN } = require("../memory-provenance-service");
const { contentHash, normalizeContent, lexicalTerms } = require("../memory-content");
const { isBorrowedMemoryDerived } = require("./borrowed-memory-provenance.cjs");
const { sha256 } = require("./migration.cjs");
const { splitEntries } = require("./file-store.cjs");
const { EMPTY_DOCUMENTS, defaultsFor, documentLocale, projectTemplate, memoryFactText } = require("./document-templates.cjs");
const { verifiedException, recurringBelief, datedConfirmation } = require("./profile-calendar-exception.cjs");
const { civilDay } = require("./recall-calendar.cjs");
const { retractsChoice } = require("./profile-rules.cjs");
const { ProfileLedger, active, conflict, invalid, segments } = require("./profile-ledger.cjs");
const { inspect, eligibleText, wholeEvidence, evidenceStart, constraints, facetsFor, select, evidenceLine } = require("./profile-evidence.cjs");

const denied = () => { throw serviceError("MEMORY_RESTRICTED", "只有可共享且能核验的本人原话或手写资料可以更新用户记忆"); };
const withdrawn = () => { throw serviceError("MEMORY_SOURCE_REVOKED", "用户记忆的来源已撤回"); };
const same = (a, b) => a.workspaceRef === b.workspaceRef && a.hash === b.hash && a.validUntil === b.validUntil && a.time.from === b.time.from && a.time.to === b.time.to;
const manualItem = (profileId, content, now) => ({
  id: randomUUID(), profileId, content, sourceRefs: ["user-edit:" + randomUUID()], confidence: 1,
  status: "active", scope: "user", type: "semantic", sensitivity: "normal", validFrom: now, validUntil: null,
  createdAt: now, updatedAt: now, supersedes: null,
});
// The display excerpt can omit a restriction at the end of a long message.
function userEvent(memory, id, sessionId, raw) {
  if (!raw || raw.kind !== "user" || raw.contextExcluded || isBorrowedMemoryDerived(raw)) return null;
  try {
    const store = memory.transcriptStore;
    const event = raw.content?.contextRef
      ? (store.contextEventView ?? store.contextEvent).call(store, id, sessionId, raw) : raw;
    return typeof event?.content?.text === "string" && !event.contextExcluded ? event : null;
  } catch { return null; }
}
function tombstone(r, status, now) {
  r.status = status;
  r.updatedAt = now;
  r.labels = [];
  r.insufficient = [];
  r.conflicts = [];
  delete r.content;
}

class UserCognition extends ProfileLedger {
  open(ids) {
    this.externalTurns = new (require("./profile-external.cjs").ExternalProfileTurns)(this);
    const initialLocale = () => documentLocale(this.memory.getDocumentLocale?.(ids[0]));
    if (super.open()) {
      if (this.external !== undefined) this.edit(null, this.external, this.digest, true);
      if (this.templateLocale === undefined && this.text === EMPTY_DOCUMENTS["USER.md"]) {
        this.commit(this.records, { actor: "host", reason: "document-template", templateLocale: initialLocale() });
      }
      this.database.transact(() => {
        // A non-default legacy file has also completed the one-time decision.
        // Record that without re-rendering any user data or changing its hash.
        if (this.templateLocale === undefined) {
          const result = this.db.prepare("UPDATE profile_owner SET metadata=json_set(metadata,'$.templateLocale',NULL) WHERE user_id=? AND revision=? AND digest=? AND pending IS NULL")
            .run(this.user, this.revision, this.digest);
          if (!result.changes) conflict();
          this.templateLocale = null;
        }
        this.syncIndex();
        if (!this.indexLag) this.db.prepare("UPDATE profile_queue SET lease=NULL,expires=0 WHERE user_id=?").run(this.user);
      });
      return;
    }
    if (this.memory.blockedProfiles.size) withdrawn();
    const records = [], retire = [], migration = { merged: 0, excluded: 0, duplicates: 0, sources: [] };
    const snapshots = ids.map(profileId => {
      const store = this.memory.store, text = store.readFile(profileId, "USER.md");
      const items = store.list(profileId, { scope: "user", status: "active" });
      // Chunk boundaries are for retrieval. Reconstruct the full unmarked
      // section during migration, including plain prose split across lines.
      const projected = items.filter(item => item.projection && item.memoryPath === "USER.md");
      if (projected.length) {
        const lines = memoryFactText("USER.md", text).split("\n");
        for (const entry of splitEntries(text)) lines.fill("", entry.startLine - 1, entry.endLine);
        const sections = require("./host.cjs").core.splitCuratedMarkdownEntries(lines.join("\n"));
        let index = 0;
        for (const item of projected.sort((a, b) => a.startLine - b.startLine)) {
          while (sections[index]?.endLine < item.startLine) index++;
          const section = sections[index];
          if (!section || section.startLine > item.startLine || section.endLine < item.endLine) item.authorityText = null;
          else if (section.kind === "section") item.authorityText = section.text;
        }
      }
      if (this.enabled(profileId) && text.trim() && text.trim() !== "# User" && text !== defaultsFor("en")["USER.md"] && text !== defaultsFor("zh-CN")["USER.md"]) {
        this.backup(profileId, text);
        retire.push({ profileId, digest: sha256(text) });
      }
      return { profileId, items, digest: sha256(text) };
    });
    const used = new Set(), duplicates = new Map();
    // Each chunk of a handwritten entry carries the same complete source.
    // A restriction or withdrawal anywhere in that entry governs every chunk.
    const checkedEntries = new Map();
    const eligibleEntry = item => {
      if (!item.projection) return true;
      const text = item.authorityText?.trim();
      if (!text) return false;
      if (!checkedEntries.has(text)) checkedEntries.set(text, eligibleText(text)
        && !ids.some(id => this.memory.recallPolicy.hasRevokedContent(id, text)));
      return checkedEntries.get(text);
    };
    for (const { profileId, items } of snapshots) for (const item of items) {
      const receipt = { profileId, oldId: item.id, hash: sha256(item.content) };
      migration.sources.push(receipt);
      if (!eligibleEntry(item) || !this.memory.recallPolicy.isMemoryVisible(profileId, item) ||
        ids.some(id => this.memory.recallPolicy.hasRevokedContent(id, item.content)) ||
        !this.enabled(profileId) || item.memoryPath !== "USER.md" && item.sourceRefs.some(ref => ref.startsWith("workspace:"))) {
        migration.excluded++; continue;
      }
      let r;
      try {
        let sourceQuote;
        if (!item.sourceRefs.some(ref => ref.startsWith("user-edit:"))) {
          const source = this.memory.provenance?.explain({ profileId, id: item.id, viewer: "user" })?.evidence;
          if (source?.quote && wholeEvidence(source.quote, item.content)) sourceQuote = source.quote;
        }
        r = this.make(item, { classification: "explicit", migrating: true, sourceQuote });
      }
      catch (error) { if (error.code !== "MEMORY_RESTRICTED") throw error; migration.excluded++; continue; }
      if (used.has(r.id)) r.id = r.entryId = randomUUID();
      const key = JSON.stringify([r.hash, r.time.from, r.time.to, r.validUntil, r.workspaceRef]);
      const matched = duplicates.get(key);
      if (matched) {
        this.mergeEvidence(matched, r);
        receipt.target = matched.id;
        migration.duplicates++; continue;
      }
      used.add(r.id);
      receipt.target = r.id;
      duplicates.set(key, r);
      records.push(r);
      migration.merged++;
    }
    this.commit(records, {
      reason: "migration", actor: "host", templateLocale: initialLocale(), migration, retire, check: () => {
        for (const s of snapshots) if (sha256(this.memory.store.readFile(s.profileId, "USER.md")) !== s.digest) conflict();
      }
    });
  }
  enabled(profileId) {
    if (this.memory.blockedProfiles.has(profileId) || !this.memory.profiles().some(p => p.id === profileId && p.enabled !== false)) return false;
    const options = this.memory.memoryOptions(profileId);
    return options.enabled !== false && options.search?.enabled !== false;
  }
  evidence(item, input, correctionEvent) {
    const refs = item.sourceRefs;
    const manual = refs.length === 1 && refs[0].startsWith("user-edit:");
    const origin = { profileId: item.profileId, refs, manual, at: null };
    if (manual) {
      origin.at = input.migrating || input.external ? null : this.memory.now();
      return origin;
    }
    if (!refs.length || refs.some(ref => /^(user-edit|workspace|untrusted|codex-memory|consolidated):/u.test(ref))) denied();
    for (const session of this.memory.chatSessionStore.listSessions()) {
      if (session.profileId !== item.profileId || this.memory.sessionCapture.isInternalSession(session.sessionKey)) continue;
      if (session.cronOrigin) continue;
      const matches = this.memory.transcriptStore.matchRecallSourceRefs(item.profileId, session.id, new Set(refs));
      for (const raw of matches.events) {
        const event = userEvent(this.memory, item.profileId, session.id, raw);
        if (!event || !refs.includes(event.runId)) continue;
        const text = event.content?.text, quote = input.sourceQuote || item.content;
        // A dated answer without its preceding question loses the subject.
        if (datedConfirmation(text) && (quote !== text || item.content !== text || !verifiedException(text))
          && (datedConfirmation(quote) || !/[。！.!]\s*$/u.test(quote)
            || !datedConfirmation(text.slice(text.indexOf(quote) + quote.length)))) continue;
        // A Host edit quotes both values. Validate the entire bound command
        // and the exact replacement independently, retaining the user event.
        if (correctionEvent && (event.id !== correctionEvent.id || text !== quote
          || evidenceStart(text, quote, quote) !== 0 || !text.startsWith(item.content, correctionEvent.start)
          || evidenceStart(item.content, item.content, item.content) !== 0)) continue;
        const start = correctionEvent?.start ?? evidenceStart(text, quote, item.content);
        if (start < 0) continue;
        const citation = correctionEvent ? item.content : quote;
        const renewed = input.classification === "explicit" && !input.migrating && !input.review
          && this.memory.recallPolicy.hasRevokedContent(item.profileId, item.content) ? contentHash(item.content) : null;
        if (!this.memory.recallPolicy.isMemorySourceEventVisible(item.profileId, event, renewed)) continue;
        const run = this.memory.resolveRun?.(event.runId);
        if (/^shoggoth:chat-send:(?:federation-(?:send|message)|group-(?:turn|task))-/u.test(run?.idempotencyKey || "")) denied();
        return {
          ...origin, event: event.id, session: session.id, at: event.occurredAt, hash: sha256(text),
          quoteHash: sha256(citation), start, end: start + citation.length, ...(renewed && { renewed })
        };
      }
    }
    denied();
  }
  localDay(at, timeZone) {
    this.calendars ??= new Map();
    if (!this.calendars.has(timeZone)) this.calendars.set(timeZone,
      new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }));
    const calendar = this.calendars.get(timeZone);
    const values = Object.fromEntries(calendar.formatToParts(at).map(({ type, value }) => [type, value]));
    return { day: [values.year, values.month, values.day].join("-"), timezone: calendar.resolvedOptions().timeZone };
  }
  // A retained provider thread also has to expire when a rule begins or
  // ends without a file write. Search for midnight in the source timezone,
  // including DST transitions and local days that do not last 24 hours.
  nextBoundary(at) {
    const cached = this.boundaryCache;
    if (cached?.revision === this.revision && at >= cached.at && (cached.value === null || at < cached.value)) return cached.value;
    const days = new Map();
    let earliest = Infinity;
    for (const r of this.records) {
      if (!active(r) || r.time.unresolved) continue;
      for (const instant of [r.validFrom, r.validUntil]) if (instant != null && instant > at) earliest = Math.min(earliest, instant);
      const zone = r.time.timezone ?? undefined;
      let cal = days.get(zone);
      if (!cal) {
        cal = { today: civilDay(this.localDay(at, zone).day), boundary: Infinity };
        days.set(zone, cal);
      }
      for (const span of [r.time, ...(r.suspended ?? [])]) {
        for (const day of [span.from, span.to]) if (day != null && day > cal.today && day < cal.boundary) cal.boundary = day;
      }
    }
    for (const [zone, { boundary }] of days) {
      if (!Number.isFinite(boundary)) continue;
      let lo = at, hi = (boundary + 2) * 86400000;
      while (hi - lo > 1) {
        const middle = Math.floor((hi + lo) / 2);
        if (civilDay(this.localDay(middle, zone).day) >= boundary) hi = middle;
        else lo = middle;
      }
      earliest = Math.min(earliest, hi);
    }
    const value = Number.isFinite(earliest) ? earliest : null;
    this.boundaryCache = { at, value, revision: this.revision };
    return value;
  }
  make(item, input, correctionEvent) {
    if (!eligibleText(item.content) || !active(item) || item.scope !== "user" ||
      item.sensitivity !== "normal" || input.classification !== "explicit") denied();
    const origin = this.evidence(item, input, correctionEvent);
    const day = origin.at == null ? null : item.profileId ? this.memory.sessionCapture.day(item.profileId, origin.at)
      : this.localDay(origin.at);
    const time = constraints(item.content, day?.day, origin.at);
    // A display name is a topic, never an authority. Only a workspace
    // derived from a bound source or a trusted product call grants access.
    const workspace = origin.session ? this.memory.chatSessionStore.listSessions().find(s =>
      s.profileId === item.profileId && s.id === origin.session)?.workspace : input.workspace;
    const constrained = time.partition || /(?:本|这个|当前)(?:项目|工作区|仓库)|this (?:project|workspace|repo)\b/iu.test(item.content);
    const workspaceRef = constrained && workspace ? workspaceMemoryRef(workspace) : null;
    if (constrained && !workspaceRef) time.unresolved = true;
    const supplied = input.sourceQuote === item.content ? facetsFor(input.labels, item.content) : [];
    const quick = !input.migrating && origin.event && this.memory.insights?.verifiedFacets(item.profileId, origin.event, item.content);
    const labels = quick ? facetsFor([...supplied, ...quick], item.content) : supplied;
    return {
      id: item.id, entryId: item.id, revision: 1, content: item.content, hash: sha256(item.content), normalized: contentHash(item.content),
      workspaceRef, type: item.type, confidence: item.confidence, status: "active", validFrom: item.validFrom, validUntil: item.validUntil,
      createdAt: item.createdAt, updatedAt: item.updatedAt, lastConfirmedAt: origin.at, origins: [origin], time: { ...time, timezone: day?.timezone ?? null },
      segments: segments(item.content), labels, insufficient: [], conflicts: [], replaces: item.supersedes ?? null
    };
  }
  keepUnchangedLabels(previous, current) {
    if (!previous.labels.length || !previous.content || previous.workspaceRef !== current.workspaceRef) return;
    // Only a full, unique sentence can survive an edit in another sentence.
    // Validate again in the new context. A new qualifier may invalidate it.
    const carried = [];
    for (const item of previous.labels) {
      const [start, end] = item.span;
      const sentence = previous.content.slice(start, end);
      if (!/[。！？.!?]$/u.test(sentence) || start && !/[。！？.!?\n]$/u.test(previous.content.slice(0, start))) continue;
      const at = current.content.indexOf(sentence);
      if (at < 0 || at && !/[。！？.!?\n]$/u.test(current.content.slice(0, at))) continue;
      if (/^(?:除非|但是|不过|仅当|例外|其余|except |unless |but )/iu.test(current.content.slice(at + sentence.length).trimStart())) continue;
      carried.push({ ...item, span: [at, at + sentence.length] });
    }
    current.labels = facetsFor([...current.labels, ...carried], current.content);
    // Independent changes must still have their own queue entry.
    if (!current.labels.length || /除非|只有|例外|仅当|不过|但是|except|unless/iu.test(current.content)) return;
    const verified = current.labels.filter(l => /[。！？.!?]$/u.test(current.content.slice(...l.span)));
    const points = [...new Set([0, ...verified.flatMap(l => l.span), current.content.length])].sort((a, b) => a - b);
    if (points.length <= 2) return;
    current.segments = points.slice(1).map((end, i) => ({ id: String(i), start: points[i], end }))
      .filter(s => current.content.slice(s.start, s.end).trim());
  }
  mergeEvidence(a, b) {
    const origin = b.origins[0];
    if (!a.origins.some(o => o.profileId === origin.profileId && o.refs[0] === origin.refs[0])) a.origins.push(origin);
    if (origin.at != null && origin.at > (a.lastConfirmedAt ?? 0)) a.lastConfirmedAt = origin.at;
    if (b.labels.length) a.labels = facetsFor([...a.labels, ...b.labels], a.content);
  }
  liveOrigin(origin) {
    if (origin.profileId === null) return origin.manual || origin.detached === true;
    const id = origin.profileId;
    if (!this.memory.profiles().some(p => p.id === id)) return origin.manual;
    if (this.memory.blockedProfiles.has(id) || !this.memory.recallPolicy.isSourceVisible(id, origin.refs)) return false;
    if (origin.manual) return true;
    try {
      const event = userEvent(this.memory, id, origin.session, this.memory.transcriptStore.getEvent(id, origin.session, origin.event));
      return !!event && event.kind === "user" && event.occurredAt === origin.at && sha256(event.content.text) === origin.hash &&
        (origin.excerptHash ? this.memory.recallPolicy.isRetainedProfileCitationVisible(id, event)
          : this.memory.recallPolicy.isMemorySourceEventVisible(id, event, origin.renewed))
        && this.memory.chatSessionStore.listSessions().some(s => s.profileId === id && s.id === origin.session)
        && !this.memory.host(id).database.tombstones(id, [origin.session]).length;
    } catch { return false; }
  }
  // Voice has no workspace or question yet. Only forward plain preferences
  // with a current citation belonging to this Agent, never the editable file.
  voicePreferences(profileId) {
    this.assertCurrent();
    if (!this.enabled(profileId) || process.env.SHOGGOTH_PROFILE_SELECTION === "0"
      || this.memory.memoryOptions(profileId).textModel?.source === "local") return "";
    const lines = [], now = this.memory.now();
    let remaining = 900;
    for (const r of this.records) {
      if (!active(r) || r.content.length > remaining || !this.inScope(r, null) || this.stateAt(r, now) !== "current"
        || this.ineligible?.has(r.id) || !r.origins.some(o => o.profileId === profileId && this.liveOrigin(o))
        || !this.memory.visible(this.row(profileId, r), { maxSensitivity: "normal" }) || !eligibleText(r.content)) continue;
      lines.push(r.content);
      remaining -= r.content.length + 2;
      if (remaining <= 0) break;
    }
    return lines.join("\n\n");
  }
  reviewOrigin(origin) {
    // Retiring an Agent preserves the fact for local reading. Its former
    // auxiliary-model policy can no longer be verified.
    if (origin.profileId === null) return !origin.detached || Boolean(origin.directHash);
    return this.enabled(origin.profileId) && this.memory.memoryOptions(origin.profileId).textModel?.source !== "local";
  }
  reviewReference(item) {
    const r = this.byId.get(item.id);
    return r?.hash === item.contentHash && r.origins.some(o => this.reviewOrigin(o) && this.liveOrigin(o));
  }
  historyEvidence(record, origin) {
    if (!this.liveOrigin(origin)) return false;
    if (origin.manual || origin.quoteHash === record.hash || origin.excerptHash === record.hash) return true;
    // Some older citations include "please remember". Keep the original
    // attestation, but verify that the saved fact is itself a unique, complete
    // verbatim citation before offering it for classification.
    if (!origin.event || origin.detached || origin.excerptHash) return false;
    try {
      const { profileId, session, start, end } = origin;
      const raw = this.memory.transcriptStore.getEvent(profileId, session, origin.event);
      const text = userEvent(this.memory, profileId, session, raw)?.content.text;
      if (!text || sha256(text) !== origin.hash) return false;
      const quote = text.slice(start, end);
      return sha256(quote) === origin.quoteHash && quote.includes(record.content)
        && evidenceStart(text, quote, record.content) === start
        && evidenceStart(text, record.content, record.content) >= 0;
    } catch { return false; }
  }
  inScope(r, workspace) {
    if (r.time.partition && !r.workspaceRef) return false;
    return !r.workspaceRef || Boolean(workspace && workspaceMemoryRef(workspace) === r.workspaceRef);
  }
  visible(r) { return active(r) && !this.ineligible?.has(r.id) && r.origins.some(o => this.liveOrigin(o)); }
  row(profileId, r) {
    const local = r.origins.filter(o => o.profileId === profileId).slice(-12);
    return {
      profileId, id: r.id, scope: "user", type: r.type, confidence: r.confidence, sensitivity: "normal", status: r.status,
      content: r.content ?? "[removed]", sourceRefs: local.length ? [...new Set(local.flatMap(o => o.refs))] : ["profile:" + sha256(r.id)],
      validFrom: r.validFrom, validUntil: r.validUntil, supersedes: r.replaces, createdAt: r.createdAt, updatedAt: r.updatedAt,
      memoryPath: "USER.md", startLine: r.startLine, endLine: r.endLine, fileHash: this.digest,
      contentHash: r.hash, documentKind: "user", sharedUser: true
    };
  }
  project(profileId, snapshot) {
    if (snapshot.userRevision !== undefined) { this.assertCurrent(snapshot.userRevision); return snapshot; }
    this.assertCurrent();
    const local = item => item.memoryPath !== "USER.md" && item.scope !== "user";
    const items = snapshot.items.filter(local);
    const metadata = new Map([...snapshot.metadata].filter(([, item]) => local(item)));
    const enabled = this.enabled(profileId);
    for (const r of this.records) {
      if (enabled && active(r) && this.visible(r)) items.push(this.row(profileId, r));
      else if (!active(r)) metadata.set(r.id, this.row(profileId, r));
    }
    return {
      ...snapshot, items, metadata, rows: null, userRevision: this.revision,
      fileHashes: new Map(snapshot.fileHashes).set("USER.md", this.digest)
    };
  }
  choose(input) {
    this.assertCurrent();
    const id = input.profileId;
    if (!this.enabled(id)) return [];
    const skip = /(?:这次|本次|这回|这一轮).{0,12}(?:不(?:用|要|必)|别|忽略|跳过).{0,12}(?:记忆|偏好|习惯|个人资料|以往|过去)|(?:ignore|skip|don't use).{0,24}(?:preferences|memory|memories).{0,18}this (?:turn|time)/iu.test(input.query || "");
    this.omittedRuns ??= new Set();
    if (skip && input.run?.id) this.omittedRuns.add(input.run.id);
    if (skip || this.omittedRuns.has(input.run?.id)) return [];
    if (/^shoggoth:chat-send:(?:federation-(?:send|message)|group-(?:turn|task))-/u.test(input.run?.idempotencyKey || "")) return [];
    if (input.run?.source === "chat") {
      const session = this.memory.chatSessionStore.listSessions().find(s => s.profileId === id &&
        (s.id === input.run.sourceId || s.sessionKey === input.run.sourceId));
      if (!session || session.cronOrigin || this.memory.sessionCapture.isInternalSession(session.sessionKey)) return [];
    }
    const at = this.memory.now(), today = this.memory.sessionCapture.day(id, at).day;
    const days = new Map();
    const currentDay = zone => {
      if (!days.has(zone)) days.set(zone, civilDay(this.localDay(at, zone).day));
      return days.get(zone);
    };
    if (input.run && (input.run.source !== "chat" || input.mainSession === false)) return [];
    this.inspectionRuns ??= new Set();
    const requested = input.mainSession === true && inspect.test(input.query ?? "");
    if (requested && input.run?.id) this.inspectionRuns.add(input.run.id);
    const started = performance.now();
    const selected = select(this.records, input.query, today, {
      count: this.count, terms: this.terms, recallTags: this.recallTags,
      workspaceRef: input.workspace ? workspaceMemoryRef(input.workspace) : null, inScope: r => this.inScope(r, input.workspace),
      inspect: requested || this.inspectionRuns.has(input.run?.id),
      currentDay, public: input.mainSession === false, temporal: this.memory.memoryOptions(id).temporal !== false,
      visible: r => this.visible(r) && this.memory.visible(this.row(id, r), input)
    });
    this.count("selections");
    this.count("selectionMicros", Math.round((performance.now() - started) * 1000));
    this.count("selected", selected.length);
    if (!selected.length) this.count("noMatch");
    if (process.env.SHOGGOTH_PROFILE_SELECTION === "0" && input.mainSession !== undefined) return [];
    if (input.run?.id && !input.rechecking && typeof input.query === "string") {
      this.runSelections ??= new Map();
      let grants = this.runSelections.get(input.run.id);
      if (!grants) this.runSelections.set(input.run.id, grants = new Map());
      for (const r of selected) grants.set(r.id, input.query);
    }
    return selected;
  }
  readable(input, id) {
    // An id or a file range cannot widen a search. Re-evaluate the original
    // question on the fresh revision, including time and audience restrictions.
    const query = input.run?.id ? this.runSelections?.get(input.run.id)?.get(id) : input.query ?? "关于我的记忆";
    if (query == null) return false;
    return this.choose({ ...input, query, rechecking: true }).some(r => r.id === id);
  }
  // Do not let a daily note, an old checkpoint or a copied lookup override
  // the selected profile. Removed bodies are unavailable even to this guard.
  shadows(text, allowed = new Set()) {
    if (!text || !this.records.length) return false;
    const normalized = normalizeContent(text);
    for (const r of this.records) {
      if (active(r) && !allowed.has(r.id) && normalized.includes(this.normalizedText.get(r.id))) return true;
    }
    for (const line of text.split(/\r?\n|\\n/gu)) {
      const clean = line.replace(/^\s*(?:[-*>]\s*|\[[^\]]{1,80}\]\s*)+/u, "").trim();
      const hit = this.byContent.get(contentHash(clean));
      if (hit && !allowed.has(hit.id)) return true;
      for (const sentence of clean.split(/(?<=[。！？])|[："“”「」『』]/gu)) {
        if (!sentence) continue;
        const r = this.byContent.get(contentHash(sentence)) ?? this.byContent.get(contentHash(
          sentence.replace(/^(?:请|帮我)?(?:记住|保存|记下|记一下)[，,：:\s]*/u, "")));
        if (r && !allowed.has(r.id)) return true;
      }
    }
    return false;
  }
  historicalEvent(profileId, event, conversation) {
    if (conversation && event.kind === "user" && this.retainedConversation.get(profileId)?.has(event.id)) return true;
    if (this.retiredSources.get(profileId)?.has(event.id)) return false;
    if (!event.content?.text) return true;
    const r = this.byContent.get(contentHash(event.content.text));
    // The current turn is separate from historical context. A genuinely new
    // explicit event may authorize a new fact after withdrawal.
    return !r || active(r) || (event.kind === "user" && event.occurredAt > r.updatedAt);
  }
  refineQuestion(input, events) {
    const prior = events.findLast(e => e.kind === "user" && !e.contextExcluded);
    if (!prior || prior.content?.attachments?.length || isBorrowedMemoryDerived(prior) ||
      !this.memory.recallPolicy.isMemorySourceEventVisible(input.profileId, prior)) return input.query;
    return require("./profile-evidence.cjs").followup(input.query, prior.content?.text);
  }
  bootstrap(input) {
    const selected = this.choose(input);
    return {
      path: "USER.md", text: selected.map(evidenceLine).join("\n"),
      items: selected.map(r => this.row(input.profileId, r))
    };
  }
  checkRevision(id, expected, proof) {
    this.assertCurrent();
    if (!this.enabled(id)) denied();
    const actual = proof ? proof.read(view => view.getRevisions().revision) : this.memory.store.getRevision(id);
    if (actual !== expected) conflict();
  }
  // Strictly bounded to an existing, visible, unambiguous belief from this
  // direct conversation. Never infer scope from a proposed replacement ID.
  calendarException(profileId, event, workspace, target) {
    const text = event?.content?.text, fact = verifiedException(text);
    if (!fact || !this.enabled(profileId) || !eligibleText(text) || event.kind !== "user"
      || event.contextExcluded || isBorrowedMemoryDerived(event) || this.memory.memoryOptions(profileId).temporal === false) return;
    const candidates = this.records.filter(r => active(r) && !r.workspaceRef && !r.time.unresolved && !r.conflicts.length
      && !r.time.single && r.lastConfirmedAt != null && r.lastConfirmedAt < event.occurredAt
      && recurringBelief(r.content) === fact.slot && this.visible(r)
      && this.memory.visible(this.row(profileId, r), { profileId, workspace, maxSensitivity: "normal" }));
    if (candidates.length !== 1 || (target && candidates[0].id !== target)) return;
    return { text, prior: candidates[0], fact };
  }
  captureCalendarException(run, event, assertSession) {
    if (!this.runSelections?.has(run.id) || this.omittedRuns?.has(run.id)) return;
    const { profileId, workspace } = run;
    const match = this.calendarException(profileId, event, workspace);
    if (!match || !this.runSelections.get(run.id).has(match.prior.id)
      || this.records.some(r => r.origins.some(o => o.event === event.id))) return;
    // Reuse the normal write gate, including CAS, evidence, and withdrawal.
    // This path cannot replace a default or reach a model.
    return this.memory.propose({ profileId, workspace, scope: "user", classification: "explicit",
      content: match.text, sourceQuote: match.text, sourceRefs: [event.id, run.id], supersedes: match.prior.id,
      expectedRevision: this.memory.store.getRevision(profileId), assertCurrent: () => {
        assertSession();
        if (!this.enabled(profileId) || this.memory.memoryOptions(profileId).temporal === false
          || !this.memory.insights.options(profileId).cross
          || !this.memory.insights.options(profileId).quick || this.memory.resolveRun(run.id)?.status !== "completed"
          || this.memory.sharing.borrowedRefsForRun(run.id).length) denied();
      } });
  }
  save(item, input, revision, proof) {
    const correctionEvent = hostCorrectionEvent(input, item, this.byId.get(item.supersedes));
    const r = this.make(item, input, correctionEvent);
    if (r.origins.some(o => o.event && this.retiredSources.get(o.profileId)?.has(o.event))) withdrawn();
    const records = structuredClone(this.records);
    const prior = item.supersedes && records.find(p => p.id === item.supersedes && active(p));
    if (item.supersedes && !prior) conflict();
    if (prior?.workspaceRef && (prior.workspaceRef !== r.workspaceRef || !this.inScope(prior, input.workspace))) denied();
    const sameId = records.find(p => p.id === item.id);
    if (sameId) {
      if (!active(sameId) || !same(sameId, r)) conflict();
      return this.row(item.profileId, sameId);
    }
    if (records.some(old => !active(old) && old.normalized === r.normalized &&
      (r.time.occurredAt == null || old.updatedAt >= r.time.occurredAt || (!r.origins[0].manual && input.review)))) withdrawn();
    // Repeated tool calls and the normal review can cite the same exception.
    // Keep a single record even if both cite the same recurring default.
    const dated = r.time.single && r.time.slot?.startsWith("weekly:");
    if (dated && prior) {
      if (!this.visible(prior)) conflict();
      if (same(prior, r) && prior.origins.some(o => o.event && o.event === r.origins[0].event && o.profileId === item.profileId)) {
        this.checkRevision(item.profileId, revision, proof);
        return this.row(item.profileId, prior);
      }
      if (prior.time.single || recurringBelief(prior.content) !== r.time.slot
        || !r.origins[0].manual && prior.lastConfirmedAt != null && r.time.occurredAt <= prior.lastConfirmedAt) {
        throw serviceError("MEMORY_CONFLICT_INVALID", "单日确认与原记录不匹配");
      }
    }
    const duplicate = (!prior || dated) && records.find(p => active(p) && (same(p, r) || p.workspaceRef === r.workspaceRef && p.hash === r.hash && !p.time.single &&
      p.validUntil === r.validUntil && p.time.to == null && r.time.to == null && !r.time.change));
    if (duplicate) {
      const evidence = JSON.stringify([duplicate.origins, duplicate.labels]);
      this.mergeEvidence(duplicate, r);
      if (JSON.stringify([duplicate.origins, duplicate.labels]) === evidence) {
        this.checkRevision(item.profileId, revision, proof);
        return this.row(item.profileId, duplicate);
      }
    } else {
      if (prior) {
        if (!this.visible(prior) || !r.origins[0].manual && prior.lastConfirmedAt != null &&
          r.time.occurredAt <= prior.lastConfirmedAt) conflict();
        const differentScene = String(prior.time.subject) !== String(r.time.subject)
          || prior.time.conditionKey !== r.time.conditionKey || prior.time.partition !== r.time.partition
          || prior.workspaceRef !== r.workspaceRef;
        // A choice key hashes the object itself. A direct user edit targeting an
        // exact prior id can change that object without changing the field.
        // Independent additions, inferred edits and different scopes stay separate.
        const directEdit = r.origins[0].manual || !!correctionEvent;
        const editedChoice = prior.time.slot?.startsWith("choice:") && r.time.slot?.startsWith("choice:") && !r.time.unresolved
          && (directEdit || (!input.review && input.sourceQuote === r.content && retractsChoice(r.content, prior.time)));
        const differentSlot = !editedChoice && prior.time.slot && r.time.slot && prior.time.slot !== r.time.slot;
        const future = r.time.from != null && r.time.recorded && r.time.from > civilDay(r.time.recorded);
        // A proposed replacement alone is not proof that the original rule
        // ceased to apply. A new scene or temporary exception stands alone.
        const scoped = r.time.single || future || differentSlot || differentScene;
        if (!directEdit && !scoped) {
          const words = lexicalTerms(prior.content);
          if (!r.time.change || !r.time.slot && ![...lexicalTerms(r.content)].some(term => term.length > 1 && words.has(term))) {
            throw serviceError("MEMORY_CONFLICT_INVALID", "缺少针对同一事项的更正依据");
          }
        }
        if (!scoped) {
          this.keepUnchangedLabels(prior, r);
          r.entryId = prior.entryId; r.revision = prior.revision + 1;
          tombstone(prior, "superseded", this.memory.now());
        } else {
          // A scheduled change has a separate deletion scope. Removing the
          // future rule must not walk back into the still-applicable default.
          if (!differentSlot && !differentScene && !r.time.single) r.transitionFrom = prior.id;
          r.replaces = null;
        }
      }
      // The ledger commit advances every participant's file revision once.
      // Pin this writer's version for provenance only. Later support, labels
      // and withdrawals must not change the identity of the original write.
      const source = r.origins[0];
      source.provenanceRevision = revision + 1;
      if (source.manual && ["ui_create", "ui_edit"].includes(input[UI_WRITE_ORIGIN])) source.uiOrigin = input[UI_WRITE_ORIGIN];
      records.push(r);
    }
    this.commit(records, {
      actor: item.profileId, reason: duplicate ? "support" : prior ? "correct" : "save", check: () => {
        input.signal?.throwIfAborted(); input.assertCurrent?.(); this.checkRevision(item.profileId, revision, proof);
        if (!this.visible(r)) withdrawn();
      }
    });
    return this.row(item.profileId, this.byId.get(duplicate?.id ?? r.id));
  }
  remove(profileId, ids, revision, input, recordReason, proof) {
    const records = structuredClone(this.records);
    const targets = records.filter(r => ids.has(r.id));
    const expiry = input.reason === "expired";
    for (const r of targets) {
      if (expiry) {
        if (active(r)) r.validUntil = Math.max(r.validFrom, Math.min(this.memory.now(), r.validUntil ?? Infinity));
      } else {
        r.removal = input.reason ?? "user_deleted";
        tombstone(r, "deleted", this.memory.now());
      }
    }
    this.commit(records, {
      actor: profileId, reason: expiry ? "expiry" : "forget", operation: input.operationId, check: () => {
        input.signal?.throwIfAborted(); input.assertCurrent?.(); this.checkRevision(profileId, revision, proof); recordReason?.();
      }
    });
    return targets.map(r => ({ ...this.row(profileId, r), status: "deleted" }));
  }
  retireActor(profileId) {
    // Profile purge is separate from a user's request to forget a fact.
    // Keep an attestation of an already verified shared fact, never the
    // original workspace, event identifiers or a copy of the private text.
    const records = structuredClone(this.records);
    let changed = false;
    for (const r of records.filter(active)) {
      if (!r.origins.some(o => o.profileId === profileId)) continue;
      changed = true;
      r.origins = r.origins.flatMap(o => {
        if (o.profileId !== profileId) return [o];
        if (!this.liveOrigin(o)) return [];
        return [{ profileId: null, refs: [], detached: true, manual: o.manual, at: o.at, quoteHash: o.quoteHash ?? null }];
      });
      if (!r.origins.length) tombstone(r, "deleted", this.memory.now());
    }
    if (changed) this.commit(records, { actor: profileId, reason: "retire-actor" });
  }
  detach(profileId, refs) {
    const records = structuredClone(this.records);
    let count = 0;
    for (const r of records.filter(active)) {
      const keep = r.origins.filter(o => o.profileId !== profileId || !o.refs.some(ref => refs.has(ref)));
      if (keep.length === r.origins.length) continue;
      count++;
      if (!keep.length) tombstone(r, "deleted", this.memory.now());
      else r.origins = keep;
    }
    if (count) this.commit(records, { actor: profileId, reason: "revoke-source" });
    return count;
  }
  trimmed(profileId, target, start, end, now) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end || end > target.content.length) invalid();
    const content = target.content.slice(0, start) + target.content.slice(end);
    if (!content.trim() || !content.isWellFormed()) invalid();
    const r = this.make(manualItem(profileId, content.trim(), now), { classification: "explicit" });
    const removed = target.content.slice(start, end);
    if (/不|仅|除非|只有|但|例外|只在|临时|未经|unless|except|only|never|\bnot\b/iu.test(removed)
      || target.time.single && !r.time.single || target.time.subject.some(s => !r.time.subject.includes(s))) r.time.unresolved = true;
    const leading = content.length - content.trimStart().length;
    const kept = target.labels.filter(l => l.span[1] <= start || l.span[0] >= end);
    r.labels = facetsFor(kept.map(l => ({ ...l, span: l.span.map(pos =>
      pos - leading - (l.span[0] >= end ? end - start : 0)) })), r.content);
    r.time = { ...target.time, ...r.time, recorded: target.time.recorded, occurredAt: target.time.occurredAt,
      timezone: target.time.timezone, from: target.time.from, to: target.time.to, originalTo: target.time.originalTo };
    r.lastConfirmedAt = target.lastConfirmedAt;
    r.workspaceRef = target.workspaceRef ?? null;
    r.validFrom = target.validFrom;
    r.validUntil = target.validUntil;
    return r;
  }
  trimFromChat(profileId, args, binding, operation) {
    this.checkRevision(profileId, args.expectedRevision);
    const records = structuredClone(this.records), target = records.find(r => r.id === args.id);
    if (!target || !this.visible(target) || args.mode !== "memory_only") conflict();
    const { removeText, sourceQuote } = args;
    if (!removeText?.trim() || !sourceQuote || !binding.source?.eventId) denied();
    const source = this.evidence({ profileId, content: sourceQuote, sourceRefs: binding.sourceRefs }, { sourceQuote });
    if (source.event !== binding.source.eventId || source.hash !== binding.source.eventTextHash || !this.liveOrigin(source)) denied();
    const start = target.content.indexOf(removeText), end = start + removeText.length;
    // A model can only subtract a whole, unique sentence from the latest
    // version. It cannot rewrite what survives or cut away a qualifier.
    const boundary = /[。！？.!?\n]$/u;
    if (start < 0 || target.content.lastIndexOf(removeText) !== start || !target.content.replace(removeText, "").trim()
      || start > 0 && !boundary.test(target.content.slice(0, start).trimEnd())
      || end < target.content.length && !boundary.test(removeText.trimEnd())) denied();
    const now = this.memory.now();
    const r = this.trimmed(profileId, target, start, end, now);
    if (r.time.unresolved || records.some(old => old.normalized === r.normalized)) conflict();
    r.id = operation;
    r.entryId = target.entryId;
    r.revision = target.revision + 1;
    r.replaces = target.id;
    // The deletion request is a receipt, never a new source for the
    // remaining statement. Keep its original source and all expiry limits.
    r.origins = target.origins.map(o => ({ ...o, excerptHash: r.hash }));
    r.trimAuthorization = { profileId, event: source.event, hash: source.hash, quoteHash: source.quoteHash };
    target.removal = "memory_removed";
    tombstone(target, "superseded", now);
    records.push(r);
    this.commit(records, { actor: profileId, operation, reason: "trim", check: () => {
      this.checkRevision(profileId, args.expectedRevision);
      if (!this.liveOrigin(source) || !this.visible(r)) withdrawn();
    } });
  }
  stateAt(r, at) {
    const day = civilDay(this.localDay(at, r.time.timezone ?? undefined).day);
    if (r.validUntil != null && r.validUntil <= at || r.time.to != null && day >= r.time.to) return "expired";
    if (r.time.unresolved || r.conflicts.length || r.suspended?.some(s => (s.from ?? -Infinity) <= day && (s.to ?? Infinity) > day)) return "disputed";
    if (r.validFrom > at || r.time.from != null && day < r.time.from) return "scheduled";
    return "current";
  }
  summary() {
    const activeRecords = this.records.filter(active);
    const summary = {
      active: activeRecords.length, classified: 0, insufficient: 0, pending: 0, paused: 0, conflicts: 0,
      excluded: this.migration?.excluded ?? 0, merged: this.migration?.merged ?? 0
    };
    for (const r of activeRecords) {
      if (r.conflicts.length || r.time.unresolved) summary.conflicts++;
      summary.insufficient += r.insufficient.length;
      summary.classified += r.segments.filter(s => r.labels.some(l => l.span[0] >= s.start && l.span[1] <= s.end)).length;
    }
    if (this.indexLag) {
      summary.pending = activeRecords.reduce((n, r) => n + r.segments.length, 0) - summary.classified - summary.insufficient;
      summary.paused = summary.pending;
    } else for (const { state, n } of this.db.prepare("SELECT state,count(*) n FROM profile_queue WHERE user_id=? GROUP BY state").all(this.user)) {
      if (state === "pending" || state === "paused") summary.pending += n;
      if (state === "paused") summary.paused = n;
    }
    return { ...summary, indexLag: Number(Boolean(this.indexLag)) };
  }
  // Authenticated first-party management or a paired direct turn. No raw session or workspace
  // identifiers leave the owner. Backend membership is checked by the registry.
  manage({ profileId, actor, action, cursor = 0, limit = 30, expectedRevision, operationId, id, content, start, end }, proof = null) {
    this.assertCurrent();
    if (profileId !== null && !this.enabled(profileId)) denied();
    const actorKey = JSON.stringify([actor.backendId, actor.agentId]);
    if (action !== "list") {
      const fingerprint = sha256(JSON.stringify([actorKey, action, expectedRevision, id, content, start, end]));
      const reason = proof ? "direct-" + proof.hash : "ui-" + fingerprint;
      const prior = this.db.prepare("SELECT actor,reason,revision FROM profile_receipts WHERE user_id=? AND operation=?").get(this.user, operationId);
      if (prior) {
        this.count("replays");
        if (prior.actor !== actorKey || prior.reason !== reason || proof && this.revision !== prior.revision) conflict();
      } else {
        if (this.revision !== expectedRevision) { this.count("revisionConflict"); conflict(); }
        const records = structuredClone(this.records), now = this.memory.now();
        const target = records.find(r => r.id === id);
        if (action !== "add" && (!target || !this.visible(target))) conflict();
        if (action === "delete") {
          for (const r of records) if (r.entryId === target.entryId) tombstone(r, "deleted", now);
        } else {
          const r = action === "trim" ? this.trimmed(profileId, target, start, end, now)
            : this.make(manualItem(profileId, content.trim(), now), { classification: "explicit" });
          if (proof) {
            if (r.workspaceRef || r.time.partition || r.time.unresolved) denied();
            if (action === "trim") {
              r.origins = target.origins.map(o => ({ ...o, excerptHash: r.hash }));
            } else {
              r.origins = [{ profileId: null, refs: [operationId], manual: false, detached: true,
                directHash: proof.hash, at: proof.at, quoteHash: r.hash }];
              r.lastConfirmedAt = r.time.occurredAt = proof.at;
            }
          }
          if (target) {
            if (target.workspaceRef && target.workspaceRef !== r.workspaceRef) denied();
            this.keepUnchangedLabels(target, r);
            r.entryId = target.entryId; r.revision = target.revision + 1; r.replaces = target.id;
            tombstone(target, "superseded", now);
          }
          const duplicate = records.find(p => active(p) && same(p, r));
          if (duplicate) this.mergeEvidence(duplicate, r);
          else records.push(r);
        }
        this.commit(records, { actor: actorKey, reason, operation: operationId });
      }
    }
    if (proof) return;
    const all = this.records.filter(r => this.visible(r));
    const page = all.slice(cursor, cursor + limit), asOf = this.memory.now();
    const { iso } = require("./recall-calendar.cjs");
    return {
      supported: true, access: profileId === null && !this.externalTurns.connected(actor) ? "management" : "chat", revision: this.revision, summary: action === "list" ? { ...this.summary(), ...this.metrics } : this.summary(),
      nextCursor: cursor + page.length, hasMore: cursor + page.length < all.length,
      items: page.map(r => ({
        id: r.id, entryId: r.entryId, revision: r.revision, content: r.content,
        facets: [...new Set(r.labels.map(l => l.facet))], scenes: r.time.subject,
        state: this.stateAt(r, asOf), timezone: r.time.timezone,
        sourceKinds: [...new Set(r.origins.filter(o => this.liveOrigin(o)).map(o => o.manual ? "manual" : "conversation"))],
        from: r.time.from == null ? null : iso(r.time.from), until: r.time.to == null ? null : iso(r.time.to),
        occurredAt: r.time.occurredAt, lastConfirmedAt: r.lastConfirmedAt, exception: r.time.single,
        conflicts: r.conflicts, unresolved: r.time.unresolved, sources: r.origins.filter(o => this.liveOrigin(o)).length
      }))
    };
  }
  document() {
    this.assertCurrent();
    if (this.records.some(r => active(r) && !this.visible(r))) withdrawn();
    return { kind: "USER", content: this.text, revision: this.digest, readOnly: false, localDirectory: this.directory };
  }
  edit(profileId, body, expected, external = false) {
    if (expected !== this.digest) conflict();
    if (!external) this.document();
    if (typeof body !== "string" || !body.isWellFormed() || Buffer.byteLength(body) > 16 * 1024 * 1024) invalid();
    const records = structuredClone(this.records), old = records.filter(active);
    const blocks = splitEntries(body), ids = new Set(blocks.map(b => b.id));
    if (blocks.length !== ids.size || old.length && (!blocks.length || old.length - blocks.length > Math.max(1, old.length / 2))) invalid();
    let text = body;
    for (const b of blocks.toReversed()) text = text.slice(0, b.start) + text.slice(b.end);
    const form = projectTemplate("USER.md", text);
    if (form) text = form.text;
    if (/shoggoth-memory-entry/iu.test(text)) invalid();
    const now = this.memory.now(), map = new Map(old.map(r => [r.entryId, r]));
    const make = content => this.make(manualItem(profileId, content, now), { classification: "explicit", external });
    for (const b of blocks) {
      const r = map.get(b.id);
      if (!r) invalid();
      if (sha256(b.content) === r.hash) { r.content = b.content; continue; }
      if (!r.origins.some(o => this.liveOrigin(o))) withdrawn();
      const replacement = make(b.content);
      if (records.some(existing => !active(existing) && existing.normalized === replacement.normalized)) withdrawn();
      this.keepUnchangedLabels(r, replacement);
      replacement.entryId = r.entryId; replacement.revision = r.revision + 1; replacement.replaces = r.id;
      tombstone(r, "superseded", now); records.push(replacement);
    }
    for (const r of old) if (!ids.has(r.entryId)) tombstone(r, "deleted", now);
    for (const part of text.replace(/^# User\s*/u, "").split(/\n{2,}/u)) if (part.trim()) {
      const item = make(part.trim().replace(/^[-*] /u, ""));
      if (records.some(r => r.normalized === item.normalized && !active(r))) withdrawn();
      records.push(item);
    }
    this.commit(records, { actor: profileId ?? "owner", reason: "edit", before: external ? sha256(body) : expected,
      templateLocale: form?.locale ?? null });
    return { kind: "USER", name: "USER.md", revision: this.digest, memoryRevision: profileId ? this.memory.store.getRevision(profileId) : this.revision };
  }
}
module.exports = { UserCognition, manualItem };
