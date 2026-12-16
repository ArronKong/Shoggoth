/** A submitted note is part of the message. Its source position belongs to the local draft. */
export interface ChatAnnotation {
  number: number;
  text: string;
  comment: string;
  id?: string;
}
export interface AnnotatedMessage {
  body: string;
  notes: ChatAnnotation[];
}

export function displayExcerptText(text: string): string {
  return text.replace(/\r?\n(?:[ \t]*\r?\n)+/gu, "\n");
}

const start = "[chat-annotations/v1]";
const end = "[/chat-annotations]";
const replyFormat =
  "Answer every annotation in order, using its original number. For each, write a separate Markdown heading '### 注释 N' in Chinese or '### Annotation N' in English, followed by its answer in the user's language. Answer the comment when present, otherwise explain the selected text in context. Also address any accompanying message.";

export function formatChatAnnotations(
  body: string,
  notes: readonly ChatAnnotation[],
  title: string,
): string {
  if (!notes.length) return body;
  // A single JSON line keeps embedded Markdown, blank lines and delimiter text unambiguous.
  const selections = notes.map(({ number, text, comment, id }) => ({ number, text, comment, id }));
  const block = [title, start, JSON.stringify(selections), replyFormat, end].join("\n");
  return body ? body + "\n\n" + block : block;
}

function isAnnotation(item: unknown): item is ChatAnnotation {
  if (!item || typeof item !== "object") return false;
  const note = item as Partial<ChatAnnotation>;
  return (
    Number.isSafeInteger(note.number) &&
    note.number! > 0 &&
    typeof note.text === "string" &&
    !!note.text.trim() &&
    typeof note.comment === "string" &&
    (note.id === undefined || (typeof note.id === "string" && !!note.id))
  );
}

// Older sends used numbered blockquotes. Only the final unlabelled paragraph is ambiguous.
// Keep it as message text unless the saved comment identifies it exactly.
function readOldAnnotations(
  text: string,
  known: readonly ChatAnnotation[],
): AnnotatedMessage | null {
  const lines = text.split("\n"),
    notes: ChatAnnotation[] = [];
  const heading = /^> \[(\d+)\]$/u;
  let index = 0,
    body = "";
  while (index < lines.length) {
    const match = heading.exec(lines[index++]);
    if (!match) return null;
    const number = Number(match[1]),
      quote: string[] = [];
    while (index < lines.length && /^>( |$)/u.test(lines[index]))
      quote.push(lines[index++].replace(/^> ?/u, ""));
    const selected = quote.join("\n");
    if (!selected.trim() || !Number.isSafeInteger(number) || number < 1) return null;
    while (index < lines.length && !lines[index].trim()) index++;
    const from = index;
    while (
      index < lines.length &&
      !(heading.test(lines[index]) && /^>( |$)/u.test(lines[index + 1] ?? ""))
    )
      index++;
    const tail = lines.slice(from, index).join("\n").trimEnd();
    let comment = tail;
    if (index === lines.length) {
      const saved = known.find((note) => note.number === number && note.text === selected)?.comment;
      comment = saved && (tail === saved || tail.startsWith(saved + "\n\n")) ? saved : "";
      body = tail.slice(comment.length).replace(/^\n\n/u, "");
    }
    notes.push({ number, text: selected, comment });
  }
  return { body, notes };
}

export function parseChatAnnotations(
  text: string,
  known: readonly ChatAnnotation[] = [],
): AnnotatedMessage | null {
  const marker = text.lastIndexOf("\n" + start + "\n");
  if (marker < 0) return text.startsWith("> [") ? readOldAnnotations(text, known) : null;
  const jsonStart = marker + start.length + 2,
    jsonEnd = text.indexOf("\n", jsonStart);
  const closing = text.indexOf("\n" + end, jsonEnd);
  if (jsonEnd < 0 || closing < 0) return null;
  const after = closing + end.length + 1;
  if (after < text.length && text[after] !== "\n") return null;
  try {
    const notes: unknown = JSON.parse(text.slice(jsonStart, jsonEnd));
    if (
      !Array.isArray(notes) ||
      !notes.length ||
      !notes.every(isAnnotation) ||
      new Set(notes.map((note) => note.number)).size !== notes.length
    )
      return null;
    const titleStart = text.lastIndexOf("\n", marker - 1) + 1;
    const body = [
      text.slice(0, titleStart).replace(/\n\n$/u, ""),
      text.slice(after).replace(/^\n\n?/u, ""),
    ]
      .filter(Boolean)
      .join("\n\n");
    return { body, notes };
  } catch {
    return null;
  }
}

