import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import actionIcons from "./helpers/load-action-icons.cjs";

const root = path.resolve(import.meta.dirname, "..");
const uiRoot = path.join(root, "app/manage-ui");
const require = createRequire(path.join(uiRoot, "package.json"));
const ts = require("typescript");
const React = require("react");
const { act, create } = require("react-test-renderer");

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const docListeners = new Map();
const winListeners = new Map();
const documentStub = {
  addEventListener: (name, fn) => {
    const set = docListeners.get(name) ?? new Set();
    set.add(fn);
    docListeners.set(name, set);
  },
  removeEventListener: (name, fn) => {
    docListeners.get(name)?.delete(fn);
  },
};
const windowStub = {
  innerWidth: 1280,
  innerHeight: 800,
  addEventListener: (name, fn) => {
    const set = winListeners.get(name) ?? new Set();
    set.add(fn);
    winListeners.set(name, set);
  },
  removeEventListener: (name, fn) => {
    winListeners.get(name)?.delete(fn);
  },
};

function compile(relPath, stubs = {}) {
  const mod = { exports: {} };
  const fullPath = path.join(uiRoot, "src", relPath);
  const source = fs.readFileSync(fullPath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: relPath,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const context = {
    module: mod,
    exports: mod.exports,
    document: documentStub,
    window: windowStub,
    Node: class NodeStub {},
    requestAnimationFrame: (cb) => {
      cb(0);
      return 1;
    },
    cancelAnimationFrame: () => {},
    require: (name) => {
      if (name.endsWith(".css")) return {};
      if (name in stubs) return stubs[name];
      return require(name);
    },
  };
  vm.runInNewContext(outputText, context);
  return mod.exports;
}

const sessionKind = compile("lib/sessionKind.ts");
const chatIcons = compile("pages/chatIcons.tsx", {
  "../components/ActionIcons": actionIcons,
});
const FilterTabsStub = {
  __esModule: true,
  default: ({ items, value, onChange }) =>
    React.createElement(
      "div",
      { "data-testid": "filter-tabs" },
      items.map((item) =>
        React.createElement(
          "button",
          {
            key: item.value,
            type: "button",
            "aria-pressed": item.value === value,
            onClick: () => onChange(item.value),
          },
          item.label,
        ),
      ),
    ),
};
const i18nStub = {
  useTranslation: () => ({ t: (key) => key }),
};
const ModalStub = {
  __esModule: true,
  default: ({ open, title, footer, onClose, children }) =>
    open
      ? React.createElement(
          "section",
          { role: "dialog", "aria-label": title },
          React.createElement("h2", null, title),
          children,
          React.createElement("div", { "data-testid": "modal-footer" }, footer),
          React.createElement("button", { type: "button", "data-testid": "modal-close", onClick: onClose }, "close"),
        )
      : null,
};
const FieldStub = {
  Field: ({ label, children }) => React.createElement("label", null, label, children),
  TextInput: (props) => React.createElement("input", props),
};

const ChatSessionMenu = compile("pages/ChatSessionMenu.tsx", {
  "../components/FilterTabs": FilterTabsStub,
  "../lib/sessionKind": sessionKind,
  "./chatIcons": chatIcons,
  "react-i18next": i18nStub,
}).default;

const ChatSessionRenameModal = compile("pages/ChatSessionRenameModal.tsx", {
  "../components/Modal": ModalStub,
  "../components/Field": FieldStub,
  "react-i18next": i18nStub,
}).default;

function assertNoNestedButtons(node, insideButton = false) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) assertNoNestedButtons(child, insideButton);
    return;
  }
  const isButton = node.type === "button";
  assert.ok(!(insideButton && isButton), "Interactive <button> elements must not be nested inside another <button>");
  assertNoNestedButtons(node.children, insideButton || isButton);
}

