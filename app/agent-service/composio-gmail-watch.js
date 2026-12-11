const { fail, literalText, validText } = require("./condition-watch-protocol");

const SLUG = "GMAIL_NEW_GMAIL_MESSAGE";
const isGmail = (source) => source?.kind === "composio_trigger" && source.slug === SLUG;
const mailId = (value) => typeof value === "string" && /^[a-f0-9]{1,32}$/iu.test(value);
const cursor = (value) => typeof value === "string" && /^[0-9]{1,32}$/u.test(value);
const address = (value) => {
  if (typeof value !== "string") return "";
  const text = value.trim().match(/<([^<>]+)>$/u)?.[1] ?? value.trim();
  return /^[^\s<>@,;]+@[^\s<>@,;]+$/u.test(text) && text.length <= 254 ? text.toLowerCase() : "";
};
function receivedAt(raw) {
  const value =
    typeof raw === "number" || (typeof raw === "string" && /^\d+$/u.test(raw))
      ? Number(raw)
      : Date.parse(raw);
  const time = value < 1e11 ? value * 1000 : value;
  return Number.isSafeInteger(time) && time > 0 ? time : null;
}
function bodyText(raw) {
  if (typeof raw !== "string") return "";
  // Quoted replies and forwards belong to a previous turn of the email thread.
  const plain = raw
    .slice(0, 96000)
    .replace(/<blockquote\b[^>]*>[\s\S]*?<\/blockquote>/giu, "")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/giu, "")
    .replace(/<br\s*\/?\s*>|<\/p>/giu, "\n")
    .replace(/<[^>\n]{1,512}>/gu, "");
  const current = plain
    .split(
      /(?:^|\n)(?:On [^\n]{0,500} wrote:|在.{0,240}写道[：:]|[- ]{2,}(?:Original Message|Forwarded message|原始邮件)|_{4,}\s*\nFrom:)/iu,
    )[0]
    .split(/\r?\n/u)
    .filter((line) => !/^\s*>/u.test(line))
    .join("\n");
  const excerpts =
    Buffer.byteLength(current) > 3800
      ? [
          current.slice(0, 420),
          ...current
            .split(/[。！？.!?\n]+/u)
            .filter((piece) =>
              /confirm|reply|sign|deadline|invoice|确认|回[复信]|签署|截止|发票|合同/iu.test(piece),
            )
            .slice(0, 5)
            .map((piece) => piece.slice(-330)),
          current.slice(-500),
        ].join(" … ")
      : current;
  const bytes = Buffer.from(literalText(excerpts, 5000));
  return bytes
    .subarray(0, 3800)
    .toString("utf8")
    .replace(/\uFFFD$/u, "");
}
function normalizeMail(raw) {
  const headers = Array.isArray(raw?.payload?.headers) ? raw.payload.headers : [];
  const header = (key) => headers.find((row) => row?.name?.toLowerCase?.() === key)?.value;
  const id = [raw.messageId, raw.message_id, raw.id].find(mailId) ?? null;
  const sender = String(header("from") ?? raw.sender ?? "");
  const senderAddress = address(sender);
  const reply = [header("in-reply-to"), header("references")].some(
    (value) => typeof value === "string" && /<[^<>\s]+>/u.test(value),
  );
  const labels = raw.labelIds ?? raw.label_ids;
  const time = receivedAt(raw.internalDate ?? raw.messageTimestamp ?? raw.message_timestamp);
  return {
    ...raw,
    subject: literalText(String(header("subject") ?? raw.subject ?? ""), 180),
    sender: literalText(sender, 200),
    sender_address: senderAddress,
    reply_sender: reply ? senderAddress : "",
    gmailId: id,
    receivedAt: time,
    labels: Array.isArray(labels) ? labels : null,
    inbox: Array.isArray(labels) ? labels.includes("INBOX") : null,
    marketing:
      !!header("list-unsubscribe") ||
      /bulk|list|junk/iu.test(header("precedence") ?? "") ||
      labels?.includes("CATEGORY_PROMOTIONS") === true,
    mailBody: bodyText(raw.messageText ?? raw.message_text),
    bodyLimited: Buffer.byteLength(String(raw.messageText ?? raw.message_text ?? "")) > 3800,
    hasHeaders: headers.length > 0,
  };
}
function mailMatches(options = {}, data) {
  if (
    (options.senders?.length && !options.senders.includes(data.sender_address)) ||
    (options.repliesOnly && !data.reply_sender) ||
    (options.excludeMarketing && data.marketing)
  )
    return false;
  const subject = data.subject.toLowerCase();
  return (
    (!options.subjectKeywords?.length ||
      options.subjectKeywords.some((word) => subject.includes(word.toLowerCase()))) &&
    !options.excludeKeywords?.some((word) => subject.includes(word.toLowerCase()))
  );
}
function mailEvidence(raw, email) {
  return {
    id: raw.gmailId,
    sender: raw.sender,
    subject: raw.subject,
    receivedAt: raw.receivedAt,
    isReply: !!raw.reply_sender,
    marketing: raw.marketing,
    link:
      address(email) && mailId(raw.gmailId)
        ? "https://mail.google.com/mail/u/?authuser=" +
          encodeURIComponent(email) +
          "#all/" +
          raw.gmailId
        : null,
  };
}
function gmailLink(value, id) {
  if (!mailId(id) || typeof value !== "string") return null;
  try {
    const url = new URL(value),
      email = address(url.searchParams.get("authuser"));
    return email &&
      value ===
        "https://mail.google.com/mail/u/?authuser=" + encodeURIComponent(email) + "#all/" + id
      ? value
      : null;
  } catch {
    return null;
  }
}
class GmailReader {
  constructor(execute) {
    this.execute = execute;
  }

