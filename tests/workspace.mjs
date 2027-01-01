import { runDesktop } from "./desktop.mjs";
import assert from "node:assert/strict";

// The sidebar is capped at 29vw. Check both the stored drag result and
// the effective width, even when the host window starts below 1000 CSS px.
async function checkSidebar(page) {
  const session = await page.context().newCDPSession(page);
  try {
    for (const width of [null, 760, 1100]) {
      if (width) await session.send("Emulation.setDeviceMetricsOverride", {
        width, height: 820, deviceScaleFactor: 1, mobile: false,
      });
      assert.equal(await page.locator("header img.brand").count(),0);
      assert.equal(await page.locator("#menus button").first().innerText(),"文件");
      const [viewport, preferred, actual] = await page.evaluate(() => [
        innerWidth, parseFloat(document.body.style.getPropertyValue("--l")),
        document.querySelector("#left").getBoundingClientRect().width,
      ]);
      console.log("Sidebar viewport, preference, rendered:", viewport, preferred, actual);
      // 286 px default + 18 px drag, allowing for fractional display scaling.
      assert.ok(Math.abs(preferred - 304) <= 1);
      assert.ok(Math.abs(actual - Math.min(preferred, viewport * 0.29)) < 1);
    }
  } finally {
    await session.send("Emulation.clearDeviceMetricsOverride");
    await session.detach();
  }
}

