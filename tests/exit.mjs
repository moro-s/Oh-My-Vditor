import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { runDesktop } from "./desktop.mjs";
import { prepareSession } from "./session.mjs";

const source="#editor textarea.vditor-sv";
const by=(page,base,label)=>page.locator(base).getByText(label,{exact:true}).click();
async function exit(page,action){
  await by(page,"#menus","文件");
  await by(page,"#popup","退出");
  await page.locator("#pending[open]").waitFor();
  if(action==="放弃修改") page.once("dialog",dialog=>dialog.accept());
  await Promise.all([page.waitForEvent("close"),by(page,"#pending",action).catch(error=>{
    if (!page.isClosed()) throw error;
  })]);
}
let folder,file;
await runDesktop(async page=>{
  await page.getByText("无待保存修改",{exact:true}).waitFor();
  await page.keyboard.press("Control+Alt+9");
  await page.locator(source).waitFor();
  // Deny new files only in this private fixture and restore its original ACL.
  const protect=action=>execFileSync("powershell.exe",["-NoProfile","-Command",
    "$ErrorActionPreference='Stop';$p=$env:OMV_FOLDER;$a=[IO.Directory]::GetAccessControl($p);"+
    "$r=[Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.WindowsIdentity]::GetCurrent().User,'CreateFiles','Deny');"+
    "$a."+action+"($r);[IO.Directory]::SetAccessControl($p,$a)"
  ],{env:{...process.env,OMV_FOLDER:folder},windowsHide:true});
  protect("AddAccessRule");
  try {
    await page.locator(source).fill("无路径临时草稿");
    await page.locator(".current .dot").waitFor();
    await page.locator(".current .closeTab").click();
    await by(page,"#pending","保留草稿");
    await page.locator("#pending .problem").waitFor();
    assert.equal(await page.locator(source).inputValue(),"无路径临时草稿");
    assert.ok(!(await readdir(folder)).some(f=>f.startsWith("draft-")));
  } finally {protect("RemoveAccessRuleSpecific");}
  await by(page,"#pending","取消");
  await exit(page,"保留草稿");
},{prepare:async dir=>{folder=dir;},afterRestart:async page=>{
  const preview=page.locator("#files textarea");
  assert.equal(await preview.inputValue(),"无路径临时草稿");
  await by(page,"#files","恢复到编辑区");
  await page.waitForFunction(()=>document.querySelector("#state")?.innerText==="待确认恢复");
  await page.keyboard.press("Control+Alt+9");
  assert.equal(await page.locator(source).inputValue(),"无路径临时草稿");
  console.log("R03/S08 draft ACL failure, retry, actual exit and unbound recovery OK");
}});

for(const action of ["保存","放弃修改"]) {
  await runDesktop(async page=>{
    await page.locator(source).waitFor();
    await page.locator("#tools [title=全局设置]").click();
    await by(page,"#tabs","保存与恢复");
    await page.locator(".savePrefs input").first().uncheck();
    await by(page,".preferences","完成");
    await page.locator(source).fill("决定前的修改");
    await page.locator(".current .dot").waitFor();
    await page.locator(".current .closeTab").click();
    await by(page,"#pending","取消");
    assert.equal(await page.locator(source).inputValue(),"决定前的修改");
    await exit(page,action);
    assert.equal(await readFile(file,"utf8"),action==="保存"?"决定前的修改":"旧文件");
    console.log("S08 actual exit",action,"OK");
  },{prepare:async dir=>{
    file=join(dir,"笔记","退出.md");
    await prepareSession(dir,[{path:file,text:"旧文件"}]);
  }});
}
