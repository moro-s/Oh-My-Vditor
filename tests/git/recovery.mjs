// GT06. Only new, disposable A/B worktrees and a protected loopback R.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {setTimeout as delay} from "node:timers/promises";
import {join} from "node:path";
import {readFile,writeFile,unlink,readdir} from "node:fs/promises";
import {denyCreation} from "../sync/deny-creation.mjs";
import {compile} from "../sync/harness.mjs";
import {F,N,K,T,variants as v,hash} from "../sync/fixtures.mjs";
import {runDesktop} from "../desktop.mjs";
import {invoke,register,select,pick} from "../m2/stage24.mjs";
import {connect,resume} from "./session.mjs";

const groups=["cut","remote","files","cancel","workspace","access","initial"];
const selected=process.env.OMV_GT06?.split(",")??groups;
assert.ok(selected.every(s=>groups.includes(s)));
const {worker}=compile();
const save=(dir,path,bytes)=>writeFile(join(dir,path),bytes);
async function apply(api,initial=false){
  const v=await api.compare();
  assert.ok(v.writable,JSON.stringify([v.blocked,v.review.pending]));
  const result=(await api.apply(v.ticket,initial,"同步测试笔记")).outcome;
  assert.ok(result.success);
  return result;
}
async function logged(group){
  try{await run(group);console.log("PASS",group);}
  catch(e){console.error("FAILED",group,e);process.exitCode=1;}
}
for(const group of selected)await logged(group);

