// GT07.6: local evidence only. Does not start a desktop app or contact a server.
import assert from "node:assert/strict";
import {readFileSync,readdirSync,existsSync,writeFileSync} from "node:fs";
import {resolve,join} from "node:path";
import {execFileSync} from "node:child_process";
import {hash,frozen} from "../sync/fixtures.mjs";
import {checks} from "./matrix.mjs";

const text=p=>readFileSync(p,"utf8").replace(/^\uFEFF/,"");
const digest=p=>hash(readFileSync(p));
const git=(...args)=>execFileSync("git",args,{encoding:"utf8"}).trim();
const baseline=digest(process.env.BASELINE_EXE||".m0-test/accept-43dc6f7/windows/oh-my-vditor.exe");
assert.equal(baseline,"d95bb8b45c3d7a4860ce1388d0e472dd7954a60c7f47ab7978c61d5533721a65");
const binary=process.env.M0_TEST_EXE||"src-tauri/target/release/oh-my-vditor.exe";
const candidate=digest(binary);
const image=readFileSync(binary);
for(const marker of ["OMV_GT04_HOME","OMV_GT06","OMV_TEST_DAV_CA","dav02_desktop_worker"])assert.ok(!image.includes(marker));
const desktop="8bc4cdd80a7bcbdde7f7e43015831119c009620b894eed9cfe349caa1fb889d4";
const path=id=>resolve(".m0-test","m56-"+id.slice(0,12));
// The first three races used the optimized worker before the regular package
// was relinked. Do not mix in the earlier, pre-optimization timing diagnostic.
const early="b79a73108cd413ce26b725ff447dd373b8c7fa24a37f0d6988e1d1edd9be4223";
const matrix="cc441e4a18ca21254806fdb595def2f718c16894a0d991580127b62668c14d9b";
const races=["separate","note","image"].flatMap(k=>["AB","BA"].map(o=>k+"-"+o));
const times=Array.from({length:6},(_,i)=>"time"+i);
const required=[...races,...Object.keys(checks),"unknown","accepted","offline","compare","delete","cancel",...times];
const scripts=JSON.parse(text("package.json")).scripts;
const ordinary=scripts["test:webview"].split(" && ").map(cmd=>cmd.slice(11,-4).replaceAll("/","-"))
  .concat("isolation","theme","appearance","dialogs","readback","joplin","refs15","backup15","upgrade","picker","single","workspace-layout","timing","library","references");
