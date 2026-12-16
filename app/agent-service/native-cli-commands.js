"use strict";

const {
  MAX_RUNTIME_COMMANDS,
  normalizeRuntimeCommands,
  parseRuntimeCommand,
} = require("./runtime-commands");
const { serviceError } = require("./security");

// Terminal-owned commands are NOT advertised by app-server/ACP/SDK command APIs.
// Keep their reference catalogs separate from live, executable runtime commands.
// These rows must never be sent as natural-language prompts. Feature-gated TUI
// entries remain CLI-only until the bound runtime explicitly advertises them.
// Sources checked 2026-09-09:
// Codex rust-v0.149.0: codex-rs/tui/src/slash_command.rs
// https://code.claude.com/docs/en/commands (2.1.258; removed/hidden commands omitted)
// https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/04-slash-commands.md
// Pi 0.84.4: @earendil-works/pi-coding-agent/dist/core/slash-commands.js
// Antigravity: official ACP server 1.2.1 advertises its commands via available_commands_update.
// Format: [name, description, argument hint, aliases]. Live metadata wins.
const CLI_COMMAND_ROWS = {
  codex: [
    ["model", "Choose model and reasoning effort", "[model]"],
    ["ide", "Manage IDE connections"],
    ["permissions", "Choose tool approval and sandbox permissions"],
    ["keymap", "Configure keyboard bindings"],
    ["vim", "Toggle Vim input"],
    ["setup-default-sandbox", "Set up the default sandbox"],
    ["experimental", "Configure experimental features"],
    ["approve", "Approve a pending request"],
    ["memories", "Manage saved memories"],
    ["skills", "Browse skills", "[skill]"],
    ["import", "Import agent configuration"],
    ["hooks", "Manage hooks"],
    ["review", "Review code changes", "[instructions]"],
    ["rename", "Rename this conversation", "[name]"],
    ["new", "Start an empty conversation"],
    ["archive", "Archive this conversation"],
    ["delete", "Delete this conversation"],
    ["resume", "Choose a saved conversation", "[session]"],
    ["fork", "Branch this conversation"],
    ["app", "Continue in the desktop app"],
    ["init", "Create project instructions"],
    ["compact", "Compact conversation context"],
    ["plan", "Switch planning mode", "[task]"],
    ["goal", "Manage an autonomous goal", "[objective|edit <objective>|pause|resume|clear]"],
    ["agents", "Manage agents"],
    ["side", "Start a side agent", "[task]"],
    ["btw", "Ask a side question", "<question>"],
    ["copy", "Copy the latest response"],
    ["export", "Export this conversation"],
    ["raw", "Inspect raw conversation data"],
    ["diff", "Inspect working-tree changes"],
    ["mention", "Attach a file reference", "<path>"],
    ["status", "Inspect account and session state"],
    ["cd", "Change this conversation’s working directory", "<path>"],
    ["pwd", "Show the working directory", null, ["cwd"]],
    ["usage", "Inspect account usage limits"],
    ["debug-config", "Inspect effective configuration"],
    ["title", "Configure terminal titles"],
    ["statusline", "Configure the terminal status line"],
    ["theme", "Choose terminal colors"],
    ["pets", "Configure the terminal pet", null, ["pet"]],
    ["mcp", "Inspect MCP connections", "[verbose]"],
    ["apps", "Browse connected apps"],
    ["plugins", "Manage plugins"],
    ["logout", "Sign out of Codex"],
    ["quit", "Leave the terminal session"],
    ["exit", "Leave the terminal session"],
    ["feedback", "Report an issue"],
    ["ps", "Inspect background terminals"],
    ["stop", "Stop background terminals", null, ["clean"]],
    ["clear", "Clear the terminal and start a conversation"],
    ["personality", "Choose response style"],
    ["subagents", "Inspect subagents"],
  ],
  "claude-code": [
    ["add-dir", "Workspace access", "<path>"],
    ["advisor", "Advisor model", "[model|off]"],
    ["agents", "Agent definitions"],
    ["artifacts", "Artifact browser"],
    ["auto-mode-setup", "Auto-mode setup"],
    ["autocompact", "Compaction threshold", "[auto|tokens]"],
    ["autofix-pr", "PR maintenance", "[prompt]"],
    ["background", "Background session", "[prompt]", ["bg"]],
    ["batch", "Parallel edits", "<instruction>"],
    ["branch", "Conversation branch", "[name]"],
    ["btw", "Side question", "[question]"],
    ["bug", "Issue report", "[report]", ["share"]],
    ["cd", "Session directory", "<path>"],
    ["chrome", "Chrome integration"],
    [
      "claude-api",
      "API reference",
      "[migrate|upgrade|managed-agents-onboard|prompt-audit|cost-optimize]",
    ],
    ["clear", "New conversation", "[previous-session-name]", ["reset", "new"]],
    ["code-review", "Code review", "[level] [--fix] [--comment] [target]", ["review"]],
    ["color", "Prompt color", "[color|default]"],
    ["compact", "Context compaction", "[instructions]"],
    ["config", "CLI settings", "[key=value ...]", ["settings"]],
    ["context", "Context breakdown", "[all]"],
    ["copy", "Response clipboard", "[N]"],
    ["dataviz", "Chart design", "[request]"],
    ["debug", "Runtime diagnosis", "[description]"],
    ["deep-research", "Research workflow", "<question>"],
    ["design", "Design canvas", "[brief]"],
    ["design-login", "Design authentication"],
    ["design-sync", "Design-system sync", "[hint]"],
    ["desktop", "Desktop handoff", null, ["app"]],
    ["diff", "Working-tree diff"],
    ["doctor", "Setup diagnosis", null, ["checkup"]],
    ["effort", "Reasoning effort", "[level|auto|status]"],
    ["exit", "Exit CLI", null, ["quit"]],
    ["export", "Conversation export", "[filename]"],
    ["fast", "Fast mode", "[on|off]"],
    ["feedback", "Product feedback", "[report]"],
    ["fewer-permission-prompts", "Permission tuning"],
    ["focus", "Focus view"],
    ["fork", "Background copy", "[prompt]"],
    ["goal", "Autonomous goal", "[condition|clear]"],
    ["help", "Command reference"],
    ["hooks", "Hook configuration"],
    ["ide", "IDE connections"],
    ["import", "Configuration import", "[codex|gemini] [--dry-run] [--yes]"],
    ["init", "Project instructions"],
    ["insights", "Session analysis"],
    ["install-github-app", "GitHub integration"],
    ["install-slack-app", "Slack integration"],
    ["keybindings", "Keyboard bindings"],
    ["list-agents", "Reachable agents", null, ["peers"]],
    ["login", "Account sign-in"],
    ["logout", "Account sign-out"],
    ["loop", "Recurring prompt", "[interval] [prompt]", ["proactive"]],
    ["mcp", "MCP connections", "[reconnect <server>|enable|disable [server|all]]"],
    ["memory", "Saved instructions"],
    ["mobile", "Mobile apps", null, ["ios", "android"]],
    ["model", "Model selection", "[model]"],
    ["passes", "Guest passes"],
    ["permissions", "Tool-access rules", null, ["allowed-tools"]],
    ["plan", "Planning mode", "[description]"],
    ["plugin", "Plugin management", "[subcommand]"],
    ["powerup", "Feature lessons"],
    ["privacy-settings", "Privacy settings"],
    ["radio", "Claude radio"],
    ["recap", "Session recap"],
    ["release-notes", "Version history"],
    ["reload-plugins", "Plugin reload", "[--force]"],
    ["reload-skills", "Skill reload"],
    ["remote-control", "Remote access", null, ["rc"]],
    ["remote-env", "Cloud environment"],
    ["rename", "Conversation name", "[name]"],
    ["resume", "Saved conversations", "[session]", ["continue"]],
    ["rewind", "Conversation checkpoints", null, ["checkpoint", "undo"]],
    ["run", "Application verification"],
    ["run-skill-generator", "Verification setup"],
    ["sandbox", "Execution sandbox"],
    ["schedule", "Cloud routines", "[description]", ["routines"]],
    ["scroll-speed", "Scrolling speed"],
    ["security-review", "Security review"],
    ["simplify", "Code cleanup", "[target]"],
    ["skill-doctor", "Skill analysis"],
    ["skills", "Skill browser"],
    ["status", "Account status"],
    ["statusline", "Status-line settings"],
    ["stickers", "Claude stickers"],
    ["stop", "Stop background session"],
    ["subtask", "Forked subagent", "<task>"],
    ["tasks", "Background work", null, ["bashes"]],
    ["team-onboarding", "Team guide"],
    ["teleport", "Web-session handoff", null, ["tp"]],
    ["terminal-setup", "Terminal setup"],
    ["theme", "Terminal theme"],
    ["tui", "Terminal renderer", "[default|fullscreen]"],
    ["ultrareview", "Cloud review", "[PR|branch]"],
    ["upgrade", "Plan upgrade"],
    ["usage", "Account usage", null, ["cost", "stats"]],
    ["usage-credits", "Usage credits"],
    ["verify", "Change verification"],
    ["voice", "Voice dictation", "[hold|tap|off]"],
    ["web-setup", "Web integration"],
    ["workflow-authoring", "Workflow reference"],
    ["workflows", "Workflow progress"],
  ],
  "grok-build": [
    ["new", "Start an empty session", null, ["clear"]],
    ["resume", "Choose a saved session"],
    ["dashboard", "Inspect live sessions", null, ["agents-dashboard", "sessions"]],
    ["compact", "Compact context", "[context]"],
    ["context", "Inspect context usage"],
    ["session-info", "Inspect session state", null, ["status", "info"]],
    ["fork", "Branch the conversation"],
    ["rewind", "Restore an earlier turn", null, ["undo"]],
    ["copy", "Copy a response", "[N] [path]"],
    ["export", "Export the conversation"],
    ["quit", "Leave the CLI", null, ["exit"]],
    ["home", "Return to the welcome screen", null, ["welcome"]],
    ["delete", "Delete this session"],
    ["rename", "Change the session title", "[name|--auto]", ["title"]],
    ["model", "Select a model", "<name> [effort]", ["m"]],
    ["effort", "Choose reasoning effort", "<level>"],
    ["always-approve", "Toggle approval bypass"],
    ["auto", "Toggle automatic approval"],
    ["multiline", "Toggle multiline input", null, ["ml"]],
    ["history", "Search previous prompts"],
    ["compact-mode", "Toggle dense layout"],
    ["vim-mode", "Toggle Vim navigation"],
    ["edit-prompt", "Edit the prompt externally"],
    ["minimal", "Use scrollback rendering"],
    ["fullscreen", "Use fullscreen rendering", null, ["full"]],
    ["find", "Search conversation text"],
    ["jump", "Jump within scrollback"],
    ["timeline", "Browse the timeline"],
    ["expand", "Expand a response"],
    ["plan", "Enter planning mode", "[description]"],
    ["view-plan", "Preview the saved plan", null, ["show-plan", "plan-view"]],
    ["memory", "Manage memories", "[on|off]", ["mem"]],
    ["flush", "Save session knowledge"],
    ["dream", "Consolidate memories"],
    ["remember", "Save a note", "<note>"],
    ["hooks", "Manage hooks"],
    ["plugins", "Manage plugins", "[subcommand]"],
    ["marketplace", "Browse plugins"],
    ["skills", "Browse skills"],
    ["imagine", "Generate an image", "<description>"],
    ["imagine-video", "Generate a video", "<description>"],
    ["loop", "Schedule recurring prompts", "[interval] <prompt>"],
    ["goal", "Manage an autonomous goal", "[objective|status|pause|resume|clear]"],
    ["deep-research", "Start a research workflow", "<query>"],
    ["workflow", "Launch or manage a workflow", "[name|runs|pause|resume|stop|save]"],
    ["workflows", "Browse saved workflows"],
    ["theme", "Choose terminal colors", null, ["t"]],
    ["feedback", "Compose feedback", "[message]"],
    ["btw", "Ask a side question", "<question>"],
    ["mcps", "Manage MCP servers"],
    [
      "doctor",
      "Inspect terminal setup",
      "[fix]",
      ["terminal-setup", "terminal-check", "terminal-info"],
    ],
    ["release-notes", "Read version changes", null, ["changelog"]],
    ["docs", "Read product guides", "[web|title]", ["howto", "guides"]],
    ["tutorial", "Open the tutorial", null, ["tour", "onboarding"]],
    ["import-claude", "Import Claude settings"],
    ["config-agents", "Manage agent definitions", null, ["agents"]],
    ["personas", "Manage personas"],
    ["login", "Sign in"],
    ["logout", "Sign out"],
    ["usage", "Inspect credits", "[manage]", ["cost"]],
    ["privacy", "Configure data retention"],
    ["settings", "Configure the CLI", null, ["config", "preferences", "prefs"]],
    ["timestamps", "Toggle timestamps"],
  ],
  pi: [
    ["settings", "Open settings"],
    ["model", "Select a model", "<provider/model>"],
    ["tree", "Navigate conversation branches"],
    ["thinking", "Choose thinking level", "<level>"],
    ["scoped-models", "Configure model cycling"],
    ["export", "Export HTML or JSONL", "[path]"],
    ["import", "Import a JSONL session", "<path>"],
    ["share", "Publish a secret GitHub gist"],
    ["copy", "Copy the latest response"],
    ["name", "Change the session title", "[name]"],
    ["session", "Inspect session statistics"],
    ["changelog", "Read version changes"],
    ["hotkeys", "Inspect keyboard shortcuts"],
    ["fork", "Branch at a previous message"],
    ["clone", "Duplicate the current session"],
    ["trust", "Configure project trust"],
    ["login", "Configure provider credentials", "<provider>"],
    ["logout", "Remove provider credentials"],
    ["new", "Start an empty session"],
    ["compact", "Compact conversation context", "[instructions]"],
    ["resume", "Choose a saved session"],
    ["reload", "Reload session resources"],
    ["quit", "Leave the CLI"],
  ],
  // Shoggoth runs Antigravity through the official ACP server, which has no
  // terminal UI and advertises its runtime commands live. Only the Shoggoth
  // conversation commands remain as a fallback.
  antigravity: [
    ["clear", "New conversation", null, ["new"]],
    ["copy", "Response clipboard"],
    ["help", "Command reference"],
    ["model", "Model selection", "[model]"],
    ["rename", "Conversation name", "<name>"],
  ],
  "deepseek-harness": [["model", "Select the session model", "[provider/model]"]],
};

