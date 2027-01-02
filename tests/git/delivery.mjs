// GT07. One temporary HTTPS service, two independent profiles per case.
import assert from "node:assert/strict";
import {spawn,execFileSync} from "node:child_process";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {join,resolve} from "node:path";
import {randomUUID} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {cpSync,readFileSync,writeFileSync,mkdirSync,readdirSync,unlinkSync,utimesSync,statSync} from "node:fs";
import {compile} from "../sync/harness.mjs";
import {F,N,K,J,P,T,variants as V,hash,put,frozen} from "../sync/fixtures.mjs";
import {open,article,body} from "../sync/offline.mjs";
import {sample} from "../sync/performance.mjs";
import {runDesktop} from "../desktop.mjs";
import {register,select} from "../m2/stage24.mjs";
import {checks} from "./matrix.mjs";
import {connect,resume} from "./session.mjs";

const regular=resolve(process.env.M0_TEST_EXE||"src-tauri/target/release/oh-my-vditor.exe");
const old=resolve(process.env.BASELINE_EXE||".m0-test/accept-43dc6f7/windows/oh-my-vditor.exe");
const digest=path=>hash(readFileSync(path));
const baseline=digest(old);
assert.equal(baseline,"d95bb8b45c3d7a4860ce1388d0e472dd7954a60c7f47ab7978c61d5533721a65");
const build=compile(),worker=build.worker,candidate=digest(regular);
assert.notEqual(candidate,baseline);
const dir=resolve(".m0-test","m56-"+candidate.slice(0,12));
mkdirSync(dir,{recursive:true});
const races=["separate","note","image"].flatMap(k=>["AB","BA"].map(order=>k+"-"+order));
const cases=[...races,...Object.keys(checks),"unknown","accepted","offline","compare","delete","cancel"];
const timing=Array.from({length:6},(_,i)=>"time"+i);
const groups=process.env.OMV_GT07?.split(",")??(process.env.OMV_TIMING?timing:cases);
assert.ok(groups.every(k=>[...cases,...timing].includes(k)));
const read=(d,k)=>readFileSync(join(d,k));
const save=(d,k,v)=>writeFileSync(join(d,k),v);
const remove=(d,k)=>unlinkSync(join(d,k));
const copies=(path,data)=>path.replace(/(\.[^.]+)$/," (冲突-远端-"+hash(data).slice(0,8)+")$1");
async function apply(api,view,create=false){
  const v=view??await api.compare();
  assert.ok(v.writable,JSON.stringify([v.blocked,v.review.pending]));
  const r=(await api.apply(v.ticket,create)).outcome;
  assert.ok(r.success&&!r.again);
  return r;
}
async function run(name){
  const run=randomUUID(),time=timing.includes(name);
  const evidence={name,run,candidate,baseline,worker:build.info.worker,events:[]};
  const record=(step,details={})=>{
    evidence.events.push({step,...details});
    console.log(name,step,details.ms??"");
  };
  const child=spawn("python",["-X","utf8","-B","-u","tests/git/binding.py","transfer"],{stdio:["pipe","pipe","inherit"],windowsHide:true});
  const exited=once(child,"exit"),lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const control=async cmd=>{
    child.stdin.write(cmd+"\n");
    const row=await lines.next();
    if(row.done)throw Error("fixture exited");
    return JSON.parse(row.value);
  };
  let done=false;
  try{
    const seed=Object.fromEntries(Object.entries(time?{}:F).map(([p,v])=>[p,v.toString("base64")]));
    const {root,url,ca,secret}=await control(JSON.stringify({seed,format:"sha1"}));
    const a=join(root,"A"),b=join(root,"B"),prepare=d=>register(d,{a,b});
    const args=["--ignored","--exact","library::dav::tests::dav02_desktop_worker","--nocapture"];
    const want=time?{}:{...F};
    const env={OMV_GT06:"delivery",OMV_TEST_DAV_CA:ca,OMV_GT04_HOME:root,OMV_GT04_URL:url,M0_TEST_EXE:worker};
    Object.assign(process.env,env);
    const approve=[];
    if(time){
      const input=sample((p,data)=>{put(a,p,data);want[p]=Buffer.from(data);});
      assert.equal(input.digest,frozen().performance);
      approve.push(...input.approve);
      assert.equal(Object.values(want).reduce((n,v)=>n+v.length,0),27893000);
      record("input",{digest:input.digest});
    }
    const audit=async label=>{
      const result=await control("R");
      const expected=Object.fromEntries(Object.entries(want).map(([p,v])=>[p,hash(v)]));
      assert.deepEqual(result.files,expected);
      for(const side of ["A","B"])assert.deepEqual(await control(side),result);
      record(label,{head:result.head,tree:result.tree,history:result.history,files:expected});
      return result;
    };
    const timed=async(step,fn)=>{
      await control("metrics");
      const start=performance.now(),out=await fn(),ms=Math.round(performance.now()-start);
      const requests=await control("metrics");
      record(step,{ms,requests});
      return out;
    };
    const restart=races.includes(name)||["unknown","accepted","compare"].includes(name);
    const context={name,run,root,control,want,a,b,audit,record,timed,approve,args};
    const settle=async(A,B)=>{
      const before=await control("status");
      for(let i=0;i<2;i++)await Promise.all([A,B].map(async api=>{
        const plan=await api.compare();
        assert.deepEqual(plan.plan.steps,[]);
        const r=await apply(api,plan);
        assert.deepEqual([r.pushed,r.head,r.downloads,r.removed],[false,before.head,{},[]]);
        const status=await api.status();
        assert.ok(!status.pending&&!status.compare_again);
      }));
      assert.deepEqual(await control("status"),before);
      await audit("stable");
      record("empty-x4",before);
    };
    await runDesktop(async(q,_,bid)=>{
      q.setDefaultTimeout(60000);
      let B;
      try{
        await runDesktop(async(p,_,pid)=>{
          // Opening and indexing the library are separate from Git preview.
          p.setDefaultTimeout(time?180000:60000);
          if(name==="rebind"){
            await p.locator("#menus button").first().click();
            await p.locator("#popup").getByText("同步",{exact:true}).click();
            await p.getByText("同步尚未启用。",{exact:false}).waitFor();
            await p.keyboard.press("Escape");
            record("single-menu");
          }
          const A=await connect(p,pid,a,secret);
          let passed=false;
          try{
            if(!time){
              const initial=await apply(A,null,true);
              record("initial",{head:initial.head});
            }
            B=await connect(q,bid,b,secret);
            if(!time)await apply(B);
            Object.assign(context,{A,B,p,q,pid,bid});
            if(time){
              await p.waitForFunction(()=>{
                const books=document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s.get("books");
                return !books.indexing&&books.indexStatus.includes("已索引");
              },null,{timeout:180000});
              await throughput(context);
            }
            else if(races.includes(name))await race(context);
            else if(["unknown","accepted"].includes(name))await rollback(context);
            else if(name==="cancel")await cancellation(context);
            else if(Object.hasOwn(checks,name))await checks[name]({...context,apply,secret});
            else await variants(context);
            if(!restart)await settle(A,B);
            passed=true;
          }finally{if(!passed||!restart)await A.disconnect().catch(e=>{if(passed)throw e;console.error("disconnect",String(e));});}
        },{args,replacedImage:/^http:\/\/tauri\.localhost\/_attachments\/[^/]+\.png$/,prepare:async d=>{context.profile=d;await prepare(d);},
          beforeRestart:async()=>{
            try{await context.offline?.();}finally{Object.assign(process.env,env);}
          },
          afterRestart:restart?async p=>{
            const A=await resume(p,a);
            try{
              record("restart");
              await context.recover?.(A);
              await settle(A,B);
            }finally{await A.disconnect();}
          }:undefined});
      }finally{if(B)await B.disconnect();}
    },{args,prepare});
    const metrics=await control("metrics");
    record("service",{requests:metrics});
    const final=await control("finish");
    assert.deepEqual(final.rejections,[]);
    done=true;
  }finally{
    child.stdin.end();
    const [exit]=await exited;
    evidence.ok=done&&exit===0;
    writeFileSync(join(dir,name+"-"+run+".json"),JSON.stringify(evidence),{flag:"wx"});
    if(done)assert.equal(exit,0);
  }
  console.log("PASS",name,run);
}

