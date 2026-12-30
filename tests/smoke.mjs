import { runDesktop } from "./desktop.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const sample = (await readFile("samples/demo.md", "utf8")).replaceAll("\r\n", "\n");
await runDesktop(async page => {
  const select = mode => page.locator(`[data-view=${mode}]`).click();
  const render = async (formula, lastNode) => {
    const math = page.locator("#editor .katex:visible").first();
    const diagram = page.locator("#editor [data-processed=true] svg:visible").first();
    await math.waitFor();
    await diagram.waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await math.textContent(), formula);
    assert.deepEqual(await diagram.locator("g.node").allTextContents(), ["编辑", "保存", lastNode]);
    assert.ok((await diagram.boundingBox()).width > 100);
  };
  await render("E=mc2", "重开");
  await page.screenshot({ path: ".m0-test/desktop.png" });
  for (const mode of ["ir", "wysiwyg", "sv", "ir"]) {
    await select(mode);
    await render("E=mc2", "重开");
    await page.locator("#compare").click();
    const raw = await page.locator("#exported").inputValue();
    const output = await page.locator("#output").inputValue();
    console.log(mode, "raw differs:", raw !== sample, "copy unchanged:", output === sample);
    assert.equal(output, sample);
    await page.locator("#review button").click();
  }
  await select("sv");
  const next = sample.replace("mc^2", "mc^3").replace("重开", "再打开")
    .replace("| 中文输入 | 待验证 |", "| 中文输入 | 待验证 |\n| 离线预览 | 通过 |");
  await page.locator(".vditor-sv").fill(next);
  await page.waitForFunction(() => document.querySelector(".vditor-preview svg g.node:last-child")?.textContent.includes("再打开"));
  await render("E=mc3", "再打开");
  await page.screenshot({ path: ".m0-test/split.png" });
  await select("wysiwyg");
  await render("E=mc3", "再打开");
  assert.equal(await page.locator("#editor table:visible tbody tr").count(), 2);
  await page.locator("#compare").click();
  assert.equal(await page.locator("#output").inputValue(), next);
  const assets = await page.evaluate(() => performance.getEntriesByType("resource").map(e => e.name));
  assert.deepEqual(assets.filter(url => !url.startsWith("http://tauri.localhost/")), []);
  assert.ok(assets.some(url => url.endsWith(".woff2")));
  console.log("Local resources:", assets.length, "No external URLs. Formula and graph updates OK.");
});
