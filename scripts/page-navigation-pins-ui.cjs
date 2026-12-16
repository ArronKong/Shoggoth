"use strict";

// Run after build:manage. The preview owns an in-memory Page store and all
// Electron launches share only this test's temporary user profile.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const { _electron } = require("playwright");

async function checkReaderLayout(reader, referenceSurface) {
  const layout = await reader.evaluate(async (panel) => {
    await Promise.all(panel.getAnimations().map((animation) => animation.finished));
    const { top, right, bottom, left } = panel.getBoundingClientRect();
    const rail = document.querySelector(".sidebar");
    const railBounds = rail.getBoundingClientRect();
    const style = getComputedStyle(panel);
    const corners = [
      [left + 1, top + 1],
      [right - 1, top + 1],
      [right - 1, bottom - 1],
      [left + 1, bottom - 1],
    ];
    return {
      insets: [top, innerWidth - right, innerHeight - bottom, left - railBounds.right],
      radii: [
        style.borderTopLeftRadius,
        style.borderTopRightRadius,
        style.borderBottomRightRadius,
        style.borderBottomLeftRadius,
      ],
      surface: { background: style.backgroundColor, shadow: style.boxShadow },
      cornersClipped: corners.every(([x, y]) => !panel.contains(document.elementFromPoint(x, y))),
      railExposed: rail.contains(
        document.elementFromPoint(railBounds.left + railBounds.width / 2, 12),
      ),
    };
  });
  assert.deepEqual(layout, {
    insets: [24, 24, 24, 0],
    radii: Array(4).fill("24px"),
    surface: referenceSurface,
    cornersClipped: true,
    railExposed: true,
  });
}

async function checkHeaderTitle(reader, title, clipped) {
  const heading = reader.locator("header").getByRole("heading");
  const label = heading.getByText(title, { exact: true });
  await label.waitFor();
  const layout = await label.evaluate((text) => {
    const header = text.closest("header");
    const nameAndVersion = text.parentElement.getBoundingClientRect();
    const pin = header.querySelector("button[aria-pressed]").getBoundingClientRect();
    return {
      clipped: text.scrollWidth > text.clientWidth + 1,
      spaceForActions: nameAndVersion.right <= pin.left,
      pinWidth: pin.width,
    };
  });
  assert.deepEqual(layout, { clipped, spaceForActions: true, pinWidth: 32 }, title);
  return heading;
}

