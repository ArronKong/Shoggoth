"use strict";

// Presentation metadata belongs to a single call, never to the operation's
// arguments, permissions, confirmations or persistent product state.
const ACTIVITY_TITLE_KEY = "activityTitle";
const MAX_ACTIVITY_TITLE_LENGTH = 120;
const ACTIVITY_TITLE_SCHEMA = Object.freeze({
  type: "string",
  minLength: 1,
  maxLength: MAX_ACTIVITY_TITLE_LENGTH,
});
const NATIVE_ACTIVITY_INSTRUCTION = [
  "In interactive tool-based work, share brief public progress in the user's language at the start, major milestones and decision points, separately from the final answer. Private runs delivering only a final result need no progress messages.",
  "Keep routine steps in tool activity. Use activityTitle on Shoggoth calls and native action titles where supported. Exclude secrets and hidden reasoning. Verify results before claiming success.",
].join(" ");

function withActivityTitle(definition) {
  return {
    ...definition,
    inputSchema: {
      ...definition.inputSchema,
      properties: {
        ...definition.inputSchema.properties,
        [ACTIVITY_TITLE_KEY]: ACTIVITY_TITLE_SCHEMA,
      },
    },
  };
}

function splitActivityArguments(value) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !Object.hasOwn(value, ACTIVITY_TITLE_KEY)
  )
    return { valid: true, arguments: value };
  const descriptor = Object.getOwnPropertyDescriptor(value, ACTIVITY_TITLE_KEY);
  const title = descriptor?.value;
  if (
    typeof title !== "string" ||
    !title.trim() ||
    title.length > MAX_ACTIVITY_TITLE_LENGTH ||
    !title.isWellFormed() ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
    /[\u0000-\u001f\u007f]/u.test(title)
  )
    return { valid: false };
  const args = Object.create(Object.getPrototypeOf(value));
  for (const key of Reflect.ownKeys(value)) {
    if (key !== ACTIVITY_TITLE_KEY)
      Object.defineProperty(args, key, Object.getOwnPropertyDescriptor(value, key));
  }
  return { valid: true, arguments: args, activityTitle: title.trim() };
}

// Old ACP transcripts kept the execution kind and full arguments privately,
// but omitted their command_line display alias. Recover a fixed classification
// only: no command, path, script body or output becomes public through this path.
function legacyCommandActivity(tool) {
  if (
    !["execute", "commandExecution"].includes(tool?.kind) ||
    /^(?:mcp__|shoggoth[\/_])/u.test(tool.name || "")
  )
    return undefined;
  const args = tool.arguments ?? tool.input;
  let command =
    typeof args === "string"
      ? args
      : args && typeof args === "object" && !Array.isArray(args)
        ? [
            args.command,
            args.cmd,
            args.CommandLine,
            args.command_line,
            args.commandLine,
            args.Command,
          ].find((value) => typeof value === "string" && value.trim())
        : undefined;
  const result = { nativeToolKind: "execute" };
  if (typeof command !== "string") return result;
  command = command.slice(0, 256).trimStart();
  const program = /^(?:[\w./~-]*\/)?([\w.+-]+)(?=\s|$)/u.exec(command)?.[1];
  if (program && /^python(?:\d+(?:\.\d+)*)?$/u.test(program)) result.nativeCommandKind = "python";
  else if (program === "node" || program === "nodejs") result.nativeCommandKind = "node";
  return result;
}

module.exports = {
  ACTIVITY_TITLE_KEY,
  ACTIVITY_TITLE_SCHEMA,
  MAX_ACTIVITY_TITLE_LENGTH,
  NATIVE_ACTIVITY_INSTRUCTION,
  withActivityTitle,
  splitActivityArguments,
  legacyCommandActivity,
};
