// DAV07.4 and GT07.4. Use isolated profiles and synthetic notes, never an installed profile.
import {spawnSync} from "node:child_process";
import {existsSync,readFileSync,writeFileSync,mkdirSync,appendFileSync} from "node:fs";
import {resolve,join} from "node:path";
import assert from "node:assert/strict";
import {hash} from "../sync/fixtures.mjs";

const git=process.argv[2]==="--git";
const [previous,current]=git?["M4","M5"]:["M3","M4"];
const exe=resolve(process.env.M0_TEST_EXE||"src-tauri/target/release/oh-my-vditor.exe");
const base=resolve(process.env.BASELINE_EXE|| (git?".m0-test/accept-43dc6f7/windows/oh-my-vditor.exe":".m0-test/accept-d43198c/windows/oh-my-vditor.exe"));
const digest=p=>hash(readFileSync(p));
const candidate=digest(exe),baseline=digest(base);
assert.equal(baseline,git?"d95bb8b45c3d7a4860ce1388d0e472dd7954a60c7f47ab7978c61d5533721a65":"96e36a13e78a324b5f14ea2c1fd1b361c26b9a1b41ad6d91f8b14834e2dcc976");
assert.notEqual(candidate,baseline);
const dir=resolve(".m0-test",(git?"m56-":"m46-")+candidate.slice(0,12));
mkdirSync(dir,{recursive:true});
const frozen=join(dir,"oh-my-vditor.exe");
if(!existsSync(frozen))writeFileSync(frozen,readFileSync(exe),{flag:"wx"});
assert.equal(digest(frozen),candidate);
const env={...process.env,M0_TEST_EXE:exe,BASELINE_EXE:base,BASELINE_NAME:previous,CANDIDATE_NAME:current};
for(const key of Object.keys(env))if(key.startsWith("OMV_"))delete env[key];
const scripts=JSON.parse(readFileSync("package.json")).scripts;
const cases=scripts["test:webview"].split(" && ").map(cmd=>{
  assert.match(cmd,/^node tests\/[\w/.-]+\.mjs$/);
  const file=cmd.slice(5);
  return [file.slice(6,-4).replaceAll("/","-"),[file]];
});
assert.equal(cases.length,34);
cases.push(
  ["isolation",["--input-type=module","-e","import {normal} from './tests/sync/windows.mjs';await normal(process.env.M0_TEST_EXE)"]],
  ["theme",["tests/m2/theme.mjs"]],["appearance",["tests/m2/appearance.mjs"]],
  ["dialogs",["tests/m2/native-export.mjs"]],["readback",["tests/m2/read-exports.mjs"]],
  ["joplin",["tests/m2/migration.mjs"]],[git?"refs15":"refs14",["tests/references/rollback.mjs"]],
  [git?"backup15":"backup14",["tests/m2/rollback.mjs"]],["upgrade",["tests/upgrade.mjs",base,exe]],
  ["picker",["tests/webdav/picker.mjs"]],["single",["tests/webdav/single.mjs"]],
  ["workspace-layout",["tests/m2/workspace-layout.mjs"]],
  ["timing",["tests/performance.mjs"]],["library",["tests/m2/performance.mjs"]],
  ["references",["tests/references/performance.mjs"]]);
const filter=process.argv.slice(git?3:2);
for(const name of filter)assert.ok(name==="desktop"||cases.some(([id])=>name===id),name);
const ledger=join(dir,"steps.jsonl");
console.log(current,candidate,dir);
for(const [name,args] of cases){
  if(filter.length&&!filter.includes(name)&&!(filter.includes("desktop")&&!["timing","library","references"].includes(name)))continue;
  assert.equal(digest(exe),candidate);
  assert.equal(digest(base),baseline);
  if(name==="readback"){
    const copies=readFileSync(join(dir,"m2-exports.log"),"utf8").match(/^Copies (.+)$/m)?.[1];
    assert.ok(copies);args.push(copies);
  }
  const start=Date.now();
  const extra=name==="joplin"?{OMV_JOPLIN_MAIN:resolve(process.env.OMV_JOPLIN_MAIN||".m0-test/m2-4/j-cli/node_modules/joplin/main.js")}:{};
  const result=spawnSync(process.execPath,args,{env:{...env,...extra},encoding:"utf8",windowsHide:true,maxBuffer:24*1024*1024});
  const output=result.stdout+"\n"+result.stderr;
  const log=name+"-"+start+".log";
  writeFileSync(join(dir,log),output,{flag:"wx"});
  if(name==="m2-exports"&&result.status===0)writeFileSync(join(dir,"m2-exports.log"),output);
  let ok=result.status===0&&(name==="readback"||output.includes("Testing "+exe))&&
    (!["upgrade","timing","refs14","backup14","refs15","backup15"].includes(name)||output.includes("Testing "+base))&&
    (name!=="joplin"||output.includes("J01 official CLI"));
  if(name==="timing"){
    const medians=new Map([...output.matchAll(/^(startup|medium|large|peakMiB|save) (M[345]) median ([\d.]+)/gm)]
      .map(([,metric,label,value])=>[metric+label,Number(value)]));
    ok&&=["startup","medium","large","peakMiB"].every(k=>medians.get(k+current)<=1.2*medians.get(k+previous))&&medians.get("save"+current)<=1000;
  }
  const ms=Date.now()-start;
  appendFileSync(ledger,JSON.stringify({name,log,ms,candidate,baseline,ok,sha256:digest(join(dir,log))})+"\n");
  console.log(name,ok?"PASS":"FAIL",ms);
  if(!ok)process.exitCode=1;
}
