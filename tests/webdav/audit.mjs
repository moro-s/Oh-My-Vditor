// Re-read only local evidence. Never connect to a service or run an acceptance case.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync,readFileSync,readdirSync,writeFileSync} from "node:fs";
import {resolve,join} from "node:path";
import {tmpdir} from "node:os";
import {hash,content} from "../sync/fixtures.mjs";
const text=file=>readFileSync(file,"utf8");
const git=(...args)=>execFileSync("git",args,{encoding:"utf8"}).trim();
const digest=path=>hash(readFileSync(path));
const beforeLayout="b3d5b65c2a837cf549f14c6b9a27c64c5ff0002e38bc60836b60c2ba3e9266c1";
const original="96e36a13e78a324b5f14ea2c1fd1b361c26b9a1b41ad6d91f8b14834e2dcc976";
const base=resolve(process.env.BASELINE_EXE||".m0-test/accept-d43198c/windows/oh-my-vditor.exe");
const exe=resolve(process.env.M0_TEST_EXE||"src-tauri/target/release/oh-my-vditor.exe");
const snapshot="tests/webdav/delivery-observations.json";
const required=[
  "empty-repeat","group-recovery","boundaries","formats","transactions","independent","time-and-version","equal-and-time",
  "clocks","delete-recreate","invalid-listings","expired-plan","occupied-download","occupy","restore",
  "binary-copies","journal-points","repeat-offline","after-first","offline-journey","offline-view","offline-packages","rollback",
  "DAV07.cancel","DAV07.rebind","DAV07.move","DAV07.queue",
  ...["AB","BA"].flatMap(order=>["separate","note","image"].map(k=>"race-"+k+"-"+order)),
  ...Array.from({length:6},(_,i)=>"DAV07.size-"+i)
];
const scripts=JSON.parse(text("package.json")).scripts;
const regressions=scripts["test:webview"].split(" && ").map(cmd=>cmd.slice(11,-4).replaceAll("/","-"))
  .concat("isolation","theme","appearance","dialogs","readback","joplin","refs14","backup14","upgrade","picker","single","timing","library","references","workspace-layout");
