// DAV05 only. Real F upload and independent B download for every variant.
import assert from "node:assert/strict";
import {readFileSync,writeFileSync,renameSync,existsSync} from "node:fs";
import {denyCreation} from "../sync/deny-creation.mjs";
import {checkLinks,indexFailure} from "./recovery-desktop.mjs";
import {setTimeout as wait} from "node:timers/promises";
import {F,N,K,J,P,variants as V,content,hash} from "../sync/fixtures.mjs";
const {example,suite,writes,digest}=await import("./transfer-fixture.mjs?recovery");
const del=path=>({approval:{updates:true,confirm_deletes:[path]}});
const recover=async(a,status)=>{
  const r=await a.call({action:"recover"});
  assert.equal(r.status,status,JSON.stringify(r));
};
const restart=async(a,connect)=>{await a.kill();return connect(a.side);};
const review=async(a,v,decisions={},picks={})=>{
  const r=await a.call({action:"review",token:v.token,choices:{decisions,picks}});
  assert.ok(r.token,JSON.stringify(r));
  return r;
};
async function matrix(){
  const codes={401:"auth",403:"denied",409:"parent",412:"changed",423:"locked",
    429:"later",503:"later",507:"space",offline:"offline",timeout:"timeout",disk:"no-space"};
  for(const down of [false,true])for(const [kind,error] of Object.entries(codes)){
    await example("5-"+(down?"down":"up")+"-"+kind,async({a,b,remote,fault,local})=>{
      const src=down?b:a;
      src.write(K,V.K甲);
      if(down)await b.sync();
      const v=await a.preview(),r=await remote(),state=a.state(),before=await local("A");
      const disk=kind==="disk",method=down?"GET":"PUT";
      if(!disk)await fault(Number(kind)?"status-"+kind:kind,method,K);
      const result=await a.confirm(v,{error,...(disk?{pause:{at:down?"stage":"backup",path:K},inject:()=>"stage-error"}:{})});
      assert.ok(result.next&&result.verified===0);
      const after=await remote();
      assert.deepEqual(after.files,r.files);
      assert.deepEqual(writes(after),writes(r));
      assert.deepEqual(await local("A"),before);
      assert.equal(a.state().success,state.success);
      assert.deepEqual(a.state().base,state.base);
      if(!disk)assert.equal(after.events.slice(r.events.length).filter(e=>e[5]).length,1);
      await fault("off","none","");
      if(a.state().pending)await recover(a,"reconfirm");
      await a.confirm(v,{error:"stale"});
      const fresh=await a.preview();
      assert.notEqual(fresh.token,v.token);
      await a.confirm(fresh);
      await b.sync();
      assert.deepEqual(a.read(K),V.K甲);
      assert.deepEqual(b.read(K),V.K甲);
    });
  }
}
async function uncertain(){
  for(const remove of [false,true])for(const outcome of ["old","done","third","source"]){
    await example("3-"+(remove?"delete":"put")+"-"+outcome,async({a,b,remote,third,fault,connect})=>{
      const path=K;
      if(remove)a.remove(path);else a.write(path,V.K甲);
      const v=await a.preview(),before=await remote(),op=remove?"DELETE":"PUT";
      await fault(outcome==="old"?"drop-before":"drop-after",op,path);
      const res=await a.confirm(v,{...(remove?del(path):{}),error:"offline"});
      assert.equal(res.verified,0);
      assert.equal(a.state().pending.path,path);
      const sent=await remote();
      assert.equal(sent.events.slice(before.events.length).filter(e=>e[0]===op).length,1);
      assert.equal(writes(sent).length-writes(before).length,outcome==="old"?0:1);
      assert.deepEqual(content(sent.files)[path],outcome==="old"?digest(F[path]):remove?undefined:digest(V.K甲));
      await fault("off","none","");
      if(outcome==="third"){
        await third(remove?"PUT":"replace",path,V.U乙);
        await wait(2100);
      }else if(outcome==="source"){
        if(remove)a.add(path,V.U);else a.write(path,V.U);
      }
      a=await restart(a,connect);
      const prior=await remote();
      await a.preview("pending");
      await recover(a,outcome==="old"?"reconfirm":outcome==="done"?"verified":"conflict");
      const plan=await a.preview();
      assert.deepEqual(writes(await remote()),writes(prior));
      if(outcome==="old"){
        assert.equal(plan.items[path],remove?"delete_remote":"upload");
        await a.confirm(plan,remove?del(path):{});
      }else if(outcome==="done"){
        assert.deepEqual(plan.items,{});
        assert.equal(a.state().pending,null);
      }else{
        assert.equal(plan.items[path],"conflict");
        const resolved=await review(a,plan,{[path]:remove?"preserve":outcome==="source"?"local":"remote"});
        assert.ok(resolved.writable);
        await a.confirm(resolved);
        assert.deepEqual(a.read(path),outcome==="third"?V.U乙:V.U);
      }
      await b.sync(remove&&["old","done"].includes(outcome)?del(path):{});
      if(["old","done"].includes(outcome))assert.equal(writes(await remote()).length-writes(before).length,1);
      return {a};
    });
  }
}
async function breaks(){
  for(const kill of [false,true])for(const stage of ["listing","half","between","readback","final"]){
    await example("4-"+(kill?"kill":"cancel")+"-"+stage,async({a,b,fault,remote,connect})=>{
      a.write(K,V.K甲);
      if(stage==="between")a.write(N,V.N甲);
      const state=a.state(),before=await remote();
      const token=stage==="listing"?null:(await a.preview()).token;
      if(["listing","half"].includes(stage)){
        await fault("hold",token?"PUT":"PROPFIND",token?K:"");
        const live=a.call({action:"interruptible",token}).catch(e=>({error:e.message}));
        const held=await remote({wait:true});
        assert.equal(held.events.at(-1)[5],"hold");
        if(token)assert.equal(held.events.at(-1)[3],Math.floor(V.K甲.length/2));
        const lock=await connect("A");
        await lock.preview("busy");
        if(kill){
          await a.kill();
          assert.match((await live).error,/exit/);
        }else{
          const signal=a.signal("cancel");
          assert.equal((await live).error,"cancelled");
          await signal;
        }
        await fault("off","none","");
      }else{
        const r=await a.call({action:"confirm",token,approval:{updates:true},pause:{at:stage,path:stage==="final"?"":stage==="between"?N:K}});
        assert.equal(r.pause,stage,JSON.stringify(r));
        if(kill)await a.kill();else assert.equal((await a.call("cancel")).error,"cancelled");
      }
      const mid=await remote(),count=writes(mid).length-writes(before).length;
      assert.equal(count,["listing","half"].includes(stage)?0:1);
      assert.equal(a.state().success,state.success);
      if(!kill)await a.kill();
      a=await connect("A");
      if(stage==="half"||stage==="readback"){
        await a.preview("pending");
        await recover(a,stage==="half"?"reconfirm":"verified");
      }
      assert.deepEqual(writes(await remote()),writes(mid));
      const tail=await a.sync();
      assert.equal(tail.verified,(stage==="between"?2:1)-count);
      await b.sync();
      assert.deepEqual(b.read(K),V.K甲);
      assert.equal(writes(await remote()).length-writes(before).length,stage==="between"?2:1);
      return {a};
    });
  }
}
async function resolveReview(a,v,decisions){
  const r=await review(a,v,decisions);
  if(r.writable)return r;
  const picks=Object.fromEntries(r.pending.map(k=>[k,k.includes("(冲突-远端-")?"remote":"local"]));
  const ready=await review(a,r,decisions,picks);
  assert.ok(ready.writable);
  return ready;
}
async function conflicts(){
  for(const choice of ["both_local","both_remote","local","remote","merge","cancel","drift","copy-lost","images"]){
    await example(choice==="images"?"2-images":"1-"+choice,async({a,b,connect,local,remote,third,fault,root,trace})=>{
      const images=choice==="images";
      if(images){a.write(P,V.green);b.write(P,V.blue);}
      a.write(N,V.N甲);b.write(N,V.N乙);
      await b.sync();
      const initial=await local("A"),r=await remote(),state=a.state();
      let v=await a.preview();
      const inspect=await review(a,v);
      assert.equal(inspect.conflicts[N].local,V.N甲.toString());
      assert.equal(inspect.conflicts[N].remote,V.N乙.toString());
      assert.equal(inspect.copies[N][0],"remote");
      assert.equal(inspect.writable,false);
      const merge={merge:V.N合.toString().replaceAll("\r\n","\n").slice(1)+"\n"};
      const decisions={[N]:["cancel","merge","drift"].includes(choice)?merge:
        ["images","copy-lost"].includes(choice)?"both_local":choice};
      if(images){
        decisions[P]="both_local";
        assert.equal(inspect.conflicts[P].local,undefined);
        assert.equal(inspect.conflicts[P].versions.remote.sha256,hash(V.blue));
        assert.equal(inspect.pending.filter(k=>k.includes("@")).length,3);
      }
      let ready=await resolveReview(a,inspect,decisions);
      assert.deepEqual(writes(await remote()),writes(r));
      assert.deepEqual(await local("A"),initial);
      assert.deepEqual(a.state(),state);
      if(choice==="cancel"||choice==="drift"){
        if(choice==="cancel")await a.call({action:"cancel"});
        else {await third("replace",N,V.U);await wait(2100);}
        const after=await remote();
        await a.confirm(ready,{error:"stale"});
        assert.deepEqual(writes(await remote()),writes(after));
        assert.deepEqual(await local("A"),initial);
        assert.deepEqual(a.state(),state);
        ready=await resolveReview(a,await a.preview(),decisions);
      }
      if(choice==="copy-lost"){
        const copy=ready.copies[N][1];
        await fault("drop-after","PUT",copy);
        await a.confirm(ready,{error:"offline"});
        await fault("off","none","");
        a=await restart(a,connect);
        await recover(a,"verified");
        ready=await a.preview();
        assert.ok(ready.resume);
      }
      await a.confirm(ready);
      await b.sync();
      const winner=["remote","both_remote"].includes(choice)?V.N乙:decisions[N].merge?V.N合:V.N甲;
      const files=content((await remote()).files);
      assert.equal(Object.keys(files).length,5+Object.keys(inspect.copies).length*(choice.startsWith("both")||images||choice==="copy-lost"?1:0));
      for(const c of [a,b]){
        assert.deepEqual(c.read(N),winner);
        const expectedLink=choice==="both_remote"?Buffer.from(F[J].toString().replace("会议.md",
          ready.copies[N][1].split("/").at(-1).replaceAll(" ","%20").replace("(","%28").replace(")","%29"))):F[J];
        assert.deepEqual(c.read(J),expectedLink);
        if(choice.startsWith("both")||images||choice==="copy-lost"){
          const copy=choice==="copy-lost"?inspect.copies[N][1]:ready.copies[N][1];
          if(!images)assert.deepEqual(c.read(copy),choice==="both_remote"?V.N甲:V.N乙);
          else {
            const img=ready.copies[P][1];
            const dest=img.split("/").at(-1).replaceAll(" ","%20").replace("(","%28").replace(")","%29");
            assert.deepEqual(c.read(copy),Buffer.from(V.N乙.toString().replace("图.png",dest)));
            assert.deepEqual(c.read(P),V.green);assert.deepEqual(c.read(img),V.blue);
          }
        }
      }
      if(images)await checkLinks(root,ready.copies[N][1],trace);
      if(decisions[N].merge){
        for(const old of [V.N甲,choice==="drift"?V.U:V.N乙])assert.ok(a.backups().some(v=>v.equals(old)));
      }
      return {a};
    });
  }
  for(const down of [false,true]){
    await example("2-delete-"+(down?"local":"remote"),async({a,b})=>{
      if(down){a.remove(N);b.write(N,V.N乙);}else{b.remove(N);a.write(N,V.N甲);}
      await b.sync(down?{}:del(N));
      const r=await resolveReview(a,await a.preview(),{[N]:"preserve"});
      await a.confirm(r);await b.sync();
      for(const c of [a,b])assert.deepEqual(c.read(N),down?V.N乙:V.N甲);
    });
  }
  await example("2-rename",async({a,b})=>{
    const dest="项目 甲/会议改名.md",dup="项目 甲/会议拷贝.md";
    renameSync(a.path(N),a.path(dest));a.add(dup,F[N]);
    const next=Buffer.from(F[J].toString().replace("会议.md","会议改名.md"));
    a.write(J,next);
    const v=await a.preview();
    assert.deepEqual(v.items,{[N]:"delete_remote",[dest]:"upload",[dup]:"upload",[J]:"upload"});
    await a.confirm(v,{error:"delete-confirmation"});
    await a.sync(del(N));await b.sync(del(N));
    for(const c of [a,b]){
      assert.deepEqual(c.read(dest),F[N]);assert.deepEqual(c.read(dup),F[N]);
      assert.deepEqual(c.read(J),next);
      assert.ok(!existsSync(c.path(N)));
    }
  });
}
async function damage(){
  for(const kind of ["receipt","journal","backup","version","private"]){
    await example("6-"+kind,async({a,b,root,remote,local,connect,fault})=>{
      const path=root("PA/dav-transfer.json");
      a.write(N,V.N甲);
      if(kind==="private"){
        const v=await a.preview(),r=await remote(),prior=a.state();
        const restore=denyCreation({dir:root});
        try{
          const result=await a.confirm(v,{error:["backup","state"]});
          assert.ok(result.next.includes("权限"));
          assert.deepEqual(writes(await remote()),writes(r));
          assert.deepEqual(a.state(),prior);
          const out=await a.call({action:"export_local",path:N});
          assert.equal(out.text,V.N甲.toString());
        }finally{restore();}
        await a.sync();await b.sync();
        return;
      }
      await fault("drop-before","PUT",N);
      await a.sync({error:"offline"});
      await fault("off","none","");
      const s=a.state();
      assert.ok(s.pending.id);
      await a.kill();
      a.remove(K);
      const before=await local("A"),r=await remote();
      const raw=readFileSync(path),record=JSON.parse(raw);
      if(kind==="receipt")writeFileSync(path,raw.subarray(0,raw.length/2));
      if(kind==="journal"){
        record[0].pending.path=K;
        writeFileSync(path,JSON.stringify(record));
      }
      if(kind==="version"){
        record[0].schema=99;
        writeFileSync(path,JSON.stringify(record));
      }
      if(kind==="backup"){
        const name=root("PA/"+s.pending.id+".bak");
        renameSync(name,name+".original");
        writeFileSync(name,F[N],{flag:"wx"});
      }
      a=await connect("A");
      const code=kind==="backup"?"backup":"state";
      await a.preview(code);
      assert.equal((await a.call({action:"recover"})).error,code);
      const out=await a.call({action:"export_local",path:N});
      assert.equal(out.sha256,hash(V.N甲));
      writeFileSync(root("evidence/local.md"),out.text,{flag:"wx"});
      assert.deepEqual(readFileSync(root("evidence/local.md")),V.N甲);
      const damaged=readFileSync(path);
      const reset=await a.call({action:"rebuild"});
      assert.ok(reset.quarantine);
      assert.deepEqual(readFileSync(root("PA/"+reset.quarantine+".invalid")),damaged);
      assert.deepEqual(a.state().base,{});
      const v=await a.preview();
      assert.equal(v.items[K],"download");
      assert.equal(v.items[N],"conflict");
      assert.deepEqual(writes(await remote()),writes(r));
      assert.deepEqual(await local("A"),before);
      await a.confirm(await resolveReview(a,v,{[N]:"local"}),{error:"remaining"});
      assert.equal(a.state().success,null);
      await a.sync();await b.sync();
      assert.deepEqual(a.read(K),F[K]);
      assert.deepEqual(b.read(N),V.N甲);
      return {a};
    });
  }
}
async function lateChange(){
  await example("1-late",async({a,b,remote,third})=>{
    a.write(N,V.N甲);b.write(N,V.N乙);
    await b.sync();
    const v=await resolveReview(a,await a.preview(),{[N]:{merge:V.N合.toString()}});
    const before=await remote();
    await a.confirm(v,{error:"conflict",pause:{at:"resolve",path:N},inject:()=>third("replace",N,V.U)});
    assert.deepEqual(a.read(N),V.N甲);
    assert.equal(writes(await remote()).length,writes(before).length+1);
    assert.equal(a.state().batch,null);
    assert.deepEqual(a.state().disputed,[N]);
    await wait(2100);
    const fresh=await a.preview();
    assert.equal(fresh.items[N],"conflict");
    await a.confirm(await resolveReview(a,fresh,{[N]:"remote"}));
    await b.sync();
    assert.deepEqual(a.read(N),V.U);
  });
  await example("4-down-committed",async({a,b,connect,remote,local})=>{
    b.write(K,V.K甲);
    await b.sync();
    const before=await remote(),v=await a.preview(),s=a.state();
    const paused=await a.call({action:"confirm",token:v.token,approval:{updates:true},pause:{at:"readback",path:K}});
    assert.equal(paused.pause,"readback");
    a=await restart(a,connect);
    const written=await local("A");
    assert.deepEqual(a.read(K),V.K甲);
    assert.ok(a.state().pending&&!a.state().pending.to_server);
    await recover(a,"verified");
    assert.equal(a.state().success,s.success);
    assert.deepEqual(await local("A"),written);
    assert.deepEqual(writes(await remote()),writes(before));
    return {a};
  });
}
await suite(async()=>{
  await lateChange();
  await example("6-index",indexFailure);
  await damage();
  await conflicts();
  await breaks();
  await matrix();
  await uncertain();
});
