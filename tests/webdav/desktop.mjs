// Windows-only M4.0 gate. Only generated fixtures can be opened by this test.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtemp, mkdir, writeFile, readFile} from "node:fs/promises";
import {createHash,randomUUID} from "node:crypto";
import {createServer} from "node:net";
import {once} from "node:events";
import {resolve,join} from "node:path";
import {runDesktop} from "../desktop.mjs";
import {prepareSession} from "../session.mjs";
import {pick,register,select,invoke,menu} from "../m2/stage24.mjs";
import {compile,openCase} from "../sync/harness.mjs";

const book="离线.md",source="# 隔离笔记\n",original="原始笔记\r\n";
const candidate=resolve("src-tauri/target/release/oh-my-vditor.exe");
const digest=async path=>createHash("sha256").update(await readFile(path)).digest("hex");
const mode=process.env.OMV_DAV_CASE;
assert.ok(!mode||["empty","boundary","upgrade"].includes(mode));
const base=process.env.BASELINE_EXE;
if(!mode||mode==="upgrade")assert.equal(await digest(base),"96e36a13e78a324b5f14ea2c1fd1b361c26b9a1b41ad6d91f8b14834e2dcc976");
await mkdir(".m0-test",{recursive:true});
const root=await mkdtemp(resolve(".m0-test/native-export-"));
console.log("M4.0",root,"candidate",await digest(candidate));
const src="#editor textarea.vditor-sv";
const local=async p=>assert.equal(await p.locator("#syncStatus").innerText(),"仅本地");
const external=[];
const capture=url=>{
  const u=new URL(url);
  if(["https:","http:"].includes(u.protocol)&&!["http://tauri.localhost","http://ipc.localhost"].includes(u.origin))
    external.push(u.hostname);
};
async function watch(page,context){
  context.on("request",r=>capture(r.url()));
  for(const url of await page.evaluate(()=>performance.getEntriesByType("resource").map(r=>r.name)))capture(url);
  await local(page);
}
const trap=createServer(s=>{external.push("loopback");s.destroy();});
trap.listen(0,"127.0.0.1");
await once(trap,"listening");
const address="https://127.0.0.1:"+trap.address().port+"/R/";
const note=source+"[远端]("+address+")\n";
async function empty(){
  process.env.M0_TEST_EXE=candidate;
  await runDesktop(async(p,ctx)=>{
    await watch(p,ctx);
    await p.locator("#menus button").first().click();
    await menu(p,"同步");
    const panel=p.locator("#syncPrefs");
    await panel.waitFor();
    assert.match(await panel.innerText(),/同步尚未启用/);
    assert.equal(await panel.locator("input,select").count(),0);
    await p.keyboard.press("Escape");
    await local(p);
  });
  assert.deepEqual(external,[]);
  console.log("DAV01.1 empty profile OK");
}

