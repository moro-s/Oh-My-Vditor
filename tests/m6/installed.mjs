// Run the exact installed payload on a disposable runner, or smoke-test a portable
// binary with an isolated profile and a fresh copy of F.
import assert from "node:assert/strict";
import {execFileSync,spawn} from "node:child_process";
import {join,resolve} from "node:path";
import {cpSync,statSync,existsSync,mkdtempSync,readFileSync,writeFileSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
import {once} from "node:events";
import {prepareSession} from "../session.mjs";
import {runDesktop} from "../desktop.mjs";
import {manifest} from "../m2/fixtures.mjs";
import {register,pick,select} from "../m2/stage24.mjs";
import {createSamples} from "./fixtures.mjs";

const [phase,kit,out]=process.argv.slice(2);
assert.ok(["portable","first","reinstall"].includes(phase));
const installed=phase!=="portable";
const app=process.env.M0_TEST_EXE;
assert.ok(app);
const root=installed?resolve(out):mkdtempSync(resolve(".m0-test/rc02-"));
const library=join(root,"F","甲","中文 库");
const original=join(kit,"F","甲","中文 库","首页.md");
const expected=readFileSync(original,"utf8")+(installed?"":"离线已保存");
const recovery=join(process.env.LOCALAPPDATA,"dev.moros.oh-my-vditor","recovery-v1");
if(installed) {
  assert.equal(process.env.GITHUB_ACTIONS,"true");
  assert.equal(process.env.RUNNER_ENVIRONMENT,"github-hosted");
  assert.equal(process.env.OMV_CLEAN_VM,"1");
  assert.equal(resolve(app),join(process.env.LOCALAPPDATA,"Oh-My-Vditor","oh-my-vditor.exe"));
}
assert.equal(manifest(join(kit,"F")).digest,"078a28da68025cc3c6aa62f0e9a79ed77d18645acb2fbd897aee3cf8b0bca56b");
if(phase!=="reinstall")cpSync(join(kit,"F"),join(root,"F"),{recursive:true,errorOnExist:true,force:false});
const target=join(library,"首页.md");
const current=()=>readFileSync(target,"utf8");
const observed=[];
function environment(pid){
  const info=JSON.parse(execFileSync("pwsh",["-NoProfile","-File","tests/m6/environment.ps1","-ProcessId",String(pid)],{encoding:"utf8",windowsHide:true}));
  assert.equal(resolve(info.path).toLowerCase(),resolve(app).toLowerCase());
  delete info.path;
  if(installed)assert.equal(info.sha256,readFileSync(join(kit,"payload.sha256"),"utf8").trim().toLowerCase());
  assert.ok(parseInt(info.webview)>=120);
  return info;
}
async function verify(p,context,pid,edit){
  const info=environment(pid);
  const external=[];
  context.on("request",req=>{
    const url=new URL(req.url());
    if(/^https?:$/.test(url.protocol)&&!["http://tauri.localhost","http://ipc.localhost"].includes(url.origin))external.push(url.hostname);
  });
  if(!await p.locator('#left [title="重新扫描"]').isVisible())await pick(p);
  await p.evaluate(()=>{
    const w=document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s.get("workspace");
    w.options.mode="sv";w.options.auto=false;
  });
  await select(p,"首页.md");
  const preview=p.locator("#editor .vditor-preview");
  await preview.locator(".katex").first().waitFor();
  await preview.locator("[data-processed=true] svg").first().waitFor();
  await p.waitForFunction(()=>document.querySelector("#editor .vditor-preview img")?.naturalWidth>0);
  const src=p.locator("#editor textarea.vditor-sv");
  assert.equal((await src.inputValue()).trimEnd(),current().trimEnd());
  if(edit){
    await src.press("Control+End");
    await p.keyboard.insertText("离线已保存");
    await src.press("Control+s");
    await p.waitForFunction(()=>document.querySelector("#state")?.innerText==="已保存"&&!document.querySelector(".current .dot"));
    await delay(800);
  }
  assert.equal(current(),expected);
  assert.deepEqual(external,[]);
  observed.push({edit,info,external});
}
if(installed){
  // Hosted WebView2 may omit the debugging switch. Verify the actual startup
  // binding via the native catalog, without claiming visual or edit coverage.
  const catalog=join(recovery,"catalog.json");
  if(phase==="first"){
    assert.ok(!existsSync(catalog));
    await register(recovery,{a:library});
    await prepareSession(recovery,[{path:target,text:expected}]);
  }
  const before=statSync(catalog,{bigint:true}).ino;
  const previous=JSON.parse(readFileSync(catalog,"utf8"));
  assert.equal(previous.tabs.length,1);
  assert.equal(previous.tabs[0].key,previous.recent[0].key);
  const child=spawn(app,[],{cwd:root,stdio:"inherit",env:{...process.env,
    WEBVIEW2_USER_DATA_FOLDER:join(root,"WebView-"+phase)}});
  try {
    const until=Date.now()+90000;
    while(statSync(catalog,{bigint:true}).ino===before){
      assert.equal(child.exitCode,null);
      assert.ok(Date.now()<until,"No catalog refresh");
      await delay(250);
    }
    await delay(1800);
    assert.equal(child.exitCode,null);
    assert.ok(existsSync(join(recovery,"session.lock")));
    const updated=JSON.parse(readFileSync(catalog,"utf8"));
    assert.equal(updated.tabs[0].key,previous.tabs[0].key);
    assert.deepEqual(updated.recent[0].identity,previous.recent[0].identity);
    observed.push({info:environment(child.pid),catalogRefreshed:true});
  } finally {
    if(child.exitCode===null){child.kill();await once(child,"exit");}
  }
}else{
  await runDesktop((p,c,id)=>verify(p,c,id,true),{
    prepare:dir=>register(dir,{a:library}),
    afterRestart:(p,c,id)=>verify(p,c,id,false),
    replacedImage:/^http:\/\/tauri\.localhost\/(%E5%9B%BE|图)\.png$/i
  });
}
const reference=mkdtempSync(join(root,"expected-"));
createSamples(reference,{onlyF:true});
writeFileSync(join(reference,"F","甲","中文 库","首页.md"),expected);
const actual=manifest(join(root,"F"));
assert.deepEqual(actual,manifest(join(reference,"F")));
const result={phase,observed,manifest:actual.digest};
console.log(result);
writeFileSync(join(root,phase+".json"),JSON.stringify(result,null,2),{flag:"wx"});