async function race({name,a,b,A,B,control,want,audit,record}){
  const [kind,direction]=name.split("-");
  const [first,second]=direction==="AB"?[A,B]:[B,A];
  const path=kind==="image"?P:N;
  const left=kind==="image"?V.blue:V.N甲,right=kind==="image"?V.green:V.N乙;
  save(a,path,left);save(b,kind==="separate"?K:path,kind==="separate"?V.K甲:right);
  const [x,y]=await Promise.all([first.compare(),second.compare()]);
  const sent=await apply(first,x);
  const c=await control("note-asset");
  await assert.rejects(second.apply(y.ticket),/stale|changed/);
  assert.deepEqual(await control("status"),c);
  want[T]=Buffer.from(F[T]+" C");
  let view=await second.compare();
  if(kind==="separate"){
    want[K]=V.K甲;want[N]=V.N甲;
  }else{
    const [remote,local]=direction==="AB"?[left,right]:[right,left];
    const decisions={[path]:"both_local"};
    assert.ok(view.plan.steps.some(s=>s.path===path&&s.action==="conflict"));
    view=await second.review(view.ticket,{decisions});
    const copy=copies(path,remote);
    assert.equal(view.review.copies[path][1],copy);
    want[path]=local;want[copy]=remote;
    const keys=Object.keys(view.review.links);
    if(keys.length)view=await second.review(view.ticket,{decisions,picks:Object.fromEntries(keys.map(k=>[k,"local"]))});
  }
  const last=await apply(second,view);
  await apply(first);
  const result=await audit("converged");
  assert.deepEqual(result.history.slice(0,2),[last.head+" "+c.head,c.head+" "+sent.head]);
  assert.equal(result.history.length,4);
  record("stale-refused",{first:sent.head,third:c.head,last:last.head});
}

