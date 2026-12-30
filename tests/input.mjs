import { runDesktop } from "./desktop.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const sample = (await readFile("samples/demo.md", "utf8")).replaceAll("\r\n", "\n");
await runDesktop(async (page, context) => {
  const session = await context.newCDPSession(page);
  const compose = text => session.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  const commit = text => session.send("Input.insertText", { text });
  // Vditor batches undo snapshots for 250 ms. The toolbar may already be active
  // after a caret move, before the current composition has been recorded.
  const settle = () => page.waitForTimeout(350);
  await page.waitForSelector(".katex");
  await page.evaluate(() => {
    window.events = [];
    for (const type of ["compositionstart", "compositionend"]) {
      document.addEventListener(type, e => window.events.push([type, e.data, e.isTrusted]));
    }
  });
  const capture = async () => {
    await page.locator("#compare").click();
    const exported = await page.locator("#exported").inputValue();
    const output = await page.locator("#output").inputValue();
    await page.locator("#review button").click();
    return { exported, output };
  };
  for (const mode of ["ir", "wysiwyg", "sv"]) {
    await page.locator(`[data-view=${mode}]`).click();
    const select = async (offset, length = 0) => {
      if (mode === "sv") {
        await page.locator(".vditor-sv").evaluate((el, [pos, len]) => {
          el.focus();
          const i = el.value.indexOf("下周复测") + pos;
          el.setSelectionRange(i, i + len);
        }, [offset, length]);
      } else {
        await page.locator("#editor pre[contenteditable=true]:visible strong").first().evaluate((el, [pos, len]) => {
          el.closest("pre").focus();
          window.getSelection().setBaseAndExtent(el.firstChild, pos, el.firstChild, pos + len);
        }, [offset, length]);
      }
    };
    await select(2);
    await compose("quxiao");
    await compose("");
    const cancelled = await capture();
    assert.equal(cancelled.output, sample, `${mode} 取消组合`);
    await select(0, 2);
    await compose("zhou");
    await compose("zhouwu");
    await commit("周五");
    await settle();
    await page.waitForSelector("#editor button[data-type=undo]:not(.vditor-menu--disabled)");
    const changed = await capture();
    const events = await page.evaluate(() => window.events.splice(0));
    assert.deepEqual(events.filter(([type]) => type === "compositionend").map(([, text]) => text), ["", "周五"]);
    console.log(mode, "composition, cancel and commit OK");
    assert.equal(changed.output, sample.replace("下周", "周五"), `${mode} 提交选词`);
    await page.locator("#editor button[data-type=undo]").click();
    assert.equal((await capture()).output, sample, `${mode} 撤销`);
    await page.locator("#editor button[data-type=redo]:not(.vditor-menu--disabled)").click();
    assert.equal((await capture()).output, changed.output, `${mode} 重做`);
    await page.locator("#editor button[data-type=undo]").click();
  }
  const complex = (await readFile("samples/extended.md", "utf8")).replaceAll("\r\n", "\n");
  // Leave SV with a pending undo timer. It must not snapshot uncommitted
  // composition text from the new mode, even during a long candidate lookup.
  for (const mode of ["ir", "wysiwyg"]) {
    await page.evaluate(({mode, complex}) => {
      document.querySelector("[data-view=sv]").click();
      const source = document.querySelector("#editor .vditor-sv");
      source.value = complex;
      source.dispatchEvent(new InputEvent("input", {bubbles: true}));
      document.querySelector("[data-view=" + mode + "]").click();
      const pre = document.querySelector("#editor .vditor-" + mode + " pre[contenteditable=true]");
      pre.focus();
      const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const i = walker.currentNode.data.indexOf("列表项目");
        if (i >= 0) return getSelection().collapse(walker.currentNode, i + 2);
      }
      throw Error("找不到列表项目");
    }, {mode, complex});
    await compose("ceshi");
    await settle();
    await commit("测试");
    await settle();
    assert.equal((await capture()).output, complex.replace("列表项目", "列表测试项目"));
    // WebView can drop selection while the comparison dialog owns focus.
    await page.locator("#editor button[data-type=undo]").evaluate(button => {
      getSelection().removeAllRanges();
      button.click();
    });
    assert.equal((await capture()).output, complex, mode + " 快速切换后撤销");
    await page.locator("#editor button[data-type=redo]:not(.vditor-menu--disabled)").click();
    assert.equal((await capture()).output, complex.replace("列表项目", "列表测试项目"));
    console.log(mode, "pending undo timer, empty selection and redo OK");
  }
  await page.locator("[data-view=sv]").click();
  await page.locator(".vditor-sv").fill(complex);
  for (const mode of ["ir", "wysiwyg"]) {
    await page.locator(`[data-view=${mode}]`).click();
    assert.equal((await capture()).output, complex, `${mode} 保留扩展语法`);
    for (const [selector, word] of [["li", "列表项目"], ["td", "中文输入"]]) {
      const cell = page.locator(`#editor pre[contenteditable=true]:visible ${selector}`).filter({ hasText: word }).first();
      await cell.evaluate(el => {
        el.closest("pre").focus();
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          if (walker.currentNode.textContent.includes("项目") || walker.currentNode.textContent.includes("输入")) {
            window.getSelection().collapse(walker.currentNode, 2);
            return;
          }
        }
        throw Error("找不到测试文本");
      });
      await compose("ceshi");
      await commit("测试");
      await settle();
      await page.waitForSelector("#editor button[data-type=undo]:not(.vditor-menu--disabled)");
      const { output } = await capture();
      const inserted = word.slice(0, 2) + "测试" + word.slice(2);
      console.log(mode, selector, "only intended edit:", output === complex.replace(word, inserted));
      assert.equal(output, complex.replace(word, inserted));
      await page.locator("#editor button[data-type=undo]").click();
      assert.equal((await capture()).output, complex, `${mode} ${selector} 撤销`);
    }
  }
});
