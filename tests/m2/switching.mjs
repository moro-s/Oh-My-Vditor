// Exercise actual desktop IPC with two independent recent-library records.
// Only the OS picker is covered separately by picker.mjs.
import assert from "node:assert/strict";
import { mkdir, writeFile, readFile, rename } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { resolve, join, toNamespacedPath } from "node:path";
import { identity, prepareSession } from "../session.mjs";
import { generate, manifest } from "./fixtures.mjs";
import { runDesktop } from "../desktop.mjs";

await mkdir(".m0-test",{recursive:true});
const root=generate(resolve(".m0-test"),["T"]);
const a=join(root,"T/甲/中文 库"), b=join(root,"T/乙/中文 库");
const before=manifest(root);
let privateDir;
async function prepare(dir){
  privateDir=dir;
  await mkdir(dir,{recursive:true});
  const entries=[];
  for(const [key,path] of [["a",a],["b",b]]) entries.push({key,name:"中文 库",path:toNamespacedPath(path),identity:await identity(path),tabs:[]});
  await writeFile(join(dir,"workspaces.json"),JSON.stringify({entries,last:null}));
}
async function deny(dir,right,task) {
  const access=method=>execFileSync("powershell.exe",["-NoProfile","-Command",
    "$ErrorActionPreference='Stop';$p=$env:OMV_FOLDER;$a=[IO.Directory]::GetAccessControl($p);"+
    "$r=[Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.WindowsIdentity]::GetCurrent().User,$env:OMV_RIGHT,'Deny');"+
    "$a."+method+"($r);[IO.Directory]::SetAccessControl($p,$a)"
  ],{env:{...process.env,OMV_FOLDER:dir,OMV_RIGHT:right},windowsHide:true});
  access("AddAccessRule");
  try{await task();}finally{access("RemoveAccessRuleSpecific");}
}
const src="#editor textarea.vditor-sv";
const click=(page,selector,label)=>page.locator(selector).getByText(label,{exact:true}).click();
async function settings(page){
  await page.locator("#space").click();
  await click(page,"#popup","工作区设置");
  await page.locator(".bookManager").waitFor();
}
async function choose(page,base="甲"){
  await settings(page);
  await page.locator(".workspaceName").filter({hasText:"\\"+base+"\\"}).click();
}
async function close(page){
  await page.locator("#space").click();
  await click(page,"#popup","关闭笔记库");
  await page.locator("#editor .format [data-type=undo]").waitFor();
}
await runDesktop(async page=>{
  await page.keyboard.press("Control+Alt+9");
  await page.locator(src).fill("保留这段未保存内容");
  await page.locator(".current .dot").waitFor();
  await choose(page);
  await click(page,"#pending","取消");
  assert.equal(await page.locator(src).inputValue(),"保留这段未保存内容");
  await page.locator(src).fill("更新后的未保存内容");
  await deny(privateDir,"CreateFiles",async()=>{
    await choose(page);
    await click(page,"#pending","保留草稿");
    await page.locator("#pending .problem").waitFor();
    await click(page,"#pending","取消");
    assert.ok((await page.locator("#space").innerText()).includes("本次会话"));
  });
  await choose(page);
  await click(page,"#pending","保留草稿");
  await page.locator(".readBadge").waitFor();
  await close(page);
  assert.equal(await page.locator(src).inputValue(),"更新后的未保存内容");
  console.log("B05 cancellation, checkpoint refusal and retained M1 buffer OK");
  await deny(a,"CreateFiles",async()=>{
    await deny(join(a,"项目甲"),"ListDirectory",async()=>{
      await choose(page);
      await page.locator(".skipped").waitFor();
      await page.locator("#list [title='项目乙']").click();
      await page.locator("#list [title='项目乙/周报.md']").click();
      await page.locator("#editor .bookPath").waitFor();
      assert.ok((await page.locator(".skipped").textContent()).includes("项目甲"));
    });
    await page.locator('[title="重新扫描"]').click();
    await page.locator(".skipped").waitFor({state:"detached"});
    await page.locator("#list [title='项目甲']").click();
    await page.locator("#list [title='项目甲/周报.md']").waitFor();
  });
  console.log("B02 ACL denial with healthy siblings, refresh after restoration OK");
  await settings(page);
  const row=page.locator(".workspaceRow").filter({hasText:"\\甲\\"});
  await row.locator('[title="移除工作区"]').click();
  await click(page,".bookButtons","取消");
  await row.locator('[title="修改显示名称"]').click();
  await page.locator(".bookManager .field input").fill("我的资料");
  await click(page,".bookButtons","保存名称");
  await page.locator("#space").getByText("我的资料").waitFor();
  await choose(page,"乙");
  await page.locator("#space").getByText("中文 库").waitFor();
  assert.equal(await page.locator(".docTab").count(),0);
  assert.deepEqual(manifest(root),before);
  console.log("B07 same-name roots, rename and remove cancellation without writes OK");
},{prepare});

