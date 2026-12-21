"use strict";

const MAX_COMMAND_BYTES = 64 * 1024;
const MAX_NESTING = 4;
const SHELL_NAMES = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);
const OSASCRIPT_AUTOMATION_RE = /\b(?:tell\s+(?:application|app)|open\s+location|activate|launch)\b/iu;
const REDIR_TOKEN_RE = /^\d*(?:<<<|<<-|<<|<&|<>|<|>>|>&|>\||>)$/u;
const INPUT_REDIR_RE = /^\d*<+/u;
const OUTPUT_REDIR_RE = /^\d*>+/u;
const SUDO_ARG_FLAGS = new Set(["-u", "-g", "-C", "-h", "-p", "-r", "-t", "-U", "-T"]);
const ENV_ARG_FLAGS = new Set(["-u", "-C"]);

function basename(value) {
  return String(value || "").replace(/^['"`]+|['"`]+$/gu, "").split("/").at(-1) || "";
}

function extractCommandSubstitution(value, startIndex, nesting = 0) {
  if (nesting > MAX_NESTING) return { unparseable: true };
  let index = startIndex + 2;
  let parenDepth = 1;
  let innerQuote = null;
  let innerEscaped = false;
  let inBacktick = false;
  while (index < value.length && parenDepth > 0) {
    const character = value[index];
    if (inBacktick) {
      if (innerEscaped) {
        innerEscaped = false;
      } else if (character === "\\") {
        innerEscaped = true;
      } else if (character === "`") {
        inBacktick = false;
      }
      index += 1;
      continue;
    }
    if (innerEscaped) {
      innerEscaped = false;
      index += 1;
      continue;
    }
    if (character === "\\" && innerQuote !== "'") {
      innerEscaped = true;
      index += 1;
      continue;
    }
    if (innerQuote !== null) {
      if (character === innerQuote) {
        innerQuote = null;
        index += 1;
      } else if (innerQuote === '"' && character === "$" && value[index + 1] === "(") {
        const nested = extractCommandSubstitution(value, index, nesting + 1);
        if (nested.unparseable) return nested;
        index = nested.nextIndex;
      } else if (innerQuote === '"' && character === "`") {
        inBacktick = true;
        index += 1;
      } else {
        index += 1;
      }
      continue;
    }
    if (character === "'" || character === '"') {
      innerQuote = character;
      index += 1;
    } else if (character === "`") {
      inBacktick = true;
      index += 1;
    } else if (character === "$" && value[index + 1] === "(") {
      const nested = extractCommandSubstitution(value, index, nesting + 1);
      if (nested.unparseable) return nested;
      index = nested.nextIndex;
    } else if (character === "(") {
      parenDepth += 1;
      index += 1;
    } else if (character === ")") {
      parenDepth -= 1;
      index += 1;
    } else {
      index += 1;
    }
  }
  if (parenDepth !== 0 || innerQuote !== null || inBacktick || innerEscaped) {
    return { unparseable: true };
  }
  return {
    body: value.slice(startIndex + 2, index - 1),
    nextIndex: index,
    unparseable: false,
  };
}

function extractBacktickSubstitution(value, startIndex, inDoubleQuote) {
  let index = startIndex + 1;
  let body = "";
  while (index < value.length) {
    const character = value[index];
    if (character === "\\") {
      if (index + 1 >= value.length) return { unparseable: true };
      const next = value[index + 1];
      if (next === "`" || next === "\\" || next === "$" || (inDoubleQuote && next === '"')) {
        body += next;
      } else {
        body += "\\" + next;
      }
      index += 2;
      continue;
    }
    if (character === "`") {
      return { body, nextIndex: index + 1, unparseable: false };
    }
    body += character;
    index += 1;
  }
  return { unparseable: true };
}

function parseShellCommand(value) {
  const segments = [];
  const substitutions = [];
  let tokens = [];
  let token = "";
  let quote = null;
  let escaped = false;
  let pipedIn = false;

  const finishToken = () => {
    if (token.length > 0) tokens.push(token);
    token = "";
  };
  const finishSegment = (nextPipedIn = false) => {
    finishToken();
    if (tokens.length > 0) segments.push({ tokens, pipedIn });
    tokens = [];
    pipedIn = nextPipedIn;
  };

  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (escaped) {
      if (character === "\n") {
        // Line continuation: discard backslash and newline.
      } else if (quote === '"' && !['"', "\\", "$", "`"].includes(character)) {
        token += "\\" + character;
      } else {
        token += character;
      }
      escaped = false;
      continue;
    }
    if (character === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote !== null) {
      if (character === quote) {
        quote = null;
      } else if (quote === '"' && character === "$" && value[index + 1] === "(") {
        const sub = extractCommandSubstitution(value, index);
        if (sub.unparseable) return { segments, substitutions, unparseable: true };
        substitutions.push(sub.body);
        token += value.slice(index, sub.nextIndex);
        index = sub.nextIndex - 1;
      } else if (quote === '"' && character === "`") {
        const sub = extractBacktickSubstitution(value, index, true);
        if (sub.unparseable) return { segments, substitutions, unparseable: true };
        substitutions.push(sub.body);
        token += value.slice(index, sub.nextIndex);
        index = sub.nextIndex - 1;
      } else {
        token += character;
      }
      continue;
    }
    if (character === "#" && token.length === 0) {
      while (index < value.length && value[index] !== "\n") index += 1;
      if (index < value.length && value[index] === "\n") finishSegment(false);
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      continue;
    }
    if (character === "$" && value[index + 1] === "(") {
      const sub = extractCommandSubstitution(value, index);
      if (sub.unparseable) return { segments, substitutions, unparseable: true };
      substitutions.push(sub.body);
      token += value.slice(index, sub.nextIndex);
      index = sub.nextIndex - 1;
      continue;
    }
    if (character === "`") {
      const sub = extractBacktickSubstitution(value, index, false);
      if (sub.unparseable) return { segments, substitutions, unparseable: true };
      substitutions.push(sub.body);
      token += value.slice(index, sub.nextIndex);
      index = sub.nextIndex - 1;
      continue;
    }
    if (/\s/u.test(character)) {
      finishToken();
      if (character === "\n") finishSegment(false);
      continue;
    }
    if (character === "|") {
      if (value[index + 1] === "|") {
        finishSegment(false);
        index += 1;
      } else if (value[index + 1] === "&") {
        finishSegment(true);
        index += 1;
      } else {
        finishSegment(true);
      }
      continue;
    }
    if (";&()".includes(character)) {
      finishSegment(false);
      continue;
    }
    if (character === "<" || character === ">") {
      let prefix = "";
      if (/^\d+$/u.test(token)) {
        prefix = token;
        token = "";
      } else {
        finishToken();
      }
      let op = character;
      if (character === "<") {
        if (value.slice(index, index + 3) === "<<<") {
          op = "<<<";
          index += 2;
        } else if (value.slice(index, index + 3) === "<<-") {
          op = "<<-";
          index += 2;
        } else if (value.slice(index, index + 2) === "<<") {
          op = "<<";
          index += 1;
        } else if (value[index + 1] === "&" || value[index + 1] === ">") {
          op = value.slice(index, index + 2);
          index += 1;
        }
      } else if (value[index + 1] === ">" || value[index + 1] === "&" || value[index + 1] === "|") {
        op = value.slice(index, index + 2);
        index += 1;
      }
      tokens.push(prefix + op);
      continue;
    }
    token += character;
  }

  if (escaped || quote !== null) {
    return { segments, substitutions, unparseable: true };
  }
  finishSegment(false);
  return { segments, substitutions, unparseable: false };
}

function skipLeadingEnvAndRedirs(tokens, startIndex) {
  let index = startIndex;
  while (index < tokens.length) {
    if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(tokens[index])) {
      index += 1;
      continue;
    }
    if (REDIR_TOKEN_RE.test(tokens[index])) {
      index += 2;
      continue;
    }
    break;
  }
  return index;
}