async function run(group){
  console.log("start",group);
  const server=spawn("python",["-X","utf8","-B","-u","tests/git/binding.py","transfer"],{stdio:["pipe","pipe","inherit"],windowsHide:true});
  const done=once(server,"exit"),stream=createInterface({input:server.stdout})[Symbol.asyncIterator]();
  const control=async cmd=>{
    server.stdin.write(cmd+"\n");
    const row=await stream.next();
    if(row.done)throw Error("fixture exited");
    return JSON.parse(row.value);
  };
  const seed=Object.fromEntries(Object.entries(F).map(([p,b])=>[p,b.toString("base64")]));
  const {root,url,ca,secret}=await control(JSON.stringify({seed,format:"sha1"}));
  const a=join(root,"A"),b=join(root,"B"),prepare=dir=>register(dir,{a,b});
  const args=["--ignored","--exact","library::dav::tests::dav02_desktop_worker","--nocapture"];
  Object.assign(process.env,{OMV_GT06:group,OMV_TEST_DAV_CA:ca,OMV_GT04_HOME:root,OMV_GT04_URL:url,M0_TEST_EXE:worker});
  const want={...F};
  async function audit(){
    const result=await control("R");
    assert.deepEqual(result.files,Object.fromEntries(Object.entries(want).map(([p,b])=>[p,hash(b)])));
    for(const name of ["A","B"])assert.deepEqual(await control(name),result);
    console.log("verified",group,result.history[0],result.tree);
    return result;
  }

  const fault=join(root,"fault"),reached=join(root,"reached");
  const arm=async name=>{
    await unlink(reached).catch(e=>{if(e.code!=="ENOENT")throw e;});
    await writeFile(fault,name,{flag:"wx"});
  };
  const release=()=>unlink(fault);
  const wait=async(name,result)=>{
    const start=Date.now();
    while(Date.now()-start<60000){
      if(await readFile(reached,"utf8").catch(()=>"")===name)return;
      const early=await Promise.race([result,delay(80,null)]);
      if(early)throw Error(name+" ended early: "+early);
    }
    throw Error(name+" not reached");
  };
  let workspace;
  const evidence=async A=>{
    const status=await A.status();
    assert.ok(status.pending&&status.recovery);
    return status.recovery;
  };
  const settle=async(A,B)=>{
    const prior=await control("status");
    for(let i=0;i<2;i++)await Promise.all([A,B].map(async api=>{
      const view=await api.compare();
      assert.deepEqual(view.plan.steps,[]);
      const result=(await api.apply(view.ticket)).outcome;
      assert.equal(result.head,prior.head);
      assert.deepEqual([result.again,result.pushed,result.downloads,result.removed],[false,false,{},[]]);
    }));
    assert.deepEqual(await control("status"),prior);
    await audit();
    console.log("stable x4",group,prior.pushes.length,"accepted");
  };
  let completed=false;
  try{
    await runDesktop(async(q,context,id)=>{
      let B;
      const cuts=["fetch","before-candidate","candidate","before-push","abort","file","checkpoint"];
      const open=async(p,pid)=>connect(p,pid,a,secret);
      let before,last,lastSuccess;
      const round=idx=>async(p,ctx,pid)=>{
        const A=await open(p,pid);
        let interrupt=false;
        try{
          if(idx===0){
            if(group==="initial"){
              // First local commit installed, no checkpoint yet. An external edit
              // must not invalidate the original credential slot or get overwritten.
              const view=await A.compare();
              await arm("fail-checkpoint");
              try{await assert.rejects(A.apply(view.ticket,true),/fixture/);}finally{await release();}
              const j=await evidence(A);
              assert.equal(j.phase,"local");
              await save(a,K,want[K]=v.K甲);
              await assert.rejects(A.recover(j.batch),/external/);
              await assert.rejects(A.recover(j.batch,true),/again/);
              const retry=await A.compare();
              assert.ok(retry.plan.steps.some(s=>s.path===K&&s.reason==="external_edit"));
              const resolved=await A.review(retry.ticket,{decisions:{[K]:"local"}});
              await A.apply(resolved.ticket);
              assert.equal((await control("status")).pushes.length,2);
            }else await apply(A,true);
            B=await connect(q,id,b,secret);
            await apply(B);
          }
          if(group!=="cut"){
            if(group!=="initial")await exercise({group,p,A,B,root,a,b,want,control,workspace,arm,release,wait,evidence});
            await settle(A,B);
            return;
          }
          if(idx>0){
            const state=await A.status();
            assert.equal(state.last,lastSuccess);
            if(last==="before-push"){
              await assert.rejects(A.recover((await evidence(A)).batch),/again/);
            }else if(last==="abort"||last==="checkpoint"){
              const j=await evidence(A);
              assert.equal(j.phase,last==="abort"?"sending":"local");
              const result=(await A.recover(j.batch)).outcome;
              assert.ok(!result.pushed&&!result.again);
              assert.equal(result.head,(await control("status")).head);
            }else assert.equal(state.pending,false);
            const accepted=["abort","checkpoint"].includes(last);
            const status=await control("status");
            assert.equal(status.pushes.length,before.pushes.length+Number(accepted));
            if(!accepted)assert.equal(status.head,before.head);
            if(!accepted)await apply(A);
            await apply(B);
            assert.equal((await control("status")).pushes.length,before.pushes.length+1);
            await audit();
            console.log("restarted",last);
          }
          if(idx===cuts.length){await settle(A,B);return;}
          last=cuts[idx];
          if(last==="file"){
            await save(b,K,want[K]=v.K甲);
            await save(b,T,want[T]=Buffer.from("附件更新"));
            await apply(B);
          }
          await save(a,N,want[N]=Buffer.from(v.N甲+" "+idx));
          const view=await A.compare();
          lastSuccess=(await A.status()).last;
          before=await control("status");
          if(last==="fetch"||last==="abort"){
            if(last==="fetch")await save(root,"abort-fetch","1");
            await control(last);
          }else await arm(last);
          const op=A.apply(view.ticket).then(()=>"unexpected success",String);
          if(last==="fetch"||last==="abort"){
            assert.ok((await control("arrived")).arrived);
          }else await wait(last,op);
          console.log("terminating worker at",last);
          // Returning from this callback lets runDesktop terminate only its
          // own worker, while the operation is still blocked at the boundary.
          interrupt=true;
        }finally{
          if(!interrupt)await A.disconnect().catch(e=>{console.error('disconnect',String(e));process.exitCode=1;});
        }
      };
      try{
        await runDesktop(round(0),{args,prepare:async dir=>{workspace=dir;await prepare(dir);},
          beforeRestart:async()=>{
            if(last==="fetch"||last==="abort")await control("resume");
            else await release();
          },afterRestart:group==="cut"?cuts.map((_,i)=>round(i+1)):undefined});
      }finally{if(B)await B.disconnect();}
    },{prepare,args});
    completed=true;
  }finally{
    try{
      const final=await control("finish");
      assert.equal(final.rejections.length,0);
    }catch(e){if(completed)throw e;console.error("fixture cleanup",group);}
    finally{server.stdin.end();const [exit]=await done;if(completed)assert.equal(exit,0);}
  }
}

