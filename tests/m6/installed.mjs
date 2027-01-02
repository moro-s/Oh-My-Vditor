// Run the exact installed payload on a disposable runner, or smoke-test a portable
// binary with an isolated profile and a fresh copy of F.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {join,resolve} from "node:path";
import {cpSync,mkdtempSync,readFileSync,writeFileSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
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
const expected=readFileSync(original,"utf8")+"离线已保存";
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
async function verify(p,context,pid,edit){
  const info=JSON.parse(execFileSync("pwsh",["-NoProfile","-File","tests/m6/environment.ps1","-ProcessId",String(pid)],{encoding:"utf8",windowsHide:true}));
  assert.equal(resolve(info.path).toLowerCase(),resolve(app).toLowerCase());
  delete info.path;
  if(installed)assert.equal(info.sha256,readFileSync(join(kit,"payload.sha256"),"utf8").trim().toLowerCase());
  assert.ok(parseInt(info.webview)>=120);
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
await runDesktop((p,c,id)=>verify(p,c,id,phase!=="reinstall"),{
  installed,prepare:phase==="reinstall"?undefined:dir=>register(installed?recovery:dir,{a:library}),
  afterRestart:phase==="reinstall"?undefined:(p,c,id)=>verify(p,c,id,false),
  replacedImage:/^http:\/\/tauri\.localhost\/(%E5%9B%BE|图)\.png$/i
});
const reference=mkdtempSync(join(root,"expected-"));
createSamples(reference,{onlyF:true});
writeFileSync(join(reference,"F","甲","中文 库","首页.md"),expected);
const actual=manifest(join(root,"F"));
assert.deepEqual(actual,manifest(join(reference,"F")));
const result={phase,observed,saved:actual.digest};
console.log(result);
writeFileSync(join(root,phase+".json"),JSON.stringify(result,null,2),{flag:"wx"});
