import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import createDOMPurify from "dompurify";
import MarkdownIt from "markdown-it";
import taskLists from "markdown-it-task-lists";
import "../../components/ChatMarkdown.css";

// Settings are local documents. Opening one must not fetch images, favicons
// or URL previews, or interpret HTML and chat-specific actions.
const md = new MarkdownIt({ html: false, breaks: true }).use(taskLists);
const purifier = createDOMPurify(window);
const escapeHtml = md.utils.escapeHtml;
md.renderer.rules.image = (tokens, index) =>
  escapeHtml(tokens[index].content || tokens[index].attrGet("src") || "");
md.renderer.rules.link_open = (tokens, index) => {
  const href = tokens[index].attrGet("href") || "";
  return /^https?:\/\//iu.test(href)
    ? `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer noopener">`
    : "<a>";
};

const yaml = (text: string) => `<pre><code class="language-yaml">${escapeHtml(text)}</code></pre>`;

// The factory heartbeat guide is a comment. Show it separately from live
// instructions, without interpreting comment delimiters inside code fences.
md.block.ruler.before("html_block", "heartbeat_guide", (state, start, end, silent) => {
  if (!state.env.guideLabel || state.parentType !== "root" || state.sCount[start] >= 4)
    return false;
  const line = (n: number) => state.src.slice(state.bMarks[n], state.eMarks[n]).trim();
  if (line(start) !== "<!--") return false;
  let close = start + 1;
  while (close < end && !line(close).includes("-->")) close++;
  if (close === end || line(close) !== "-->") return false;
  if (silent) return true;
  const token = state.push("heartbeat_guide", "aside", 0);
  token.content = state.getLines(start + 1, close, 0, false).trim();
  state.line = close + 1;
  return true;
});
md.renderer.rules.heartbeat_guide = (tokens, index, _options, env) => {
  const text = tokens[index].content;
  const example = /(?:^|\n)(---\n(?:inspiration|web):[\s\S]*?\n---)$/u.exec(text);
  const body = example ? text.slice(0, example.index) : text;
  return `<aside><header>${escape(env.guideLabel)}</header>${md.render(body)}${example ? yaml(example[1]) : ""}</aside>`;
};

function renderSetup(text: string, guideLabel: string) {
  // Keep a real YAML header intact. Markdown would treat its delimiters
  // as horizontal rules and its last property as a heading.
  const header = guideLabel && /^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u.exec(text);
  const markup =
    (header ? yaml(header[0].trim()) : "") +
    md.render(header ? text.slice(header[0].length) : text, { guideLabel });
  return purifier.sanitize(markup, {
    ALLOWED_TAGS: [
      "a",
      "aside",
      "header",
      "blockquote",
      "br",
      "code",
      "em",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "hr",
      "input",
      "li",
      "ol",
      "p",
      "pre",
      "s",
      "strong",
      "table",
      "tbody",
      "td",
      "th",
      "thead",
      "tr",
      "ul",
    ],
    ALLOWED_ATTR: ["checked", "class", "disabled", "href", "rel", "start", "target", "type"],
    ALLOW_DATA_ATTR: false,
  });
}

export default function AgentSetupMarkdown({ file, text }: { file: string; text: string }) {
  const { t } = useTranslation();
  const guideLabel = file.toUpperCase() === "HEARTBEAT.MD" ? t("agents.heartbeatComment") : "";
  const html = useMemo(() => {
    // For unusually large external files, keep all the original text visible.
    if (text.length > 140_000) return null;
    try {
      return renderSetup(text, guideLabel);
    } catch {
      return null;
    }
  }, [text, guideLabel]);
  return html ? (
    // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized HTML rendering
    <div className="chat-md markdown-document" dangerouslySetInnerHTML={{ __html: html }} />
  ) : (
    <>{text}</>
  );
}