await runDesktop(async page=>{
  await choose(page);
  await page.locator("#list [title='首页.md']").click();
  await page.locator("#editor .bookPath").waitFor();
  await settings(page);
  await page.locator(".restoreBook input").check();
  await click(page,"#tabs","保存与恢复");
  await page.locator(".savePrefs input").last().uncheck();
  await click(page,".preferences","完成");
  await page.waitForTimeout(900);
},{prepare,afterRestart:async page=>{
  await page.locator(".readBadge").waitFor();
  assert.equal(await page.locator(".docTab").count(),0);
  await close(page);
  console.log("B08 root restoration independent of tabs OK");
}});
await runDesktop(async page=>{
  await choose(page);
  await page.locator("#list [title='首页.md']").click();
  await page.locator("#editor .bookPath").waitFor();
  await page.waitForTimeout(850);
  await settings(page);
  assert.equal(await page.locator(".restoreBook input").isChecked(),false);
  await click(page,".preferences","完成");
  assert.equal(JSON.parse(await readFile(join(privateDir,"workspaces.json"),"utf8")).last,"a");
},{prepare,afterRestart:async page=>{
  assert.equal(await page.locator("#space").innerText(),"本次会话");
  console.log("B08 disabled workspace restore OK");
}});
// Pending file saves must finish before switching. An external edit keeps the
// local buffer available, even when the user changes their mind at the prompt.
const single=join(root,"T/单独.md");
await runDesktop(async page=>{
  await page.locator(src).fill("完成队列");
  await choose(page);
  await page.locator(".readBadge").waitFor();
  assert.equal(await readFile(single,"utf8"),"完成队列");
  await close(page);
  await writeFile(single,"外部编辑");
  await page.locator(src).fill("本地冲突");
  await choose(page);
  await click(page,"#pending","取消");
  assert.equal(await page.locator(src).inputValue(),"本地冲突");
  await choose(page);
  await click(page,"#pending","保留草稿");
  await page.locator(".readBadge").waitFor();
  await settings(page);
  await page.locator(".restoreBook input").check();
  await click(page,".preferences","完成");
  assert.equal(await readFile(single,"utf8"),"外部编辑");
},{prepare:async dir=>{
  await prepare(dir);
  await prepareSession(dir,[{path:single,text:"普通文件"}]);
},afterRestart:async page=>{
  assert.equal(await page.locator("#space").innerText(),"本次会话");
  await page.locator("dialog[open]").getByText("恢复草稿",{exact:true}).first().waitFor();
  assert.equal(await readFile(single,"utf8"),"外部编辑");
  console.log("B05/B08 real save queue, external conflict and draft priority OK");
}});

const long=join(a,"长文.md");
await writeFile(long,"# 长文\n\n"+"段落\n\n".repeat(180));
await runDesktop(async page=>{
  await choose(page);
  await page.locator("#list [title='长文.md']").click();
  await page.locator("#editor:not([inert]) .bookPath").waitFor();
  await page.keyboard.press("Control+Alt+9");
  await page.locator(src).evaluate(el=>{el.scrollTop=860;});
  await page.waitForTimeout(250);
  await choose(page,"乙");
  await page.locator("#list [title='首页.md']").click();
  await page.locator("#editor .bookPath").waitFor();
  await choose(page);
  await page.waitForFunction(()=>document.querySelector("#editor textarea.vditor-sv")?.scrollTop>800);
  await settings(page);
  await page.locator(".restoreBook input").check();
  await click(page,".preferences","完成");
  await page.waitForTimeout(850);
},{prepare,afterRestart:async page=>{
  await page.waitForFunction(()=>document.querySelector("#editor textarea.vditor-sv")?.scrollTop>800);
  await choose(page,"乙");
  await page.locator("#editor .bookPath[title='首页.md']").waitFor();
  assert.equal(await page.locator(".docTab").count(),1);
  console.log("B08 independent documents and source scroll restored OK");
}});
await runDesktop(async page=>{
  await choose(page);
  await page.locator(".readBadge").waitFor();
  await settings(page);
  await page.locator(".restoreBook input").check();
  await click(page,".preferences","完成");
  await deny(a,"ListDirectory",async()=>{
    await page.reload();
    await page.waitForFunction(()=>document.querySelector("#notice")?.innerText.includes("无法枚举目录"));
    assert.equal(await page.locator("#space").innerText(),"本次会话");
  });
  await rename(a,a+"-old");
  await page.reload();
  await page.waitForFunction(()=>document.querySelector("#notice")?.innerText.includes("工作区不可用"));
  assert.equal(await page.locator("#space").innerText(),"本次会话");
  console.log("B08 access denied and missing root blocked at WebView startup");
  await mkdir(a);
},{prepare,afterRestart:async page=>{
  await page.waitForFunction(()=>document.querySelector("#notice").innerText.includes("根目录已替换"));
  assert.equal(await page.locator("#space").innerText(),"本次会话");
  console.log("B08 replaced root not adopted at startup");
}});
