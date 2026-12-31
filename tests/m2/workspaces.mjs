import assert from "node:assert/strict";
import { mkdir, writeFile, readFile, rename, rm, unlink, symlink } from "node:fs/promises";
import { observeTree } from "./readonly.mjs";
import { resolve, join, toNamespacedPath } from "node:path";
import { identity } from "../session.mjs";
import { generate } from "./fixtures.mjs";
import { runDesktop } from "../desktop.mjs";

await mkdir(".m0-test",{recursive:true});
const root=generate(resolve(".m0-test"),["T","X","P"]);
const a=join(root,"T/甲/中文 库"), b=join(root,"T/乙/中文 库");
const note=join(a,"项目甲/周报.md");
const records=[];
for(const [key,path] of [["a",a],["b",b],["empty",join(a,"空目录")],["invalid",join(root,"X/编码")],["perf",join(root,"P")]]) {
  records.push({key,path:toNamespacedPath(path),name:"库"+key,identity:await identity(path),tabs:[]});
}
const monitor=observeTree(join(root,"T"));
let file;
async function pick(page,key){
  await page.locator("#space").click();
  await page.locator("#popup").getByText("工作区设置",{exact:true}).click();
  await page.locator(".workspaceName").filter({hasText:"库"+key}).click();
  await page.locator("#space").filter({hasText:"库"+key}).waitFor();
  await page.waitForSelector("header:not([inert])");
}
async function menu(page,text){
  await page.locator("#space").click();
  await page.locator("#popup").getByText(text,{exact:true}).click();
  await page.waitForSelector("header:not([inert])");
}
async function check(page){
  const ui=s=>page.locator(s);
  console.log("WebView",await page.evaluate(()=>[navigator.userAgent,navigator.language,devicePixelRatio]));
  const invoke=(command,args)=>page.evaluate(([cmd,args])=>window.__TAURI__.core.invoke(cmd,args),[command,args]);
  const scan=key=>invoke("scan_library",{key,request:crypto.randomUUID(),previous:null});
  await assert.rejects(scan("forged"));
  const perf=await scan("perf");
  assert.equal(perf.nodes.filter(n=>!n.directory).length,1000);
  for(const [query,count] of [["公共词会议纪要",100],["唯一标记0579",1],["没有匹配的关键词",0]]){
    assert.equal((await invoke("search_library",{epoch:perf.epoch,query})).length,count);
  }
  await invoke("close_library",{epoch:perf.epoch});
  console.log("P real scan and in-memory queries 1000/100/1/0 OK");
  const tree=await scan("a");
  const epoch=tree.epoch,id=tree.nodes.find(n=>n.path==="项目甲/周报.md").id;
  for(const bad of ["../单独.md",note,"nul","x:stream","%2e%2e/单独.md","\\\\host\\bad","fake"])
    await assert.rejects(invoke("open_node",{epoch,id:bad}));
  await assert.rejects(invoke("open_node",{epoch:"fake",id}));
  await assert.rejects(invoke("save_document",{handle:id,text:"invalid"}));
  const next=await invoke("scan_library",{key:"b",previous:epoch,request:crypto.randomUUID()});
  await assert.rejects(invoke("open_node",{epoch:next.epoch,id}));
  await assert.rejects(invoke("open_node",{epoch,id}));
  await assert.rejects(invoke("search_library",{epoch,query:"Alpha"}));
  await assert.rejects(invoke("scan_library",{key:"a",request:crypto.randomUUID(),previous:epoch}));
  await invoke("close_library",{epoch:next.epoch});
  await assert.rejects(invoke("open_node",{epoch,id}));
  await assert.rejects(invoke("search_library",{epoch,query:"Alpha"}));
  console.log("B03 forged identifiers and revoked reads blocked");
  await pick(page,"empty");
  await ui("#list").getByText("空笔记库").waitFor();
  await pick(page,"invalid");
  await ui(".skipped").waitFor();
  await pick(page,"a");
  await page.keyboard.press("Control+k");
  for(const [query,count] of [["会议纪要",2],["纪",2],["ALPHA",1],["周报.md",3],["项目乙/周报",1],["未命中",0]]){
    await ui("#search").fill(query);
    await page.waitForFunction(count=>count?document.querySelectorAll(".bookHit").length===count:
      document.querySelector("#list").innerText.includes("未找到"),count);
  }
  assert.equal(await ui(".docTab").count(),0);
  await ui("#search").fill("ALPHA");
  await ui(".bookHit").click();
  await ui("#outline").getByText("结论").waitFor();
  await page.waitForFunction(()=>{
    const el=document.querySelector("#editor textarea.vditor-sv");
    return el?.value.slice(el.selectionStart,el.selectionEnd)==="Alpha";
  });
  await ui("#search").fill("");
  for(const path of ["一","一/二","一/二/三","一/二/三/四"]) await ui('[title="'+path+'"]').click();
  await ui('[title="一/二/三/四/清单.markdown"]').waitFor();
  await ui('[title="空目录"]').click();
  await ui('#list [title="项目甲/周报.md"]').click();
  assert.equal(await ui(".docTab").count(),1);
  await ui("#outline .row").first().waitFor();
  console.log("B01/B02 opened",await ui("#list").innerText());
  for(const mode of ["wysiwyg","ir","sv"]){
    await ui("[data-view="+mode+"]").click();
    await page.waitForTimeout(250);
    if(mode!=="sv") assert.ok(await ui("#editor [contenteditable=true]:visible").count()>0);
    if(mode==="sv") assert.ok(await ui("#editor textarea.vditor-sv").evaluate(el=>!el.readOnly));
    await page.keyboard.press("Control+s");
    await ui("#state").getByText("已保存").waitFor();
  }
  await ui(".current .pinTab").click();
  await page.keyboard.press("Control+k");
  for(const [word,paths] of [["纪",["项目甲/周报.md","项目乙/周报.md"]],["会议纪要",["项目甲/周报.md","项目乙/周报.md"]],["ALPHA",["项目甲/周报.md"]],["周报.md",["项目甲/周报.md","项目乙/周报.md","首页.md"]],["项目乙/周报",["项目乙/周报.md"]],["无结果",[]],["beta",["项目乙/周报.md"]]]){
    await ui("#search").fill(word);
    await page.waitForFunction(paths=> {
      const got=[...document.querySelectorAll(".bookHit")].map(el=>el.title).sort();
      return JSON.stringify(got)===JSON.stringify(paths) && (got.length || document.querySelector("#list").innerText.includes("未找到"));
    },paths.sort());
  }
  await ui(".bookHit").click();
  await page.waitForFunction(()=>{
    const el=document.querySelector("#editor textarea.vditor-sv");
    return el?.value.slice(el.selectionStart,el.selectionEnd)==="beta";
  });
  await page.keyboard.press("Control+f");
  await ui("#find").waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+h");
  await ui("#find:visible").waitFor();
  await page.keyboard.press("Escape");
  await ui("#search").fill("");
  const report="甲库乙篇 会议纪要 beta\n";
  assert.equal(await ui("#editor textarea.vditor-sv").inputValue(),report);
  // WebView queues close after dialog.close(). A user can already have
  // selected a different field before the old close listener runs.
  await page.keyboard.press("Control+h");
  await ui("#find:visible").waitFor();
  const focus=await page.evaluate(async()=>{
    const dialog=document.querySelector("#find");
    const closed=new Promise(resolve=>dialog.addEventListener("close",resolve,{once:true}));
    dialog.close();
    const field=document.querySelector("#search");
    field.focus();
    await closed;
    return document.activeElement.id;
  });
  assert.equal(focus,"search","late find close must not focus the Markdown selection");
  await page.keyboard.type("beta");
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Backspace");
  assert.equal(await ui("#search").inputValue(),"");
  assert.equal(await ui("#editor textarea.vditor-sv").inputValue(),report);
  assert.equal(await readFile(join(a,"项目乙/周报.md"),"utf8"),report);
  console.log("Find close preserved search focus, editor selection and saved bytes");
  assert.equal(await ui(".docTab").count(),2);
  console.log("Q01 search, source selection and per-note find OK");
  await page.screenshot({path:".m0-test/m21-workspace.png"});
  await ui("#search").fill("甲库甲篇");
  await ui(".bookHit").waitFor();
  await ui("#space").click();
  await ui("#popup").getByText("最近工作区",{exact:true}).click();
  await ui("#formats button").filter({hasText:"库b ·"}).click();
  await ui("#space").getByText("库b").waitFor();
  console.log("B05/B07 switched using the recent workspace submenu");
  assert.equal(await ui("#search").inputValue(),"");
  assert.equal(await ui(".bookHit").count(),0);
  assert.equal(await ui(".docTab").count(),0);
  await pick(page,"a");
  await ui(".docTab.pinned").waitFor();
  assert.equal(await ui(".docTab").count(),2);
  await menu(page,"工作区设置");
  await ui(".restoreBook input").check();
  await ui(".preferences").getByText("完成",{exact:true}).click();
  await page.waitForTimeout(1000);
  assert.equal(JSON.parse(await readFile(file,"utf8")).last,"a");
  console.log("B08 tabs restored across switch");
}
async function restart(page){
  await page.locator(".docTab.pinned").waitFor();
  await page.locator("#editor textarea.vditor-sv").waitFor();
  assert.equal(await page.locator(".docTab").count(),2);
  assert.ok((await page.locator("#editor textarea.vditor-sv").inputValue()).includes("beta"));
  console.log("B01/B08 restart, active source, identity, writes 0",monitor.verify());
  const moved=join(a,"项目甲/新文件.md");
  await writeFile(moved,"## 刷新");
  await menu(page,"重新扫描");
  await page.locator('#list [title="项目甲"]').click();
  await page.locator('#list [title="项目甲/新文件.md"]').waitFor();
  const renamed=join(a,"其他.md");
  await rename(moved,renamed);
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await page.locator('#list [title="其他.md"]').waitFor();
  assert.equal(await page.locator('#list [title="项目甲/新文件.md"]').count(),0);
  await page.locator('#list [title="其他.md"]').click();
  await page.locator('#editor .bookPath[title="其他.md"]').waitFor();
  await rename(renamed,moved);
  await writeFile(renamed,"## 新版本");
  await menu(page,"重新扫描");
  assert.equal(await page.locator('.tabTitle[title="其他.md"]').count(),0);
  await page.locator('#list [title="其他.md"]').click();
  await page.locator("#outline").getByText("新版本").waitFor();
  await rm(renamed);
  await rm(moved);
  await menu(page,"重新扫描");
  assert.equal(await page.locator('#list [title="其他.md"]').count(),0);
  assert.equal(await page.locator('.tabTitle[title="其他.md"]').count(),0);
  console.log("B06 external move, rename, replacement and deletion after focus/manual refresh OK");
  await rename(join(a,"项目甲"),join(a,"原目录"));
  await symlink(join(root,"T"),join(a,"项目甲"),"junction");
  try {
    await menu(page,"重新扫描");
    await page.locator(".skipped").waitFor();
    assert.equal(await page.locator(".docTab").count(),1);
    assert.equal(await page.locator("#list [title='项目甲']").count(),0);
  } finally { await unlink(join(a,"项目甲")); }
  await rename(a,a+"-original");
  await mkdir(a);
  await menu(page,"重新扫描");
  await page.locator("#space").getByText("本次会话").waitFor();
  assert.equal(await page.locator("#editor .bookPath").count(),0);
  console.log("B04/B06 junction, refresh and root substitution blocked");
  await menu(page,"工作区设置");
  await page.locator(".workspaceRow").filter({hasText:"库a"}).locator('[title="移除工作区"]').click();
  await page.locator(".bookButtons").getByText("确认移除").click();
  await page.waitForFunction(async()=>!(await window.__TAURI__.core.invoke("workspaces")).entries.some(e=>e.key==="a"));
  assert.ok((await readFile(join(a+"-original","原目录/周报.md"),"utf8")).includes("Alpha"));
  console.log("B07 removed record only");
}
try{
  await runDesktop(check,{async prepare(dir){
    await mkdir(dir,{recursive:true});
    file=join(dir,"workspaces.json");
    await writeFile(file,JSON.stringify({entries:records,last:null}));
  },afterRestart:restart});
} finally {monitor.close();}
