// Recreate a previously authorized session in an isolated Windows profile.
// Native picker tests are separate. All subsequent I/O uses production IPC.
import assert from "node:assert/strict";
import { readFile, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { prepareSession } from "./session.mjs";
import { runDesktop } from "./desktop.mjs";
const original="\uFEFF# 记录\r\n\r\n下周复测。\r\n\r\nAlpha alpha [x]";
const changed=original.replace("下周","周五");
let a,b;
const disk=path=>readFile(path,"utf8");
const txt=t=>t.replace(/^\uFEFF/,"").replaceAll("\r\n","\n");
const waitFor=async(fn,limit=5000)=>{
  const start=Date.now();
  while(!await fn()){
    if(Date.now()-start>limit) throw Error("Timeout: "+fn);
    await new Promise(resolve=>setTimeout(resolve,60));
  }
};
await runDesktop(async page=>{
  const ui=s=>page.locator(s);
  const click=(parent,text)=>ui(parent).getByText(text,{exact:true}).click();
  const input=ui("#editor textarea.vditor-sv");
  await input.waitFor();
  assert.equal(await input.inputValue(),txt(original));
  const before=await stat(a,{bigint:true});
  for(const mode of ["ir","wysiwyg","sv"]) await ui("#editor [data-view="+mode+"]").click();
  await page.keyboard.press("Control+s");
  await page.waitForTimeout(2200);
  const after=await stat(a,{bigint:true});
  assert.equal(after.mtimeNs,before.mtimeNs);
  assert.equal(after.ino,before.ino);
  await input.fill(txt(changed));
  const start=Date.now();
  await page.waitForTimeout(1200);
  assert.equal(await disk(a),original);
  await waitFor(async()=>await disk(a)===changed,2500);
  console.log("S01/S02 idle save ms",Date.now()-start);
  assert.ok(Date.now()-start<3000);
  assert.equal(await disk(b),"乙");
  await input.fill(txt(original));
  await page.keyboard.press("Control+s");
  await waitFor(async()=>await disk(a)===original,1400);
  await ui("#tools [title=全局设置]").click();
  await click("#tabs","保存与恢复");
  await ui(".savePrefs input").first().uncheck();
  await click(".preferences","完成");
  await input.fill(txt(changed));
  await ui(".tabTitle").first().click();
  await page.waitForTimeout(2300);
  assert.equal(await disk(a),original);
  assert.equal(await input.inputValue(),"乙");
  await ui(".tabTitle").last().click();
  assert.equal(await input.inputValue(),txt(changed));
  await page.keyboard.press("Control+s");
  await waitFor(async()=>await disk(a)===changed);
  console.log("S03 manual save; S06 same basename isolation OK");
  await page.keyboard.press("Control+h");
  await ui("#find input").first().fill("alpha");
  await ui("#find input").nth(1).fill("已替换");
  assert.match(await ui("#find").innerText(),/1 \/ 2/);
  await click("#find","全部替换");
  await click("#find","关闭");
  await page.waitForTimeout(450);
  assert.equal(await input.inputValue(),txt(changed).replace("Alpha alpha","已替换 已替换"));
  await ui("#editor [data-type=undo]").click();
  assert.equal(await input.inputValue(),txt(changed));
  console.log("E01 replace all and single undo OK");
  await input.fill("本地稿");
  await writeFile(a,"外部稿");
  await page.keyboard.press("Control+s");
  await ui("#files fieldset:enabled textarea").first().waitFor();
  assert.equal(await ui("#files textarea").first().inputValue(),"外部稿");
  assert.equal(await ui("#files textarea").last().inputValue(),"本地稿");
  assert.equal(await disk(a),"外部稿");
  await page.screenshot({path:".m0-test/m1-conflict.png"});
  await ui("#files textarea").last().fill("合并稿");
  await click("#files","确认合并并保存");
  await waitFor(async()=>await disk(a)==="合并稿");
  await ui("#files").waitFor({state:"hidden"});
  await input.waitFor();
  console.log("F04 conflict and explicit merge OK");
  await input.fill("崩溃前的修改");
  await page.waitForTimeout(1650);
  assert.equal(await disk(a),"合并稿");
  assert.match(await ui("#state").innerText(),/草稿/);
},{
  async prepare(dir) {
    a=join(dir,"甲 测试","记录.md"); b=join(dir,"乙","记录.md");
    await prepareSession(dir,[{path:a,text:original},{path:b,text:"乙",pinned:true,active:false}]);
  },
  async afterRestart(page) {
    await page.locator("#files textarea").waitFor();
    assert.equal(await page.locator("#files textarea").inputValue(),"崩溃前的修改");
    await page.getByText("恢复到编辑区",{exact:true}).click();
    const input=page.locator("#editor .vditor-sv");
    await input.waitFor();
    assert.equal(await input.inputValue(),"崩溃前的修改");
    assert.equal(await page.locator(".docTab").count(),2);
    assert.equal(await page.locator(".pinned").count(),1);
    assert.equal(await disk(a),"合并稿");
    await page.keyboard.press("Control+s");
    await waitFor(async()=>await disk(a)==="崩溃前的修改");
    console.log("R01/E04 recovery, tabs, pinning, restart OK");
  },
});
