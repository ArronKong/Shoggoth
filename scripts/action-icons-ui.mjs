// Render the same SVGs in their real CSS contexts. A correct viewBox alone
// cannot detect a flex-squashed icon or a stroke overridden by a global rule.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { chromium } from "playwright";

const ui = path.resolve(import.meta.dirname, "../app/manage-ui");
const require = createRequire(path.join(ui, "package.json"));
const { outputFiles } = await require("esbuild").build({
  entryPoints: [path.join(import.meta.dirname, "fixtures/action-icons.tsx")],
  bundle: true,
  write: false,
  outfile: "fixture.js",
  jsx: "automatic",
  nodePaths: [path.join(ui, "node_modules")],
  alias: {
    react: path.dirname(require.resolve("react/package.json")),
    "react-dom": path.dirname(require.resolve("react-dom/package.json")),
  },
  loader: { ".svg": "dataurl", ".woff2": "dataurl", ".png": "dataurl", ".webp": "dataurl" },
  define: { "process.env.NODE_ENV": '"production"' },
});
const browser = await chromium.launch({
  channel: fs.existsSync(chromium.executablePath()) ? undefined : "chrome",
});
const expectedActionIcons = 15;
try {
  for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({
      viewport: { width: 860, height: 520 },
      colorScheme: theme,
      deviceScaleFactor: 2,
    });
    await page.route("**/*", (route) => route.abort());
    page.setDefaultTimeout(4000);
    await page.setContent(
      `<!doctype html><html data-theme="${theme}"><body><div id="root"></div></body></html>`,
    );
    await page.addStyleTag({ content: outputFiles.find((f) => f.path.endsWith(".css")).text });
    await page.addScriptTag({ content: outputFiles.find((f) => f.path.endsWith(".js")).text });
    await page.locator("#agent svg").waitFor();

    async function checkSvg(selector, size, stroke) {
      const metrics = await page.locator(selector).evaluate((svg) => {
        const { width, height } = svg.getBoundingClientRect();
        const line = getComputedStyle(svg.querySelector("path"));
        return [
          width,
          height,
          parseFloat(line.strokeWidth),
          line.vectorEffect,
          line.stroke === getComputedStyle(svg).color,
          svg.getAttribute("aria-hidden"),
        ];
      });
      assert.deepEqual(
        metrics,
        [size, size, stroke, "non-scaling-stroke", true, "true"],
        theme + " " + selector,
      );
    }
    for (const [selector, size] of [
      ["main > .chat-aside__action", 20],
      [".session-menu__create", 16],
      [".cron-new", 16],
      ["#add button", 16],
      ["#disabled button", 16],
      ["#search button", 16],
    ]) {
      await checkSvg(selector + " svg", size, 1.2);
    }
    await checkSvg("#remove svg", 12, 1);
    // The outline meets both edges only at the top left. A round stroke join
    // would soften that corner even if the path itself has no arc there.
    const bubbles = page.locator("#nav-chat svg, #chat-bubbles svg");
    assert.equal(await bubbles.count(), 5);
    for (const svg of await bubbles.all()) {
      const shape = await svg
        .locator("path")
        .first()
        .evaluate((path) => {
          const { x, y, width, height } = path.getBBox();
          const corners = [
            [x, y],
            [x + width, y],
            [x + width, y + height],
            [x, y + height],
          ];
          return [
            getComputedStyle(path).strokeLinejoin,
            ...corners.map(([x, y]) => path.isPointInStroke(new DOMPoint(x, y))),
          ];
        });
      assert.deepEqual(shape, ["miter", true, false, false, false], theme + " chat bubble corners");
    }
    assert.equal(
      await page
        .locator(".chat-excerpt-mark.is-chat")
        .evaluate((el) => getComputedStyle(el).borderTopLeftRadius),
      "0px",
    );
    assert.deepEqual(
      await page
        .locator(".ni-eye")
        .evaluateAll((nodes) => nodes.map((n) => getComputedStyle(n).strokeWidth)),
      ["2.4px", "2.4px"],
    );
    assert.deepEqual(
      await page
        .locator(".ni-dot")
        .evaluateAll((nodes) => nodes.map((n) => getComputedStyle(n).strokeWidth)),
      ["2px", "2px", "2px"],
    );
    const nav = page.locator("#agent");
    const idle = await nav.screenshot();
    await nav.evaluate((el) => {
      el.classList.add("is-refreshing");
      for (const animation of el.getAnimations({ subtree: true })) {
        animation.pause();
        animation.currentTime = 0;
      }
    });
    assert.equal(
      await nav
        .locator(".ni-eye")
        .first()
        .evaluate((n) => getComputedStyle(n).animationName),
      "ni-blink",
    );
    // Compare cycle endpoints on the same composited layer. The static
    // rasterizer can anti-alias circle edges differently from animations.
    const start = await nav.screenshot();
    const seek = (ms) =>
      nav.evaluate((el, time) => {
        for (const animation of el.getAnimations({ subtree: true })) animation.currentTime = time;
      }, ms);
    await seek(600);
    const blink = await nav
      .locator(".ni-eye")
      .first()
      .evaluate((eye) => {
        const style = getComputedStyle(eye);
        return style.vectorEffect === "none" && new DOMMatrix(style.transform).d < 0.2;
      });
    assert.ok(blink, "eye stroke should compress during the blink");
    await seek(1200);
    assert.ok(
      (await nav.screenshot()).equals(start),
      "navigation cycle returns to its first frame",
    );
    await nav.evaluate(async (el) => {
      el.classList.remove("is-refreshing");
      // Let Chromium repaint the static SVG after removing its animation layer.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    assert.ok((await nav.screenshot()).equals(idle), "navigation settles to the static icon");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await nav.evaluate((el) => el.classList.add("is-refreshing"));
    assert.deepEqual(
      await nav.evaluate((el) => [
        getComputedStyle(el.querySelector(".ni-eye")).animationName,
        getComputedStyle(el.querySelector("svg")).opacity,
      ]),
      ["none", "0.55"],
      "reduced motion keeps a static refresh indicator",
    );
    await nav.evaluate((el) => el.classList.remove("is-refreshing"));
    await page.emulateMedia({ reducedMotion: "no-preference" });
    assert.equal(
      await page.locator(".nav-link.active svg").evaluate((n) => getComputedStyle(n).filter),
      "none",
    );
    assert.equal(
      await nav.locator("svg").evaluate((n) => getComputedStyle(n).filter === "none"),
      theme === "light",
    );
    assert.ok(await page.locator("#disabled button").isDisabled());
    const create = page.locator(".session-menu__create");
    await create.hover();
    await page.waitForFunction(
      () =>
        getComputedStyle(document.querySelector(".session-menu__create")).backgroundColor !==
        "rgba(0, 0, 0, 0)",
    );
    await page.locator("main > .chat-aside__action").focus();
    await page.keyboard.press("Tab");
    assert.ok(
      await create.evaluate(
        (n) => n.matches(":focus-visible") && getComputedStyle(n).outlineStyle !== "none",
      ),
    );
    await page.locator("#search button").click();
    await page.locator("#search input").waitFor();
    await checkSvg("#search svg", 16, 1.2);
    await page.keyboard.press("Escape");
    await page.locator("#search button").waitFor();
    await page.locator("#details").click();
    await page.getByRole("dialog").waitFor();
    await checkSvg('[role="dialog"] button svg', 22, 1.2);
    await page.locator('[role="dialog"] button').click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    const send = await page
      .locator(".chat-send")
      .evaluate((el) => [
        getComputedStyle(el).backgroundColor,
        getComputedStyle(el.querySelector("path")).stroke,
      ]);
    assert.deepEqual(send, ["rgb(255, 239, 132)", "rgb(0, 0, 0)"], "send stays legible on yellow");
    const buttons = page.locator("#icon-states button");
    assert.equal(await buttons.count(), expectedActionIcons);
    const background = (button) =>
      button.evaluate((el) => {
        for (const animation of el.getAnimations()) animation.finish();
        return getComputedStyle(el).backgroundColor;
      });
    await page.mouse.move(2, 2);
    await page.locator("#details").focus();
    for (const button of await buttons.all()) {
      const name = await button.getAttribute("aria-label");
      await checkSvg(`#icon-states [aria-label="${name}"] svg`, 20, 1.2);
      const initial = await background(button);
      await page.keyboard.press("Tab");
      assert.ok(
        await button.evaluate(
          (el) => el.matches(":focus-visible") && getComputedStyle(el).outlineWidth === "2px",
        ),
        name,
      );
      await button.hover();
      const hover = await background(button);
      await page.mouse.down();
      const pressed = await background(button);
      await page.mouse.up();
      await page.mouse.move(2, 2);
      assert.equal(await button.getAttribute("aria-pressed"), "true");
      const selected = await background(button);
      assert.equal(new Set([initial, hover, pressed, selected]).size, 4, theme + " " + name);
    }
    const disabled = await buttons.evaluateAll((nodes) =>
      nodes.map((el) => {
        el.disabled = true;
        return [el.matches(":disabled"), getComputedStyle(el).opacity];
      }),
    );
    assert.deepEqual(disabled, Array(expectedActionIcons).fill([true, "0.4"]));
    console.log(
      "PASS",
      theme,
      `navigation, action icon dimensions, ${expectedActionIcons} icons in 6 states, send contrast, search and dialog`,
    );
    await page.close();
  }
} finally {
  await browser.close();
}