  async profile() {
    const result = await this.execute("GMAIL_GET_PROFILE", { user_id: "me" });
    if (!cursor(result?.historyId) || !address(result.emailAddress)) fail("WATCH_MAIL_EVIDENCE");
    return { historyId: result.historyId, email: address(result.emailAddress) };
  }

  async message(id, full = false) {
    if (!mailId(id)) fail("WATCH_MAIL_EVIDENCE");
    const raw = await this.execute("GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID", {
      user_id: "me",
      message_id: id,
      format: full ? "full" : "metadata",
    });
    const data = normalizeMail(raw);
    if (data.gmailId !== id || !data.receivedAt || data.inbox === null || (full && !data.mailBody))
      fail("WATCH_MAIL_EVIDENCE");
    return data;
  }

  async page(sync, config = {}) {
    const label = config.query ? null : config.labelIds || "INBOX";
    let ids, page, upper;
    const pageToken = sync.pageToken ? { page_token: sync.pageToken } : {};
    if (sync.fallback || sync.querySweep) {
      page = await this.execute("GMAIL_FETCH_EMAILS", {
        user_id: "me",
        ids_only: true,
        max_results: 25,
        ...(label ? { label_ids: [label] } : {}),
        include_spam_trash: true,
        query:
          (config.query ? "(" + config.query + ") " : "") +
          "after:" +
          Math.max(0, Math.floor(sync.fromAt / 1000) - 1) +
          " before:" +
          (Math.ceil(sync.toAt / 1000) + 1),
        ...pageToken,
      });
      if (!Array.isArray(page?.messages)) fail("WATCH_MAIL_EVIDENCE");
      ids = page.messages.map((item) => item.messageId ?? item.id);
      upper = sync.upper;
    } else {
      page = await this.execute("GMAIL_LIST_HISTORY", {
        user_id: "me",
        start_history_id: sync.historyId,
        history_types: ["messageAdded"],
        ...(label ? { label_id: label } : {}),
        max_results: 25,
        ...pageToken,
      });
      if (!cursor(page?.historyId) || (page.history != null && !Array.isArray(page.history)))
        fail("WATCH_MAIL_EVIDENCE");
      ids = (page.history ?? []).flatMap((row) =>
        (row.messagesAdded ?? [])
          .filter(
            (change) =>
              !label || !change.message?.labelIds || change.message.labelIds.includes(label),
          )
          .map((change) => change.message?.id),
      );
      upper = page.historyId;
    }
    const next = page.nextPageToken === "" ? null : (page.nextPageToken ?? null);
    if (!ids.every(mailId) || (next !== null && !validText(next, 2048)))
      fail("WATCH_MAIL_EVIDENCE");
    return { ids: [...new Set(ids)], upper, next };
  }
}
module.exports = {
  SLUG,
  isGmail,
  mailId,
  address,
  normalizeMail,
  mailMatches,
  mailEvidence,
  gmailLink,
  GmailReader,
};
