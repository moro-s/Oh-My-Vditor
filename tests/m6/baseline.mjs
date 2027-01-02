import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {basename,join,resolve} from "node:path";
import {copyFileSync,mkdtempSync,mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {hash,manifest} from "../m2/fixtures.mjs";
import {compile} from "../sync/harness.mjs";
import {createSamples} from "./fixtures.mjs";
import {workspace} from "./workspace.mjs";
import {backends} from "./backends.mjs";
import baseline from "./baseline.json" with {type:"json"};
import {put,read,digest,audit,scripts,cases,verifyRows,verifyExe} from "./audit.mjs";

assert.equal(process.argv.length,2,"No external paths accepted");
assert.equal(process.platform,"win32");
for(const k of Object.keys(process.env))if(k.startsWith("OMV_"))delete process.env[k];
const text=p=>readFileSync(p,"utf8");
const exec=(file,args,env=process.env)=>execFileSync(file,args,{encoding:"utf8",windowsHide:true,env});
const ps=(file,env)=>JSON.parse(exec("pwsh",["-NoProfile","-File",file],{...process.env,...env}));
mkdirSync(".m0-test",{recursive:true});
const dir=mkdtempSync(resolve(".m0-test/rc01-")),run=basename(dir);
console.log("RC01",run);
const rows=[];
function record(id,evidence,status="pass"){
  const file=join(dir,id+".json");
  put(file,{id,run,exe:baseline.exe,status,evidence});
  rows.push({id,sha256:digest(file)});
  console.log(id,status);
}

const archive=join(dir,"B");
exec("python",["-X","utf8","-B","tests/m6/package.py",archive]);
const exe=join(dir,"oh-my-vditor.exe");
copyFileSync(join(archive,"oh-my-vditor.exe"),exe);
verifyExe(exe);
const bad=join(dir,"changed.exe");
writeFileSync(bad,Buffer.concat([readFileSync(exe),Buffer.of(1)]),{flag:"wx"});
assert.throws(()=>verifyExe(bad),/wrong executable/);

const versions=baseline.versions;
const lock=read("package-lock.json");
const cargo=s=>s.match(/^version = "([^"]+)"/m)[1];
const current=[read("package.json").version,lock.version,lock.packages[""].version,
  read("src-tauri/tauri.conf.json").version,cargo(text("src-tauri/Cargo.toml")),
  cargo(text("src-tauri/Cargo.lock").split('name = "oh-my-vditor"')[1])];
assert.ok(current.every(v=>v===versions[0].display));
const numbers=versions.map(v=>v.windows.split(".").map(Number));
for(const [i,nums] of numbers.entries()){
  assert.ok(nums.length===4&&nums.every(n=>Number.isInteger(n)&&n>=0&&n<=65535));
  if(i){
    const previous=numbers[i-1],first=nums.findIndex((n,k)=>n!==previous[k]);
    assert.ok(first>=0&&nums[first]>previous[first],"Windows version must increase");
  }
}
const versionTest=ps("tests/m6/versions.ps1",{RC_WORK:dir});
assert.equal(versionTest.matrix.length,16);
record("RC01.3",{versions,current,...versionTest});

const server=text(".m0-test/accept-2bb25ab/actions.log");
const hosted=["Microsoft Windows Server 2025","10.0.26100","windows-2025-vs2026","20261213.340.1","git version 2.56.1.windows.2","node: v26.13.1","rustc 1.98.1"];
for(const value of hosted)assert.ok(server.includes(value),value);
const {worker,info}=compile();
const sources=Object.fromEntries(scripts.map(s=>[s,digest(s)]));
const outputs={};
let prior;
for(const label of ["first","second"]){
  console.log("Generating",label);
  const root=join(dir,label);
  const samples=createSamples(root);
  put(join(root,"samples.json"),samples);
  const {environment,...f}=await workspace(root,exe);
  assert.equal(environment.exeVersion,current[0]);
  assert.ok(environment.webview&&environment.arch==="X64"&&environment.disk==="NTFS");
  if(!prior){
    record("RC01.1",{...baseline,archive:manifest(archive).digest,actual:environment.sha256,rejected:digest(bad)});
    record("RC01.2",{local:environment,hosted,missing:["clean Windows 11 snapshot","hosted account, volume and running WebView2"]},"partial");
  }
  console.log("Creating isolated backend states",label);
  const g=await backends(root,worker,exe);
  const fixed={inputs:hash(JSON.stringify(samples)),groups:samples.groups,environment,f,g};
  if(prior)assert.deepEqual(fixed,prior);
  prior=fixed;
  outputs[label]=manifest(root).digest;
}
assert.notEqual(outputs.first,outputs.second,"Random identities must not be reused");
assert.equal(manifest(join(dir,"first")).digest,outputs.first);
record("RC01.4",{...prior,worker:info.worker,outputs,sources});
record("RC01.5",{...prior.f,git:prior.g.files,rebuilds:2});

// Prove the ledger checker rejects each isolated fault before signing the real run.
const probe=join(dir,"probe");
mkdirSync(probe);
const fake=cases.map(id=>{
  const data={id,run,exe:baseline.exe,status:id==="RC01.2"?"partial":"pass",evidence:{example:true}};
  put(join(probe,id+".json"),data);
  return {id,sha256:digest(join(probe,id+".json"))};
});
const verify=r=>verifyRows(probe,r,run);
verify(fake);
assert.throws(()=>verify(fake.slice(1)),/RC01.1 missing/);
assert.throws(()=>verify([...fake,fake[0]]),/RC01.1 duplicate/);
const file=join(probe,"RC01.1.json"),saved=text(file);
for(const invalid of [{run:"old"},{exe:digest(bad)}]){
  writeFileSync(file,JSON.stringify({...JSON.parse(saved),...invalid}));
  assert.throws(()=>verify(fake),/RC01.1 digest/);
  assert.throws(()=>verify([{id:"RC01.1",sha256:digest(file)},...fake.slice(1)]),/RC01.1 stale/);
}
writeFileSync(file,saved);
verify(fake);
record("RC01.6",{rejected:["missing","duplicate","stale","substitution"],restored:true});
put(join(dir,"ledger.json"),{rows});
audit(dir);
