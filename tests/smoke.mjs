import { runDesktop } from "./desktop.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const sample = (await readFile("samples/demo.md", "utf8")).replaceAll("\r\n", "\n");
const link = "../../_resources/0123456789abcdef0123456789abcdef.png";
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
  // Only allow the exact local IPC commands used at startup, including the native title bar.
  assert.deepEqual(assets.filter(url => !url.startsWith("http://tauri.localhost/") &&
    !/^http:\/\/ipc\.localhost\/(plugin%3Aevent%7Clisten|plugin%3Awindow%7Cset_theme|recovery|checkpoint|remember_tabs|begin_workspace_session|workspaces)$/.test(url)), []);
  assert.ok(assets.some(url => url.endsWith(".woff2")));
  console.log("Local resources:", assets.length, "No external URLs. Formula and graph updates OK.");
  await page.locator("#review button").click();
  // Exercise the preview layer separately from the native file picker.
  await page.evaluate(async path => {
    const { setPreviews } = await import("/images.js");
    const canvas = document.createElement("canvas");
    canvas.width = 23;
    setPreviews(document.querySelector("#editor"), { [path]: canvas.toDataURL() });
  }, link);
  const note = "![本地图](" + link + ")\n";
  await select("sv");
  await page.locator(".vditor-sv").fill(note);
  for (const mode of ["sv", "ir", "wysiwyg"]) {
    await select(mode);
    await page.waitForFunction(path => [...document.querySelectorAll("#editor img")].some(img =>
      img.getClientRects().length && img.getAttribute("src") === path && img.naturalWidth === 23), link);
    await page.locator("#compare").click();
    assert.equal(await page.locator("#output").inputValue(), note);
    assert.ok(!(await page.locator("#exported").inputValue()).includes("blob:"));
    await page.locator("#review button").click();
  }
  await page.evaluate(async () => {
    const { setPreviews } = await import("/images.js");
    setPreviews(document.querySelector("#editor"), {});
  });
  assert.equal(await page.locator('#editor img[srcset^="blob:"]').count(), 0);
  console.log("Image preview, relative Markdown and document isolation OK.");
}, { replacedImage: new URL(link, "http://tauri.localhost/").href });
