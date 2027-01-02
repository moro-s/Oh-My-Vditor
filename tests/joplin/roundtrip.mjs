import {mkdtempSync,readFileSync,writeFileSync,cpSync,mkdirSync,rmSync,existsSync} from "node:fs";
import {join,resolve,dirname} from "node:path";
import {execFileSync} from "node:child_process";
import {randomBytes,randomInt} from "node:crypto";
import {tmpdir} from "node:os";
import assert from "node:assert/strict";
import {png,pdf,hash} from "../m2/fixtures.mjs";
const build=execFileSync("cargo",["test","--offline","--locked","--bin","oh-my-vditor","--manifest-path","src-tauri/Cargo.toml","--no-run","--message-format=json-render-diagnostics"],{encoding:"utf8",maxBuffer:16777216});
const worker=build.trim().split(/\r?\n/).map(x=>JSON.parse(x)).find(x=>x.profile?.test&&x.executable).executable;
const root=mkdtempSync(join(tmpdir(),"je-"));
const main=resolve(process.env.OMV_JOPLIN_MAIN||".m0-test/m2-4/j-cli/node_modules/joplin/main.js");
const client=resolve("tests/joplin/client.cjs");
const manual=process.argv.includes("--manual"),privacy=process.argv.includes("--privacy");
const password=manual?String(randomInt(10000000,100000000)):randomBytes(32).toString("hex");
const read=name=>readFileSync(join(root,name));
const json=name=>JSON.parse(read(name));
const run=phase=>{
  const home=join(root,phase+"-home");
  mkdirSync(home);
  try{
    execFileSync(process.execPath,[client,main,phase],{cwd:root,windowsHide:true,timeout:90000,input:password,stdio:["pipe","pipe","pipe"],
      env:{...process.env,HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,TEMP:home,TMP:home}});
  }catch{
    // The client may include private paths or data in its diagnostics.
    throw Error("CLI "+phase);
  }
  if(!existsSync(join(root,phase+".json")))throw Error("no manifest "+phase);
  console.log(phase,Object.keys(json(phase+".json")).length);
};
async function test(){
  assert.equal(JSON.parse(readFileSync(join(dirname(main),"package.json"))).version,"3.7.1");
  assert.equal(JSON.parse(readFileSync(join(dirname(main),"../@joplin/lib/package.json"))).version,"3.7.4");
  const data=[png(1,[1,2,3]),png(2,[4,5,6]),pdf(),pdf()+"\n",Buffer.alloc(8*1024*1024+3,71)];
  data.forEach((v,i)=>writeFileSync(join(root,"resource"+i),v));
  mkdirSync(join(root,"A-exchange"));
  run("A");
  const a=json("A.json"), info=json("A-exchange/info.json");
  console.log("v",info.version,"keys",info.masterKeys.map(k=>k.encryption_method));
  assert.equal(Object.keys(a).length,15);
  const resources=Object.values(a).filter(i=>i.type==="Resource");
  assert.deepEqual(resources.map(i=>i.sha256).sort(),data.map(hash).sort());
  if(manual||privacy){
    const {observe}=await import("./observe.mjs");
    await observe(root,worker,password,manual);
    return;
  }
  if(process.argv.includes("--faults")){
    execFileSync(worker,["je_official_faults","--ignored","--nocapture"],{cwd:root,input:password,windowsHide:true,stdio:["pipe","inherit","inherit"],timeout:120000});
    return;
  }
  if(process.argv.includes("--history")){
    execFileSync(worker,["je_mixed_keys","--ignored","--nocapture"],{cwd:root,input:password,windowsHide:true,stdio:["pipe","inherit","inherit"],timeout:120000});
    cpSync(join(root,"mixed/Joplin 加密副本"),join(root,"C-exchange"),{recursive:true});
    run("C");
    assert.equal(Object.keys(json("C.json")).length,15);
    assert.deepEqual(json("C.json"),a);
    console.log("JE08 official C verified mixed key history");
    return;
  }
  cpSync(join(root,"A-exchange"),join(root,"Self-exchange"),{recursive:true});
  run("Self");
  assert.deepEqual(json("Self.json"),a);
  console.log("Official self-read OK");
  const sentinel=randomBytes(64);
  writeFileSync(join(root,"sentinel"),sentinel);
  execFileSync(worker,["je_official_exchange","--ignored","--nocapture"],{cwd:root,input:password,windowsHide:true,stdio:["pipe","inherit","inherit"],timeout:120000});
  cpSync(join(root,"export/Joplin 加密副本"),join(root,"C-exchange"),{recursive:true});
  run("C");
  a[read("edited").toString()].body+="\n\n本机追加 ✅";
  assert.equal(Object.keys(json("C.json")).length,15);
  assert.deepEqual(json("C.json"),a);
  assert.deepEqual(read("sentinel"),sentinel);
  console.log("JE10 official C round trip OK",hash(JSON.stringify(Object.values(a).filter(v=>v.type==="Resource").map(v=>v.sha256).sort())));
}
try{await test();}finally{
  rmSync(root,{recursive:true,force:true,maxRetries:6,retryDelay:250});
  if(manual||privacy)console.log("JE fixture removed",!existsSync(root));
}