async function exercise({group,p,A,B,root,a,b,want,control,workspace,arm,release,wait,evidence}){
  const pending=async api=>{
    const v=await api.compare();
    await control("lost");
    await assert.rejects(api.apply(v.ticket),/pending/);
    return evidence(api);
  };
  if(group==="remote"){
    await save(a,N,want[N]=v.N甲);
    const first=await A.compare();
    await control("unreceived");
    await assert.rejects(A.apply(first.ticket),/pending/);
    const old=await evidence(A);
    await assert.rejects(A.recover(old.batch),/again/);
    assert.equal((await A.status()).pending,false);
    assert.equal((await control("status")).pushes.length,1);
    const previous=(await A.status()).last;
    const j=await pending(A);
    await assert.rejects(A.disconnect(),/pending/);
    await assert.rejects(A.recheck(),/pending/);
    for(const [mode,error] of [["offline",/offline|response|timeout/],["revoked",/denied/],["other-line",/unreachable/]]){
      await control(mode);
      await assert.rejects(A.recover(j.batch),error);
      const s=await A.status();
      assert.equal(s.recovery.batch,j.batch);
      assert.equal(s.last,previous);
      await control(mode==="other-line"?"original-line":"normal");
      console.log("retained",mode);
    }
    const candidate=(await control("status")).head;
    const advanced=await control("note-now");
    const r=(await A.recover(j.batch)).outcome;
    assert.deepEqual([r.head,r.again,r.pushed],[candidate,true,false]);
    assert.equal((await A.status()).last,previous);
    assert.deepEqual(await readFile(join(a,N)),want[N]);
    const diff=await A.compare();
    assert.equal(diff.remote,advanced.head);
    assert.deepEqual(diff.plan.steps.map(s=>[s.path,s.action]),[[N,"download"]]);
    want[N]=Buffer.from(want[N]+" C");
    assert.equal((await A.apply(diff.ticket)).outcome.pushed,false);
    await apply(B);
    assert.equal((await control("status")).pushes.length,2);
    return;
  }
  if(group==="files"){
    await save(b,K,want[K]=v.K甲);
    await apply(B);
    await save(a,N,want[N]=v.N乙);
    const before=await control("status");
    const initial=await readFile(join(a,".git/index"));
    for(const site of ["space","index","branch"]){
      const view=await A.compare();
      await arm("fail-"+site);
      try{await assert.rejects(A.apply(view.ticket),/fixture/);}finally{await release();}
      assert.deepEqual(await control("status"),before);
      assert.deepEqual(await readFile(join(a,K)),F[K]);
      assert.deepEqual(await readFile(join(a,".git/index")),initial);
      console.log("rollback",site);
    }
    const lock=await A.compare();
    await writeFile(join(a,".git/index.lock"),"other",{flag:"wx"});
    try{await assert.rejects(A.apply(lock.ticket),/locked/);}finally{await unlink(join(a,".git/index.lock"));}
    const accepted=await pending(A);
    const dir=join(workspace,"git-batch-"+accepted.batch);
    const files=await readdir(dir);
    let original;
    for(const name of files){
      if((await readFile(join(dir,name))).equals(F[K]))original=name;
    }
    assert.ok(original);
    for(const [name,error] of [["intent.json",/journal/],[original,/backup/],["candidate.pack",/backup/]]){
      const path=join(dir,name),data=await readFile(path);
      await save(dir,name,"damaged");
      try{await assert.rejects(A.recover(accepted.batch),error);}finally{await writeFile(path,data);}
      assert.deepEqual(await readFile(join(a,K)),F[K]);
      console.log("stopped",error.source);
    }
    const external=Buffer.from("新改稿\n");
    await save(a,K,external);
    await assert.rejects(A.recover(accepted.batch),/external/);
    await assert.rejects(A.recover(accepted.batch,true),/again/);
    assert.deepEqual(await readFile(join(a,K)),external);
    const view=await A.compare();
    assert.ok(view.plan.steps.some(s=>s.path===K&&s.reason==="external_edit"));
    const reviewed=await A.review(view.ticket,{decisions:{[K]:"local"}});
    await A.apply(reviewed.ticket);want[K]=external;
    await apply(B);
    return;
  }
  if(group==="cancel"){
    await save(a,N,want[N]=v.N乙);
    for(const stage of ["fetch","wait","verified"]){
      if(stage==="verified")await save(a,K,want[K]=v.K甲);
      const v0=await A.compare();
      if(stage==="verified")await arm(stage);else await control(stage);
      const op=A.apply(v0.ticket).then(()=>"success",String);
      if(stage==="verified")await wait(stage,op);else assert.ok((await control("arrived")).arrived);
      await assert.rejects(invoke(p)("close_library",{epoch:A.epoch}),/正在检查|同步/);
      await A.cancel();
      if(stage==="verified")await release();else await control("resume");
      assert.match(await op,/cancelled/);
      const s=await A.status();
      if(stage==="fetch")assert.equal(s.pending,false);
      else{
        assert.equal(s.recovery.phase,stage==="wait"?"sending":"remote");
        await A.recover(s.recovery.batch);
      }
      assert.equal((await readdir(join(a,".git"))).filter(n=>n.endsWith(".lock")).length,0);
      console.log("cancelled",stage);
    }
    await apply(B);
    return;
  }
  if(group==="workspace")return workspaceChecks(p,A,B,a,b,want,control);
  if(group==="access"){
    await save(b,K,want[K]=v.K甲);
    await apply(B);
    const before=await control("status");
    const state=await A.compare();
    const locker=spawn("powershell.exe",["-NoProfile","-NonInteractive","-Command",
      "$ErrorActionPreference='Stop'; $f=[IO.File]::Open($env:OMV_TEST_NOTE,'Open','Read','None'); try{[Console]::WriteLine('locked');[Console]::ReadLine()}finally{$f.Dispose()}"],
      {windowsHide:true,env:{...process.env,OMV_TEST_NOTE:join(a,K)},stdio:["pipe","pipe","inherit"]});
    const exited=once(locker,"exit");
    try{
      const line=await createInterface({input:locker.stdout})[Symbol.asyncIterator]().next();
      assert.equal(line.value,"locked");
      await assert.rejects(A.apply(state.ticket),/unreadable|source|read|changed|busy/);
    }finally{locker.stdin.end("done\n");assert.equal((await exited)[0],0);}
    const preview=await A.compare();
    const restore=denyCreation({dir:()=>join(a,".git")});
    try{await assert.rejects(A.apply(preview.ticket),/locked|stale|repository/);}finally{restore();}
    assert.deepEqual(await readFile(join(a,K)),F[K]);
    assert.deepEqual(await control("status"),before);
    console.log("exclusive file and denied creation preserved originals");
    await apply(A);
    return;
  }
  throw Error("unknown group");
}

