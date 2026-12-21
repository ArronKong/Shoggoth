"use strict";

// Exercise the built Page Kit. The popup is portaled outside its narrow field.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { PageCompiler } = require("../app/agent-service/page-compiler");
const { buildSandboxPageHtml } = require("../app/page-sandbox-html");

const source = `
import { Page, Select, useState } from "shoggoth/page";
export default function Options() {
  const [route, setRoute] = useState("经白石峰");
  return <Page title="行程" lang="zh-CN">
    <div style={{ display: "flex", flexDirection: "column", alignItems: "end", gap: 12 }}>
      <Select label="往返" value="6/20 – 7/4" options={["6/20 – 7/4", "7/5 – 7/19"]} onChange={() => {}} />
      <Select label="路线" value={route} onChange={setRoute}
        options={["经白石峰", "经特克斯绕行", "途经特克斯再前往昭苏县城"]} />
      <Select label="超长" value="短" options={["短", "LongOption".repeat(12)]} onChange={() => {}} />
    </div>
    <Select label="整行" value="短" options={["短", "长"]} onChange={() => {}} />
  </Page>;
}`;

async function main() {
  const compiler = new PageCompiler();
  const result = await compiler.compile(source).finally(() => compiler.close());
  assert.ok(result.ok, JSON.stringify(result.diagnostics));
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    for (const [width, theme] of [
      [960, "light"],
      [320, "dark"],
    ]) {
      await page.setViewportSize({ width, height: 640 });
      await page.setContent(buildSandboxPageHtml({ compiledJs: result.compiledJs, theme }));
      const menu = page.locator(".spk-select-popup[data-open]");
      const inspect = async (name, count, select) => {
        const trigger = page.getByRole("combobox", { name, exact: true });
        await trigger.click();
        await menu.waitFor();
        const box = await menu.boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= width, name);
        assert.ok(box.width >= (await trigger.boundingBox()).width - 1, name);
        assert.ok(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth), name);
        const rows = await menu
          .locator(".spk-select-item")
          .evaluateAll((items) =>
            items.map(
              (item) =>
                item.firstElementChild.offsetHeight / parseFloat(getComputedStyle(item).lineHeight),
            ),
          );
        assert.equal(rows.length, count, name);
        if (name === "超长") assert.ok(rows.pop() > 1, "unbroken text wraps within the popup");
        assert.ok(
          rows.every((lines) => lines === 1),
          name,
        );
        if (select) {
          await menu.getByText(select, { exact: true }).click();
          assert.equal(await trigger.innerText(), select);
        } else {
          await page.keyboard.press("Escape");
        }
        await menu.waitFor({ state: "hidden" });
        return box.width;
      };
      await inspect("往返", 2);
      const before = await inspect("路线", 3, "途经特克斯再前往昭苏县城");
      assert.equal(
        await inspect("路线", 3),
        before,
        "selecting the longest route does not resize the popup",
      );
      await inspect("超长", 2);
      await inspect("整行", 2);
    }
    console.log(
      "PASS Page Select labels, check column, full-width fields and edge collision in light and dark",
    );
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