async function rollback(ctx){
  const {root,name,profile,a,b,A,B,control,want,record}=ctx;
  function copy(folder,label){
    const dest=join(root,label);
    cpSync(folder,dest,{recursive:true,force:false,errorOnExist:true});
    const verify=(from,to)=>{
      for(const d of readdirSync(from,{withFileTypes:true})){
        const l=join(from,d.name),r=join(to,d.name);
        if(d.isDirectory())verify(l,r);
        else{assert.notEqual(statSync(l,{bigint:true}).ino,statSync(r,{bigint:true}).ino);assert.equal(digest(l),digest(r));}
      }
    };
    verify(folder,dest);
    return dest;
  }
  const stable=copy(a,"stable");
  save(b,T,want[T]=Buffer.from("已确认附件\n"));await apply(B);
  save(a,N,want[N]=V.N甲);
  const view=await A.compare();
  if(name==="unknown")await control("lost");
  else save(root,"fault","fail-verified");
  try{await assert.rejects(A.apply(view.ticket),name==="unknown"?/pending/:/fixture/);}
  finally{if(name==="accepted")remove(root,"fault");}
  const batch=(await A.status()).recovery;
  assert.equal(batch.phase,name==="unknown"?"sending":"remote");
  const sent=await control("status");
  assert.deepEqual(read(a,T),F[T]);
  ctx.offline=async()=>{
    const pending=copy(a,"pending");
    copy(profile,"private-copy");
    const batchDir=join(root,"private-copy","git-batch-"+batch.batch);
    const key=readdirSync(batchDir).find(k=>read(batchDir,k).equals(F[T]));
    assert.ok(key);
    put(root,"restored/说明.txt",read(batchDir,key));
    assert.deepEqual(read(root,"restored/说明.txt"),F[T]);
    await control("metrics");
    for(const dir of [stable,pending])await open(old,dir,false);
    assert.deepEqual(await control("metrics"),[]);
    record("offline-copies",{phase:batch.phase,head:sent.head});
  };
  ctx.recover=async api=>{
    const r=(await api.recover(batch.batch)).outcome;
    assert.deepEqual([r.head,r.pushed,r.again],[sent.head,false,false]);
    assert.deepEqual(await control("status"),sent);
    await apply(B);
    record("recovered",{head:r.head});
  };
}