const components=["package-lock.json","src-tauri/Cargo.lock",".github/workflows/windows.yml"];
const file=(run,name="dav07.json")=>{
  assert.match(run,/^[a-f0-9-]{36}$/);
  return join(tmpdir(),"omv-sync-"+run,"evidence",name);
};
function inspect(run){
  const path=file(run),e=JSON.parse(text(path));
  assert.deepEqual(e.errors,[]);
  for(const side of ["A","B"])assert.deepEqual(content(e[side]),content(e.files));
  if(!e.id.startsWith("DAV07.")){
    for(const side of ["A","B"]){
      const tail=e.trace.filter(x=>x.side===side).slice(-4);
      assert.deepEqual(tail.map(x=>x.action),["preview","confirm","preview","confirm"]);
      for(const i of [0,2]){
        assert.deepEqual(tail[i].items,{});
        assert.equal(tail[i+1].verified,0);
        assert.equal(tail[i+1].error,null);
      }
    }
  }
  const row={run,id:e.id,worker:e.binary,requests:e.http.length,files:Object.keys(e.files).length,sha256:digest(path)};
  if(e.id.startsWith("DAV07.size-")){
    const r=JSON.parse(text(file(run,"round.json")));
    assert.equal(r.iteration,Number(e.id.split("-").at(-1)));
    assert.equal(r.requests.upload.PUT,1300);
    assert.equal(r.requests.deltaUpload.PUT,2);
    assert.equal(r.requests.empty.PUT??0,0);
    assert.ok(r.requests.empty.PROPFIND>0);
    assert.equal(row.files,1300);
    for(const key of ["full","incremental","empty","upload","download","uploadPeak","downloadPeak"])assert.ok(r[key]>0);
    assert.equal(r.requests.download.GET,3900);
    assert.equal(r.requests.empty.DELETE??0,0);
    assert.equal(r.requests.empty.GET??0,0);
    assert.deepEqual(JSON.parse(text(file(run,"incremental.json"))),JSON.parse(text(file(run,"empty.json"))));
    row.round=r;
    row.inventories=["full","incremental","empty"].map(k=>digest(file(run,k+".json")));
  }
  if(e.id==="DAV07.cancel"){
    const holds=e.trace.filter(x=>x.held);
    assert.deepEqual(holds.map(r=>r.method),["PROPFIND","GET","PUT"]);
    assert.ok(holds.every(r=>r.cancel<=2000)&&holds.at(-1).saved<=3000);
  }
  if(e.id==="rollback")assert.equal(e.trace.filter(r=>r.exe===original).length,2);
  if(e.id==="offline-packages"){
    const builds=e.trace.filter(r=>r.rich);
    assert.ok([beforeLayout,candidate].includes(builds[0].exe));
    assert.deepEqual(builds.map(r=>r.exe),[builds[0].exe,e.binary]);
    assert.ok(builds.every(r=>!r.external.length));
  }
  return row;
}
// Only the ordinary desktop regressions below predate the receipt I/O change.
const prior="f94a41fd887d6996d3b51816b65f30867363ba0f337d4fd85eb73a15a1d548a5";
function readLedger(){
  return [...new Set([prior,beforeLayout,candidate])].flatMap(readBuild);
}
function readBuild(binary){
  const ledger=join(".m0-test","m46-"+binary.slice(0,12));
  const index=join(ledger,"steps.jsonl");
  if(!existsSync(index))return [];
  assert.equal(digest(join(ledger,"oh-my-vditor.exe")),binary);
  return text(index).trim().split(/\r?\n/).map(line=>{
    const r=JSON.parse(line);
    assert.equal(r.candidate,binary);assert.equal(r.baseline,original);
    assert.match(r.log,/^[\w-]+\.log$/);
    assert.equal(digest(join(ledger,r.log)),r.sha256);
    return {name:r.name,candidate:binary,ok:r.ok,sha256:r.sha256};
  });
}
function missing(rows,logs){
  return required.filter(id=>!rows.some(r=>r.id===id))
    .concat(regressions.filter(name=>!logs.findLast(r=>r.name===name)?.ok));
}
assert.equal(digest(base),original);
const candidate=digest(exe),image=readFileSync(exe);
assert.notEqual(candidate,original);
for(const key of ["OMV_TEST_DAV_CA","OMV_TEST_DAV_ROOT","dav04_worker","dav02_desktop_worker"])assert.ok(!image.includes(key));
assert.ok(image.includes("webdav_sync"));
const workflow=text(components[2]);
for(const entry of ["npm ci","cargo fmt","npm test","cargo clippy","npm run desktop:release","SHA256SUMS.txt","SOURCE.txt","Copy-Item -Recurse docs"])assert.ok(workflow.includes(entry));
assert.ok(!workflow.includes("OMV_VERIFIED_DAV_ROOT_SHA256"));
for(const label of ["delivery","throughput","handoff","regression","audit"])assert.ok(existsSync(scripts["test:webdav:"+label].slice(5)));
const dependencies=Object.fromEntries(components.map(f=>[f,digest(f)]));
if(process.argv.includes("--snapshot")){
  const evidence=[];
  for(const name of readdirSync(".m0-test").filter(n=>/^m46-(?:tp-|handoff-)?\d+\.log$/.test(n))){
    for(const [,id,run] of text(join(".m0-test",name)).matchAll(/^PASS ([\w.-]+) ([a-f0-9-]{36}) writes /gm)){
      const row=inspect(run);
      assert.equal(row.id,id);
      if(!evidence.some(x=>x.run===run))evidence.push(row);
    }
  }
  const logs=readLedger();
  console.log("evidence",evidence.length,"regressions",logs.length,"missing",missing(evidence,logs));
  writeFileSync(snapshot,JSON.stringify({commit:git("rev-parse","HEAD"),candidate,baseline:original,dependencies,evidence,logs},null,2)+"\n");
}else{
  const record=JSON.parse(text(snapshot));
  assert.equal(record.candidate,candidate);assert.equal(record.baseline,original);
  assert.deepEqual(record.dependencies,dependencies);
  assert.equal(git("rev-parse",record.commit),record.commit);
  const revision=record.manual?.commit??record.commit;
  if(record.manual){
    // Preserve the original delivery build and guard the exact test-only follow-up.
    assert.equal(git("rev-parse",revision),revision);
    assert.deepEqual(git("diff","--name-only",record.commit,revision,"--","web","src-tauri","scripts","package.json","tests",":(exclude)"+snapshot).split("\n"),
      ["tests/webdav/audit.mjs","tests/webdav/manual.mjs","tests/webdav/workspace.mjs"]);
    for(const key of ["entry","ime"]){
      const row=record.manual[key],path=file(row.run,"dav06.json");
      assert.equal(digest(path),row.sha256);
      const e=JSON.parse(text(path));
      assert.equal(e.id,"DAV06."+key);
      assert.equal(e.binary,record.manual.worker);
      assert.deepEqual(e.errors,[]);
      const steps=e.trace.filter(t=>t.step);
      if(key==="entry"){
        assert.equal(steps.length,8);
        for(const [i,t] of steps.entries()){
          assert.equal(t.kind,["single","local","readonly","writable"][i>>1]);
          assert.equal(t.focus,i%2?"文件":"同步");
          assert.equal(t.writes,0);
          assert.equal(t.requests===0,i<4);
          assert.ok(t.events.some(v=>v[0]==="click"&&v[1]===(i%2?"menu":"sidebar")));
        }
      }else{
        assert.deepEqual(steps.map(t=>t.step),["mouse","keyboard","escape","choose","enter","discard"]);
        assert.ok(steps[5].draftRetained&&steps[5].returned);
        for(const t of steps.slice(2,5)){
          assert.ok(t.stillEditing&&t.events.some(v=>v[0]==="compositionstart"));
          assert.ok(t.events.some(v=>v[0]==="compositionend"));
          assert.ok(t.events.some(v=>v[1]==="insertCompositionText"||
            v[0]==="observed"&&v[1].some(x=>x[0]==="input"&&x[1]&&x[2]==="insertCompositionText")));
        }
        assert.deepEqual(content(e.A),content(e.files));
        assert.deepEqual(content(e.B),content(e.files));
      }
    }
  }
  assert.equal(git("diff","--name-only",revision,"--","web","src-tauri","scripts","package.json","tests",":(exclude)"+snapshot),"");
  const report=text("docs/M4.md");
  assert.ok(report.includes(record.commit.slice(0,7))&&report.includes(candidate));
  for(const [prefix,path] of [["SY","M3"],["DAV","M4"]]){
    const pattern=new RegExp("^\\| ("+prefix+"\\d\\d\\.\\d) \\|","gm");
    const ids=[...text("docs/"+path+"-Acceptance.md").matchAll(pattern)].map(m=>m[1]);
    assert.equal(new Set(ids).size,42);
    if(prefix==="SY")assert.deepEqual([...report.matchAll(pattern)].map(m=>m[1]),ids);
    else for(const id of ids){
      const src=Number(id.slice(3,5))-1;
      assert.ok(text(src===6?"docs/M4.md":"docs/M4."+src+".md").includes(id),id);
    }
  }
  const verified=record.evidence.map(r=>inspect(r.run));
  assert.deepEqual(verified,record.evidence);
  const logs=readLedger();
  assert.deepEqual(logs,record.logs);
  assert.ok(logs.some(l=>l.ok&&l.name==="workspace-layout"&&l.candidate===candidate));
  for(const binary of new Set(logs.map(l=>l.candidate))){
    const file=readFileSync(join(".m0-test","m46-"+binary.slice(0,12),"oh-my-vditor.exe"));
    for(const key of ["OMV_TEST_DAV_CA","OMV_TEST_DAV_ROOT","dav04_worker","dav02_desktop_worker"])assert.ok(!file.includes(key));
  }
  const reduced=verified.filter(r=>r.id!=="rollback");
  assert.ok(verified.length>reduced.length&&missing(reduced,logs).includes("rollback"));
  const rounds=verified.filter(r=>r.round&&r.round.iteration).map(r=>r.round);
  if(rounds.length===5){
    assert.equal(new Set(rounds.map(r=>r.iteration)).size,5);
    for(const [key,max] of [["full",30000],["incremental",5000],["empty",5000]]){
      const median=rounds.map(r=>r[key]).sort((a,b)=>a-b)[2];
      assert.ok(median<=max,key+" median="+median);
    }
  }
  const absent=missing(verified,logs);
  console.log("Local evidence",verified.length,"logs",logs.length,"negative control: rollback missing -> pending");
  console.log("Missing or failed",absent,record.manual?"DAV06.1 and DAV06.4 recorded, physical DPI deferred, GitHub download pending":"manual and GitHub download pending");
  if(absent.length)process.exitCode=1;
}