async function workspaceChecks(p,A,B,a,b,want,control){
  const initial=await control("status");
  await p.evaluate(()=>{
    const stores=document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s;
    const w=stores.get("workspace");
    w.options.auto=false;
    w.options.mode="sv";
    window.fixture={w,books:stores.get("books"),calls:[]};
    const core=window.__TAURI__.core;
    window.__TAURI__.core={...core,invoke:async(cmd,args,...rest)=>{
      if(cmd==="git_preview")fixture.calls.push(args.command.action);
      if(cmd==="library_io"&&args.request.action==="save_document"&&fixture.hold)
        await new Promise(resolve=>{fixture.release=resolve;});
      return core.invoke(cmd,args,...rest);
    }};
  });
  const src=p.locator("#editor textarea.vditor-sv:visible");
  const box=p.locator("#gitPreview");
  const button=text=>box.getByText(text,{exact:true});
  const open=async()=>{
    await p.locator("#sync").click();
    await button("只读预览").click();
  };
  const blocked=async text=>{
    await open();
    await button(text).waitFor();
    console.log("blocked",text);
    await p.keyboard.press("Escape");
    await box.waitFor({state:"hidden"});
    assert.deepEqual(await control("status"),initial);
  };
  await select(p,K);await src.fill("临时输入");
  await blocked("请先保存所有改动。");
  await select(p,N);
  await blocked("请先保存所有改动。");
  assert.ok(await p.evaluate(()=>fixture.w.notes.some(n=>n.draft.text.includes("临时输入"))));
  await select(p,K);await src.fill(F[K].toString());
  await p.evaluate(async()=>{const w=fixture.w;await w.channel(w.active).flush("checkpoint");});
  await src.evaluate(el=>el.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true})));
  await blocked("请先完成选词。");
  await src.evaluate(el=>el.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true})));
  await p.evaluate(()=>{fixture.w.active.recovered=true;});
  await blocked("请先处理冲突、恢复稿或未完成的导入。");
  await p.evaluate(()=>{fixture.w.active.recovered=false;});
  const key=await p.evaluate(async()=>{
    const w=fixture.w,n=w.active,key=crypto.randomUUID();
    await window.__TAURI__.core.invoke("library_io",{epoch:w.book,request:{action:"checkpoint",key,
      document:n.key,name:n.name,text:n.saved+"恢复草稿",base:n.saved,review:false}});
    return key;
  });
  await blocked("请先处理恢复草稿。");
  assert.ok(await p.evaluate(async key=>{
    const w=fixture.w;
    const found=(await w.catalog()).drafts.some(d=>d.key===key&&d.text.endsWith("恢复草稿"));
    await window.__TAURI__.core.invoke("library_io",{epoch:w.book,request:{action:"discard_draft",key}});
    return found;
  },key));
  assert.ok(!await p.evaluate(()=>fixture.calls.includes("compare")));
  console.log("blocked active/background, composition, recovered buffer and independent checkpoint");
  await src.fill(v.K甲.toString());
  await p.evaluate(()=>{fixture.hold=true;fixture.saved=fixture.w.channel(fixture.w.active).flush("save");});
  await p.waitForFunction(()=>!!fixture.release);
  await open();
  await delay(350);
  assert.ok(!await p.evaluate(()=>fixture.calls.includes("compare")));
  await p.evaluate(()=>{fixture.hold=false;fixture.release();return fixture.saved;});
  await button("同步这些变更").click({timeout:60000});
  const subject=box.locator(".subject input");
  await subject.waitFor();
  assert.ok(await subject.evaluate(el=>el===document.activeElement));
  await button("返回预览").click();
  assert.ok(await button("同步这些变更").evaluate(el=>el===document.activeElement));
  await button("同步这些变更").click();
  await subject.fill("同步队列检查");
  await subject.evaluate(el=>{
    el.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true}));
    for(const key of ["Escape","Enter"," "])el.dispatchEvent(new KeyboardEvent("keydown",{key,isComposing:true,bubbles:true}));
    if(el.closest("dialog").dispatchEvent(new Event("cancel",{cancelable:true})))throw Error("IME cancel leaked");
    el.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true}));
  });
  assert.equal(await subject.inputValue(),"同步队列检查");
  await control("lost");
  await button("确认同步").click();
  await button("核验并恢复").waitFor({timeout:60000});
  assert.ok((await A.status()).pending);
  await button("核验并恢复").click();
  await p.waitForFunction(()=>!document.querySelector("#gitPreview button")?.textContent.includes("核验并恢复")&&!fixture.w.busy&&!!document.querySelector("#gitPreview button"),null,{timeout:60000});
  assert.ok((await control("R")).message.endsWith("|同步队列检查"));
  assert.deepEqual(await readFile(join(a,K)),v.K甲);
  want[K]=v.K甲;
  await p.keyboard.press("Escape");
  await apply(B);
  // A rescan may have rotated the capability. A stale callback must never
  // obtain access to the new workspace, even after returning to the old one.
  const fresh=await resume(p,a);
  Object.assign(A,fresh);
  const stale=await A.compare();
  const old=A.apply;
  await pick(p,b);
  await assert.rejects(old(stale.ticket),/stale|过期/);
  Object.assign(A,await resume(p,a));
  console.log("verified queue, custom subject, recovery UI and epoch guard");
}