async function variants(ctx){
  const {name,a,b,A,B,control,want,audit,record,args}=ctx;
  if(name==="offline"){
    put(a,article,want[article]=Buffer.from(body));
    save(a,J,want[J]=Buffer.from(F[J]+"\n[返回]("+article+")\n"));
    await apply(A);await apply(B);
    await control("metrics");
    const copy=join(ctx.root,"offline");
    cpSync(b,copy,{recursive:true});
    for(const [exe,params] of [[regular,[]],[worker,args]]){
      const result=await open(exe,copy,true,params);
      assert.equal(result.exe,digest(exe));
      record("offline-view",result);
    }
    assert.deepEqual(await control("metrics"),[]);
    process.env.M0_TEST_EXE=worker;
  }else if(name==="compare"){
    const U="周报.md";
    for(const [src,dst,x,y,value,addition] of [[a,b,A,B,V.N甲,V.U],[b,a,B,A,V.N乙,V.U乙]]){
      const old=statSync(join(src,N)).mtime;
      save(src,N,want[N]=value);utimesSync(join(src,N),old,old);
      utimesSync(join(src,J),new Date(),new Date());
      save(src,U,want[U]=addition);
      const v=await x.compare();
      assert.deepEqual(v.plan.steps.map(s=>s.path).sort(),[N,U].sort());
      const j=statSync(join(dst,J),{bigint:true});
      await apply(x,v);await apply(y);
      const after=statSync(join(dst,J),{bigint:true});
      assert.deepEqual([j.ino,j.mtimeNs],[after.ino,after.mtimeNs]);
    }
    const path="新增.md";
    for(const dir of [a,b]){
      save(dir,N,want[N]=V.N合);save(dir,path,want[path]=V.U);
      for(const key of [N,path])utimesSync(join(dir,key),1,dir===a?1:2000000000);
    }
    await apply(A);
    const before=statSync(join(b,N),{bigint:true});
    const same=await B.compare();
    assert.deepEqual(same.plan.steps.map(s=>s.action),["align","align"]);
    await B.cancel();
    await apply(B);
    assert.equal(statSync(join(b,N),{bigint:true}).ino,before.ino);
    await audit("times-and-alignment");
    await control("offline");
    const prior=await A.status();
    await assert.rejects(A.compare(),/offline|response|timeout/);
    assert.equal((await A.status()).last,prior.last);
    save(a,N,V.N甲);save(b,N,V.N乙);
    save(b,T,want[T]=Buffer.from("同事附件\n"));
    await control("normal");
    await apply(B);
    const decisions={[N]:{merge:V.N合.toString().replaceAll("\r","")}};
    const merge=async()=>A.review((await A.compare()).ticket,{decisions});
    await merge();await A.cancel();
    const stale=await merge();
    await control("note-asset");want[T]=Buffer.from(want[T]+" C");
    await assert.rejects(A.apply(stale.ticket),/stale|changed/);
    assert.deepEqual(read(a,N),V.N甲);
    await apply(A,await merge());await apply(B);
    record("offline-merge");
  }else if(name==="delete"){
    for(const path of [K,T]){
      remove(a,path);
      const decisions={[path]:"delete"};
      const proposed=await A.compare();
      await A.cancel();
      await assert.rejects(A.apply(proposed.ticket),/stale/);
      const denied=await A.compare();
      assert.equal(denied.writable,false);
      await apply(A,await A.review(denied.ticket,{decisions}));
      const recv=await B.compare();
      await apply(B,await B.review(recv.ticket,{decisions}));
      delete want[path];
      await audit("deleted");
      save(a,path,want[path]=F[path]);
      const add=await A.compare();
      await control("lost");
      await assert.rejects(A.apply(add.ticket),/pending/);
      await A.recover((await A.status()).recovery.batch);
      await apply(B);
    }
    remove(a,K);remove(b,K);
    await apply(A,await A.review((await A.compare()).ticket,{decisions:{[K]:"delete"}}));
    await apply(B);
    save(b,K,want[K]=V.K甲);
    await apply(B);await apply(A);
    record("restore-and-recreate");
  }else throw Error("missing case");
}