function executableIndex(tokens) {
  let index = skipLeadingEnvAndRedirs(tokens, 0);
  while (index < tokens.length) {
    const executable = basename(tokens[index]).toLocaleLowerCase("en-US");
    if (executable === "command" || executable === "nohup") {
      index += 1;
      while (index < tokens.length && tokens[index].startsWith("-")) {
        const flag = tokens[index];
        index += 1;
        if (flag === "--") break;
      }
      continue;
    }
    if (executable === "exec") {
      index += 1;
      while (index < tokens.length && tokens[index].startsWith("-")) {
        const flag = tokens[index];
        index += 1;
        if (flag === "--") break;
        if (flag === "-a" && index < tokens.length) index += 1;
      }
      continue;
    }
    if (executable === "sudo") {
      index += 1;
      while (index < tokens.length && tokens[index].startsWith("-")) {
        const flag = tokens[index];
        index += 1;
        if (flag === "--") break;
        if (SUDO_ARG_FLAGS.has(flag) && index < tokens.length) index += 1;
      }
      continue;
    }
    if (executable === "env") {
      index += 1;
      let optionsEnded = false;
      while (index < tokens.length) {
        const current = tokens[index];
        if (!optionsEnded && current.startsWith("-")) {
          index += 1;
          if (current === "--") {
            optionsEnded = true;
            continue;
          }
          if (ENV_ARG_FLAGS.has(current) && index < tokens.length) index += 1;
          continue;
        }
        if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(current)) {
          index += 1;
          continue;
        }
        break;
      }
      continue;
    }
    break;
  }
  return index;
}

