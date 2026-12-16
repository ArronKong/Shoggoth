"use strict";

const { digest, fail } = require("./condition-watch-protocol");
const { quotedLiteral } = require("./follow-up-investigation");

function groupPriceRequested(source, excerpts) {
  const matches = (text) => {
    const prose = text.replace(/https?:\/\/[^\s<>"'\x60，。；！？（）【】]+/giu, " ");
    return (
      quotedLiteral(text, source.url) &&
      quotedLiteral(prose, source.sku) &&
      quotedLiteral(prose, source.seller) &&
      /比价|历史价|实测价|\bprice history\b|\bcompare prices\b/iu.test(prose) &&
      !/(?:不要|不用|禁止|不得|别).{0,8}(?:比价|历史价|实测价)|\b(?:never|not|without|don't)\b/iu.test(
        prose,
      )
    );
  };
  return excerpts.some(
    ({ text, quote }) => text.includes(quote) && matches(text) && matches(quote),
  );
}

// GroupChatStore has one local user. Only direct user messages can bind a
// plan. Keep a digest of the exact rows, not copies of group conversation.
function groupProof(host, target, edits = []) {
  const { ownerScope, groupId, memberId, profileId } = target;
  const db = host.groups.store;
  if (!db.cronDeliveryGroup(target, profileId)) fail("WATCH_TARGET_INVALID");
  const ids = new Set([target.messageId, ...(target.sourceMessageIds ?? []), ...edits]);
  const messages = [...ids].map((id) => {
    const row = id && db.getMessage(id);
    if (
      !row ||
      row.groupId !== groupId ||
      row.author?.kind !== "user" ||
      row.contextExcluded ||
      !row.originKey?.startsWith("user:") ||
      row.originKey.startsWith("user:agent-request:")
    )
      fail("WATCH_TARGET_INVALID");
    return [
      row.id,
      row.seq,
      row.originKey,
      row.author,
      row.body,
      row.mentions ?? null,
      row.sendPayloadDigest ?? null,
    ];
  });
  return digest([ownerScope, groupId, memberId, profileId, messages]);
}

function publicWatch(source) {
  return (
    !!source &&
    !source.comparePath &&
    ["public_json", "public_html", "feed", "product_offer", "github_pr"].includes(source.kind)
  );
}

// A sequence binds the source as edited when it was attached. The original
// price history grant separately stays anchored to its creation messages.
function groupSourceProof(host, target) {
  return groupProof(host, target, target.updateMessageId ? [target.updateMessageId] : []);
}

function groupReceipt(host, target, watchId, eventId, text) {
  const db = host.groups.store;
  if (!db.cronDeliveryGroup(target, target.profileId)) fail("WATCH_TARGET_INVALID");
  const receipt = db.getWatchReceipt(target.groupId, watchId, eventId);
  if (!receipt) return null;
  const message = db.getMessage(receipt.messageId);
  if (
    message?.groupId !== target.groupId ||
    message.contextExcluded ||
    message.author?.kind !== "member" ||
    message.author.memberId !== target.memberId ||
    message.origin?.watchId !== watchId ||
    message.origin.watchEventId !== eventId ||
    (text !== undefined && message.body !== text)
  )
    fail("WATCH_TARGET_INVALID");
  return receipt;
}

module.exports = { groupProof, groupSourceProof, publicWatch, groupReceipt, groupPriceRequested };
