import {execFileSync} from "node:child_process";
// Windows UI Automation is limited to the test process and generated paths.
import { mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { runDesktop } from "../desktop.mjs";
import { generate } from "../m2/fixtures.mjs";
import assert from "node:assert/strict";

import { observeTree } from "../m2/readonly.mjs";

mkdirSync(".m0-test",{recursive:true});
const root=join(generate(resolve(".m0-test"),["T"]),"T/甲/中文 库");

const empty=join(root,"空目录");
console.log("Test paths",empty,"then twice",root);
const monitor=observeTree(root);
try {
  await runDesktop(async (page,_,pid)=>{
    let step=0;
    const args=["",empty,root,root];

    page.setDefaultTimeout(12000);
    const button=(selector,label)=>page.locator(selector).getByText(label,{exact:true}).click();
    const choose=async (from,name)=>{
      if(from==="settings"){
        await page.locator('[title="全局设置"]').click();
        await button("#tabs","工作区");
        await button(".bookManager","新建工作区");
      }else{
        await page.locator("#space").click();
        await button("#popup",name?"新建工作区":"打开笔记库");
      }
      if(name){
        await page.locator(".bookManager .field input").fill(name);
        await button(".bookButtons","选择目录");
      }
      await page.waitForSelector("header[inert]",{state:"attached"});
      const dest=args[step++];
      execFileSync("pwsh.exe",["-NoProfile","-NonInteractive","-File",resolve("tests/webdav/native.ps1"),"-ProcessId",String(pid),...(dest?["-Destination",dest]:[])],{windowsHide:true,timeout:30000});
      await page.waitForSelector("header:not([inert])",{timeout:12000});
    };
    const first=await page.locator(".current .tabTitle").innerText();
    await choose("menu");
    assert.equal(await page.locator(".current .tabTitle").innerText(),first);
    assert.equal(await page.locator("#space").innerText(),"本次会话");
    console.log("Picker cancellation retained the active session");
    await choose("settings","空白测试");
    assert.equal(await page.locator("#space").getAttribute("title"),empty);
    await page.locator("#list").getByText("空笔记库").waitFor();
    console.log("B07 settings creation with empty root OK");
    await choose("menu","浏览测试");
    assert.equal(await page.locator("#space").getAttribute("title"),root);
    assert.equal(await page.locator("#space").innerText(),"浏览测试");
    console.log("B07 menu creation with existing root OK");
    await choose("menu");
    const data=await page.evaluate(()=>window.__TAURI__.core.invoke("workspaces"));
    assert.equal(data.entries.length,2);
    assert.equal(data.entries[0].name,"浏览测试");
    console.log("B07 native root reuse OK");
    assert.equal(await page.locator("#space").getAttribute("title"),root,"Unexpected root selected");
    await page.locator("#list [title='项目甲']").click();
    await page.locator("#list [title='项目甲/周报.md']").click();
    await page.locator("#outline .row").first().waitFor();
    assert.ok((await page.locator("#editor").innerText()).includes("Alpha"));
    await page.locator("#space").click();
    await page.locator("#popup").getByText("关闭笔记库",{exact:true}).click();
    await page.locator("#space").getByText("本次会话",{exact:true}).waitFor();
    await page.locator("#editor .format [data-type=undo]").waitFor();
    assert.equal(await page.locator(".current .tabTitle").innerText(),first);
  },{cwd:root});
  console.log("B01 Windows selection, open and return OK; writes 0",monitor.verify());
} finally {monitor.close();}