function osascriptReadsStdin(segment, index) {
  if (segment.pipedIn) return true;
  const { tokens } = segment;
  for (const current of tokens) {
    if (INPUT_REDIR_RE.test(current)) return true;
  }
  let hasInlineScript = false;
  let hasFileOperand = false;
  for (let i = index + 1; i < tokens.length; i += 1) {
    const current = tokens[i];
    if (OUTPUT_REDIR_RE.test(current)) {
      i += 1;
      continue;
    }
    if (current === "-") return true;
    if (current === "--") {
      if (i + 1 < tokens.length) {
        if (tokens[i + 1] === "-") return true;
        hasFileOperand = true;
      }
      break;
    }
    if (current === "-e") {
      hasInlineScript = true;
      i += 1;
      continue;
    }
    if (current === "-l" || current === "-s") {
      i += 1;
      continue;
    }
    if (current.startsWith("-")) continue;
    hasFileOperand = true;
  }
  return !hasInlineScript && !hasFileOperand;
}

function extractShellCommandBody(tokens, index, name) {
  for (let i = index + 1; i < tokens.length; i += 1) {
    const current = tokens[i];
    if (current === "--") return null;
    if (name === "fish" && current.startsWith("--command=")) {
      return current.slice("--command=".length);
    }
    if (/^-[A-Za-z]*c[A-Za-z]*$/u.test(current) || (name === "fish" && current === "--command")) {
      let bodyIndex = i + 1;
      while (bodyIndex < tokens.length) {
        const next = tokens[bodyIndex];
        if (next === "--") {
          bodyIndex += 1;
          break;
        }
        if (next === "-o" || next === "+o") {
          bodyIndex += 2;
          continue;
        }
        if (next.startsWith("-") || /^\+[A-Za-z]+$/u.test(next)) {
          bodyIndex += 1;
          continue;
        }
        break;
      }
      return tokens[bodyIndex] ?? null;
    }
  }
  return null;
}

function commandUsesReservedHostCapability(command, depth = 0) {
  if (typeof command !== "string" || command.length === 0) return false;
  if (depth > MAX_NESTING || Buffer.byteLength(command, "utf8") > MAX_COMMAND_BYTES) return true;
  const parsed = parseShellCommand(command);
  if (parsed.unparseable) return true;
  for (const substitution of parsed.substitutions) {
    if (commandUsesReservedHostCapability(substitution, depth + 1)) return true;
  }
  for (const segment of parsed.segments) {
    const { tokens } = segment;
    const index = executableIndex(tokens);
    if (index >= tokens.length) continue;
    const executable = tokens[index].replace(/^['"`]+|['"`]+$/gu, "");
    const normalizedExecutable = executable.toLocaleLowerCase("en-US");
    const name = basename(executable).toLocaleLowerCase("en-US");
    if (name === "open" || normalizedExecutable.includes(".app/contents/macos/")) return true;
    if (name === "osascript" && (osascriptReadsStdin(segment, index) || OSASCRIPT_AUTOMATION_RE.test(command))) {
      return true;
    }
    if (name === "eval") {
      let argStart = index + 1;
      if (tokens[argStart] === "--") argStart += 1;
      const evalBody = tokens.slice(argStart).join(" ");
      if (commandUsesReservedHostCapability(evalBody, depth + 1)) return true;
    }
    if (SHELL_NAMES.has(name)) {
      const body = extractShellCommandBody(tokens, index, name);
      if (commandUsesReservedHostCapability(body, depth + 1)) return true;
    }
  }
  return false;
}

function runtimeCommandUsesReservedHostCapability(params) {
  const commands = [params?.command];
  if (Array.isArray(params?.commandActions)) {
    commands.push(...params.commandActions.map((action) => action?.command));
  }
  return commands.some((command) => commandUsesReservedHostCapability(command));
}

module.exports = { runtimeCommandUsesReservedHostCapability };
