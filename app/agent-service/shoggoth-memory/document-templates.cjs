"use strict";

const { USER } = require("../data/agent-document-templates.json");

// The owner manifest binds the exact initial bytes, including trailing
// newlines. Keep every previously issued version available for recovery.
const EMPTY_DOCUMENTS = Object.freeze({ "USER.md": "# User\n\n", "MEMORY.md": "# Memory\n\n" });
const MEMORY = `# Memory

<!-- Keep durable facts, preferences, decisions, and commitments here. Be brief and say when they apply. Leave day-to-day details in daily notes. Update an existing entry when things change. -->
`;
const templates = Object.freeze(
  Object.fromEntries(
    ["en", "zh-CN"].map((locale) => [
      locale,
      Object.freeze({ "USER.md": USER[locale].join("\n"), "MEMORY.md": MEMORY }),
    ]),
  ),
);
const documentLocale = (locale) => (locale === "zh-CN" ? "zh-CN" : "en");
const defaultsFor = (locale) => templates[documentLocale(locale)];

const userPatterns = [USER.en, USER["zh-CN"]];
const memoryPatterns = [MEMORY.split("\n")];

// A heading and a complete stock instruction identify the form. A list
// containing just "Name" or "Notes" is ordinary user text. Blank out only
// unchanged lines, keeping the original coordinates of filled fields and
// inserted notes for citations, edits and withdrawals.
function projectTemplate(relative, text) {
  const patterns =
    relative === "USER.md" ? userPatterns : relative === "MEMORY.md" ? memoryPatterns : [];
  for (const pattern of patterns) {
    const instructions = pattern.filter(
      (line) => line && !line.startsWith("#") && !line.startsWith("- "),
    );
    if (!instructions.some((line) => text.includes(line))) continue;
    const lines = text.split("\n");
    const marker = lines.findIndex((line) => line.startsWith("<!-- shoggoth-memory-entry:"));
    const form = lines
      .slice(0, marker < 0 ? lines.length : marker)
      .map((line) => line.replace(/\r$/u, ""));
    const start = form.indexOf(pattern[0]);
    if (start < 0 || !instructions.some((line) => form.includes(line, start + 1))) continue;
    const labels = new Set(pattern.filter(Boolean));
    for (let i = start; i < form.length; i++) {
      if (labels.delete(form[i])) lines[i] = "";
      if (form[i] === instructions.at(-1)) break;
    }
    return { locale: pattern === USER["zh-CN"] ? "zh-CN" : "en", text: lines.join("\n") };
  }
  return null;
}
const memoryFactText = (relative, text) => projectTemplate(relative, text)?.text ?? text;

module.exports = { EMPTY_DOCUMENTS, defaultsFor, documentLocale, memoryFactText, projectTemplate };