await runDesktop(async page => {
  const ui = selector => page.locator(selector);
  const click = selector => ui(selector).click();
  const text = (parent, label) => ui(parent).getByText(label, { exact: true }).click();
  const menu = label => text("#popup", label);
  const tab = name => text("#documents", name);
  const mode = name => click("#editor [data-view=" + name + "]");
  const press = key => page.keyboard.press(key);
  const create = async name => {
    await ui("#dialog input").fill(name);
    await text("#dialog", "确定");
  };
  const source = ui("#editor .vditor-sv");
  await page.waitForSelector("#editor .katex");
  await text("#outline", "会议记录");
  for (const [label, visible] of [["隐藏笔记列表", ["right"]], ["隐藏目录", []],
    ["显示两侧", ["left","right"]], ["隐藏两侧", []], ["显示两侧", ["left","right"]]]) {
    await click('[title="布局"]');
    await menu(label);
    assert.deepEqual(await ui("aside:visible").evaluateAll(nodes => nodes.map(n => n.id)), visible);
  }
  await click('[title="布局"]');
  await menu("左右互换");
  assert.ok((await ui("#left").boundingBox()).x > (await ui("#right").boundingBox()).x);
  const grip = await ui("#leftGrip").boundingBox();
  await page.mouse.move(grip.x + 3, grip.y + 130);
  await page.mouse.down();
  await page.mouse.move(grip.x - 15, grip.y + 130);
  await page.mouse.up();
  await checkSidebar(page);
  await press("F8");
  assert.equal(await ui("aside:visible").count(), 0);
  await press("F8");
  assert.equal(await ui("aside:visible").count(), 2);
  await click('[title="切换主题"]');
  // Let the preceding layout change finish its debounced tab snapshot.
  await page.waitForTimeout(650);
  const requests = [];
  const track = request => requests.push(request.url());
  page.on("request", track);
  await click("#sync");
  await ui("#settingsPane").getByText("仅本地", { exact: true }).waitFor();
  await text("#tabs", "快捷键");
  await click('.keyCap[aria-label="搜索笔记"]');
  await press("Control+s");
  assert.match(await ui("#keyHint").innerText(), /已用于/);
  await press("Control+Alt+k");
  await text(".preferences", "完成");
  page.off("request", track);
  assert.deepEqual(requests, [], "仅本地时同步按钮不发起请求");
  await page.reload();
  await page.waitForSelector("#editor .katex");
  assert.equal(await ui("body.swapped.light").count(), 1);
  await press("Control+Alt+k");
  assert.equal(await ui("#search:focus").count(), 1);
  await ui("#search").fill("下周");
  assert.equal(await ui(".document").count(), 1);
  await ui("#search").fill("");
  console.log("Layout, resize, focus, theme, shortcuts and session search OK.");

  await mode("sv");
  const original = await source.inputValue();
  const first = original.replace("下周", "周五");
  await source.fill(first);
  await page.waitForTimeout(380);
  await source.evaluate(el => el.setSelectionRange(5, 7));
  await click("#add");
  await menu("新建文件夹");
  await create("测试目录");
  await click('[title="在测试目录添加文档"]');
  await create("第二篇");
  await page.waitForSelector('#editor .format [data-type="undo"]');
  await mode("sv");
  const second = "# 第一节\n\n" + "测试段落\n\n".repeat(30) + "## 第二节\n\n末尾。\n";
  await source.fill(second);
  await page.waitForTimeout(380);
  await text("#outline", "第二节");
  await click(".current .pinTab");
  assert.match(await ui(".docTab").first().innerText(), /第二篇/);
  assert.equal(await ui(".pinned .closeTab").count(), 0);
  await mode("ir");
  await text("#outline", "第二节");
  const top = await ui("#editor .paper").evaluate(el => el.scrollTop);
  assert.ok(top > 0);
  await tab("会议记录.md");
  assert.equal(await source.inputValue(), first);
  assert.deepEqual(await source.evaluate(el => [el.selectionStart, el.selectionEnd]), [5, 7]);
  await click("#editor [data-type=undo]");
  assert.equal(await source.inputValue(), original);
  await tab("第二篇");
  assert.equal(await ui('#editor [data-view="ir"][aria-pressed=true]').count(), 1);
  assert.equal(await ui("#editor .paper").evaluate(el => el.scrollTop), top);
  await click("#compare");
  assert.equal(await ui("#output").inputValue(), second);
  await click("#review button");
  await click(".current .pinTab");
  await click(".current .closeTab");
  await text("#pending","取消");
  assert.equal(await ui(".docTab").count(), 2);
  await click(".current .closeTab");
  await text("#pending","保留草稿");
  await ui("#pending").waitFor({state:"hidden"});
  assert.equal(await ui(".docTab").count(), 1);
  await text("#list", "第二篇");
  await page.waitForSelector("#editor .format [data-type=undo]");
  await click("#compare");
  assert.equal(await ui("#output").inputValue(), second);
  await click("#review button");
  console.log("Pinning, isolated drafts, selection, undo, outline, scroll and reopen OK.");

  await click('#editor [title="更多操作"]');
  await menu("编辑标签");
  await create("回归，临时");
  await text("#tags", "回归");
  assert.equal(await ui(".document").count(), 1);
  await click("#filter button");
  await ui(".document").filter({hasText:"第二篇"}).click({button:"right"});
  await menu("移动到文件夹");
  await ui("#dialog select").selectOption({label:"本次打开"});
  await text("#dialog","确定");
  await ui(".directory").filter({hasText:"本次打开"}).click({button:"right"});
  await menu("更名");
  await create("收集箱");
  await click('#editor [title="更多操作"]');
  await menu("删除");
  await text("#dialog","确认删除");
  assert.equal(await ui(".document").count(), 1);
  await text("#menus", "文件");
  await menu("最近删除");
  await text("#deletedList", "恢复");
  await page.waitForSelector("#editor .format [data-type=undo]");
  await click("#compare");
  assert.equal(await ui("#output").inputValue(), second);
  await click("#review button");
  assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes("测试段落")), false);
  await page.screenshot({path:".m0-test/workspace.png"});
  console.log("Tags, move, rename, delete, restore and preference-only storage OK.");
}, {
  async afterRestart(page) {
    await page.waitForSelector("#editor .katex");
    const draft=page.locator("#files textarea");
    await draft.waitFor();
    assert.match(await draft.inputValue(),/测试段落/);
    await page.getByText("稍后处理",{exact:true}).click();
    assert.equal(await page.locator("body.swapped.light").count(), 1);
    await checkSidebar(page);
    await page.keyboard.press("Control+Alt+k");
    assert.equal(await page.locator("#search:focus").count(), 1);
    assert.deepEqual(await page.locator(".tabTitle").allTextContents(), ["会议记录.md"]);
    assert.deepEqual(await page.locator(".document").allTextContents(), ["会议记录.md"]);
    assert.equal(await page.locator(".directory").count(), 1);
    assert.equal(await page.locator("#tags .entry").count(), 0);
    await page.locator("#compare").click();
    assert.equal(await page.locator("#output").inputValue(), await page.locator("#original").inputValue());
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /测试段落|第二篇|收集箱|测试目录/);
    console.log("Restart preserved preferences and discarded session-only data.");
  },
});
