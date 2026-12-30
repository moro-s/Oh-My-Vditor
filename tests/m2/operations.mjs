import assert from "node:assert/strict";
import { readFile, stat, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { runDesktop } from "../desktop.mjs";
import { writable, original, edited } from "./writable.mjs";


const {a,prepare,verify}=await writable();
const read=path=>readFile(join(a,path),"utf8");
const report="项目/嵌套/报告.md";
const src="#editor textarea.vditor-sv";
const text=(p,sel,name)=>p.locator(sel).getByText(name,{exact:true}).click();
const popup=(p,name)=>text(p,"#popup",name);
const at=(p,path)=>p.locator('#list [title="'+path+'"]');
const control=(p,label)=>text(p,"#change .actions",label);
const field=p=>p.locator("#change input");
const choose=(p,label)=>p.locator("#change select").selectOption({label});
const ready=p=>p.locator("#change").waitFor({state:"detached"});
const context=async(p,path,label)=>{
  await at(p,path).click({button:"right"});
  await popup(p,label);
};
async function confirm(p,label){
  if(label!=="删除")await control(p,"预览");
  await control(p,"确认"+label);
  await ready(p);
}
async function current(p,path){
  await p.locator('#editor:not([inert]) .bookPath[title="'+path+'"]').waitFor();
}
async function open(p){
  await p.locator("#space").click();
  await popup(p,"工作区设置");
  await p.locator(".workspaceName").first().click();
  await at(p,"归档").waitFor();
}
async function expand(p,path){
  const el=at(p,path);
  if(await el.getAttribute("aria-expanded")==="false")await el.click();
}
async function source(p){
  await p.keyboard.press("Control+Alt+9");
  await p.locator(src).waitFor();
}
async function saved(p){
  await p.waitForFunction(()=>document.querySelector("#state")?.innerText==="已保存" && !document.querySelector(".current .dot"));
}
async function more(p,label){
  await p.locator('#editor [title="更多操作"]').click();
  await popup(p,label);
}
async function settings(p){
  await p.locator('#tools [title="全局设置"]').click();
  await text(p,"#tabs","工作区");
}

await runDesktop(async p=>{
  await open(p);
  await p.locator("#add").click();
  await popup(p,"新建文件夹");
  await field(p).fill("资料");
  await control(p,"创建");await ready(p);
  await context(p,"资料","新建子目录");
  await field(p).fill("子目录");await control(p,"创建");await ready(p);
  await p.locator('[title="在资料/子目录添加文档"]').click();
  for(const invalid of ["CON","x.","a/b","a ",""]){
    await field(p).fill(invalid);
    await control(p,"创建");
    await p.locator("#change .problem").waitFor();
  }
  await field(p).fill("日记.markdown");await control(p,"创建");await ready(p);
  const diary="资料/子目录/日记.markdown";
  await current(p,diary);await source(p);
  assert.equal(await read(diary),"");
  await p.locator(src).fill("第一版");
  await p.keyboard.press("Control+s");
  await saved(p);
  assert.equal(await read(diary),"第一版");
  await p.locator(src).fill("第二版");
  await saved(p);
  assert.equal(await read(diary),"第二版");
  await context(p,"资料","添加文档");
  await field(p).fill("草稿");await control(p,"创建");await ready(p);
  await current(p,"资料/草稿.md");
  await p.locator("#add").click();await popup(p,"新建笔记");
  await field(p).fill("首页.md");await control(p,"创建");await ready(p);
  assert.equal(await read("首页.md"),"");
  assert.equal(await read("资料/草稿.md"),"");
  console.log("N01/N02 nested create via menu, context and plus, invalid names, manual/idle save OK");

  await expand(p,"项目");await expand(p,"项目/嵌套");await at(p,report).click();
  await current(p,report);await source(p);
  await expand(p,"备选");await at(p,"备选/报告.md").click();
  await current(p,"备选/报告.md");await source(p);
  assert.equal(await p.locator(src).inputValue(),"同名副本");
  await at(p,report).click();await current(p,report);
  const before=await stat(join(a,report),{bigint:true});
  await p.keyboard.press("Control+s");await p.waitForTimeout(350);
  const after=await stat(join(a,report),{bigint:true});
  assert.equal(before.ino,after.ino);assert.equal(before.mtimeNs,after.mtimeNs);
  await p.locator(src).fill("# 原标题\n\n第二行\n");
  await p.keyboard.press("Control+s");await saved(p);
  assert.equal(await read(report),edited);
  await p.locator(".current .pinTab").click();
  await p.locator("#search").fill("第二行");
  await p.locator(".bookHit").click();
  await p.locator("#search").fill("");
  await text(p,"#menus","文件");await popup(p,"最近打开");
  await p.locator(".recentRow").filter({hasText:"报告.md"}).first().locator("button").first().click();
  await p.locator("#files").waitFor({state:"hidden"});
  assert.equal(await p.locator(".docTab").count(),5);
  await context(p,report,"更名");await field(p).fill("Report.md");await confirm(p,"更名");
  await current(p,"项目/嵌套/Report.md");
  await more(p,"更名");await field(p).fill("report.md");await confirm(p,"更名");
  await current(p,"项目/嵌套/report.md");
  assert.equal(await p.locator(".docTab.pinned.current").count(),1);
  await text(p,"#menus","文件");await popup(p,"历史版本");
  assert.equal(await p.locator("#files textarea").inputValue(),original.replaceAll("\r\n","\n"));
  await p.keyboard.press("Escape");
  assert.equal(await read("备选/报告.md"),"同名副本");
  console.log("N03 pinned identity, BOM, CRLF, same name, no-op save, recent, history and case-only rename OK");

  await more(p,"移动到文件夹");await choose(p,"归档");await confirm(p,"移动到文件夹");
  await current(p,"归档/report.md");
  await context(p,"归档/report.md","移动到文件夹");await choose(p,"项目/嵌套");await confirm(p,"移动到文件夹");
  await current(p,"项目/嵌套/report.md");
  await settings(p);
  await p.locator(".restoreBook input").check();
  await text(p,"#tabs","保存与恢复");
  await p.locator(".savePrefs input").first().uncheck();
  await text(p,".preferences","完成");
  await p.locator(src).fill("# 原标题\n\n第三行\n");
  await p.locator(".current .dot").waitFor();
  await context(p,"项目","更名");await control(p,"取消");
  assert.equal(await read("项目/嵌套/report.md"),edited);
  await context(p,"项目","更名");await field(p).fill("新项目");
  await control(p,"保存后继续");await control(p,"确认更名");await ready(p);
  await current(p,"新项目/嵌套/report.md");
  await context(p,"新项目","移动到文件夹");await choose(p,"归档");await confirm(p,"移动到文件夹");
  await current(p,"归档/新项目/嵌套/report.md");
  await p.locator(src).fill("# 原标题\n\n第四行\n");
  await p.keyboard.press("Control+s");await saved(p);
  assert.equal(await read("归档/新项目/嵌套/report.md"),edited.replace("第二","第四"));
  console.log("N04 both move menus, dirty cancel/confirm and subsequent writes at new location OK");

  await context(p,"资料/草稿.md","删除");await control(p,"确认删除");await ready(p);
  await more(p,"删除");await control(p,"取消");
  await at(p,"首页.md").click();await current(p,"首页.md");await more(p,"删除");await confirm(p,"删除");
  await expand(p,"归档");
  if(await at(p,"归档/新项目").getAttribute("aria-expanded")==="true")await at(p,"归档/新项目").click();
  await p.locator("#search").fill("新项目");
  await p.locator('#list [title="归档/新项目/嵌套/report.md"]').waitFor();
  await p.locator("#search").fill("");
  await context(p,"归档/新项目","删除");
  await p.locator("#change").getByText(/3 个文件夹和 2 个文件/).waitFor();
  await control(p,"确认删除");await ready(p);
  assert.equal(await p.locator(".docTab.pinned").count(),0);
  await p.locator("#search").fill("第四行");
  await p.locator("#list").getByText("未找到笔记").waitFor();
  await p.locator("#search").fill("");
  await p.locator('#left [title="最近删除"]').click();
  await p.locator("#change .binRow").first().waitFor();
  assert.equal(await p.locator("#change .binRow").count(),3);
  await control(p,"关闭");
  await verify();
  await rename(join(a,"资料"),join(a,"原资料"));
  await writeFile(join(a,"首页.md"),"抢占");
  console.log("N05 folded subtree, binary, empty folder, cancellation, trash and search OK");
},{prepare,afterRestart:async p=>{
  await at(p,"归档").waitFor();
  const bin=async path=>{
    await text(p,"#menus","笔记");await popup(p,"最近删除");
    await p.locator("#change .binRow").filter({hasText:path}).click();
  };
  await bin("归档/新项目");await confirm(p,"恢复");
  assert.equal(await read("归档/新项目/嵌套/report.md"),edited.replace("第二","第四"));
  assert.ok((await stat(join(a,"归档/新项目/嵌套/空"))).isDirectory());
  assert.deepEqual(await readFile(join(a,"归档/新项目/嵌套/附件.bin")),Buffer.from([0,255,1]));
  await bin("首页.md");await control(p,"预览");await p.locator("#change .problem").waitFor();
  await control(p,"取消");
  await bin("首页.md");await field(p).fill("首页副本.md");await confirm(p,"恢复");
  assert.equal(await read("首页.md"),"抢占");assert.equal(await read("首页副本.md"),"");
  await bin("资料/草稿.md");
  assert.equal(await p.locator("#change select").inputValue(),"?");
  await choose(p,"归档");await confirm(p,"恢复");
  assert.equal(await read("归档/草稿.md"),"");
  await verify();
  console.log("N06 restart, original, occupied and missing parent recovery, sentinel and shared resource OK");
}});