// Harness mimicking ChatPage's session switcher + rename modal + deleteActiveSession flow.
function createHarness() {
  const initialSessions = [
    { key: "agent:atlas:main", kind: "direct", label: "Release planning", title: "Release planning", sub: "checklist", time: "3m" },
    { key: "agent:atlas:triage", kind: "direct", label: "API error triage", title: "API error triage", sub: "500 errors", time: "18m" },
    { key: "agent:atlas:roadmap", kind: "direct", label: "", title: "Q3 roadmap notes", sub: "milestones", time: "2h" },
  ];
  const calls = { selected: [], patched: [], deleted: [], confirms: [] };
  let confirmResult = true;
  let stateRef = null;

  function Harness() {
    const [sessions, setSessions] = React.useState(initialSessions);
    const [activeKey, setActiveKey] = React.useState("agent:atlas:main");
    const [messages, setMessages] = React.useState(["Active thread message"]);
    const [renameTarget, setRenameTarget] = React.useState(null);
    const activeKeyRef = React.useRef(activeKey);
    activeKeyRef.current = activeKey;

    const selectSession = (key) => {
      calls.selected.push(key);
      setActiveKey(key);
      activeKeyRef.current = key;
      setMessages([`Loaded ${key}`]);
    };

    const renameSessionTo = async (next, key = activeKeyRef.current) => {
      if (!key) return false;
      const label = next.trim();
      calls.patched.push({ key, label: label || null });
      setSessions((prev) =>
        prev.map((row) => (row.key === key ? { ...row, label: label || undefined, title: label || row.title } : row)),
      );
      return true;
    };

    const deleteActiveSession = async (targetKey) => {
      const key = targetKey ?? activeKeyRef.current;
      if (!key) return;
      calls.confirms.push(key);
      if (!confirmResult) return;
      calls.deleted.push(key);
      setRenameTarget((current) => (current?.key === key ? null : current));
      setSessions((prev) => prev.filter((row) => row.key !== key));
      if (key === activeKeyRef.current) {
        const sibling = sessions.find((row) => row.key !== key);
        if (sibling) {
          selectSession(sibling.key);
        } else {
          setActiveKey(null);
          activeKeyRef.current = null;
          setMessages([]);
        }
      }
    };

    stateRef = {
      get activeKey() { return activeKey; },
      get messages() { return messages; },
      get sessions() { return sessions; },
      get renameTarget() { return renameTarget; },
    };

    return React.createElement(
      "div",
      null,
      React.createElement(ChatSessionMenu, {
        sessions,
        activeKey: activeKey || "",
        mainSessionKey: "agent:atlas:main",
        onSelect: selectSession,
        onCreate: () => {},
        onRename: (key, label) => setRenameTarget({ key, label }),
        onDelete: (key) => {
          void deleteActiveSession(key);
        },
      }),
      renameTarget
        ? React.createElement(ChatSessionRenameModal, {
            key: renameTarget.key,
            target: renameTarget,
            onClose: () => setRenameTarget(null),
            onSubmit: (key, label) => renameSessionTo(label, key),
          })
        : null,
    );
  }

  let renderer;
  act(() => {
    renderer = create(React.createElement(Harness));
  });

  const openMenu = () => {
    const trigger = renderer.root.findByProps({ className: "chat-session-select" });
    act(() => {
      trigger.props.onClick();
    });
  };

  return {
    renderer,
    calls,
    openMenu,
    setConfirmResult(value) {
      confirmResult = value;
    },
    get state() {
      return stateRef;
    },
  };
}

// 1. Selecting a session switches activeKey and closes the menu without nested buttons.
{
  const h = createHarness();
  h.openMenu();
  assertNoNestedButtons(h.renderer.toJSON());

  const options = h.renderer.root.findAllByProps({ role: "option" });
  assert.equal(options.length, 3);
  act(() => {
    options[1].props.onClick();
  });
  assert.deepEqual(h.calls.selected, ["agent:atlas:triage"]);
  assert.equal(h.state.activeKey, "agent:atlas:triage");
  assert.equal(h.renderer.root.findAllByProps({ role: "listbox" }).length, 0, "menu should close after selecting");
}