async function cancellation(ctx){
  const {A,B,control,record,p,q,want,a,b}=ctx;
  // The seed was received through IPC, outside the panel's normal rescan.
  await q.evaluate(async()=>{
    const stores=document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s;
    if(!await stores.get("books").run("refresh"))throw Error("rescan");
  });
  Object.assign(B,await resume(q,b));
  await q.evaluate(()=>{
    const w=document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s.get("workspace");
    w.options.mode="sv";w.options.auto=true;w.options.delay=1;
  });
  await select(q,K);
  await q.waitForFunction(()=>document.querySelector("#editor textarea.vditor-sv")?.value.includes("核对"));
  const src=q.locator("#editor textarea.vditor-sv:visible");
  const box=p.locator("#gitPreview");
  const button=name=>box.getByRole("button",{name,exact:true});
  await p.locator("#sync").click();
  await button("核验同步状态").click();
  await box.getByText("两端一致，已更新核验时间。",{exact:true}).waitFor();
  await p.keyboard.press("Escape");
  await box.waitFor({state:"hidden"});
  record("clean-button");
  for(const stage of ["enumerate","fetch","wait"]){
    await p.locator("#sync").click();
    if(stage==="wait"){
      save(a,N,want[N]=V.N甲);
      await button("只读预览").click();
      await button("同步这些变更").click({timeout:60000});
    }
    await control(stage);
    await button(stage==="wait"?"确认同步":"只读预览").click();
    assert.ok((await control("arrived")).arrived);
    const text=stage+" 正在编辑\n";
    const start=performance.now();
    await src.fill(text);
    while(!read(b,K).equals(Buffer.from(text))&&performance.now()-start<5000)await delay(30);
    assert.deepEqual(read(b,K),Buffer.from(text));
    want[K]=Buffer.from(text);
    const saveMs=Math.round(performance.now()-start);
    const begin=performance.now();
    await button(stage==="wait"?"停止同步":"取消预览").click();
    await button(stage==="wait"?"正在停止…":"只读预览").waitFor();
    const ms=Math.round(performance.now()-begin);
    record(stage,{saveMs,ms});
    await control("resume");
    if(stage!=="wait"){
      // Cancellation returns to the user before the held HTTP call unwinds.
      const until=Date.now()+15000;
      while(true){
        try{await A.status();break;}catch(e){
          if(!String(e).includes("busy")||Date.now()>=until)throw e;
          await delay(80);
        }
      }
    }
    if(stage==="wait"){
      await button("核验并恢复").waitFor({timeout:60000});
      const state=await A.status();
      await A.recover(state.recovery.batch);
    }
    await p.keyboard.press("Escape");
    await box.waitFor({state:"hidden"});
  }
  await apply(B);await apply(A);
}

function peak(pid,bid){
  const ps="$all=Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,PeakWorkingSetSize;"+
    "$ids=@("+pid+","+bid+");for($i=0;$i -lt 5;$i++){$ids+=@($all|Where-Object {$_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids}|ForEach-Object {$_.ProcessId})};"+
    "($all|Where-Object {$_.ProcessId -in $ids}|Measure-Object PeakWorkingSetSize -Sum).Sum";
  const value=Number(execFileSync("powershell.exe",["-NoProfile","-Command",ps],{windowsHide:true,encoding:"utf8"}).trim())/1024;
  assert.ok(value>0);return value;
}
async function throughput({pid,bid,A,B,a,want,approve,audit,timed,record}){
  const full=await timed("full",()=>A.compare(approve));
  assert.equal(full.plan.steps.length,1300);
  await timed("send",()=>apply(A,full,true));
  record("send-peak",{MiB:peak(pid,bid)});
  await timed("receive",async()=>apply(B,await B.compare(approve)));
  record("receive-peak",{MiB:peak(pid,bid)});
  const prior=await audit("full-tree");
  const note=Object.keys(want).find(k=>k.endsWith(".md")),file="_resources/0.txt";
  for(const k of [note,file])save(a,k,want[k]=Buffer.from(want[k]+"!"));
  // Use the same button command with and without edits. If there are changes
  // it must stop at a preview, even on the fully authorized worker.
  const diff=await timed("incremental",()=>A.verifyClean());
  assert.ok(diff.ticket&&!diff.outcome);
  assert.deepEqual(diff.plan.steps.map(s=>s.path).sort(),[note,file].sort());
  await apply(A,diff);await apply(B);
  const current=await audit("incremental-tree");
  assert.deepEqual(Object.keys(current.files).filter(k=>current.files[k]!==prior.files[k]).sort(),[note,file].sort());
  const {outcome:empty}=await timed("empty",()=>A.verifyClean());
  assert.ok(empty?.success&&!empty.again);
  assert.equal(empty.pushed,false);
  assert.equal(empty.head,current.head);
}
for(const name of groups){
  try{await run(name);}catch(e){console.error("FAILED",name,e);process.exitCode=1;}
}
