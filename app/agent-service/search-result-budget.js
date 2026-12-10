"use strict";

const { estimateCodePointTokens } = require("./conversation-context-budget");
const { inputTokenLimit } = require("./context-request-budget");

function effectiveSearchWindow({ budget, limits }) {
  const input = inputTokenLimit({ ...budget, triggerTokens: budget.tokens }, limits);
  if (budget.source === "fallback" && !Number.isSafeInteger(limits?.inputTokens)) {
    // Unknown windows use the smallest tier; honor a smaller recovery limit.
    return Math.min(input, 16_000);
  }
  return input;
}

// In ASCII units, using the same non-ASCII estimate as request admission.
function searchResultBudget(windowTokens) {
  const known = Number.isSafeInteger(windowTokens) && windowTokens > 0;
  const tier =
    known && windowTokens >= 200_000 ? 64_000 : known && windowTokens >= 100_000 ? 32_000 : 16_000;
  return known ? Math.max(1, Math.min(tier, Math.floor(windowTokens * 0.3) * 4)) : tier;
}

function take(text, units, backwards = false) {
  let i = backwards ? text.length : 0;
  let used = 0;
  while (backwards ? i > 0 : i < text.length) {
    let start = backwards ? i - 1 : i;
    if (
      backwards &&
      start &&
      text.charCodeAt(start) >= 0xdc00 &&
      text.charCodeAt(start) <= 0xdfff &&
      text.charCodeAt(start - 1) >= 0xd800 &&
      text.charCodeAt(start - 1) <= 0xdbff
    )
      start--;
    const point = String.fromCodePoint(text.codePointAt(start));
    const cost = estimateCodePointTokens(point) * 4;
    if (used + cost > units) break;
    used += cost;
    i = backwards ? start : start + point.length;
  }
  return { text: backwards ? text.slice(i) : text.slice(0, i), used };
}

function clipSearchText(text, limit, needle) {
  if (text.length * 6 <= limit) return text;
  const head = take(text, limit);
  if (head.text.length === text.length) return text;
  const marker = "\n[Output shortened. Narrow the search or read the source by line or offset.]\n";
  if (limit <= marker.length) return marker.slice(0, limit);
  const remaining = limit - marker.length;
  const hit = needle ? text.indexOf(needle) : -1;
  const left = take(text, Math.floor(remaining / 2));
  // A giant JSONL record can contain the match far beyond its line number.
  // Retain the source prefix and start the second excerpt at that match.
  return (
    left.text +
    marker +
    (hit >= left.text.length
      ? take(text.slice(hit), remaining - left.used).text
      : take(text, remaining - left.used, true).text)
  );
}

const READ_TOOLS = new Set([
  "exec_command",
  "write_stdin",
  "shell",
  "shell_command",
  "run_shell_command",
  "bash",
  "read",
  "read_file",
  "grep",
  "rg",
  "glob",
  "find",
  "ls",
  "list_files",
  "search_files",
  "grep_search",
]);
function readCall(name, args) {
  if (typeof name !== "string" || !READ_TOOLS.has(name.split(".").at(-1).toLowerCase())) return;
  if (typeof args === "string" && args.length < 64_000) {
    try {
      args = JSON.parse(args);
    } catch {
      args = null;
    }
  }
  let needle = args?.pattern ?? args?.query;
  if (!needle && typeof (args?.cmd ?? args?.command) === "string") {
    const command = (args.cmd ?? args.command).slice(0, 8192);
    // Only recognize an unambiguous quoted literal. Shell syntax, regex
    // options and pipelines never need executing to choose an excerpt.
    const match =
      /^\s*(?:rg|grep)\s+(?:-[nFiHS]+\s+)*(?:-e\s+)?(["'])([^"'\\$`\n]{1,512})\1(?:\s|$)/u.exec(
        command,
      );
    needle = match?.[2];
  }
  return {
    needle: typeof needle === "string" && needle.length > 0 && needle.length <= 512 ? needle : null,
  };
}

// Change only known read/command result bodies on the outbound model copy.
// Preserve protocol ids, tool arguments, image blocks and product receipts.
function projectSearchResults(payload, windowTokens) {
  const limit = searchResultBudget(windowTokens);
  const calls = new Map();
  function remember(id, name, args) {
    if (typeof id !== "string") return;
    const call = readCall(name, args);
    if (call) calls.set(id, call);
    else calls.delete(id);
  }
  function content(value, call) {
    if (!call) return value;
    if (typeof value === "string") return clipSearchText(value, limit, call.needle);
    if (!Array.isArray(value)) return value;
    const blocks = value.filter(
      (item) =>
        ["text", "output_text", "input_text"].includes(item?.type) && typeof item.text === "string",
    );
    if (!blocks.length) return value;
    let available = limit;
    const fits = blocks.every((item) => {
      const part = take(item.text, available);
      available -= part.used;
      return part.text.length === item.text.length;
    });
    if (fits) return value;
    let remaining = limit,
      count = blocks.length;
    const recognized = new Set(blocks);
    return value.map((item) => {
      if (!recognized.has(item)) return item;
      const text = clipSearchText(item.text, Math.floor(remaining / count--), call.needle);
      remaining -= take(text, remaining).used;
      return text === item.text ? item : { ...item, text };
    });
  }
  function message(item) {
    if (!item || typeof item !== "object") return item;
    if (item.type === "function_call") remember(item.call_id, item.name, item.arguments);
    if (item.type === "function_call_output")
      return { ...item, output: content(item.output, calls.get(item.call_id)) };
    if (item.role === "assistant" && Array.isArray(item.tool_calls)) {
      for (const tool of item.tool_calls)
        remember(tool?.id, tool?.function?.name, tool?.function?.arguments);
    }
    if (item.role === "tool" || item.role === "toolResult")
      return {
        ...item,
        content: content(
          item.content,
          calls.get(item.tool_call_id ?? item.toolCallId) ?? readCall(item.toolName ?? item.name),
        ),
      };
    if (!Array.isArray(item.content)) return item;
    return {
      ...item,
      content: item.content.map((block) => {
        if (item.role === "assistant" && block?.type === "tool_use")
          remember(block.id, block.name, block.input);
        if (item.role === "user" && block?.type === "tool_result")
          return { ...block, content: content(block.content, calls.get(block.tool_use_id)) };
        return block;
      }),
    };
  }
  if (Array.isArray(payload?.input)) return { ...payload, input: payload.input.map(message) };
  if (Array.isArray(payload?.messages))
    return { ...payload, messages: payload.messages.map(message) };
  return payload;
}

module.exports = {
  effectiveSearchWindow,
  searchResultBudget,
  clipSearchText,
  projectSearchResults,
};
