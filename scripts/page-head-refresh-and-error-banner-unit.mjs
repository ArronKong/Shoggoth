#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
const uiRoot = path.join(root, "app/manage-ui");
const requireFromUi = createRequire(path.join(uiRoot, "package.json"));
const React = requireFromUi("react");
const TestRenderer = requireFromUi("react-test-renderer");
const { createMemoryRouter, RouterProvider } = requireFromUi("react-router-dom");
const esbuild = requireFromUi("esbuild");
const { act } = TestRenderer;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

async function bundleTestHarness() {
  const dir = fs.mkdtempSync(path.join(uiRoot, ".page-refresh-banner-test-"));
  const entry = path.join(dir, "entry.tsx");
  const outfile = path.join(dir, "bundle.cjs");

  fs.writeFileSync(
    entry,
    `
      export { PageHead } from ${JSON.stringify(path.join(uiRoot, "src/components/PageHead.tsx"))};
      export { ErrorBanner } from ${JSON.stringify(path.join(uiRoot, "src/components/ErrorBanner.tsx"))};
      export {
        useRegisterPageRefresh,
        useRegisterPageLoading,
        useHasPageRefresh,
        usePageLoading,
        runPageRefresh,
      } from ${JSON.stringify(path.join(uiRoot, "src/lib/page-refresh.ts"))};
      export { NavigationGuardProvider, useNavigationGuard } from ${JSON.stringify(path.join(uiRoot, "src/lib/navigation-guard.tsx"))};
    `,
    "utf8",
  );

  const stubs = {
    "react-i18next": `
      export const useTranslation = () => ({
        t: (key, opts) => {
          if (key === "common.refresh") return "Refresh";
          if (key === "common.refreshing") return "Refreshing…";
          if (key === "common.refreshed") return "Refreshed";
          if (key === "common.refreshFailed") return "Refresh failed: " + (opts?.msg ?? "");
          if (key === "common.retry") return "Retry";
          if (key === "models.discardNavigation") return "Discard changes?";
          return key;
        },
      });
    `,
    "./ui": `
      export const useToast = () => ({
        success: (msg) => globalThis.__testToasts.push({ kind: "success", msg }),
        error: (msg) => globalThis.__testToasts.push({ kind: "error", msg }),
        info: (msg) => globalThis.__testToasts.push({ kind: "info", msg }),
      });
    `,
  };

  const plugin = {
    name: "test-stubs",
    setup(build) {
      build.onResolve({ filter: /^react-i18next$/ }, () => ({ path: "react-i18next", namespace: "stub" }));
      build.onResolve({ filter: /^\.\/ui$/ }, () => ({ path: "./ui", namespace: "stub" }));
      build.onResolve({ filter: /\.css$/ }, (args) => ({ path: args.path, namespace: "css-stub" }));
      build.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({ contents: stubs[args.path], loader: "js" }));
      build.onLoad({ filter: /.*/, namespace: "css-stub" }, () => ({
        contents: "export default new Proxy({}, { get: (_, prop) => String(prop) });",
        loader: "js",
      }));
    },
  };

  await esbuild.build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["react", "react-test-renderer", "react-router-dom"],
    plugins: [plugin],
    logLevel: "silent",
  });

  return {
    mod: createRequire(outfile)(outfile),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

const { mod, cleanup } = await bundleTestHarness();
const { PageHead, ErrorBanner, useRegisterPageRefresh, NavigationGuardProvider } = mod;

try {
  globalThis.__testToasts = [];
  const previousWindow = globalThis.window;
  globalThis.window = {
    confirm: () => true,
    addEventListener() {},
    removeEventListener() {},
  };

  // 1. PageHead omits Refresh button on stateless routes that do not register a refresh handler.
  {
    const router = createMemoryRouter(
      [{ path: "/glass", element: React.createElement(PageHead, { title: "Glass", subtitle: "Stateless" }) }],
      { initialEntries: ["/glass"] },
    );
    let renderer;
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(RouterProvider, { router }));
    });
    assert.equal(renderer.root.findAllByType("button").length, 0, "Stateless route must not render Refresh button");
    await act(async () => renderer.unmount());
  }

  // 2. PageHead renders Refresh button on refreshable routes, deduplicates concurrent refreshes, and shows toast.
  {
    let resolveRefresh;
    let calls = 0;
    function RefreshablePage() {
      useRegisterPageRefresh("/settings", () => {
        calls += 1;
        return new Promise((resolve) => {
          resolveRefresh = resolve;
        });
      });
      return React.createElement(PageHead, { title: "Settings", subtitle: "Prefs" });
    }

    const router = createMemoryRouter(
      [
        {
          path: "/settings",
          element: React.createElement(
            NavigationGuardProvider,
            null,
            React.createElement(RefreshablePage),
          ),
        },
      ],
      { initialEntries: ["/settings"] },
    );
    let renderer;
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(RouterProvider, { router }));
    });

    const btn = renderer.root.findByType("button");
    assert.equal(btn.props.disabled, false);
    assert.ok(btn.props.className.includes("page-head-refresh"));

    // Trigger refresh and verify disabled + deduplicated concurrent clicks.
    await act(async () => {
      btn.props.onClick();
      btn.props.onClick();
    });
    assert.equal(calls, 1, "Concurrent clicks must not trigger duplicate refreshes");
    assert.equal(renderer.root.findByType("button").props.disabled, true, "Refresh button must disable while running");

    // Resolve and verify toast + button re-enabled.
    await act(async () => {
      resolveRefresh();
      await Promise.resolve();
    });
    assert.equal(renderer.root.findByType("button").props.disabled, false);
    assert.deepEqual(globalThis.__testToasts, [{ kind: "success", msg: "Refreshed" }]);
    await act(async () => renderer.unmount());
  }

  // 3. ErrorBanner renders role="alert", message, inline Retry button, and disables while retrying or loading.
  {
    let resolveRetry;
    let retryCalls = 0;
    let renderer;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(ErrorBanner, {
          message: "Failed to load config",
          onRetry: () => {
            retryCalls += 1;
            return new Promise((resolve) => {
              resolveRetry = resolve;
            });
          },
        }),
      );
    });

    const alert = renderer.root.findByProps({ role: "alert" });
    assert.ok(alert.props.className.includes("error-banner"));
    const retryBtn = renderer.root.findByType("button");
    assert.equal(retryBtn.props.disabled, false);
    assert.equal(retryBtn.props.children, "Retry");

    await act(async () => {
      retryBtn.props.onClick();
      retryBtn.props.onClick();
    });
    assert.equal(retryCalls, 1, "Duplicate clicks while retrying must be ignored");
    assert.equal(renderer.root.findByType("button").props.disabled, true);

    await act(async () => {
      resolveRetry();
      await Promise.resolve();
    });
    assert.equal(renderer.root.findByType("button").props.disabled, false);
    await act(async () => renderer.unmount());
  }

  // 4. Verify CSS animations for Settings and Cron loop cleanly on 1.2s infinite cycle.
  {
    const stylesCss = fs.readFileSync(path.join(uiRoot, "src/styles.css"), "utf8");
    assert.match(
      stylesCss,
      /\.nav-link\.is-refreshing img\.nav-icon\s*\{\s*animation:\s*nav-icon-spin\s+1\.2s\s+linear\s+infinite;/,
      "Settings gear must loop on 1.2s infinite cycle",
    );
    assert.match(
      stylesCss,
      /\.nav-link\.is-refreshing \.ni-minute,\s*\.nav-link\.is-refreshing \.ni-hour\s*\{[^}]*animation-duration:\s*1\.2s;[^}]*animation-iteration-count:\s*infinite;/,
      "Cron hands must loop on 1.2s infinite cycle",
    );
  }

  globalThis.window = previousWindow;
  console.log("PASS PageHead Refresh button, ErrorBanner Retry, and 1.2s loop animations");
} finally {
  cleanup();
}
