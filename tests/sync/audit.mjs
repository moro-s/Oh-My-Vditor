// Read-only acceptance audit. An absent proof must not be counted as a pass.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,existsSync,statSync} from "node:fs";
import {join,resolve} from "node:path";
import {tmpdir} from "node:os";
import {hash} from "./fixtures.mjs";

const text=p=>readFileSync(p,"utf8").replaceAll("\r\n","\n");
const git=(...args)=>execFileSync("git",args,{encoding:"utf8"}).trim();
const ids=Array.from({length:42},(_,i)=>"SY0"+(1+Math.floor(i/6))+"."+((i%6)+1));
const rows=s=>[...s.matchAll(/^\| (SY0\d\.\d) \| .+ \| (.+?) \|$/gm)].map(m=>[m[1],m[2]]);
const standard=text("docs/M3-Acceptance.md");
assert.deepEqual([...standard.matchAll(/^\| (SY0\d\.\d) \|/gm)].map(m=>m[1]),ids);
const report=text("docs/M3.md");
const commit=report.match(/实现提交 `([a-f0-9]{7,40})`/)?.[1];
assert.ok(commit);
assert.equal(git("diff","--name-only",commit,"--","src-tauri","web","scripts","tests","package.json","package-lock.json"),"");
const tracked=new Set(git("ls-files").split("\n"));
const scripts=JSON.parse(text("package.json")).scripts;
for(const key of ["journey","responsive","rollback","throughput","display","scroll","audit"]){
  const command=scripts["test:sync:"+key];
  assert.ok(command.startsWith("node tests/sync/")&&tracked.has(command.slice(5)));
}
assert.ok(text("src-tauri/src/library.rs").match(/#\[cfg\(test\)\]\s*#\[path = "sync\/mod.rs"\]\s*mod sync;/));
for(const file of ["package-lock.json","src-tauri/Cargo.lock","src-tauri/target/release/oh-my-vditor.exe"]){
  assert.ok(report.toLowerCase().includes(hash(readFileSync(file))),file);
}
const candidate=hash(readFileSync("src-tauri/target/release/oh-my-vditor.exe"));
const baseline="7ed273d6ff4064c04cbf86d1e0e9efc44c98123bf3baf4866c31bdba6edecb31";
assert.equal(hash(readFileSync(process.env.BASELINE_EXE)),baseline);
assert.ok(report.includes(baseline));
assert.doesNotMatch(report,/\b[A-Za-z]:[\\/]|omv-sync-[0-9a-f]{8}-|SYNTHETIC_TOKEN_|https?:\/\/[^\s/]+@/i);
const declared=new Map();
for(let n=0;n<7;n++){
  const source=n===6?report:text("docs/M3."+n+".md");
  const subset=rows(source);
  assert.deepEqual(subset.map(([id])=>id),ids.slice(n*6,n*6+6));
  for(const [id,status] of subset)declared.set(id,status);
}
const proofs=new Map();
for(const id of ids.slice(0,36))proofs.set(id,declared.get(id)==="通过");
const runs=new Map();
const root=resolve(process.env.OMV_SYNC_EVIDENCE||".m0-test");
const logs=new Map();
for(const [,name] of report.matchAll(/`(m36-[a-z0-9-]+\.log)`/g)){
  if(!existsSync(join(root,name)))continue;
  const log=text(join(root,name));
  logs.set(name,log);
  for(const [,id,dir] of log.matchAll(/^(SY0[67]\.[\w.-]+) (.*omv-sync-[a-f0-9-]+)$/gm)){
    if(!log.includes("\n"+id+" OK\n")||resolve(dir,"..")!==tmpdir())continue;
    const folder=join(dir,"evidence");
    if(!existsSync(join(folder,"builds.json"))||!existsSync(join(folder,"requests.jsonl")))continue;
    const {regular,worker}=JSON.parse(text(join(folder,"builds.json")));
    assert.ok(regular!==worker&&log.includes(regular)&&log.includes(worker));
    if(id.startsWith("SY07."))assert.equal(regular,candidate);
    assert.ok(report.includes(regular)&&report.includes(worker));
    assert.ok(statSync(join(folder,"requests.jsonl")).size);
    runs.set(id==="SY06.display"?name:id,folder);
  }
}
const evidence=(id,name)=>{
  const dir=runs.get(id);
  if(!dir||!existsSync(join(dir,name+".json")))return null;
  return JSON.parse(text(join(dir,name+".json")));
};
for(const [name,expected] of [["dpi100",[1280,720,96]],["dpi150",[1920,1080,144]]]){
  const proof=evidence("m36-"+name+".log","physical");
  if(!proof){proofs.set("SY06.6",false);continue;}
  assert.deepEqual(proof.native,expected);
  assert.equal(proof.stats.length,8);
  assert.ok(proof.stats.every(m=>m.buttons.every(b=>b[1])&&m.overflow<=1));
}
proofs.set("SY07.1",!!evidence("SY07.1","events"));
proofs.set("SY07.2",["A","B"].every(key=>runs.has("SY07.2-"+key)));
const metrics=Array.from({length:6},(_,i)=>evidence("SY07.3-"+i,"measure"));
const latency=evidence("SY07.3-responsiveness","latency");
const median=key=>metrics.slice(1).map(m=>m[key]).sort((a,b)=>a-b)[2];
// Cross-check the regular build separately from the mock transport.
const exits=new Map([...(logs.get("m36-results.log")||"").matchAll(/^(\w+) (\d+)$/gm)].map(m=>[m[1],Number(m[2])]));
const passed=name=>exits.get(name)===0&&!!logs.get("m36-"+name+".log")?.trim();
function regression(){
  if(!["timing","library","references"].every(passed))return false;
  const timing=logs.get("m36-timing.log");
  if(!timing.includes(baseline)||!timing.includes(candidate))return false;
  const data=[...timing.matchAll(/^\{"version":.*\}$/gm)].map(m=>JSON.parse(m[0]));
  for(const field of ["startup","medium","large","peakMiB"]){
    function sample(version){
      const rows=data.filter(r=>r.version===version);
      assert.deepEqual(rows.map(r=>r.iteration),[0,1,2,3,4,5]);
      return rows.slice(1).map(r=>r[field]).sort((a,b)=>a-b)[2];
    }
    const old=sample("M2.7"),current=sample("M3");
    if(!(current>0&&current<=old*1.2))return false;
  }
  const saves=[...timing.matchAll(/^save ms (\d+)$/gm)].map(m=>Number(m[1]));
  if(saves.length!==6||saves.slice(1).sort((a,b)=>a-b)[2]>1000)return false;
  for(const [name,limits] of [
    ["library",{tree:2000,index:30000,common:300,unique:300,none:300,updated:2000,cancel:2000,auto:3000}],
    ["references",{first:30000,hot:300,query:300,update:2000,cancel:2000}]
  ]){
    const log=logs.get("m36-"+name+".log");
    const stats=new Map([...log.matchAll(/^(\w+) median ([\d.]+) max ([\d.]+)/gm)].map(m=>[m[1],m]));
    for(const [k,limit] of Object.entries(limits)){
      const stat=stats.get(k);
      if(!stat||Number(stat[k==="cancel"||k==="auto"?3:2])>limit)return false;
    }
  }
  return true;
}
proofs.set("SY07.3",!!(regression()&&latency?.length===3&&latency.every(m=>m.ms<=(m.event==="save"?3000:2000))
  &&metrics.every((m,i)=>m?.iteration===i&&m.bytes===27893000&&m.peakMiB>0&&m.transfer>0)&&median("full")<=30000&&median("incremental")<=5000&&median("empty")<=5000
  &&declared.get("SY07.3")==="通过"));
proofs.set("SY07.4",!!(["theme","isolate","upgrade","refs13","backup13","migration","exports","readback","dialogs","picker","single","appearance"].every(passed)
  &&evidence("SY07.4","offline")?.exe===candidate&&evidence("SY07.4-scroll","scroll")?.length===4&&declared.get("SY07.4")==="通过"));
const rollback=read=>["stable-view","pending-view"].every(k=>read(k)?.exe===baseline)
  &&read("candidate-view")?.exe===candidate;
proofs.set("SY07.5",rollback(k=>evidence("SY07.5",k)));
// The audit itself passes only if the missing-evidence control closes the gate.
function gate(map){
  const pending=ids.filter(id=>!map.get(id));
  return {pending,passed:42-pending.length,ready:!pending.length};
}
proofs.set("SY07.6",true);
const result=gate(proofs);
const control=new Map(proofs);
control.set("SY07.5",rollback(k=>k==="pending-view"?null:evidence("SY07.5",k)));
assert.ok(!gate(control).ready&&gate(control).pending.includes("SY07.5"));
if(result.ready)assert.deepEqual(gate(control),{pending:["SY07.5"],passed:41,ready:false});
console.log("negative control",gate(control),"actual",result);
assert.deepEqual(result.pending,ids.filter(id=>declared.get(id)!=="通过"));
assert.ok(report.includes(result.passed+"/42"));
if(!result.ready)process.exitCode=1;
