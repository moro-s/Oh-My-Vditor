import { runDesktop } from "./desktop.mjs";
import { prepareSession } from "./session.mjs";
import { join, dirname } from "node:path";
import { readFile, writeFile, rename, symlink, mkdir } from "node:fs/promises";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const opened=(file,text)=>async dir=>{
  file.path=join(dir,"文档","测试.md");
  await prepareSession(dir,[{path:file.path,text}]);
};
const source="# 原稿\n\n"+"正文。\n\n".repeat(120);
const item={};
const editor="#editor textarea.vditor-sv";
async function ready(page) {
  await page.locator(editor).waitFor();
  await page.waitForFunction(()=>document.querySelector("#state").innerText==="已保存");
}
async function menu(page,label) {
  await page.locator("#menus").getByText("文件",{exact:true}).click();
  await page.locator("#popup").getByText(label,{exact:true}).click();
}
async function checkViews(page,context,kind) {
  const c=await context.newCDPSession(page);
  for(const [width,height] of [[760,540],[1100,820],[1524,1083]]) for(const deviceScaleFactor of [1,1.5]) {
    await c.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor,mobile:false});
    await page.waitForTimeout(140);
    const dims=await page.evaluate(()=>{
      const box=el=>el.getBoundingClientRect();
      const el=document.querySelector("dialog[open]");
      const list=[...el.querySelectorAll("button:enabled")].filter(b=>b.getClientRects().length);
      const toolbar=[...document.querySelectorAll("#editor .format button[data-type]")].filter(b=>b.getClientRects().length);
      return [document.body.scrollWidth,box(el).right,box(el).bottom,
        list.every(b=>box(b).left>=0 && box(b).right<=innerWidth+1),
        Math.max(...toolbar.map(b=>box(b).right))<=box(document.querySelector("#editor .mode")).left];
    });
    assert.ok(dims[0]<=width+1 && dims[1]<=width+1 && dims[2]<=height+1 && dims[3] && dims[4],String(dims));
    await page.keyboard.press("Tab");
    assert.ok(await page.evaluate(()=>!!document.activeElement?.closest("dialog")));
    if(width===760 && deviceScaleFactor===1.5) await page.screenshot({path:".m0-test/m1-"+kind+"-small.png"});
  }
  await c.send("Emulation.clearDeviceMetricsOverride");
  console.log("W03",kind,"six emulated viewports OK");
}
await runDesktop(async (page,context)=>{
  const ui=s=>page.locator(s);
  await ready(page);
  const file=ui(editor);
  await file.fill("本地稿");
  await page.keyboard.press("Control+s");
  await ready(page);
  assert.equal(await readFile(item.path,"utf8"),"本地稿");
  await menu(page,"历史版本");
  await ui("#files textarea").waitFor();
  assert.equal(await ui("#files textarea").inputValue(),source);
  await checkViews(page,context,"history");
  await page.keyboard.press("Escape");
  assert.equal(await file.inputValue(),"本地稿");
  await menu(page,"历史版本");
  await page.getByText("恢复到编辑区",{exact:true}).click();
  await ui(editor).waitFor();
  await page.waitForTimeout(2200);
  assert.equal(await readFile(item.path,"utf8"),"本地稿");
  assert.equal(await file.inputValue(),source);
  await page.keyboard.press("Control+s");
  await ready(page);
  assert.equal(await readFile(item.path,"utf8"),source);
  console.log("R04 preview, cancel, restore into buffer and save OK");
  await file.fill("需要恢复");
  await page.waitForTimeout(1350);
  await writeFile(item.path,"外部版本");
}, {prepare:opened(item,source),async afterRestart(page,context) {
  const ui=s=>page.locator(s);
  await ui("#files textarea").waitFor();
  await checkViews(page,context,"recovery");
  await page.getByText("恢复到编辑区",{exact:true}).click();
  await ui(editor).waitFor();
  await page.keyboard.press("Control+s");
  await ui("#files fieldset:enabled textarea").first().waitFor();
  assert.equal(await ui("#files textarea").first().inputValue(),"外部版本");
  assert.equal(await ui("#files textarea").last().inputValue(),"需要恢复");
  assert.equal(await readFile(item.path,"utf8"),"外部版本");
  await checkViews(page,context,"conflict");
  await page.keyboard.press("Escape");
  await ui(".current .closeTab").click();
  await ui("#pending").waitFor();
  await checkViews(page,context,"close");
  await page.keyboard.press("Escape");
  assert.equal(await ui(editor).inputValue(),"需要恢复");
  console.log("R02 external change during crash and cancel close OK");
}});

await runDesktop(async page=>{
  await ready(page);
  const folder=dirname(item.path);
  const other=join(dirname(folder),"哨兵");
  await mkdir(other);
  const target=join(other,"测试.md");
  await writeFile(target,"不得覆盖");
  await rename(folder,folder+"-moved");
  await symlink(other,folder,"junction");
  await page.locator(editor).fill("本地稿");
  await page.keyboard.press("Control+s");
  await page.locator("#files .problem").waitFor();
  assert.equal(await readFile(target,"utf8"),"不得覆盖");
  assert.equal(await readFile(join(folder+"-moved","测试.md"),"utf8"),"原稿");
  console.log("F03 parent junction swap blocked");
},{prepare:opened(item,"原稿")});

await runDesktop(async page=>{
  await ready(page);
  const folder=dirname(item.path);
  // Deny new files only in this private fixture and restore its original ACL.
  const protect=action=>execFileSync("powershell.exe",["-NoProfile","-Command",
    "$ErrorActionPreference='Stop';$p=$env:OMV_FOLDER;$a=[IO.Directory]::GetAccessControl($p);"+
    "$r=[Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.WindowsIdentity]::GetCurrent().User,'CreateFiles','Deny');"+
    "$a."+action+"($r);[IO.Directory]::SetAccessControl($p,$a)"
  ],{env:{...process.env,OMV_FOLDER:folder},windowsHide:true});
  protect("AddAccessRule");
  try{
    await page.locator(editor).fill("拒绝写入");
    await page.keyboard.press("Control+s");
    await page.locator("#files").waitFor();
    assert.equal(await readFile(item.path,"utf8"),"原稿");
    assert.equal(await page.locator(editor).inputValue(),"拒绝写入");
  } finally {protect("RemoveAccessRuleSpecific");}
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+s");
  await ready(page);
  assert.equal(await readFile(item.path,"utf8"),"拒绝写入");
  console.log("F07 directory ACL denial, recovery and retry OK");
},{prepare:opened(item,"原稿")});
