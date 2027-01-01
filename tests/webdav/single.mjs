import {execFileSync} from "node:child_process";
// Native dialogs are restricted to the fixture created below.
import { runDesktop } from "../desktop.mjs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
const root=resolve(".m0-test","native-"+Date.now());
if(!root.startsWith(resolve(".m0-test") + "\\")) throw Error("Use a new fixture under .m0-test");
await mkdir(root);
const original="原稿 [链接](./相对路径.md)";
const updated=original+" 修改";
const read=name=>readFile(join(root,name+".md"),"utf8");
await writeFile(join(root,"原稿.md"),original,{flag:"wx"});
await writeFile(join(root,"重名.md"),"不覆盖",{flag:"wx"});
await runDesktop(async (page,_,pid)=>{
  const native=(title,name)=>execFileSync('pwsh.exe',['-NoProfile','-NonInteractive','-File',resolve('tests/webdav/native.ps1'),'-ProcessId',String(pid),'-Title',title,...(name?['-Destination',join(root,name+'.md')]:[])],{windowsHide:true,timeout:30000});
  page.setDefaultTimeout(15000);
  const ui=s=>page.locator(s);
  const click=(parent,label)=>ui(parent).getByText(label,{exact:true}).click();
  const input=ui("#editor textarea.vditor-sv");
  const press=key=>page.keyboard.press(key);
  const picker=async(key,name)=>{
    console.log(key,name?join(root,name+".md"):"Esc",name==="重名"?"仅确认测试夹具的系统重名提示":"");
    await press(key);
    await ui("#layout[inert]").waitFor({state:"attached"});
    native(key==="Control+o"?"打开 Markdown 文件":"另存为 · 请使用新文件名",name);
    await ui("#layout[inert]").waitFor({state:"detached"});
  };
  const saved=async name=>{
    await ui(".current .tabTitle").getByText(name+".md",{exact:true}).waitFor();
    await page.waitForFunction(()=>document.querySelector("#state").innerText==="已保存");
  };
  await ui("#tools [title=全局设置]").click();
  await click("#tabs","保存与恢复");
  await ui(".savePrefs input").first().uncheck();
  await ui(".savePrefs select").last().selectOption("sv");
  await click(".preferences","完成");
  await picker("Control+o","原稿");
  assert.equal(await input.inputValue(),original);
  await input.fill(updated);
  await ui(".current .dot").waitFor();
  await ui('#editor [title="更多操作"]').click();
  await click("#popup","导出");
  console.log("Export",join(root,"导出.md"));
  await click("#formats","Markdown");
  native("导出副本 · 请使用新文件名","导出");
  await ui("#layout[inert]").waitFor({state:"detached"});
  assert.equal(await read("导出"),updated);
  assert.equal(await ui(".current .dot").count(),1);
  await picker("Control+Shift+s");
  assert.equal(await input.inputValue(),updated);
  await picker("Control+Shift+s","重名");
  assert.equal(await read("重名"),"不覆盖");
  assert.equal(await input.inputValue(),updated);
  assert.equal(await ui(".current .dot").count(),1);
  console.log("No overwrite",await ui("#notice").innerText());
  await picker("Control+Shift+s","另存");
  await saved("另存");
  await input.fill(updated+" 续写");
  await press("Control+s");
  await saved("另存");
  assert.equal(await read("另存"),updated+" 续写");
  assert.equal(await read("原稿"),original);
  assert.equal(await read("导出"),updated);
  console.log("S05 export, cancel, duplicate, save-as and rebinding OK");
  await ui(".tabTitle").first().click();
  await press("Control+Alt+9");
  for(const name of ["样例","新建"]){
    if(name==="新建"){
      await press("Control+n");
      await click("#dialog","确定");
    }
    await input.fill(name+"草稿");
    await page.waitForFunction(()=>document.querySelector("#state").innerText.includes("草稿"));
    await picker("Control+s");
    assert.equal(await input.inputValue(),name+"草稿");
    await picker("Control+s",name);
    await saved(name);
    await input.fill(name+"保存");
    await press("Control+s");
    await saved(name);
    assert.equal(await read(name),name+"保存");
    console.log("S04 first save, cancel and resave OK",name);
  }
});