// 2. Opening ChatSessionRenameModal from an inactive row closes the menu, does not select the row, and submits the new label.
{
  const h = createHarness();
  h.openMenu();
  const renameButtons = h.renderer.root.findAllByProps({ "aria-label": "chat.renameSession" });
  assert.equal(renameButtons.length, 3);

  let stopped = false;
  act(() => {
    renameButtons[1].props.onClick({
      stopPropagation() {
        stopped = true;
      },
    });
  });
  assert.equal(stopped, true, "rename click must stop propagation");
  assert.deepEqual(h.calls.selected, [], "rename click must not select the session");
  assert.equal(h.renderer.root.findAllByProps({ role: "listbox" }).length, 0, "menu should close before opening rename modal");

  const dialog = h.renderer.root.findByProps({ role: "dialog" });
  const input = dialog.findByType("input");
  assert.equal(input.props.value, "API error triage");

  // Blank label disables save.
  act(() => {
    input.props.onChange({ target: { value: "   " } });
  });
  const submitBtn = dialog.findByProps({ type: "submit" });
  assert.equal(submitBtn.props.disabled, true);

  // Valid label submits to renameSessionTo(label, key) and closes modal.
  act(() => {
    input.props.onChange({ target: { value: "  Production incident triage  " } });
  });
  const form = dialog.findByType("form");
  await act(async () => {
    form.props.onSubmit({ preventDefault() {} });
  });

  assert.deepEqual(h.calls.patched, [{ key: "agent:atlas:triage", label: "Production incident triage" }]);
  assert.equal(h.renderer.root.findAllByProps({ role: "dialog" }).length, 0, "modal should close after successful save");
  assert.equal(h.state.sessions.find((s) => s.key === "agent:atlas:triage")?.label, "Production incident triage");
  assert.equal(h.state.activeKey, "agent:atlas:main", "renaming an inactive session keeps the active session unchanged");
}

// 3. Deleting an inactive session confirms, removes only that session, and keeps the active thread open.
{
  const h = createHarness();
  h.openMenu();
  const deleteButtons = h.renderer.root.findAllByProps({ "aria-label": "chat.deleteSession" });
  assert.equal(deleteButtons.length, 3);

  // Cancel confirmation first.
  h.setConfirmResult(false);
  let stopped = false;
  await act(async () => {
    deleteButtons[1].props.onClick({
      stopPropagation() {
        stopped = true;
      },
    });
  });
  assert.equal(stopped, true, "delete click must stop propagation");
  assert.deepEqual(h.calls.selected, [], "delete click must not select the session");
  assert.deepEqual(h.calls.confirms, ["agent:atlas:triage"]);
  assert.deepEqual(h.calls.deleted, []);
  assert.equal(h.state.sessions.length, 3);

  // Confirm deletion of inactive session.
  h.setConfirmResult(true);
  h.openMenu();
  const deleteButtonsAgain = h.renderer.root.findAllByProps({ "aria-label": "chat.deleteSession" });
  await act(async () => {
    deleteButtonsAgain[1].props.onClick({ stopPropagation() {} });
  });
  assert.deepEqual(h.calls.deleted, ["agent:atlas:triage"]);
  assert.equal(h.state.sessions.length, 2);
  assert.equal(h.state.activeKey, "agent:atlas:main", "deleting an inactive session must keep activeKey unchanged");
  assert.deepEqual(h.state.messages, ["Active thread message"], "deleting an inactive session must preserve active messages");

  // Confirm deletion of the active session switches to the sibling.
  h.openMenu();
  const activeDeleteButtons = h.renderer.root.findAllByProps({ "aria-label": "chat.deleteSession" });
  await act(async () => {
    activeDeleteButtons[0].props.onClick({ stopPropagation() {} });
  });
  assert.deepEqual(h.calls.deleted, ["agent:atlas:triage", "agent:atlas:main"]);
  assert.equal(h.state.activeKey, "agent:atlas:roadmap", "deleting active session switches to sibling");
  assert.deepEqual(h.state.messages, ["Loaded agent:atlas:roadmap"]);
}

// 4. Static contract check against ChatPage.tsx wiring.
{
  const chatPageSrc = fs.readFileSync(path.join(uiRoot, "src/pages/ChatPage.tsx"), "utf8");
  assert.match(chatPageSrc, /import ChatSessionRenameModal, \{ type SessionRenameTarget \} from "\.\/ChatSessionRenameModal";/);
  assert.match(chatPageSrc, /const deleteActiveSession = async \(targetKey\?: string\) => \{/);
  assert.match(chatPageSrc, /if \(key === activeKeyRef\.current\) \{/);
  assert.match(chatPageSrc, /label: s\.label,/);
  assert.match(chatPageSrc, /onRename=\{\(key, label\) => setRenameTarget\(\{ key, label \}\)\}/);
  assert.match(chatPageSrc, /onDelete=\{\(key\) => \{ void deleteActiveSession\(key\); \}\}/);
  assert.match(chatPageSrc, /<ChatSessionRenameModal[\s\S]*onSubmit=\{\(key, label\) => renameSessionTo\(label, key\)\}/);
}

console.log("PASS chat session menu UI: selection, inline rename modal, active/inactive deletion, and ChatPage wiring");
