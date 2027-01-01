// Real Rust worker processes. The parent waits for an explicit stage signal
// and may kill only the child it created. No clock-based fault scheduling.
import assert from "node:assert/strict";
import {writeFileSync,readFileSync,readdirSync,renameSync,unlinkSync,truncateSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {compile,openCase,settle} from "./harness.mjs";
import {F,N,J,K,variants as V,put,hash} from "./fixtures.mjs";
const build=compile();
const U="新增/周报.md",order=[K,U,N],values={[N]:V.N甲,[K]:V.K甲,[U]:V.U};
const read=(ctx,p)=>readFileSync(ctx.dir(p));
const change=(ctx,p,data)=>{
  writeFileSync(ctx.dir(p),data);
  assert.deepEqual(read(ctx,p),data);
};
const profile="PA/progress-R.json",base="PA/verified-R.json";
const state=ctx=>JSON.parse(read(ctx,profile));
const send=async(client,deletes=[])=>client.fill(await client.preview(),undefined,undefined,{updates:true,confirm_deletes:deletes});
const options=(at,index=1)=>({barrier:{at,index}});
const stop=(client,view,at,index,signal,err,extra={})=>client.call({
  action:"fill",token:view.ok.token,updates:true,fault:options(at,index),...extra
},err,signal);
const prepared=async(ctx,b,src,paths=order,deletes=[])=>{
  for(const p of paths){
    if(p===U)put(ctx.dir(src),p,values[p]);else change(ctx,src+"/"+p,values[p]);
  }
  if(src==="B")await send(b,deletes);
};
const check=(ctx,side,files)=>{
  for(const [p,body] of Object.entries(files))assert.deepEqual(read(ctx,side+"/"+p),body,p);
};
async function finish(ctx,a,b,files){
  await send(b);
  const after=await settle(ctx,a,b);
  for(const side of ["A","B","R"]){
    assert.deepEqual(Object.keys(after[side]).sort(),Object.keys(files).sort());
    check(ctx,side,files);
  }
  assert.ok(state(ctx).complete);
  return after;
}
const cases=[];
const run=(id,down,fn)=>cases.push({id,execute:()=>openCase(build,id+"-"+(down?"download":"upload"),async ctx=>{
  await settle(ctx);
  const a=await ctx.connect(),b=await ctx.connect("B");
  await fn({ctx,a,b,down,source:down?"R":"A",target:down?"A":"R",src:down?"B":"A"});
})});
async function restart(ctx,a,b,killed=false){
  if(!killed)await a.close();
  await b.close();
  const left=await ctx.connect(),right=await ctx.connect("B");
  const before=await ctx.snapshot("reboot");
  const view=await left.preview();
  assert.deepEqual(await ctx.snapshot("readback"),before);
  return [left,right,view];
}

for(const down of [false,true]){
  const cuts=[
    ["SY05.1","half",2,"offline","offline",1],
    ["SY05.3","intent",1,"kill",undefined,0],
    ["SY05.3","staged",1,"kill",undefined,0],
    ["SY05.3","committed",1,"kill",undefined,1],
    ["SY05.3","checkpoint",1,"kill",undefined,1],
    ["SY05.4","listing",1,"cancel","cancelled",0],
    ["SY05.4","half",2,"cancel","cancelled",1],
    ["SY05.4","between",1,"cancel","cancelled",1],
    ["SY05.4","final",3,"cancel","cancelled",3],
  ];
  for(const [id,at,index,signal,err,written] of cuts){
    await run(id+"-"+at,down,async({ctx,a,b,src,target})=>{
      await prepared(ctx,b,src);
      // Unmanaged, similarly named user files are outside the transaction.
      const sentinel=".omv-00000000-0000-0000-0000-000000000000.tmp";
      put(ctx.dir(target),sentinel,"保留");
      const before=await ctx.snapshot("ready"),old=state(ctx);
      const plan=await a.preview();
      assert.deepEqual(plan.ok.plan.steps.map(x=>x.path),order);
      assert.ok(plan.ok.plan.steps.every(x=>x.action===(down?"download":"upload")));
      assert.deepEqual(await ctx.snapshot("preview"),before);
      if(at==="listing")await a.call({action:"preview",fault:options(at)},err,signal);
      else await stop(a,plan,at,index,signal,err);
      const stopped=await ctx.snapshot("interrupted");
      assert.deepEqual(stopped[target][sentinel],before[target][sentinel]);
      for(const [i,p] of order.entries()){
        if(i<written)assert.deepEqual(read(ctx,target+"/"+p),values[p]);
        else assert.deepEqual(stopped[target][p],before[target][p]);
      }
      const partial=state(ctx);
      assert.equal(partial.last_success,old.last_success);
      if(at!=="listing"){
        assert.equal(partial.complete,false);
        assert.equal(partial.attempts.length,index);
        assert.deepEqual(partial.attempts.map(a=>a.path),order.slice(0,index));
        if(err)assert.equal(partial.error,err);
      }else assert.deepEqual(before,stopped);
      const [left,right,view]=await restart(ctx,a,b,signal==="kill");
      const progress=view.ok.progress;
      assert.equal(progress.last_success,old.last_success);
      const verified=at==="committed"?written-1:written;
      assert.equal(progress.pending,3-verified);
      if(at==="half")assert.deepEqual(progress.done,[K]);
      if(at==="committed")assert.ok(progress.operations.some(o=>o.path===K&&o.result==="read-back"));
      if(at==="checkpoint")assert.deepEqual(progress.done,[K]);
      const retried=await left.fill(view,undefined,undefined,{updates:true});
      assert.equal(retried.counts[down?"reads":"attempts"]-view.counts[down?"reads":"attempts"],3-written);
      const resumed=await ctx.snapshot("resumed");
      for(const p of order.slice(0,written))assert.deepEqual(resumed[target][p],stopped[target][p]);
      assert.deepEqual(resumed[target][sentinel],before[target][sentinel]);
      if(at==="half"){
        const attempts=state(ctx).attempts.filter(t=>t.path===U);
        assert.deepEqual(attempts.map(t=>t.tries),[1,2]);
        assert.equal(attempts[0].id,attempts[1].id);
      }
      // The controller moves its own sentinel into evidence before convergence.
      renameSync(ctx.dir(target+"/"+sentinel),ctx.dir("evidence/"+sentinel));
      await finish(ctx,left,right,{...F,...values});
    });
  }
}

const review=async(c,decisions,picks={},err)=>{
  const {ok:{token}}=await c.preview();
  return (await c.call({action:"review",token,options:{decisions,picks}},err)).ok;
};
const resolve=(c,v,at)=>c.call({action:"resolve",token:v.token,edits:Object.keys(v.review.edits),
  confirm_deletes:v.review.deletes,fault:at&&options("committed",at)},at?"unknown-result":undefined,at?"lost":undefined);
const revised=Buffer.from("- [x] 复查\n");
const merged=Buffer.from("- [x] 核对与复查\n");

for(const down of [false,true])for(const kind of ["write","delete","copy"])for(const drift of ["same","source","target"]){
  await run("SY05.2-"+kind+"-"+drift,down,async({ctx,a,b,src,source,target})=>{
    const copy=kind==="copy",del=kind==="delete";
    let p=K,selection,picks,versions={...F,...values};
    if(del)unlinkSync(ctx.dir(src+"/"+K));
    if(copy){
      change(ctx,"A/"+N,V.N甲);
      change(ctx,"B/"+N,V.N乙);
      if(!down)await send(b);
    }
    await prepared(ctx,b,src,del?[U,N]:copy?[K,U]:order,del?[K]:[]);
    const before=await ctx.snapshot("prepared"),last=state(ctx).last_success;
    if(copy){
      selection={[N]:down?"keep_local":"keep_remote"};
      picks={[J+"@"+F[J].indexOf("项目")]:down?"local":"remote"};
      const proposal=await review(a,selection,picks);
      p=proposal.review.copies[N].path;
      assert.deepEqual(proposal.review.order,[K,U,p,N]);
      versions[N]=down?V.N甲:V.N乙;
      versions[p]=down?V.N乙:V.N甲;
      await resolve(a,proposal,3);
    }else{
      const v=await a.preview();
      assert.deepEqual(v.ok.plan.steps.map(s=>s.path),del?[U,N,K]:order);
      await stop(a,v,"committed",del?3:1,"lost","unknown-result",{confirm_deletes:del?[K]:[]});
      if(del)delete versions[K];
    }
    const interrupted=await ctx.snapshot("lost");
    assert.equal(state(ctx).last_success,last);
    if(del)assert.ok(!interrupted[target][p]);
    else assert.deepEqual(read(ctx,target+"/"+p),versions[p]);
    assert.deepEqual(interrupted[source],before[source]);
    const [left,right,v]=await restart(ctx,a,b);
    const status=view=>view.ok.progress.operations.find(x=>x.path===p)?.result;
    assert.equal(status(v),"read-back");
    if(drift!=="same"){
      // Controlled out-of-band change after the first readback. The next
      // comparison must not acknowledge the old pair.
      const side=drift==="source"?source:target;
      const changed=copy&&drift==="source"?N:p;
      change(ctx,side+"/"+changed,changed===N?Buffer.from(F[N].toString().replace("原稿","新稿")):revised);
      const altered=await ctx.snapshot("drift");
      const fresh=await left.preview();
      assert.equal(status(fresh),"compare-again");
      if(copy){
        if(drift==="target"){
          await review(left,selection,picks,"copy-changed");
          assert.deepEqual(await ctx.snapshot("rejected"),altered);
          // Preserve the unrelated replacement separately, then resume.
          renameSync(ctx.dir(target+"/"+p),ctx.dir("evidence/external.md"));
          await resolve(left,await review(left,selection,picks));
        }else{
          await resolve(left,await review(left,{[N]:{merge:V.N合.toString()}}));
          versions[N]=V.N合;
        }
      }else{
        assert.equal(fresh.ok.items[K],"conflict");
        await left.fill(fresh,"conflict",undefined,{updates:true});
        assert.deepEqual(await ctx.snapshot("rejected"),altered);
        await resolve(left,await review(left,{[K]:del?"preserve":{merge:merged.toString()}}));
        versions[K]=del?revised:merged;
      }
    }else if(copy){
      const next=await review(left,selection,picks);
      assert.equal(next.review.copies[N].path,p);
      await resolve(left,next);
    }else{
      assert.equal(v.ok.items[K],"align");
      const retry=await left.fill(v,undefined,undefined,{updates:true});
      assert.equal(retry.counts.removals,0);
      assert.equal(retry.counts[down?"reads":"attempts"],del?0:2);
    }
    const resumed=await ctx.snapshot("resumed");
    if(drift==="same"){
      assert.deepEqual(resumed[target][p],interrupted[target][p]);
      assert.equal(state(ctx).attempts.filter(op=>op.path===p&&op.target_local===down).length,1);
    }
    if(del&&drift==="same"&&!down)await send(right,[K]);
    await finish(ctx,left,right,versions);
  });
}

const reasons={auth:["authentication","reauthorize"],denied:["denied","check-permissions"],
  timeout:["timeout","reconnect"],readonly:["read-only","check-permissions"],offline:["offline","reconnect"]};
for(const down of [false,true])for(const signal of Object.keys(reasons)){
  await run("SY05.5-"+signal,down,async({ctx,a,b,src})=>{
    await prepared(ctx,b,src);
    const before=await ctx.snapshot("ready"),last=state(ctx).last_success;
    const [code,next]=reasons[signal];
    const failure=signal==="readonly"
      ?await stop(a,await a.preview(),"intent",1,signal,code)
      :await a.call({action:"preview",fault:options("listing")},code,signal);
    assert.equal(failure.next,next);
    const again=await a.call({action:"preview",fault:options("listing")},"offline","offline");
    assert.equal(again.counts.lists,failure.counts.lists+1);
    assert.equal(again.next,"reconnect");
    for(const key of ["creates","removals","replacements","verified"])assert.equal(again.counts[key],0);
    const blocked=await ctx.snapshot("connection-failed");
    for(const side of ["A","B","R"])assert.deepEqual(blocked[side],before[side]);
    assert.deepEqual(blocked.PA["verified-R.json"],before.PA["verified-R.json"]);
    assert.equal(state(ctx).last_success,last);
    if(signal==="offline")await offlineEditor(ctx);
    else if(down)change(ctx,"A/"+N,V.N甲);
    change(ctx,"B/"+N,V.N乙);
    await send(b);
    const [left,right,v]=await restart(ctx,a,b);
    assert.equal(v.ok.items[N],"conflict");
    assert.equal(v.ok.progress.last_success,last);
    await left.fill(v,"conflict",undefined,{updates:true});
    check(ctx,"A",{[N]:V.N甲});check(ctx,"R",{[N]:V.N乙});
    await resolve(left,await review(left,{[N]:{merge:V.N合.toString()}}));
    await finish(ctx,left,right,{...F,...values,[N]:V.N合});
  });
}

function denyCreation(ctx){
  // Apply a non-inheritable DACL only to the fresh PA itself. icacls also
  // changes the NTFS revision of child files, which tests a different guard.
  const dir=ctx.dir("PA");
  const acl=original=>execFileSync("powershell.exe",["-NoProfile","-Command",`
    $ErrorActionPreference='Stop'
    Add-Type -Name PrivateDirectory -Namespace Test -MemberDefinition '[DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool SetFileSecurity(string path, uint flags, byte[] descriptor);'
    $dir=$env:OMV_PRIVATE_DIR
    $acl=[System.IO.Directory]::GetAccessControl($dir)
    if ($env:OMV_ORIGINAL_DACL) {
      $bytes=[Convert]::FromBase64String($env:OMV_ORIGINAL_DACL)
    } else {
      [Convert]::ToBase64String($acl.GetSecurityDescriptorBinaryForm())
      $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'CreateFiles','Deny'))
      $bytes=$acl.GetSecurityDescriptorBinaryForm()
    }
    if(-not [Test.PrivateDirectory]::SetFileSecurity($dir,4,$bytes)){throw 'DACL'}
  `],{env:{...process.env,OMV_PRIVATE_DIR:dir,OMV_ORIGINAL_DACL:original},encoding:"utf8",windowsHide:true}).trim();
  const saved=acl("");
  assert.match(saved,/^[A-Za-z0-9+/]+=*$/);
  return ()=>acl(saved);
}
for(const down of [false,true])for(const damage of ["baseline","journal","backup","version","private"]){
  await run("SY05.6-"+damage,down,async({ctx,a,b,src})=>{
    await prepared(ctx,b,src);
    const original=await ctx.snapshot("ready");
    await a.fill(await a.preview(),"before-commit","before_commit",{updates:true});
    const op=state(ctx).attempts.at(-1).op;
    const archive="PA/"+op+".backup";
    assert.deepEqual(read(ctx,archive),F[K]);
    const interrupted=await ctx.snapshot("interrupted");
    for(const side of ["A","B","R"])assert.deepEqual(interrupted[side],original[side]);
    if(damage==="private"){
      const proof=await a.preview();
      const restore=denyCreation(ctx);
      try{
        const error=await a.fill(proof,"private-write",undefined,{updates:true});
        assert.equal(error.next,"check-permissions");
        assert.deepEqual(await ctx.snapshot("no-write"),interrupted);
      }finally{restore();}
    }else{
      await a.close();
      if(damage==="baseline")truncateSync(ctx.dir(base),31);
      if(damage==="journal")change(ctx,profile,Buffer.from([0xff,0x00]));
      if(damage==="backup"){
        renameSync(ctx.dir(archive),ctx.dir("evidence/original.backup"));
        put(ctx.dir("PA"),op+".backup",V.K甲);
      }
      if(damage==="version"){
        const value=state(ctx);
        delete value.checksum;
        value.schema++;
        value.checksum=hash(JSON.stringify(value));
        change(ctx,profile,Buffer.from(JSON.stringify(value)));
      }
      a=await ctx.connect();
    }
    // With a healthy baseline a missing local file would propose a remote
    // deletion. Suspicious state must instead behave like a first comparison.
    renameSync(ctx.dir("A/"+K),ctx.dir("evidence/local-todo.md"));
    const saved=await ctx.snapshot("damaged");
    const v=await a.preview();
    assert.equal(v.ok.writable,false);
    assert.ok(v.ok.progress.quarantine);
    assert.deepEqual(v.ok.baseline,{});
    assert.equal(v.ok.items[K],"download");
    assert.ok(!Object.values(v.ok.items).some(action=>action.startsWith("delete")));
    await a.fill(v,"quarantined",undefined,{updates:true,confirm_deletes:[K]});
    await a.call({action:"restore",token:(await a.preview()).ok.token,backup:op},"quarantined");
    assert.deepEqual(await ctx.snapshot("read-only"),saved);
    const local=read(ctx,"A/"+N);
    if(damage==="private")await exportLocal(ctx,local);
    put(ctx.dir("evidence"),"local.md",local);
    assert.deepEqual(read(ctx,"evidence/local.md"),down?F[N]:V.N甲);
    assert.deepEqual(read(ctx,damage==="backup"?"evidence/original.backup":archive),F[K]);
    const rebind=await a.preview();
    await a.call({action:"rebind",token:rebind.ok.token});
    const quarantined=readdirSync(ctx.dir("PA")).filter(k=>k.endsWith(".quarantine")).map(k=>hash(read(ctx,"PA/"+k)));
    assert.deepEqual(quarantined.sort(),["verified-R.json","progress-R.json"].map(k=>saved.PA[k].sha256).sort());
    await a.close();
    a=await ctx.connect();
    const empty=await a.preview();
    assert.deepEqual(empty.ok.baseline,{});
    assert.equal(empty.ok.writable,true);
    assert.deepEqual(empty.ok.items,v.ok.items);
    await resolve(a,await review(a,{[N]:{merge:V.N甲.toString()}}));
    await finish(ctx,a,b,{...F,...values,[K]:down?V.K甲:F[K]});
  });
}

import {runDesktop} from "../desktop.mjs";
import {pick,register,select,menu,click} from "../m2/stage24.mjs";
async function offlineEditor(ctx){
  process.env.M0_TEST_EXE=build.regular;
  const external=[];
  const open=async(page,context)=>{
    const check=name=>{
      const url=new URL(name);
      if(["http:","https:"].includes(url.protocol)&&!["http://tauri.localhost","http://ipc.localhost"].includes(url.origin))external.push(url.hostname);
    };
    context.on("request",req=>check(req.url()));
    for(const name of await page.evaluate(()=>performance.getEntriesByType("resource").map(e=>e.name)))check(name);
    await pick(page);
    await select(page,N);
    await page.locator('#editor [data-view=sv]').click();
    await page.waitForFunction(()=>document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s.get("workspace").active?.ready);
    return page.locator("#editor textarea.vditor-sv");
  };
  const source=v=>v.toString().slice(1).replaceAll("\r\n","\n");
  await runDesktop(async(page,context)=>{
    const editor=await open(page,context);
    // Two real local saves while the simulated service remains unavailable.
    for(const bytes of [V.N合,V.N甲]){
      await editor.fill(source(bytes));
      await page.locator(".current .dot").waitFor();
      await page.keyboard.press("Control+s");
      await page.locator("#state").getByText("已保存",{exact:true}).waitFor();
      check(ctx,"A",{[N]:bytes});
    }
  },{prepare:dir=>register(dir,{a:ctx.dir("A")}),replacedImage:/^http:\/\/tauri\.localhost\/_attachments\/[^/]+\.png$/,
    afterRestart:async(page,context)=>{
      const editor=await open(page,context);
      assert.equal(await editor.inputValue(),source(V.N甲));
      check(ctx,"A",{[N]:V.N甲});
    }
  });
  assert.deepEqual(external,[]);
  ctx.save("offline",{sha256:hash(read(ctx,"A/"+N)),external});
}
async function exportLocal(ctx,expected){
  process.env.M0_TEST_EXE=build.regular;
  await runDesktop(async page=>{
    await pick(page);
    await page.evaluate(()=>{
      const core=window.__TAURI__.core;
      window.__TAURI__.core={...core,invoke:async(cmd,args,...rest)=>{
        if(cmd==="save_copy"){window.exported=args.text;return {name:"local.md"};}
        return core.invoke(cmd,args,...rest);
      }};
    });
    await select(page,N);
    await page.waitForFunction(()=>document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s.get("workspace").active?.ready);
    await page.locator('#editor [title="更多操作"]').click();
    await menu(page,"导出");
    await click(page,"#formats","Markdown");
    await page.waitForFunction(()=>typeof window.exported==="string");
    const payload=Buffer.from(await page.evaluate(()=>window.exported));
    assert.deepEqual(payload,expected);
    put(ctx.dir("evidence"),"desktop.md",payload);
    assert.deepEqual(read(ctx,"evidence/desktop.md"),expected);
  },{prepare:dir=>register(dir,{a:ctx.dir("A")}),replacedImage:/^http:\/\/tauri\.localhost\/_attachments\/[^/]+\.png$/});
}

// Run independent roots concurrently. Each pair has its own two processes,
// private storage, writer lock and fake endpoint.
const desktop=c=>/-(offline|private)$/.test(c.id);
const work=cases.filter(c=>!desktop(c));
async function worker(){
  while(work.length)await work.shift().execute();
}
await Promise.all(Array.from({length:4},worker));
for(const c of cases.filter(desktop))await c.execute();
console.log("SY05.1–SY05.6 OK");
