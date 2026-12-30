import { runDesktop } from "./desktop.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const minimal = await readFile("samples/footnote-cancel.md", "utf8");
const nested = "- 一级\n\t- 二级\n\t\t- 三级\n\t\t\t- 列表项目\n";
const extended = "- [ ]  任务\n\n|名称|备注|\n|---|---|\n|甲|乙|\n\n" + minimal;
await runDesktop(async (page, context) => {
  const session = await context.newCDPSession(page);
  const compose = text => session.send("Input.imeSetComposition", {
    text, selectionStart: text.length, selectionEnd: text.length,
  });
  const failures = [];
  await page.waitForSelector(".katex");
  const cases = [
    ["sv", minimal], ["ir", minimal], ["wysiwyg", minimal], ["ir", extended], ["wysiwyg", extended],
    ["sv", nested], ["ir", nested], ["wysiwyg", nested],
  ];
  for (const [mode, sample] of cases) {
    for (const insert of ["", "新"]) {
      await page.route("**/demo.md", route => route.fulfill({ body: sample, contentType: "text/plain" }), { times: 1 });
      // Let the previous mode's debounced tab metadata finish before unloading.
      await page.waitForTimeout(300);
      await page.reload();
      await page.getByText("无待保存修改").waitFor();
      await page.locator(`[data-view=${mode}]`).click();
      if (mode === "sv") {
        await page.locator(".vditor-sv").evaluate(el => {
          el.focus();
          const pos = el.value.indexOf("项目");
          el.setSelectionRange(pos, pos);
        });
      } else {
        await page.locator("#editor pre[contenteditable=true]:visible li").filter({ hasText: "列表项目" }).last().evaluate(el => {
          el.closest("pre").focus();
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          while (walker.nextNode()) {
            const pos = walker.currentNode.data.indexOf("项目");
            if (pos >= 0) return getSelection().collapse(walker.currentNode, pos);
          }
          throw Error("未找到列表项目");
        });
      }
      await compose("xin");
      if (insert) await session.send("Input.insertText", { text: insert });
      else await compose("");
      await page.waitForTimeout(350);
      await page.locator("#compare").click();
      const output = await page.locator("#output").inputValue();
      const label = mode + (sample === minimal ? " 最小" : sample === nested ? " 多级列表" : " 扩展") + (insert ? " 插入" : " 取消");
      try {
        assert.equal(await page.locator("#original").inputValue(), sample);
        assert.equal(output, sample.replace("列表项目", `列表${insert}项目`));
        assert.match(await page.locator("#state").textContent(), insert ? /^(未保存|草稿已保留)$/ : /^无待保存修改$/);
        console.log(label, "OK");
      } catch (error) {
        console.error(label, error.message);
        failures.push(label);
      }
    }
  }
  assert.deepEqual(failures, []);
});
