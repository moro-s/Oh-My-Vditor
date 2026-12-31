import {runDesktop} from "../desktop.mjs";
import {prepareSession} from "../session.mjs";
import {click,menu} from "./stage24.mjs";
import {join,resolve} from "node:path";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {readFile,mkdtemp,readdir} from "node:fs/promises";
import assert from "node:assert/strict";

const root=await mkdtemp(resolve(".m0-test/native-export-"));
const original="\uFEFF## 导出测试\r\n\r\n正文\r\n",file=join(root,"原件.md");
const edited=original.replace("正文","正文已修改");
await runDesktop(async (p,_,pid)=>{
  p.setDefaultTimeout(30000);
  p.on("dialog",d=>d.accept());
  await p.locator('#tools [title="全局设置"]').click();
  await click(p,"#tabs","保存与恢复");await p.locator(".savePrefs input").first().uncheck();await click(p,".preferences","完成");
  const source=p.locator("#editor textarea.vditor-sv");
  await source.fill(edited.slice(1).replaceAll("\r\n","\n"));
  await p.locator(".current .dot").waitFor();
  const labels={md:"Markdown",png:"图片",pdf:"PDF",html:"HTML"};
  for(const [ext,label] of Object.entries(labels)){
    const dest=join(root,"导出 副本."+ext);
    for(const cancel of [true,false]){
      const before=await readdir(root);
      await click(p,"#menus","文件");await menu(p,"导出");await click(p,"#formats",label);
      const args=["-NoProfile","-NonInteractive","-File",resolve("tests/m2/export-dialog.ps1"),"-ProcessId",String(pid)];
      if(!cancel)args.push("-Destination",dest);
      await promisify(execFile)("pwsh.exe",args,{windowsHide:true,timeout:35000});
      await p.waitForFunction(()=>!document.querySelector("#layout[inert]"));
      assert.equal(await readFile(file,"utf8"),original);
      await p.locator(".current .dot").waitFor();
      if(cancel)assert.deepEqual(await readdir(root),before);
      else{
        const data=await readFile(dest);
        if(ext==="md")assert.equal(data.toString(),edited);
        if(ext==="pdf")assert.equal(data.subarray(0,5).toString(),"%PDF-");
        if(ext==="png")assert.equal(data.subarray(1,4).toString(),"PNG");
        if(ext==="html")assert.ok(data.toString().includes("正文已修改"));
      }
      console.log("native dialog",ext,cancel?"cancelled":"saved",root);
    }
  }
  await p.keyboard.press("Control+s");
  await p.waitForFunction(()=>document.querySelector("#state").innerText==="已保存");
  assert.equal(await readFile(file,"utf8"),edited);
  console.log("O04 original binding retained");
},{prepare:dir=>prepareSession(dir,[{path:file,text:original}])});
