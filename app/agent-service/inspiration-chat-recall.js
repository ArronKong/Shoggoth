"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { hashText } = require("./e5-encoder");
const { E5_MODEL } = require("./e5-model-contract");
const { openDatabase, transaction } = require("./inspiration-database");
const { hasSecret } = require("./memory-content");
const { sourceLanguage, createLanguageScoreCenter } = require("./memory-semantic-ranking");
const {
  ensurePrivateDirectoryTree,
  lstatIfExists,
  validatePrivateFileStat,
} = require("./security");
const {
  cjkContentWords,
  cjkQueryVariants,
  foldChinese,
} = require("./shoggoth-memory/cjk-query.cjs");

const MAX_INSPIRATION_RECALL = 100;
const INSPIRATION_CONTEXT_ID = "inspiration-chat-recall";
const RECALL_RULE =
  "Bring up an Inspiration note only when it directly changes the advice or adds a concrete example or constraint. Answer standalone facts and routine operations directly. " +
  (require("./thoughtful-follow-through").thoughtfulFollowThrough()
    ? "Respect prior refusals. Distinguish the user's idea from your own advice. "
    : "Give each note mention its own natural sentence and put your advice in a separate sentence. ") +
  "Every note mention must link the phrase describing its idea as [[spark:UUID|short phrase]], using the supplied UUID, even if you mentioned it before. Use the user's language and attribute ideas to their notes without assuming a current decision or permission to act.";
