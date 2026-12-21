"use strict";

// Retrieval hints only. No hint confers visibility, creates a user fact,
// changes the text, or licenses a write. Neutral in the native ranker is 5.
const { memoryTrust } = require("../memory-content");
const { workspaceMemoryRef } = require("../memory-workspace");
const workspaceKey = /^workspace:[a-f0-9]{64}$/u;
const neutral = Object.freeze({ importance: 5, projectKey: null });
const personalRule =
  /我(?:明确)?(?:要求|规定|不接受|绝不|禁止|不允许)|我的(?:底线|规则|原则)|未经.{0,20}(?:不得|不能|必须)|\b(?:I require|my rule|must not|never allow)\b/iu;
const stable =
  /(?:^|[，,。；;：:\s-])(?:以后|今后|一直|长期|默认|始终|每次|我(?:偏好|习惯|通常|喜欢|重视|在意|看重))|\b(?:I (?:prefer|usually|value)|by default|always)\b/iu;
const uncertain =
  /这次|本次|临时|暂时|可能|假如|假设|例如|据说|[？?]|我(?:希望|想要|相信|觉得|认为)|\b(?:maybe|suppose|example|this time|I (?:hope|believe|think))\b/iu;
function importance(text, labels = []) {
  if (!text || text.length > 2048 || uncertain.test(text)) return 5;
  if (
    personalRule.test(text) ||
    labels.some(
      (l) =>
        l.facet === "08" &&
        /必须|不允许|绝不|不得|严禁|不可|\b(?:must|never)\b/iu.test(text.slice(...l.span)),
    )
  )
    return 8;
  if (labels.some((l) => l.facet === "08" || l.facet === "07")) return 7;
  if (stable.test(text) || labels.some((l) => l.facet === "04" || l.facet === "05")) return 6;
  return 5;
}

function profileTags(record) {
  if (record.status !== "active" || record.time.unresolved || record.conflicts?.length)
    return neutral;
  return {
    importance: record.time.single ? 5 : importance(record.content, record.labels),
    projectKey: workspaceKey.test(record.workspaceRef) ? record.workspaceRef : null,
  };
}
function fileTags(item, sourceProof) {
  if (
    item.status !== "active" ||
    item.sensitivity !== "normal" ||
    item.sharedUser ||
    (!["MEMORY.md", "USER.md"].includes(item.memoryPath) &&
      !/^memory\/\d{4}-\d\d-\d\d\.md$/u.test(item.memoryPath))
  )
    return neutral;
  const trust = memoryTrust(item);
  if (trust === "untrusted") return neutral;
  // Product writes directory first, then the common repository for project
  // facts. Neither a display name nor the reader's cwd is a binding.
  const refs = item.sourceRefs.filter((ref) => workspaceKey.test(ref));
  const projectKey =
    item.scope === "project" && refs.length <= 2
      ? refs.at(-1)
      : item.scope === "workspace" && refs.length === 1
        ? refs[0]
        : null;
  // Raw projections, daily summaries and model inferences carry no
  // independently verified priority. Curated native annotations win later.
  const weight =
    !item.projection && item.confidence === 1 && item.type !== "temporary"
      ? importance(item.content)
      : 5;
  // Older Agent notes need both an explicit project reference in the
  // user's own words and a verified source. Never derive a key from a name.
  const scoped =
    !item.projection &&
    item.scope === "agent" &&
    /(?:本|当前|这个)(?:项目|工作区|仓库)|\bthis (?:project|repo|workspace)\b/iu.test(item.content);
  const proof = trust === "agent" && (weight !== 5 || scoped) ? sourceProof?.(item) : null;
  const confirmed = trust === "owner" || proof?.exact === true;
  const inferredKey =
    scoped && proof?.exact && workspaceKey.test(proof.projectKey) ? proof.projectKey : null;
  return {
    importance: confirmed ? weight : 5,
    projectKey: projectKey || inferredKey,
    // renderMemoryEntry stores the first directory ref. Its verified repo
    // alias can rank the same project across worktrees, never grant access.
    ...(item.scope === "project" && refs.length === 2 && !item.projection
      ? { directoryKey: refs[0] }
      : {}),
  };
}
function sessionTags(workspace) {
  return workspace && typeof workspace === "string" && workspace.startsWith("/")
    ? { importance: 5, projectKey: workspaceMemoryRef(workspace) }
    : neutral;
}

// A delimiter from the next managed entry can overlap a chunk by one line.
// Verify provenance lazily, at most once per overlapping fact in a batch.
// These ranges never escape the authorised source read view.
function fileRanges(items, sourceProof) {
  return items
    .map((item) => ({
      start: item.startLine + (item.projection ? 0 : 1),
      end: item.endLine - (item.projection ? 0 : 1),
      read: () => fileTags(item, sourceProof),
    }))
    .sort((a, b) => a.start - b.start);
}
function tagsForRange(ranges, start, end) {
  let hit;
  for (const range of ranges) {
    if (range.start > end) break;
    if (range.end < start) continue;
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    const value = (range.tags ??= range.read());
    if (
      hit &&
      (hit.projectKey !== value.projectKey ||
        hit.directoryKey !== value.directoryKey ||
        hit.importance !== value.importance)
    )
      return neutral;
    hit = value;
  }
  return hit ?? neutral;
}
module.exports = { profileTags, fileTags, sessionTags, fileRanges, tagsForRange, neutral };