const replyHeading = /^(?:注释|Annotation)\s*(\d+)\s*[:：]?$/iu;
const replyPrefix = /^\s*(?:注释|Annotation)\s*(\d+)\s*[:：][ \t]*/iu;

function hideReplyPrefix(block: HTMLElement, length: number): boolean {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (node.parentElement?.closest("code, a")) return false;
    if (length > node.length) {
      length -= node.length;
      continue;
    }
    const prefix = document.createRange();
    prefix.selectNodeContents(block);
    prefix.setEnd(node, length);
    const marker = document.createElement("span");
    marker.hidden = true;
    marker.setAttribute("aria-hidden", "true");
    marker.append(prefix.extractContents());
    prefix.insertNode(marker);
    return true;
  }
  return false;
}

export interface AnnotationReplySection {
  html: string;
  notes?: readonly ChatAnnotation[];
}

/** Split the already-sanitized document so links and code keep their original Markdown context. */
export function annotationReplySections(
  html: string,
  notes?: readonly ChatAnnotation[],
  streaming = false,
): AnnotationReplySection[] | null {
  if (!notes?.length || !html.trim()) return null;
  if (!streaming && !/(?:注释|Annotation)\s*\d/iu.test(html)) return [{ html, notes }];
  const template = document.createElement("template");
  template.innerHTML = html;
  const byNumber = new Map(notes.map((note) => [note.number, note]));
  const sections: AnnotationReplySection[] = [];
  const bucket = document.createElement("div");
  let current: ChatAnnotation | undefined;
  const flush = () => {
    if (bucket.hasChildNodes())
      sections.push({ html: bucket.innerHTML, notes: current && [current] });
    bucket.replaceChildren();
  };
  const last = template.content.lastElementChild;
  for (const child of Array.from(template.content.childNodes)) {
    if (child instanceof HTMLElement && child.matches("h1,h2,h3,h4,h5,h6,p")) {
      const label = child.textContent?.trim() ?? "";
      const heading = !child.querySelector("code,a,br,img") && replyHeading.exec(label);
      const prefix = !heading && replyPrefix.exec(child.textContent ?? "");
      const match = heading || prefix;
      const note = match ? byNumber.get(Number(match[1])) : undefined;
      if (note && (heading || (prefix && hideReplyPrefix(child, prefix[0].length)))) {
        flush();
        current = note;
      }
      if (
        (note && heading) ||
        (streaming &&
          child === last &&
          child.tagName !== "P" &&
          ("annotation".startsWith(label.toLowerCase()) || "注释".startsWith(label)))
      ) {
        // Preserve the text offsets of selections saved when headings were visible.
        child.hidden = true;
        child.setAttribute("aria-hidden", "true");
      }
    }
    bucket.append(child);
  }
  flush();
  if (!current && sections.length && (!streaming || notes.length === 1)) sections[0].notes = notes;
  return sections;
}

/** Plain-text previews and Markdown copy omit the same section labels as the reply. */
export function readableAnnotationReply(text: string, notes?: readonly ChatAnnotation[]): string {
  if (!notes?.length || !/(?:注释|Annotation)\s*\d/iu.test(text)) return text;
  const numbers = new Set(notes.map((note) => note.number));
  let fence = "";
  return text
    .split("\n")
    .flatMap((line) => {
      const delimiter = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
      if (delimiter) {
        if (!fence) fence = delimiter;
        else if (delimiter.startsWith(fence) && line.trim() === delimiter) fence = "";
        return [line];
      }
      if (fence || /^(?: {4}|\t)/u.test(line)) return [line];
      const label = line
        .trim()
        .replace(/^#{1,6}\s+/u, "")
        .replace(/\s+#+$/u, "")
        .replace(/^(\*\*|__)(.+)\1$/u, "$2");
      const heading = replyHeading.exec(label);
      if (heading && numbers.has(Number(heading[1]))) return [];
      const prefix =
        /^ {0,3}(?:#{1,6}\s+)?(\*\*|__)?(?:注释|Annotation)\s*(\d+)\1?\s*[:：]\1?[ \t]*/iu.exec(
          line,
        );
      return [prefix && numbers.has(Number(prefix[2])) ? line.slice(prefix[0].length) : line];
    })
    .join("\n")
    .trim();
}
