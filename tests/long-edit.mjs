import assert from "node:assert/strict";
import { runDesktop } from "./desktop.mjs";
import { prepareSession } from "./session.mjs";
import { join } from "node:path";
import { readFile } from "node:fs/promises";

let path;
const repeated=Array.from({length:1200},(_,i)=>i+" 结论是 **下周复测**。 "+"结论是 下周复测。 ".repeat(30)).join("\n\n");
const full=repeated.padEnd(repeated.length+1048576-Buffer.byteLength(repeated),"x");
await runDesktop(async page=>{
  const el=page.locator("#editor textarea.vditor-sv");
  await el.waitFor();
  const begin=performance.now();
  // Replace the entire selection using the application's native source-mode
  // replacement path. Verify disk content and undo before leaving the test.
  await page.keyboard.press("Control+h");
  await page.locator("#find input").first().fill("结论");
  await page.locator("#find input").nth(1).fill("意见");
  await page.getByText("全部替换",{exact:true}).click();
  await page.locator("#find").getByText("关闭",{exact:true}).click();
  console.log("replace 37,200 matches",Math.round(performance.now()-begin),"ms");
  await page.keyboard.press("Control+s");
  await page.waitForFunction(()=>document.querySelector("#state").innerText==="已保存");
  assert.ok(await readFile(path,"utf8")===full.replaceAll("结论","意见"));
  console.log("1MiB full replace verified");
  await page.locator("#editor [data-type=undo]").click();
  assert.ok(await el.inputValue()===full);
  console.log("1MiB undo verified");
},{benchmark:true,async prepare(dir){
  path=join(dir,"long.md");
  await prepareSession(dir,[{path,text:full}]);
}});