async function boundary(){
  const build=compile();
  assert.equal(candidate,build.regular);
  const a=join(root,"甲"),b=join(root,"乙");
  for(const path of [a,b]){
    await mkdir(path);
    await writeFile(join(path,book),note);
  }
  const single=join(root,"单篇.md");
  const saved=note+"本地编辑\n";
  process.env.M0_TEST_EXE=candidate;
  process.env.OMV_SYNC_LAB="pipe-v1";
  await runDesktop(async(p,ctx)=>{
    await watch(p,ctx);
    await p.locator(src).fill(saved);
    await p.keyboard.press("Control+s");
    await p.waitForFunction(()=>document.querySelector("#state").innerText==="已保存");
    assert.equal(await readFile(single,"utf8"),saved);
    const args={key:randomUUID(),request:randomUUID(),previous:null};
    await assert.rejects(invoke(p)("scan_library",args));
    for(const cmd of ["sync","sync_lab","sync_preview","sync_fill","webdav","http_request","read_file","write_file"]){
      await assert.rejects(invoke(p)(cmd,{...args,token:randomUUID(),fault:"expired",endpoint:address,path:single}),/not found/i);
    }
    await pick(p,"\\甲");
    await select(p,book);
    await local(p);
    await pick(p,"\\乙");
    await select(p,book);
    await local(p);
    await p.locator("#sync").click();
    await p.locator("#dav").getByText("配置 WebDAV",{exact:true}).waitFor();
    assert.match(await p.locator("#dav").innerText(),/仅本地/);
    await p.keyboard.press("Escape");
  },{prepare:async dir=>{
    await register(dir,{a,b});
    await prepareSession(dir,[{path:single,text:note}]);
  },afterRestart:async(p,ctx)=>{
    await watch(p,ctx);
    // Restoring the last library is optional. A single-file session is valid too.
    if(await p.locator("#left [title=重新扫描]").count()===0)await pick(p,"\\乙");
    await select(p,book);
    await local(p);
    assert.equal(await readFile(single,"utf8"),saved);
  }});
  delete process.env.OMV_SYNC_LAB;
  for(const path of [a,b])assert.equal(await readFile(join(path,book),"utf8"),note);
  assert.deepEqual(external,[]);
  console.log("DAV01.1 OK");
  await openCase(build,"DAV01.2",async ctx=>{
    const before=await ctx.snapshot("before");
    await ctx.start({root:"R",endpoint:address},"unauthorized");
    const client=await ctx.connect();
    const view=await client.preview();
    const rejected=await client.fill(view,"stale","expired");
    assert.equal(rejected.counts.attempts,0);
    const after=await ctx.snapshot("denied");
    for(const key of ["A","B","R","R2","outside"])assert.deepEqual(after[key],before[key]);
    await client.close();
  });
}

async function upgrade(){
  const file=join(root,"原始副本.md"),copy=join(root,"导出 副本.md");
  const draft="旧版草稿",updated="升级后另存";
  process.env.M0_TEST_EXE=resolve(base);
  let record;
  await runDesktop(async(p,ctx)=>{
    await watch(p,ctx);
    await p.locator("#tools [title=全局设置]").click();
    await p.locator("#tabs").getByText("保存与恢复").click();
    await p.locator(".savePrefs input").first().uncheck();
    await p.locator(".preferences").getByText("完成").click();
    await p.locator(src).fill(draft);
    await p.waitForFunction(()=>document.querySelector("#state").innerText.includes("草稿"));
    process.env.M0_TEST_EXE=candidate;
  },{prepare:async dir=>{
    await prepareSession(dir,[{path:file,text:original}]);
    record=join(dir,"verified-R.json");
    await writeFile(record,JSON.stringify({endpoint:address,schema:2}));
  },afterRestart:async(p,ctx,pid)=>{
    await watch(p,ctx);
    assert.equal(await p.locator("#files textarea").inputValue(),draft);
    await p.getByText("恢复到编辑区",{exact:true}).click();
    await p.waitForFunction(text=>document.querySelector("#editor textarea.vditor-sv")?.value===text,draft);
    await p.locator(src).fill(updated);
    await p.keyboard.press("Control+Shift+s");
    await p.locator("#layout[inert]").waitFor({state:"attached"});
    execFileSync("pwsh.exe",["-NoProfile","-NonInteractive","-File",resolve("tests/m2/export-dialog.ps1"),
      "-ProcessId",String(pid),"-Destination",copy,"-SaveAs"],{windowsHide:true,timeout:30000});
    await p.locator("#layout[inert]").waitFor({state:"detached"});
    assert.equal(await readFile(copy,"utf8"),updated);
    assert.equal(await readFile(file,"utf8"),original);
    assert.equal(await readFile(record,"utf8"),JSON.stringify({endpoint:address,schema:2}));
    await local(p);
  }});
  assert.deepEqual(external,[]);
  console.log("DAV01.6 OK");
}

try{
  if(!mode||mode==="empty")await empty();
  if(!mode||mode==="boundary")await boundary();
  if(!mode||mode==="upgrade")await upgrade();
  console.log("external requests and trap connections",external.length);
}finally{
  trap.close();
}