const NOTE_MARKER = /\[\[spark:([a-f0-9-]{1,36})(?:\|([^\[\]\r\n]{0,160}))?\]\]/gu;
const INCOMPLETE_MARKER =
  /(?:\[\[spark:[a-f0-9-]{0,36}(?:\|[^\[\]\r\n]{0,160})?\]?|\[\[?(?:s(?:p(?:a(?:r(?:k)?)?)?)?)?)$/u;
const FEEDBACK =
  /^(?:(这条以后别再提|别再提这条|以后不要主动提起这条|不要再提这条)|(这次先不聊|这次先不提|先不聊这条)|(don['’]t bring (?:it|this) up again|never bring (?:it|this) up)|(not this time|let['’]s skip (?:it|this) for now))[。！.!]?$/iu;
const SMALL_TALK =
  /^(?:好(?:的)?|嗯+|谢谢|继续|可以|收到|明白了|你好|hi|hey|ok(?:ay)?|thanks|yes|no)[。！.!?？\s]*$/iu;
const SIMPLE_ARITHMETIC =
  /^\s*[\d０-９.．]+\s*(?:加(?:上)?|减(?:去)?|乘以?|除以|[+\-×÷*/])\s*[\d０-９.．]+\s*(?:等于)?\s*(?:几|多少)?\s*[=。?？!！]?\s*$/u;
const TOPIC_SWITCH =
  /^(?:好[，, ]+)?(?:换(?:个|一个)?话题|聊点别的|说点别的|另一个问题|另外(?:想问|一件事)|new topic\b|changing (?:the )?subject\b|on another topic\b|unrelated question\b)/iu;
const FOLLOW_UP =
  /^(?:那(?:么)?|这[个条些种点里]|刚才|上面|接着|继续|具体|再(?:说|讲|展开|举)|展开|详细|what about\b|then\b|and\b|how (?:would|does) (?:that|it)\b|(?:tell me more|elaborate)\b)/iu;
const ADD_TO_TOPIC =
  /(?:还|也|再).{0,12}(?:加|放|接|套|合)(?:到|进|回)?(?:去|里面|上面)|^(?:那(?:么)?[，, ]*)?(?:这(?:一步|里(?:怎么|能不能)|(?:个|套)(?:方案|做法|设计|交互|实现|思路))|刚才的|接着上一)|\b(?:add|include|put) .{1,60} (?:to|in) (?:it|this|that)\b/iu;
const ASK_ABOUT_NOTE =
  /(?:那条|这条|刚才|上面|上一条|提到|引用).{0,16}(?:便签|笔记|灵感|那条)|(?:便签|笔记|摘录)的?(?:原文|全文|内容)|(?:原文|全文)(?:是什么|呢|怎么写)|\b(?:that|this|the previous|the cited) (?:inspiration )?(?:note|excerpt)\b|\b(?:original text|what (?:did|does) (?:it|the note) say)\b/iu;
const ASK_ABOUT_LAST_NOTE =
  /^(?:刚才|上面|你提到的)?(?:那条|这条)(?:能|可以|怎么|具体|说说|展开|呢|[?？])/u;
const TOPIC_FILLER = new Set(
  "具体 详细 继续 展开 解释 示例 例子 举例 刚才 上面 一点 部分 怎么办 细节 实现 操作 步骤 方案 建议 觉得 想法 一起 another example examples detail details elaborate explain more please specifically suggestion steps".split(
    " ",
  ),
);
const COMMON_ENGLISH = new Set(
  "a an and are as at be but by can could did do does for from had has have how i if in is it me my of on one or our should so that the their then there these they this to up us use was we were what when where which who will with would you your".split(
    " ",
  ),
);
const EXCERPT_POINTS = 240;
const VECTOR_BYTES = E5_MODEL.dimensions * Float32Array.BYTES_PER_ELEMENT;
const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });

const noteText = (note) => [note.title, note.body].filter(Boolean).join("\n");
const eligible = (note) => Boolean(note && !note.chatRecallHidden && noteText(note).trim());
const reference = (note, text, start, end) => ({
  id: note.id,
  revision: note.revision,
  hash: hashText(text),
  start,
  end,
});

function inspirationIndexPath(paths) {
  return path.join(
    paths.cacheDir,
    "inspiration-recall-" + E5_MODEL.revision.slice(0, 12) + "-v2.sqlite",
  );
}

function recallWords(text) {
  return [...new Set(cjkContentWords(text).filter((word) => !COMMON_ENGLISH.has(word)))]
    .sort((a, b) => b.length - a.length)
    .slice(0, 12);
}

function recentTurns(events, runId) {
  const completed = new Set();
  const messages = [];
  for (let i = events.length - 1; i >= 0 && events.length - i <= 120 && messages.length < 6; i--) {
    const event = events[i];
    if (event.contextExcluded || event.runId === runId || !event.runId) continue;
    if (
      event.kind === "status" &&
      event.content?.transcriptType === "terminal" &&
      event.content.status === "completed"
    ) {
      completed.add(event.runId);
    }
    if (
      completed.has(event.runId) &&
      ["user", "assistant"].includes(event.kind) &&
      event.content?.phase !== "commentary" &&
      event.content?.text?.trim()
    )
      messages.push(event);
  }
  return messages;
}

// Receipts are scoped to the product conversation. A failed send cannot replace
// the current topic. A linked reply that was already shown still counts once.
function previousTopic(events, runId) {
  const completed = new Set(),
    shown = new Set(),
    receipts = new Map(),
    users = new Map();
  for (const event of events) {
    if (!event.runId || event.runId === runId) continue;
    const data = event.content;
    if (
      event.kind === "status" &&
      data?.transcriptType === "terminal" &&
      data.status === "completed"
    )
      completed.add(event.runId);
    if (
      event.kind === "status" &&
      data?.transcriptType === "inspiration.context.supplied" &&
      data.topicId
    )
      receipts.set(event.runId, event);
    if (event.contextExcluded) continue;
    if (event.kind === "user" && data?.text?.trim()) users.set(event.runId, data.text);
    if (event.kind === "assistant" && data?.inspirationCitations?.length) shown.add(event.runId);
  }
  const latest = [...receipts.values()].findLast(
    (event) => completed.has(event.runId) || shown.has(event.runId),
  );
  if (!latest) return null;
  const id = latest.content.topicId;
  const opener = users.get(id),
    previous = users.get(latest.runId) || opener;
  const cited = new Set(),
    deliveries = [];
  let latestMention = [],
    lastReply = "";
  for (const event of events) {
    if (receipts.get(event.runId)?.content.topicId !== id) continue;
    if (
      event.kind === "assistant" &&
      !event.contextExcluded &&
      event.content?.phase !== "commentary"
    ) {
      const ids = (event.content.inspirationCitations || []).map((ref) => ref.id);
      if (ids.length) latestMention = ids;
      for (const noteId of ids) cited.add(noteId);
      if (event.content.text && completed.has(event.runId)) lastReply = event.content.text;
    }
  }
  for (const event of receipts.values()) {
    if (event.content.topicId === id && (completed.has(event.runId) || shown.has(event.runId)))
      deliveries.push(event.content);
  }
  return { id, opener, previous, cited, deliveries, latestMention, lastReply };
}

function sameTopic(text, topic) {
  if (SMALL_TALK.test(text) || ADD_TO_TOPIC.test(text)) return true;
  const terms = recallWords(text).filter((term) => !TOPIC_FILLER.has(term));
  const priorWords = new Set(
    cjkContentWords([topic.opener, topic.previous].filter(Boolean).join("\n").slice(0, 1800)),
  );
  const common = terms.filter((term) => priorWords.has(term));
  if (
    (common.length >= 2 && common.length / terms.length >= 0.35) ||
    (common.length === 1 && (terms.length <= 2 || common[0].length >= 5))
  )
    return true;
  const lastAnswer = new Set(
    cjkContentWords(topic.lastReply.slice(0, 1800).replace(/\]\(#spark:[a-f0-9-]+\)/gu, "]")),
  );
  const answerOverlap = terms.filter((term) => lastAnswer.has(term)).length;
  if (answerOverlap >= 2 && answerOverlap / terms.length >= 0.5) return true;
  return (
    FOLLOW_UP.test(text) &&
    (terms.length === 0 || (terms.length <= 4 && (common.length > 0 || answerOverlap > 0)))
  );
}

function inspirationTopicInstructions(recall) {
  if (!recall?.topicId) return [];
  const scope = `Inspiration topic ${recall.topicId}: use only note evidence introduced in turns with this topic ID.`;
  if (recall.clarify) return [scope, "Ask which note the user means."];
  if (recall.unavailable)
    return [
      scope,
      "The requested note is no longer available. Continue from the conversation without quoting its original.",
    ];
  if (recall.requestedId)
    return [
      scope,
      `Continue discussing the requested note ${recall.requestedId}. Link to its original with [[spark:UUID|phrase]] when useful. Bring up no other notes.`,
    ];
  if (recall.reused)
    return [
      scope,
      "Build on the discussion without announcing a note already mentioned in this topic. Introduce a different note only if it adds a concrete point, in its own sentence with its inline [[spark:UUID|phrase]] link.",
    ];
  return [
    scope,
    "Use only notes supplied for this turn's topic. Earlier topics' notes are inactive.",
  ];
}

function excerpt(text, terms, hit) {
  let best;
  for (const { segment, index } of sentences.segment(text)) {
    const folded = foldChinese(segment);
    const overlap = hit
      ? Math.max(0, Math.min(index + segment.length, hit.end) - Math.max(index, hit.start))
      : 0;
    const score =
      terms.reduce((total, word) => total + (folded.includes(word) ? word.length : 0), 0) * 8 +
      Math.min(overlap, 60);
    if (!best || score > best.score) best = { score, segment, index };
  }
  const part = best.segment.trimStart();
  let start = best.index + best.segment.length - part.length;
  const points = Array.from(part);
  if (points.length > EXCERPT_POINTS) {
    const match = terms
      .map((word) => part.toLocaleLowerCase().indexOf(word))
      .filter((index) => index >= 0);
    const focus = match.length ? Math.min(...match) : Math.max(0, (hit?.start ?? start) - start);
    const lead = Math.min(
      Math.max(0, Array.from(part.slice(0, focus)).length - 48),
      points.length - EXCERPT_POINTS,
    );
    start += points.slice(0, lead).join("").length;
    return {
      start,
      excerpt: points
        .slice(lead, lead + EXCERPT_POINTS)
        .join("")
        .trimEnd(),
    };
  }
  return { start, excerpt: part.trimEnd() };
}

function modelEvidence(entries) {
  return JSON.stringify(
    entries.map((entry) => ({
      ref: "[[spark:" + entry.ref.id + "]]",
      source: "Inspiration note",
      date: new Date(entry.createdAt).toISOString().slice(0, 10),
      excerpt: entry.excerpt,
      use: "Refer to this excerpt only if it adds a concrete point to this answer.",
    })),
  );
}

const citationLabel = (label) => (label || "").trim().replace(/[\\`*_~!<>&]/gu, "\\$&");

function resolveInspirationCitations(text, refs, isCurrent) {
  if (typeof text !== "string" || !text.includes("[[spark:")) return { text, citations: [] };
  const byId = new Map((refs || []).map((ref) => [ref.id, ref]));
  const citations = [];
  let clean = "",
    next = 0;
  for (const { 0: marker, 1: id, 2: label, index } of text.matchAll(NOTE_MARKER)) {
    clean += text.slice(next, index);
    const phrase = citationLabel(label),
      start = clean.length;
    clean += phrase;
    next = index + marker.length;
    const ref = byId.get(id);
    if (phrase && ref && isCurrent(ref))
      citations.push({ id, revision: ref.revision, start, end: clean.length });
  }
  return { text: (clean + text.slice(next)).trimEnd(), citations };
}

// The streamed text and the context transcript stay readable on their own.
// Add links after text projection has determined the visible segment.
function linkInspirationCitations(text, citations, offset) {
  let markdown = "",
    next = 0;
  const links = new Map();
  for (const { id, revision, start, end } of citations) {
    const from = start - offset,
      to = end - offset;
    if (from < next || to > text.length) continue;
    markdown += text.slice(next, from) + "[" + text.slice(from, to) + "](#spark:" + id + ")";
    links.set(id, { id, revision });
    next = to;
  }
  return { text: markdown + text.slice(next), inspirationCitations: [...links.values()] };
}

// Mask punctuation inside markers before sentence splitting. In the stream,
// keep the unfinished sentence until its source (which can be at the end) is known.
function filterInspirationSentences(text, blocked, { flush = true, seen = new Set() } = {}) {
  if (flush && !text.includes("[[spark:")) return { text, tail: "" };
  const masked = text
    .replace(NOTE_MARKER, (marker) => "x".repeat(marker.length))
    .replace(INCOMPLETE_MARKER, (marker) => "x".repeat(marker.length));
  const parts = [...sentences.segment(masked)];
  const tail = !flush && parts.length ? text.slice(parts.pop().index) : "";
  const clean = [];
  for (const { segment, index } of parts) {
    const original = text.slice(index, index + segment.length);
    const refs = [...original.matchAll(NOTE_MARKER)].map((match) => match[1]);
    if (refs.some((id) => blocked.has(id) || seen.has(id))) continue;
    for (const id of refs) seen.add(id);
    clean.push(original);
  }
  return { text: clean.join(""), tail };
}

function projectInspirationDelta(delta, tail = "", restrictions) {
  if (restrictions) {
    const filtered = filterInspirationSentences(tail + delta, restrictions.blocked, {
      flush: false,
      seen: restrictions.seen,
    });
    return { text: projectInspirationDelta(filtered.text).text, tail: filtered.tail };
  }
  if (!tail && !delta.includes("[")) return { text: delta, tail: "" };
  const text = (tail + delta).replace(NOTE_MARKER, (_marker, _id, label) => citationLabel(label));
  const pending = INCOMPLETE_MARKER.exec(text)?.[0] ?? "";
  return { text: pending ? text.slice(0, -pending.length) : text, tail: pending };
}

class InspirationChatRecall {
  constructor({ store, paths, embedding, allowed, logger = console }) {
    this.store = store;
    this.paths = paths;
    this.embedding = embedding;
    this.allowed = allowed;
    this.logger = logger;
    this.cachePath = inspirationIndexPath(paths);
    this.cursor = "";
    this.dirty = new Set();
    this.temporary = new Map();
    this.listening = false;
    this.onChange = (ids) => {
      for (const id of ids || []) this.dirty.add(id);
      this.schedule();
    };
  }

  start() {
    if (!this.listening) {
      this.listening = true;
      this.store.on("changed", this.onChange);
    }
    this.schedule();
  }

  close() {
    this.listening = false;
    this.store.off("changed", this.onChange);
    clearTimeout(this.timer);
    this.timer = null;
    this.cache?.close();
    this.cache = null;
    this.cursor = "";
    this.dirty.clear();
    this.temporary.clear();
  }

  database() {
    if (!this.cache) {
      const dir = this.paths.cacheDir;
      ensurePrivateDirectoryTree(dir, this.paths.trustedRoot);
      // This index can be rebuilt from the shared owner. Version the file when
      // changing its schema or the text passed to the encoder.
      const db = openDatabase(this.cachePath);
      try {
        db.exec(
          "CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, hash TEXT NOT NULL, language TEXT NOT NULL);" +
            "CREATE TABLE IF NOT EXISTS passages (id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE," +
            " start INTEGER NOT NULL, end INTEGER NOT NULL, vector BLOB NOT NULL, PRIMARY KEY(id,start));",
        );
        this.cache = db;
      } catch (error) {
        db.close();
        throw error;
      }
    }
    return this.cache;
  }

  repairCache(error) {
    const code = (error?.errcode || 0) & 255;
    if (![11, 26].includes(code) && !/^SQLITE_(CORRUPT|NOTADB)(?:_|$)/u.test(error?.code || ""))
      return false;
    try {
      this.cache?.close();
      this.cache = null;
      const files = ["", "-wal", "-shm", "-journal"]
        .map((suffix) => this.cachePath + suffix)
        .filter((file) => {
          const stat = lstatIfExists(file);
          if (stat) validatePrivateFileStat(stat, file);
          return Boolean(stat);
        });
      for (const file of files) fs.unlinkSync(file);
      this.cursor = "";
      this.schedule();
      return true;
    } catch (cause) {
      this.logger.warn?.("[inspiration] chat recall cache unavailable:", cause?.code ?? "unknown");
      return false;
    }
  }

  schedule(delay = 80) {
    if (
      !this.listening ||
      this.timer ||
      this.indexing ||
      (this.cursor === null && !this.dirty.size)
    )
      return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.indexing = true;
      this.index().then(
        () => {
          this.indexing = false;
          this.schedule();
        },
        (error) => {
          this.indexing = false;
          if (!this.repairCache(error)) this.schedule(30_000);
        },
      );
    }, delay);
    this.timer.unref?.();
  }

  async index() {
    const batch = [...this.dirty].slice(0, 16);
    const scan = !batch.length && this.cursor !== null;
    if (scan) batch.push(...this.store.recallPage(this.cursor, 16).map((item) => item.id));
    if (!batch.length) {
      this.cursor = null;
      return;
    }
    const db = this.database();
    for (const id of batch) {
      if (!this.listening || db !== this.cache) return;
      this.dirty.delete(id);
      try {
        const note = this.store.get(id);
        if (!eligible(note)) {
          db.prepare("DELETE FROM documents WHERE id=?").run(id);
        } else {
          const text = noteText(note),
            hash = hashText(text);
          if (db.prepare("SELECT hash FROM documents WHERE id=?").get(id)?.hash !== hash) {
            const chunks = await this.embedding().request(
              "encode-inspiration",
              { text },
              { timeoutMs: 15_000 },
            );
            if (!this.listening || db !== this.cache) return;
            if (this.isCurrent({ id, hash }))
              transaction(db, () => {
                db.prepare("DELETE FROM documents WHERE id=?").run(id);
                db.prepare("INSERT INTO documents VALUES (?, ?, ?)").run(
                  id,
                  hash,
                  sourceLanguage(text),
                );
                const write = db.prepare("INSERT INTO passages VALUES (?, ?, ?, ?)");
                for (const chunk of chunks) {
                  write.run(
                    id,
                    chunk.start,
                    chunk.end,
                    Buffer.from(
                      chunk.vector.buffer,
                      chunk.vector.byteOffset,
                      chunk.vector.byteLength,
                    ),
                  );
                }
              });
          }
        }
      } catch (error) {
        if (!scan && this.listening) this.dirty.add(id);
        throw error;
      }
      if (scan) this.cursor = id;
    }
    if (scan && batch.length < 16) this.cursor = null;
  }

  isCurrent(ref) {
    try {
      const note = this.store.get(ref.id);
      return eligible(note) && hashText(noteText(note)) === ref.hash;
    } catch {
      return false;
    }
  }

  usable(profile, run) {
    return this.allowed(profile, run);
  }

  feedback(query, history, sessionId, operationId) {
    const match = FEEDBACK.exec(query);
    if (!match) return null;
    const last = history.find(
      (event) => event.kind === "assistant" && event.content?.inspirationCitations?.length,
    );
    const refs = [...new Set(last?.content.inspirationCitations.map((ref) => ref.id))];
    if (refs.length !== 1) return { result: refs.length ? "ambiguous" : "unavailable" };
    const id = refs[0],
      note = this.store.get(id);
    if (!note) return { result: "unavailable" };
    const permanent = Boolean(match[1] || match[3]);
    if (permanent && !note.chatRecallHidden) {
      this.store.update({
        id,
        expectedRevision: note.revision,
        operationId: "chat-recall-" + hashText(operationId),
        patch: { chatRecallHidden: true },
      });
    } else if (!permanent) {
      this.temporary.delete(sessionId);
      const phraseText = (last.content.text || "").replace(/\]\(#spark:[a-f0-9-]+\)/gu, "]");
      this.temporary.set(sessionId, {
        id,
        through: last.seq,
        words: recallWords(phraseText).slice(0, 8),
      });
      if (this.temporary.size > 128) this.temporary.delete(this.temporary.keys().next().value);
    }
    return { result: permanent ? "hidden" : "snoozed", id };
  }

  requestedNote(text, topic) {
    const folded = foldChinese(text);
    const named = [...topic.cited].filter((id) => {
      if (text.includes(id)) return true;
      const title = this.store.get(id)?.title?.trim();
      return title?.length >= 2 && folded.includes(foldChinese(title));
    });
    return named.length === 1
      ? named[0]
      : !named.length && topic.latestMention.length === 1
        ? topic.latestMention[0]
        : null;
  }

  forDispatch(prepared, nativeSessionId, runtime) {
    if (!prepared?.topic) return prepared;
    const { topic, requestedId, explicit, snoozedId, query } = prepared;
    // OpenCode sends the evidence in a per-request system message. Its next
    // turn can discuss the previous reply, but cannot cite an unseen excerpt.
    const delivered = new Map();
    if (nativeSessionId && runtime !== "opencode") {
      for (const receipt of topic.deliveries) {
        if (receipt.nativeSessionId !== nativeSessionId) continue;
        for (const ref of receipt.refs) delivered.set(ref.id, ref);
      }
    }
    const retained = [...delivered.values()].filter(
      (ref) =>
        (explicit ? ref.id === requestedId : !topic.cited.has(ref.id) && ref.id !== snoozedId) &&
        this.isCurrent(ref),
    );
    const entries = [];
    let unavailable = false;
    if (requestedId && !retained.some((ref) => ref.id === requestedId)) {
      try {
        const note = this.store.get(requestedId);
        if (eligible(note)) {
          const original = noteText(note),
            { start, excerpt: part } = excerpt(original, recallWords(query), null);
          if (!hasSecret(part))
            entries.push({
              ref: reference(note, original, start, start + part.length),
              createdAt: note.createdAt,
              excerpt: part,
            });
        }
      } catch (error) {
        this.logger.warn?.("[inspiration] requested note unavailable:", error?.code ?? "unknown");
      }
      unavailable = entries.length === 0;
    }
    return {
      entries,
      retained,
      topicId: topic.id,
      reused: true,
      requestedId,
      unavailable,
      clarify: explicit && !requestedId,
      blocked: [...topic.cited].filter((id) => id !== requestedId || unavailable),
    };
  }

  async semantic(query, signal) {
    const db = this.database();
    if (!db.prepare("SELECT 1 FROM passages LIMIT 1").get()) return new Map();
    const vector = await this.embedding().request(
      "encode-query",
      { text: query },
      { timeoutMs: 700 },
    );
    signal?.throwIfAborted();
    if (
      db !== this.cache ||
      !(vector instanceof Float32Array) ||
      vector.byteLength !== VECTOR_BYTES
    )
      return new Map();
    const found = new Map();
    const floats = new Float32Array(E5_MODEL.dimensions);
    const bytes = new Uint8Array(floats.buffer);
    for (const row of db
      .prepare(
        "SELECT p.id,d.hash,d.language,p.start,p.end,p.vector FROM passages p JOIN documents d ON p.id=d.id",
      )
      .iterate()) {
      if (row.vector.byteLength !== VECTOR_BYTES) continue;
      bytes.set(row.vector);
      let cosine = 0;
      for (let i = 0; i < floats.length; i++) cosine += floats[i] * vector[i];
      if ((found.get(row.id)?.cosine ?? -Infinity) < cosine) {
        found.set(row.id, {
          hash: row.hash,
          language: row.language,
          cosine,
          start: row.start,
          end: row.end,
        });
      }
    }
    const center = createLanguageScoreCenter(),
      language = sourceLanguage(query);
    for (const hit of found.values()) center.add(hit.language, hit.cosine);
    const enoughData = found.size >= 5;
    for (const [id, hit] of found) {
      const same = hit.language === language;
      const lift = hit.cosine - center.offset(hit.language);
      // Multilingual E5 has different cosine ranges within and across languages.
      // A corpus-relative check rejects candidates that merely share the language or topic.
      const qualify = enoughData
        ? (hit.cosine >= (same ? 0.88 : 0.75) && (lift >= 0.015 || hit.cosine >= 0.91)) ||
          (same && hit.cosine >= 0.87 && lift >= 0.024)
        : hit.cosine >= (same ? 0.868 : 0.79);
      if (!qualify) found.delete(id);
    }
    return found;
  }

  async prepare({ profile, run, query, events, sessionId, operationId, signal }) {
    if (!this.usable(profile, run) || !query?.trim() || query.trimStart().startsWith("/"))
      return null;
    this.start();
    const text = query.trim();
    const history = recentTurns(events, run.id);
    try {
      const feedback = this.feedback(text, history, sessionId, operationId);
      if (feedback) return { entries: [], feedback: feedback.result };
      if (
        (SMALL_TALK.test(text) && !/^继续[。！.!?？\s]*$/u.test(text)) ||
        SIMPLE_ARITHMETIC.test(text)
      )
        return null;
      const prior = previousTopic(events, run.id),
        switchTopic = TOPIC_SWITCH.test(text);
      const explicit =
        !switchTopic &&
        (ASK_ABOUT_NOTE.test(text) ||
          (prior?.latestMention.length && ASK_ABOUT_LAST_NOTE.test(text)));
      if (prior && !switchTopic && (explicit || sameTopic(text, prior))) {
        return {
          topic: prior,
          query: text,
          explicit,
          requestedId: explicit ? this.requestedNote(text, prior) : null,
          snoozedId: this.temporary.get(sessionId)?.id,
        };
      }
      if (SMALL_TALK.test(text)) return null;
      const searchText = switchTopic
        ? text.replace(TOPIC_SWITCH, "").replace(/^[\s，、：:,.。!?！？]+/u, "")
        : text;
      if (!searchText.trim()) return { entries: [], topicId: run.id };
      const currentTerms = recallWords(searchText);
      const followUp = !prior && !switchTopic && currentTerms.length < 3 && FOLLOW_UP.test(text);
      const priorUser = followUp && history.find((event) => event.kind === "user");
      const topic = priorUser
        ? priorUser.content.text.slice(0, 420) + "\n" + searchText
        : searchText;
      const terms = priorUser ? recallWords(topic) : currentTerms;
      if (!terms.length) return null;
      const variants = [...new Set(terms.flatMap(cjkQueryVariants))];
      const lexical = new Map();
      for (const note of this.store.recallLexical(variants)) {
        if (eligible(note)) lexical.set(note.id, note);
      }
      let semantic = new Map();
      try {
        semantic = await this.semantic(topic.slice(0, 440), signal);
      } catch (error) {
        this.repairCache(error);
      }
      signal?.throwIfAborted();
      const totalWeight = terms.reduce((total, term) => total + Math.min(term.length, 6), 0);
      const ids = new Set([...lexical.keys(), ...semantic.keys()]);
      const latestSeq = events.at(-1)?.seq ?? 0;
      let snooze = this.temporary.get(sessionId);
      if (
        snooze &&
        (switchTopic ||
          prior ||
          latestSeq - snooze.through > 40 ||
          (!followUp && !terms.some((term) => snooze.words.includes(term))))
      ) {
        this.temporary.delete(sessionId);
        snooze = null;
      }
      const ranked = [];
      for (const id of ids) {
        const note = this.store.get(id);
        if (!eligible(note) || snooze?.id === id) continue;
        const original = noteText(note),
          folded = foldChinese(original);
        const matched = terms.filter((term) => folded.includes(term));
        const weight = matched.reduce((total, term) => total + Math.min(term.length, 6), 0);
        const match = semantic.get(id);
        const hit = match?.hash === hashText(original) ? match : null;
        const exactShort = terms.length === 1 && matched.length === 1;
        if (!exactShort && weight / totalWeight < 0.71 && !hit) continue;
        ranked.push({
          note,
          original,
          hit,
          score: weight / totalWeight + (hit?.cosine ?? 0) + (note.favorite ? 0.015 : 0),
        });
      }
      ranked.sort(
        (a, b) =>
          b.score - a.score ||
          b.note.updatedAt - a.note.updatedAt ||
          a.note.id.localeCompare(b.note.id),
      );
      const entries = [];
      for (const { note, original, hit } of ranked) {
        const part = excerpt(original, terms, hit);
        if (hasSecret(part.excerpt)) continue;
        entries.push({
          ref: reference(note, original, part.start, part.start + part.excerpt.length),
          createdAt: note.createdAt,
          excerpt: part.excerpt,
        });
        if (entries.length === MAX_INSPIRATION_RECALL) break;
      }
      return { entries, topicId: run.id };
    } catch (error) {
      signal?.throwIfAborted();
      this.logger.warn?.("[inspiration] chat recall unavailable:", error?.code ?? "unknown");
      return null;
    }
  }
}

module.exports = {
  InspirationChatRecall,
  inspirationIndexPath,
  INSPIRATION_CONTEXT_ID,
  RECALL_RULE,
  inspirationTopicInstructions,
  modelEvidence,
  resolveInspirationCitations,
  linkInspirationCitations,
  filterInspirationSentences,
  projectInspirationDelta,
};