async function run() {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-page-pins-"));
  const output = process.argv[2] && path.resolve(process.argv[2]);
  const host = path.join(scratch, "host.cjs");
  // Later app launches must read the same bundle even when another checkout build replaces dist.
  const dist = path.join(scratch, "dist");
  fs.cpSync(
    process.env.SHOGGOTH_PAGE_PREVIEW_DIST || path.join(__dirname, "../app/manage-ui/dist"),
    dist,
    { recursive: true, mode: fs.constants.COPYFILE_FICLONE },
  );
  const server = spawn(process.execPath, [path.join(__dirname, "page-preview-server.cjs")], {
    env: {
      ...process.env,
      SHOGGOTH_PAGE_PREVIEW_PORT: "0",
      SHOGGOTH_PAGE_PREVIEW_DIST: dist,
      SHOGGOTH_PAGE_PREVIEW_ID: "shoggoth-runtime-report",
      SHOGGOTH_PAGE_PREVIEW_HISTORY: "1",
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const lines = createInterface({ input: server.stdout });
  let app, page;
  const capture = async (name, clip) => {
    if (!output) return;
    fs.mkdirSync(output, { recursive: true });
    await page.screenshot({
      path: path.join(output, name + ".png"),
      animations: "disabled",
      scale: "css",
      clip,
    });
  };
  try {
    const [line] = await Promise.race([
      once(lines, "line", { signal: AbortSignal.timeout(30_000) }),
      once(server, "exit").then(([code]) => {
        throw Error("Preview exited: " + code);
      }),
    ]);
    const origin = new URL(line.match(/http:\/\/127\.0\.0\.1:\d+/)[0]).origin;
    fs.writeFileSync(
      host,
      `
      const { app, BrowserWindow } = require("electron");
      app.setPath("userData", process.env.PIN_TEST_PROFILE);
      app.whenReady().then(() => {
        const win = new BrowserWindow({ show: false, width: 1200, height: 780, useContentSize: true,
          webPreferences: { sandbox: true, backgroundThrottling: false } });
        win.loadURL(process.env.PIN_TEST_URL);
      });
    `,
    );
    const launch = async function launch(route) {
      app = await _electron.launch({
        executablePath: require("electron"),
        args: [host],
        env: {
          ...process.env,
          PIN_TEST_PROFILE: path.join(scratch, "profile"),
          PIN_TEST_URL: origin + "/#" + route,
        },
      });
      page = await app.firstWindow();
      page.setDefaultTimeout(12_000);
    };
    const resize = async function resize(width, height) {
      await app.evaluate(
        ({ BrowserWindow }, size) =>
          BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height),
        { width, height },
      );
      await page.waitForFunction(
        (size) => innerWidth === size.width && innerHeight === size.height,
        { width, height },
      );
    };
    const button = (name) => page.getByRole("button", { name, exact: true, disabled: false });
    const link = (name) => page.getByRole("navigation").getByRole("link", { name, exact: true });
    const checkPinFade = (above, below) =>
      page.waitForFunction(
        ({ above, below }) => {
          const list = document.querySelector(".nav-pinned");
          return (
            list &&
            list.hasAttribute("data-scrolled") === above &&
            list.hasAttribute("data-more") === below &&
            (getComputedStyle(list.closest("nav")).maskImage !== "none") === (above || below)
          );
        },
        { above, below },
      );
    const report = "Shoggoth 多 Runtime 效能与成本周报";
    const reportPath = "/pinned-pages/shoggoth-runtime-report";
    await launch("/chat");
    await page.route("**/__api/connectors/**", (route) =>
      route.fulfill({ status: 503, json: { error: "PREVIEW_OFFLINE" } }),
    );
    await link("连接器").click();
    const referenceSurface = await page
      .locator(".management-page__scroll-card")
      .evaluate((card) => {
        const style = getComputedStyle(card);
        return { background: style.backgroundColor, shadow: style.boxShadow };
      });
    await link("聊天").click();
    await page.unroute("**/__api/connectors/**");
    await page.getByRole("button", { name: /^小助手.*已更新示例周报/ }).click();
    const card = (revision) =>
      page.locator(
        '[data-page-artifact="shoggoth-runtime-report"][data-page-revision="' +
          revision +
          '"]:visible',
      );
    const openCard = card(1).getByRole("button", { name: "展开页面 " + report });
    await openCard.click();
    const dialog = page.getByRole("dialog");
    const metric = (reader, total) =>
      reader.frameLocator("iframe").getByText(String(total), { exact: true }).waitFor();
    const versions = (reader) => reader.getByRole("button", { name: /版本历史$/ });
    await metric(dialog, 412);
    await checkHeaderTitle(dialog, report, false);
    await versions(dialog).click();
    const choices = () => page.getByRole("menuitemradio");
    await choices().last().waitFor();
    assert.deepEqual(await choices().allTextContents(), ["v4最新版", "v3", "v2", "v1✓"]);
    await capture("version-menu");
    await page.getByRole("menuitemradio", { name: "v2", exact: true }).click();
    await metric(dialog, 436);
    await button("关闭").click();
    await openCard.click();
    await metric(dialog, 412);
    await button("关闭").click();
    await card(2).getByRole("button").click();
    await metric(dialog, 436);
    const htmlResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/__api/pages/render") &&
        response.request().postDataJSON()?.standalone,
    );
    await app.evaluate(
      ({ session }, file) => {
        session.defaultSession.once("will-download", (_event, item) => item.setSavePath(file));
      },
      path.join(scratch, "v2.html"),
    );
    await button("导出 HTML").click();
    const html = await (await htmlResponse).json();
    assert.equal(html.metadata.revision, 2);
    assert.ok(html.html.includes("直聊 298 · 定时 138"));
    await button("关闭").click();
    await openCard.click();
    await dialog
      .frameLocator("iframe")
      .getByRole("heading", { name: report, exact: true })
      .waitFor();
    await checkReaderLayout(dialog, referenceSurface);
    await capture("chat-expanded");
    await resize(420, 500);
    await checkReaderLayout(dialog, referenceSurface);
    await checkHeaderTitle(dialog, report, true);
    await capture("chat-expanded-narrow");
    await resize(1200, 780);
    const notice = () => page.locator(".nav-pin-notice");
    const noticeTitle = (title) =>
      page.waitForFunction(
        (title) => document.querySelector(".nav-pin-notice")?.textContent === title,
        title,
      );
    await page.evaluate(() => {
      window.pinNoticeLifetime = new Promise((resolve) => {
        let shownAt;
        const observer = new MutationObserver(() => {
          const shown = document.querySelector(".nav-pin-notice");
          if (shown) shownAt ??= performance.now();
          else if (shownAt !== undefined) {
            observer.disconnect();
            resolve(performance.now() - shownAt);
          }
        });
        observer.observe(document.body, { childList: true });
      });
    });
    await button("固定到导航栏").press("Enter");
    await notice().waitFor();
    assert.equal(await notice().textContent(), "Shoggoth 多 Runtime 效…");
    const noticeBounds = await notice().boundingBox();
    const iconBounds = await page
      .locator('.nav-pinned [data-pin-id="shoggoth-runtime-report"]')
      .boundingBox();
    assert.ok(noticeBounds.x > iconBounds.x + iconBounds.width);
    assert.ok(
      Math.abs(noticeBounds.y + noticeBounds.height / 2 - iconBounds.y - iconBounds.height / 2) < 1,
    );
    assert.deepEqual(
      await notice().evaluate((pill) => {
        const style = getComputedStyle(pill);
        return [style.backgroundColor, style.color, style.borderRadius, style.pointerEvents];
      }),
      ["rgb(0, 0, 0)", "rgb(255, 255, 255)", "999px", "none"],
    );
    await page.getByRole("button", { name: "取消固定", pressed: true }).waitFor();
    await capture("reader-pin");
    const noticeClip = { x: 0, y: Math.floor(iconBounds.y - 28), width: 300, height: 92 };
    await capture("pin-title-visible", noticeClip);
    await notice().waitFor({ state: "detached", timeout: 4000 });
    const shownFor = await page.evaluate(() => window.pinNoticeLifetime);
    assert.ok(shownFor >= 2800 && shownFor < 3500, `pin title stayed visible for ${shownFor}ms`);
    await capture("pin-title-dismissed", noticeClip);
    console.log(
      `PASS Page pin title placement, truncation, black pill and dismissal after ${Math.round(shownFor)}ms`,
    );
    const pinnedReport = page.locator('.nav-pinned [data-pin-id="shoggoth-runtime-report"]');
    await pinnedReport.hover();
    await noticeTitle("Shoggoth 多 Runtime 效…");
    assert.equal(await pinnedReport.getAttribute("title"), null);
    await capture("pin-hover-title", noticeClip);
    await button("关闭").hover();
    await notice().waitFor({ state: "detached" });
    await button("关闭").click();
    await page.waitForFunction(
      (label) => document.activeElement?.getAttribute("aria-label") === label,
      "展开页面 " + report,
    );
    await page.evaluate(() => localStorage.setItem("shoggoth.chat.immersive.v1", "1"));
    await page.reload();
    const immersiveCard = page
      .getByTestId("immersive-chat")
      .locator('[data-page-revision="1"]')
      .getByRole("button", { name: "展开页面 " + report });
    await immersiveCard.click();
    await dialog
      .frameLocator("iframe")
      .getByRole("heading", { name: report, exact: true })
      .waitFor();
    await checkReaderLayout(dialog, referenceSurface);
    await dialog.getByRole("button", { name: "关闭" }).click();
    await button("退出沉浸模式").click();
    await openCard.click();
    await dialog.waitFor();
    await page.locator(".nav-pinned a").click();
    await dialog.waitFor({ state: "detached" });
    console.log(
      "PASS chat and immersive reader bounds, resizing, clipped corners and unobstructed navigation",
    );
    const heading = (title) =>
      page.getByRole("heading", { level: 1 }).filter({ has: button(title + " v4 · 版本历史") });
    await heading(report).waitFor();
    const frame = () => page.frameLocator("main section > iframe");
    const reader = () => page.getByRole("region", { name: report, exact: true });
    await metric(reader(), 480);
    await checkHeaderTitle(reader(), report, false);
    await versions(reader()).click();
    await page.getByRole("menuitemradio", { name: "v3", exact: true }).click();
    await metric(reader(), 452);
    await capture("pinned-v3");
    await versions(reader()).click();
    await page.getByRole("menuitemradio", { name: /v4/ }).click();
    await metric(reader(), 480);
    console.log(
      "PASS exact chat publications, version picker, versioned HTML export and latest navigation",
    );
    await frame().getByRole("heading", { name: report, exact: true }).waitFor();
    await checkReaderLayout(reader(), referenceSurface);
    await checkPinFade(false, false);
    console.log("PASS chat and navigation readers match the Connectors panel", referenceSurface);
    await capture("navigation-overview");
    await frame().getByRole("tab", { name: "每日成本" }).click();
    assert.equal(
      await frame().getByRole("tab", { name: "每日成本" }).getAttribute("aria-selected"),
      "true",
    );
    assert.equal(await link(report).getAttribute("aria-current"), "page");
    await capture("navigation");
    for (const [label, ext] of [
      ["导出 JPG", ".jpg"],
      ["导出 HTML", ".html"],
    ]) {
      const file = path.join(scratch, "export" + ext);
      await app.evaluate(({ app, session }, target) => {
        app.pinTestDownload = new Promise((resolve) => {
          const timer = setTimeout(() => resolve({ state: "timed-out" }), 25_000);
          session.defaultSession.once("will-download", (_event, item) => {
            const name = item.getFilename();
            item.setSavePath(target);
            item.once("done", (_done, state) => {
              clearTimeout(timer);
              resolve({ name, state });
            });
          });
        });
      }, file);
      await button(label).click();
      const download = await app.evaluate(({ app }) => app.pinTestDownload);
      assert.deepEqual(download, { name: report + ext, state: "completed" });
      assert.ok(fs.statSync(file).size > 1000);
    }
    await app.close();
    await launch(reportPath);
    await frame().getByRole("heading", { name: report, exact: true }).waitFor();
    assert.equal(await link(report).count(), 1);
    assert.equal(await notice().count(), 0);
    await button("取消固定").waitFor();
    console.log(
      "PASS chat pin, focus return, navigation reader, exports and full Electron restart",
    );

    const source = (
      await (await fetch(origin + "/__api/pages/detail?id=shoggoth-runtime-report")).json()
    ).page.source;
    const save = async function save(id, title) {
      const response = await fetch(origin + "/__api/pages/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, source: source.replaceAll(report, title) }),
      });
      const result = await response.json();
      assert.equal(result.ok, true);
      assert.equal(result.page.title, title);
    };
    await save("report-A", "项目周报");
    await save("report-a", "运营周报");
    for (const id of ["report-A", "report-a"]) {
      if (id === "report-a") await resize(420, 500);
      await page.goto(origin + "/#/pinned-pages/" + id);
      await button("固定到导航栏").click();
      await button("取消固定").waitFor();
      await notice().waitFor();
      assert.equal(await notice().textContent(), id === "report-A" ? "项目周报" : "运营周报");
      if (id === "report-A") {
        const section = page.getByRole("region", { name: "项目周报", exact: true });
        const single = await checkHeaderTitle(section, "项目周报", false);
        assert.equal(await single.locator("button, [aria-haspopup], [tabindex], svg").count(), 0);
        await single.getByText("项目周报", { exact: true }).click();
        await single.getByText("v1", { exact: true }).click();
        assert.equal(await page.getByRole("menu").count(), 0);
        await capture("single-version");
      } else {
        await checkPinFade(true, false);
        const icon = await page.locator('.nav-pinned [data-pin-id="report-a"]').boundingBox();
        const pill = await notice().boundingBox();
        assert.ok(
          Math.abs(pill.y + pill.height / 2 - icon.y - icon.height / 2) < 1,
          JSON.stringify({ icon, pill }),
        );
        await capture("pin-title-narrow", {
          x: 0,
          y: Math.floor(icon.y - 32),
          width: 280,
          height: 76,
        });
      }
    }
    assert.equal(await page.locator(".nav-pinned .active").count(), 1);
    await link("运营周报").hover();
    await page.waitForTimeout(3200); // The pin announcement expires while the icon is still hovered.
    await noticeTitle("运营周报");
    await link("聊天").hover();
    await notice().waitFor({ state: "detached" });
    await resize(1200, 780);
    const routeBeforeHover = page.url();
    await link("运营周报").hover();
    await noticeTitle("运营周报");
    await link("项目周报").hover();
    await noticeTitle("项目周报");
    assert.equal(await notice().count(), 1);
    assert.equal(page.url(), routeBeforeHover);
    await save("report-A", "项目周报 · 修订");
    await link("项目周报").click();
    await frame().getByRole("heading", { name: "项目周报 · 修订", exact: true }).waitFor();
    await link("项目周报 · 修订").waitFor();
    await noticeTitle("项目周报 · 修订");
    const readerBounds = await page.locator("main section > iframe").boundingBox();
    await app.evaluate(
      ({ BrowserWindow }, point) =>
        BrowserWindow.getAllWindows()[0].webContents.sendInputEvent({
          type: "mouseMove",
          ...point,
        }),
      { x: Math.round(readerBounds.x + 50), y: Math.round(readerBounds.y + 50) },
    );
    await notice().waitFor({ state: "detached" });
    console.log(
      "PASS pinned title on hover, continuous hover past the pin timer, target switching, renamed Page and pointer exit",
    );
    assert.equal(await link("项目周报").count(), 0);
    const updated = page.getByRole("region", { name: "项目周报 · 修订", exact: true });
    await versions(updated).click();
    await choices().last().waitFor();
    assert.deepEqual(await choices().allTextContents(), ["v2最新版✓", "v1"]);
    await capture("two-versions");
    await page.getByRole("menuitemradio", { name: "v1", exact: true }).click();
    await frame().getByRole("heading", { name: "项目周报", exact: true }).waitFor();
    console.log(
      "PASS static single-version title and badge, two-version switching and a dedicated title area clear of the actions",
    );
    await resize(420, 500);
    await link(report).press("Enter");
    await frame().getByRole("heading", { name: report, exact: true }).waitFor();
    await page.waitForFunction(() => {
      const pins = document.querySelector(".nav-pinned");
      const viewport = pins.getBoundingClientRect();
      const active = document.querySelector(".nav-pinned .active")?.getBoundingClientRect();
      const blob = document.querySelector(".nav-blob").getBoundingClientRect();
      const bottom = document.querySelector(".nav-bottom").getBoundingClientRect();
      return (
        pins.scrollHeight > pins.clientHeight &&
        active &&
        Math.abs(active.top - blob.top) < 1 &&
        active.top >= viewport.top &&
        active.bottom <= viewport.bottom &&
        viewport.bottom <= bottom.top &&
        bottom.bottom <= innerHeight
      );
    });
    await checkReaderLayout(reader(), referenceSurface);
    await checkHeaderTitle(reader(), report, true);
    await checkPinFade(false, true);
    await capture("narrow");
    const fixedTops = () =>
      page
        .locator(".nav-primary-links a, .nav-pin-divider, .nav-bottom")
        .evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
    const beforeScroll = await fixedTops();
    const pins = page.getByRole("group", { name: "固定的页面" });
    await pins.hover();
    await page.mouse.wheel(0, 16);
    await checkPinFade(true, true);
    await capture("pinned-scroll-middle");
    await page.mouse.wheel(0, 500);
    await page.waitForFunction(() => {
      const list = document.querySelector(".nav-pinned");
      return (
        list.scrollTop > 0 &&
        list.scrollTop + list.clientHeight >= list.scrollHeight - 1 &&
        getComputedStyle(document.querySelector(".nav-blob")).opacity === "0"
      );
    });
    await checkPinFade(true, false);
    await capture("pinned-scroll-end");
    const end = await pins.evaluate((list) => list.scrollTop);
    await link("连接器").hover();
    await page.mouse.wheel(0, -500);
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    assert.equal(await pins.evaluate((list) => list.scrollTop), end);
    assert.deepEqual(await fixedTops(), beforeScroll);
    console.log(
      "PASS only pinned Pages scroll below the stationary divider and the other navigation entries stay fixed",
    );

    await link("运营周报").click();
    const deleted = await fetch(origin + "/__api/pages?id=report-a", { method: "DELETE" });
    assert.equal((await deleted.json()).ok, true);
    await page.reload();
    await page
      .locator("main section [role=status]")
      .filter({ hasText: /not found|找不到|未找到|无法/i })
      .waitFor();
    await button("取消固定").click();
    assert.equal(await link("运营周报").count(), 0);
    assert.equal(await notice().count(), 0);
    await link(report).click();
    await button("取消固定").click();
    await frame().getByRole("heading", { name: report, exact: true }).waitFor();
    await page.reload();
    await button("固定到导航栏").waitFor();
    assert.equal(await link(report).count(), 0);
    assert.equal(await link("项目周报 · 修订").count(), 1);
    await checkPinFade(false, false);
    console.log(
      "PASS top, middle, bottom and fitting pinned lists show the corresponding edge fades",
    );
    await link("聊天").click();
    await reader().waitFor({ state: "detached" });
    assert.equal(
      await page.locator("main.content").evaluate((main) => getComputedStyle(main).scrollbarGutter),
      "stable",
    );
    console.log("PASS unpin unavailable and open pages, persistence and independent shortcuts");

    await resize(1100, 960);
    const ids = ["report-A", ...Array.from({ length: 14 }, (_, i) => "sort-page-" + (i + 2))];
    await page.evaluate((ids) => {
      ids.forEach((id, i) => {
        localStorage.setItem(
          "shoggoth.nav.pinnedPage.v1." + id,
          JSON.stringify({
            title: i ? "报告 " + (i + 1) : "项目周报 · 修订",
            revision: 1,
            pinnedAt: 1000 + i,
          }),
        );
      });
      window.dispatchEvent(new Event("shoggoth:pinned-pages-changed"));
    }, ids);
    const sorted = () =>
      pins.locator("a").evaluateAll((links) => links.map((a) => a.dataset.pinId));
    const orderIs = (order) =>
      page.waitForFunction(
        (order) =>
          Array.from(document.querySelectorAll(".nav-pinned a"), (a) => a.dataset.pinId).join() ===
          order.join(),
        order,
      );
    const pressPin = async (id) => {
      const row = pins.locator('[data-pin-id="' + id + '"]');
      await row.scrollIntoViewIfNeeded();
      const box = await row.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.locator(".nav-pinned[data-reordering]").waitFor();
    };
    await orderIs(ids);
    const routeBeforeDrag = page.url();
    const fixedBeforeDrag = await fixedTops();
    await pressPin(ids[0]);
    assert.equal(await notice().isVisible(), false);
    const target = await pins.locator("a").nth(2).boundingBox();
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2);
    await capture("pinned-reordering");
    await page.mouse.up();
    const reordered = [ids[1], ids[2], ids[0], ...ids.slice(3)];
    await orderIs(reordered);
    assert.equal(page.url(), routeBeforeDrag);
    await page.reload();
    await orderIs(reordered);
    await pressPin(ids[1]);
    const listBox = await pins.boundingBox();
    await page.mouse.move(listBox.x + listBox.width / 2, listBox.y - 6);
    await page.mouse.up();
    assert.deepEqual(await sorted(), reordered, "release above the divider cancels");
    await pressPin(ids[1]);
    await page.mouse.move(listBox.x + listBox.width / 2, listBox.y + listBox.height - 3);
    await page.waitForFunction(() => {
      const list = document.querySelector(".nav-pinned");
      return list.scrollTop + list.clientHeight >= list.scrollHeight - 1;
    });
    await page.mouse.up();
    await orderIs([...reordered.slice(1), ids[1]]);
    assert.deepEqual(await fixedTops(), fixedBeforeDrag);
    await pins.locator('[data-pin-id="' + ids[1] + '"]').press("Alt+ArrowUp");
    assert.equal((await sorted()).at(-2), ids[1]);
    const touch = await page.context().newCDPSession(page);
    await touch.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    try {
      const touchPoint = (type, x, y) =>
        touch.send("Input.dispatchTouchEvent", {
          type,
          touchPoints: type === "touchEnd" ? [] : [{ x, y }],
        });
      await pins.evaluate((list) => {
        list.scrollTop = 0;
      });
      const beforeTouch = await sorted();
      const x = listBox.x + listBox.width / 2;
      await touchPoint("touchStart", x, listBox.y + 76);
      await touchPoint("touchMove", x, listBox.y + 44);
      await touchPoint("touchMove", x, listBox.y + 18);
      await touchPoint("touchEnd");
      await page.waitForFunction(() => document.querySelector(".nav-pinned").scrollTop > 0);
      assert.deepEqual(await sorted(), beforeTouch, "a quick swipe only scrolls");
      const stationary = pins.locator("a").first();
      await stationary.scrollIntoViewIfNeeded();
      const firstBox = await stationary.boundingBox();
      await touchPoint("touchStart", x, firstBox.y + 20);
      await page.locator(".nav-pinned[data-reordering]").waitFor();
      await touchPoint("touchMove", x, firstBox.y + 76);
      await touchPoint("touchEnd");
      await orderIs([beforeTouch[1], beforeTouch[0], ...beforeTouch.slice(2)]);
    } finally {
      await touch.send("Emulation.setTouchEmulationEnabled", { enabled: false });
      await touch.detach();
    }
    await link("项目周报 · 修订").click();
    await frame().getByRole("heading", { name: "项目周报 · 修订" }).waitFor();
    const savedOrder = await sorted();
    await app.close();
    await launch("/pinned-pages/report-A");
    await orderIs(savedOrder);
    console.log(
      "PASS long-press reorder across 15 pins, cancellation at divider, edge scrolling, keyboard, persistent order and short-click navigation",
    );
  } finally {
    try {
      await app?.close();
    } finally {
      lines.close();
      server.kill();
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