assert.equal(new Set(ordinary).size,49);
const steps=new Map(),groups=new Map();
for(const id of new Set([desktop,candidate])){
  const ledger=join(path(id),"steps.jsonl");
  if(!existsSync(ledger))continue;
  assert.equal(digest(join(path(id),"oh-my-vditor.exe")),id);
  for(const line of text(ledger).trim().split(/\r?\n/)){
    const row=JSON.parse(line);
    if(!row.ok)continue;
    assert.equal(row.candidate,id);assert.equal(row.baseline,baseline);
    assert.match(row.log,/^[\w-]+\.log$/);
    assert.equal(digest(join(path(id),row.log)),row.sha256);
    if(["timing","library","references"].includes(row.name)&&id!==candidate)continue;
    steps.set(row.name,row);
  }
}
const one=(row,key)=>{const v=row.events.find(e=>e.step===key);assert.ok(v,row.name+"/"+key);return v;};
const summary=(values)=>({values,median:[...values].sort((a,b)=>a-b)[2],max:Math.max(...values)});
for(const id of new Set([early,matrix,candidate])){
 const dir=path(id);
 if(!existsSync(dir))continue;
 for(const file of readdirSync(dir)){
  if(!file.endsWith(".json"))continue;
  const row=JSON.parse(text(join(dir,file)));
  if(!row.ok||!required.includes(row.name))continue;
  if(id===early&&!["separate-AB","note-BA","image-AB"].includes(row.name))continue;
  if(id===matrix&&!Object.hasOwn(checks,row.name))continue;
  if(id!==candidate)assert.equal(digest(join(dir,"oh-my-vditor.exe")),id);
  assert.equal(file,row.name+"-"+row.run+".json");
  assert.equal(row.candidate,id);
  assert.equal(row.baseline,baseline);
  assert.match(row.worker,/^[a-f0-9]{64}$/);
  const stable=one(row,"stable"),tail=one(row,"empty-x4");
  assert.equal(stable.head,tail.head);
  assert.match(stable.tree,/^[a-f0-9]{40}$/);
  if(!times.includes(row.name))assert.equal(stable.history.at(-1),one(row,"initial").head);
  if(row.name==="offline")assert.deepEqual(row.events.filter(e=>e.step==="offline-view").map(e=>e.exe),[row.candidate,row.worker]);
  if(row.name==="cancel")one(row,"clean-button");
  assert.equal(stable.history[0].split(" ")[0],tail.head);
  assert.deepEqual(tail.rejections,[]);
  assert.ok(one(row,"service").requests.length);
  if(races.includes(row.name)){
    one(row,"restart");
    const r=one(row,"stale-refused");
    assert.deepEqual(stable.history.slice(0,2),[r.last+" "+r.third,r.third+" "+r.first]);
    assert.equal(stable.history.length,4);
    assert.deepEqual(stable.files,one(row,"converged").files);
  }
  if(["unknown","accepted"].includes(row.name)){
    assert.equal(one(row,"offline-copies").head,one(row,"recovered").head);
    one(row,"restart");
  }
  if(times.includes(row.name)){
    assert.equal(one(row,"input").digest,frozen().performance);
    const first=one(row,"full-tree"),second=one(row,"incremental-tree");
    assert.equal(Object.keys(first.files).length,1300);
    assert.equal(Object.keys(second.files).filter(k=>first.files[k]!==second.files[k]).length,2);
    assert.deepEqual(second.files,stable.files);
    for(const phase of ["full","incremental","send","receive","empty"]){
      const {ms,requests}=one(row,phase);
      assert.ok(ms>0&&requests.length);
      if(phase==="send")assert.ok(requests.some(r=>r.service==="git-receive-pack"&&r.objects>0));
      else assert.ok(!requests.some(r=>r.service==="git-receive-pack"));
    }
  }
  if(row.name==="cancel")for(const stage of ["enumerate","fetch","wait"]){
    const {ms,saveMs}=one(row,stage);
    assert.ok(ms>=0&&ms<=2000&&saveMs>0&&saveMs<=3000);
  }
  assert.ok(!groups.has(row.name),"duplicate successful run: "+row.name);
  groups.set(row.name,{...row,sha256:digest(join(dir,file))});
 }
}
const missing=(entries)=>[...required.filter(k=>!entries.has(k)),...ordinary.filter(k=>!steps.has(k))];
const absent=missing(groups);
if(absent.length){
  console.log("待验",absent.join(", "));
  process.exitCode=1;
}else{
  const reduced=new Map(groups);reduced.delete("unknown");
  assert.deepEqual(missing(reduced),["unknown"]);
  const upgrade=text(".m0-test/gt07-upgrade.log").match(/GT07 upgrade (\{.+\})/);
  assert.ok(upgrade);
  const upgradeData=JSON.parse(upgrade[1]);
  assert.match(upgradeData.candidate,/^[a-f0-9]{64}$/);
  assert.equal(upgradeData.candidate,digest(join(path(upgradeData.candidate),"oh-my-vditor.exe")));assert.equal(upgradeData.baseline,baseline);
  assert.equal(upgradeData.extra,0);
  const rows=times.slice(1).map(k=>groups.get(k));
  const performance={};
  for(const key of ["full","send","receive","incremental","empty","send-peak","receive-peak"]){
    const values=rows.map(row=>one(row,key)[key.endsWith("-peak")?"MiB":"ms"]);
    assert.ok(values.every(v=>v>0));
    performance[key]=summary(values);
  }
  console.log(performance);
  assert.ok(performance.full.median<=30000&&performance.incremental.median<=5000&&performance.empty.median<=5000);
  const locks=Object.fromEntries(["package-lock.json","src-tauri/Cargo.lock",".github/workflows/windows.yml"].map(k=>[k,digest(k)]));
  assert.equal(git("diff","--name-only","5468a8e","--",...Object.keys(locks)),"");
  for(const [table,file] of [["GT","docs/M5-Acceptance.md"],["SY","docs/M3-Acceptance.md"]]){
    const keys=text(file).match(new RegExp("^\\| "+table+"\\d\\d\\.\\d \\|","gm"));
    assert.equal(keys.length,42);assert.equal(new Set(keys).size,42);
  }
  const records=required.map(name=>{
    const row=groups.get(name);
    const {run,worker,sha256}=row;
    const {tree,history,files}=one(row,"stable");
    return {name,run,worker,sha256,candidate:row.candidate,tree,history,files:Object.keys(files).length,
      events:row.events.map(e=>e.step),
      samples:row.events.filter(e=>e.ms!==undefined||e.MiB).map(({requests,...sample})=>!requests?sample:{...sample,
        requests:requests.length,...Object.fromEntries(["sent","received","objects"].map(k=>[k,requests.reduce((n,r)=>n+r[k],0)]))})};
  });
  assert.equal(new Set(rows.map(r=>r.worker)).size,1);
  const snapshot={baseline,candidate,locks,upgradeData,performance,records,desktop:ordinary.map(k=>steps.get(k))};
  const target="tests/git/delivery-observations.json";
  if(process.argv[2]==="--record")writeFileSync(target,JSON.stringify(snapshot,null,2)+"\n",{flag:"wx"});
  else assert.deepEqual(snapshot,JSON.parse(text(target)));
  console.log("本机证据完整",records.length,ordinary.length,"移除 unknown 后为待验。人工、系统缩放和下载复验单列。");
}
