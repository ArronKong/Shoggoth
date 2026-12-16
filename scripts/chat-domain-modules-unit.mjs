import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(root, "app/manage-ui/package.json"));
const ts = require("typescript");

function loadTsModule(relPath, mocks = {}) {
  const filename = path.join(root, relPath);
  const localRequire = createRequire(filename);
  const compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    fileName: filename,
    compilerOptions: {
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(
    `(function(require, module, exports) { ${compiled}\n})(require, module, module.exports);`,
    {
      module: mod,
      require: (name) => {
        if (name in mocks) return mocks[name];
        return localRequire(name);
      },
    },
  );
  return mod.exports;
}

const chatCaps = loadTsModule("app/manage-ui/src/pages/chat/chatCapabilities.ts");
const nativeIdentity = loadTsModule("app/manage-ui/src/lib/nativeBackendIdentity.ts");
const chatBackend = loadTsModule("app/manage-ui/src/lib/chatBackend.ts", {
  "./nativeBackendIdentity": nativeIdentity,
});
const backends = loadTsModule("app/manage-ui/src/lib/backends.ts", {
  "react": { useState: () => [null, () => {}], useEffect: () => {} },
  "../api/client": {
    getBackends: async () => [],
    getEnabledBackends: async () => [],
  },
  "./backendTabOrder": { sortBackendTabs: (items) => items },
  "./nativeBackendIdentity": nativeIdentity,
  "./useStickyState": { useStickyState: () => [null, () => {}] },
  "./usePageCache": { usePageCache: () => ({ data: null, refresh: async () => {} }) },
});

test("chatCapabilities drives all ChatPage feature gates from descriptors and capabilities for a new mock backend", () => {
  const descriptors = new Map([
    [
      "acme-harness",
      {
        id: "acme-harness",
        name: "Acme Harness",
        surfaces: {
          agentModelCatalog: true,
          optimisticHistory: true,
          sessionArchive: true,
          legacyThinkingDefaults: true,
          chatOperationKind: true,
          quietModelPatch: true,
          authoritativeOperationRecovery: true,
          localFileReference: true,
          structuredChatContinuation: true,
          defaultAttachments: true,
          clientBuiltinSlash: true,
        },
      },
    ],
    [
      "minimal-backend",
      {
        id: "minimal-backend",
        name: "Minimal",
        surfaces: {},
      },
    ],
  ]);

  assert.equal(chatCaps.usesAgentModelCatalog(descriptors, "acme-harness"), true);
  assert.equal(chatCaps.supportsOptimisticHistory(descriptors, "acme-harness"), true);
  assert.equal(chatCaps.supportsSessionArchive(descriptors, "acme-harness"), true);
  assert.equal(chatCaps.usesLegacyThinkingDefaults(descriptors, "acme-harness"), true);
  assert.equal(chatCaps.usesChatOperationKind(descriptors, "acme-harness"), true);
  assert.equal(chatCaps.usesQuietModelPatch(descriptors, "acme-harness"), true);
  assert.equal(chatCaps.supportsAuthoritativeOperationRecovery(descriptors, "acme-harness"), true);
  assert.equal(chatCaps.supportsLocalFileReference(descriptors, "acme-harness"), true);
  assert.equal(chatCaps.supportsPageQuote(descriptors, "acme-harness"), true);
  assert.equal(chatCaps.supportsContextCompactionResume(descriptors, "acme-harness"), true);
  assert.equal(chatCaps.supportsStructuredContinuation(descriptors, "acme-harness"), true);

  assert.equal(chatCaps.usesAgentModelCatalog(descriptors, "minimal-backend"), false);
  assert.equal(chatCaps.supportsOptimisticHistory(descriptors, "minimal-backend"), false);
  assert.equal(chatCaps.supportsSessionArchive(descriptors, "minimal-backend"), false);
  assert.equal(chatCaps.usesLegacyThinkingDefaults(descriptors, "minimal-backend"), false);
  assert.equal(chatCaps.usesChatOperationKind(descriptors, "minimal-backend"), false);
  assert.equal(chatCaps.usesQuietModelPatch(descriptors, "minimal-backend"), false);
  assert.equal(chatCaps.supportsAuthoritativeOperationRecovery(descriptors, "minimal-backend"), false);
  assert.equal(chatCaps.supportsLocalFileReference(descriptors, "minimal-backend"), false);

  // Capabilities override surfaces when explicitly declared
  assert.equal(
    chatCaps.supportsAuthoritativeOperationRecovery(descriptors, "minimal-backend", {
      operationPollMode: "authoritative",
    }),
    true,
  );
  assert.equal(
    chatCaps.usesChatOperationKind(descriptors, "minimal-backend", {
      operationPollMode: "gateway",
    }),
    true,
  );
  assert.equal(
    chatCaps.requiresExplicitComposerModel({ requireExplicitModelBeforeSend: true }, false, true),
    true,
  );
  assert.equal(
    chatCaps.requiresExplicitComposerModel({ requireExplicitModelBeforeSend: false }, true, false),
    false,
  );
  // Fallback when requireExplicitModelBeforeSend is omitted: require when runtime picker has no configured model
  assert.equal(chatCaps.requiresExplicitComposerModel(undefined, true, false), true);
  assert.equal(chatCaps.requiresExplicitComposerModel(undefined, true, true), false);
});

test("supportsBackendAttachments and supportsBackendSlash use capabilities and descriptor surfaces with zero hardcoded backend names", () => {
  // Explicit capabilities always win
  assert.equal(
    chatBackend.supportsBackendAttachments("acme-harness", { attachments: { image: { maxBytes: 1024 } } }),
    true,
  );
  assert.equal(
    chatBackend.supportsBackendAttachments("acme-harness", { attachments: {} }),
    false,
  );
  assert.equal(
    chatBackend.supportsBackendSlash("acme-harness", { slash: true }),
    true,
  );
  assert.equal(
    chatBackend.supportsBackendSlash("acme-harness", { slash: false }),
    false,
  );

  // Before capabilities arrive, descriptor surfaces decide
  assert.equal(
    chatBackend.supportsBackendAttachments("acme-harness", undefined, { defaultAttachments: true }),
    true,
  );
  assert.equal(
    chatBackend.supportsBackendAttachments("acme-harness", undefined, { defaultAttachments: false }),
    false,
  );
  assert.equal(
    chatBackend.supportsBackendSlash("acme-harness", undefined, { clientBuiltinSlash: true }),
    true,
  );
  assert.equal(
    chatBackend.supportsBackendSlash("acme-harness", undefined, { clientBuiltinSlash: false }),
    false,
  );
});

test("FALLBACK_BACKEND_DESCRIPTORS declares complete capability surfaces for built-in backends", () => {
  const byId = new Map(backends.FALLBACK_BACKEND_DESCRIPTORS.map((d) => [d.id, d]));
  assert.equal(byId.get("openclaw")?.surfaces.agentModelCatalog, true);
  assert.equal(byId.get("openclaw")?.surfaces.sessionArchive, true);
  assert.equal(byId.get("openclaw")?.surfaces.legacyThinkingDefaults, true);
  assert.equal(byId.get("openclaw")?.surfaces.defaultAttachments, true);
  assert.equal(byId.get("openclaw")?.surfaces.clientBuiltinSlash, true);
  assert.notEqual(byId.get("hermes")?.surfaces.agentModelCatalog, true);
  assert.equal(byId.get("hermes")?.surfaces.quietModelPatch, true);
  assert.equal(byId.get("shoggoth")?.surfaces.authoritativeOperationRecovery, true);
  assert.equal(byId.get("shoggoth")?.surfaces.localFileReference, true);
});