const RUNTIME_LABELS = {
  codex: "Codex",
  "claude-code": "Claude Code",
  "grok-build": "Grok Build",
  pi: "Pi",
  antigravity: "Antigravity",
  "deepseek-harness": "DeepSeek",
};
const CLIENT_COMMANDS = new Set(["new", "clear", "model", "rename", "name", "copy", "help"]);

function cliReferenceCommands(runtime) {
  return normalizeRuntimeCommands(
    (CLI_COMMAND_ROWS[runtime] || []).map(([name, description, args, aliases]) => ({
      name,
      description,
      args,
      aliases: aliases || [],
      source: `${RUNTIME_LABELS[runtime]} CLI`,
      execution: CLIENT_COMMANDS.has(name) ? "client" : "cli",
    })),
  );
}

function mergeNativeCommands(runtime, live = [], reference = cliReferenceCommands(runtime)) {
  const dynamic = normalizeRuntimeCommands(
    live.map((command) => ({
      ...command,
      source: command.source || `${RUNTIME_LABELS[runtime]} runtime`,
      execution: command.execution || (CLIENT_COMMANDS.has(command.name) ? "client" : "runtime"),
    })),
  );
  // An alias in the authoritative catalog must not be stolen by a fallback name.
  const claimed = new Set(dynamic.flatMap((command) => [command.name, ...command.aliases]));
  // Live catalogs grow with the user's installed skills. Reference rows only
  // fill the remaining room, so a large live catalog never voids the whole
  // list (and with it /compact and every other runtime command).
  const room = Math.max(0, MAX_RUNTIME_COMMANDS - dynamic.length);
  const fallback = reference
    .filter((command) => !claimed.has(command.name))
    .slice(0, room)
    .map((command) => ({
      ...command,
      aliases: command.aliases.filter((alias) => !claimed.has(alias)),
    }));
  return normalizeRuntimeCommands([...dynamic, ...fallback]);
}

function requireRuntimeCommand(text, commands, runtime) {
  const parsed = parseRuntimeCommand(text, commands);
  if (!parsed)
    throw serviceError(
      "RUNTIME_COMMAND_NOT_FOUND",
      `${RUNTIME_LABELS[runtime]} command is not available`,
    );
  if (parsed.command.execution === "cli") {
    throw serviceError(
      "RUNTIME_COMMAND_CLI_ONLY",
      `/${parsed.command.name} requires the ${RUNTIME_LABELS[runtime]} terminal interface. It was not sent to the model.`,
    );
  }
  if (parsed.command.execution === "client") {
    throw serviceError(
      "RUNTIME_COMMAND_CLIENT_REQUIRED",
      `/${parsed.command.name} must be handled by the Shoggoth conversation UI`,
    );
  }
  return parsed;
}

module.exports = { cliReferenceCommands, mergeNativeCommands, requireRuntimeCommand };
