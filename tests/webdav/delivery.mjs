// DAV07. Two independent clients, no shared lock. The observer is a third account.
import assert from "node:assert/strict";
import {readFileSync,writeFileSync,cpSync,renameSync,utimesSync,symlinkSync,linkSync,mkdirSync,unlinkSync,truncateSync,appendFileSync} from "node:fs";
import {denyCreation} from "../sync/deny-creation.mjs";
import {execFileSync} from "node:child_process";
import colors from "../m2/colors.json" with {type:"json"};
import {pdf} from "../m2/fixtures.mjs";
import {join,resolve} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {F,N,P,T,K,J,variants as V,put,hash,inventory,content} from "../sync/fixtures.mjs";
import {open,article,body} from "../sync/offline.mjs";
import {suite,example,writes} from "./transfer-fixture.mjs?delivery";

const old=resolve(process.env.BASELINE_EXE||".m0-test/accept-d43198c/windows/oh-my-vditor.exe");
const exe=resolve(process.env.M0_TEST_EXE||"src-tauri/target/release/oh-my-vditor.exe");
assert.equal(hash(readFileSync(old)),"96e36a13e78a324b5f14ea2c1fd1b361c26b9a1b41ad6d91f8b14834e2dcc976");
assert.notEqual(hash(readFileSync(exe)),hash(readFileSync(old)));
async function reopen(ctx){
  const result={};
  for(const name of ["a","b"]){
    const client=ctx[name];
    await client.kill();
    result[name]=await ctx.connect(client.side);
  }
  return result;
}
async function both(client,v,path,side="remote"){
  const decisions={[path]:"both_"+side};
  const review=picks=>client.call({action:"review",token:v.token,choices:{decisions,picks}});
  v=await review({});
  const copy=v.copies[path][1];
  if(v.pending.length){
    assert.ok(v.pending.every(key=>/@\d+$/.test(key)));
    v=await review(Object.fromEntries(v.pending.map(k=>[k,side])));
  }
  assert.equal(v.writable,true);
  await client.confirm(v);
  return copy;
}
async function races(){
  for(const reverse of [false,true])for(const path of [null,K,P]){
    await example("race-"+(path===P?"image":path?"note":"separate")+(reverse?"-BA":"-AB"),async ctx=>{
      const [one,two]=reverse?[ctx.b,ctx.a]:[ctx.a,ctx.b];
      const x=path===P?V.blue:V.K甲,y=path===P?V.green:V.U;
      one.write(path??K,x);two.write(path??N,path?y:V.N乙);
      const [a,b]=await Promise.all([one.preview(),two.preview()]);
      const r=await two.call({action:"confirm",token:b.token,approval:{updates:true},pause:{at:"submit",path:path??N}});
      assert.equal(r.pause,"submit");
      await one.confirm(a);
      const after=await two.call("continue");
      if(path){
        assert.equal(after.error,"changed");
        assert.equal((await ctx.remote()).files[path].sha256,hash(x));
        const v=await two.preview();
        assert.deepEqual(v.items,{[path]:"conflict"});
        const copy=await both(two,v,path);
        await one.sync();
        assert.deepEqual(one.read(copy),y);assert.deepEqual(two.read(path),x);
        const before=await one.preview();
        assert.deepEqual(before.items,{});
        // C wins at the conditional write boundary on the same resource.
        one.write(path,y);
        const next=await one.preview(),z=F[path];
        await one.confirm(next,{pause:{at:"submit",path},error:"changed",
          inject:async()=>{await ctx.third("replace",path,z);}});
        assert.equal((await ctx.remote()).files[path].sha256,hash(z));
        await delay(2100);
        const decision=await one.call({action:"review",token:(await one.preview()).token,
          choices:{decisions:{[path]:"remote"}}});
        await one.confirm(decision);await two.sync();
        assert.deepEqual(two.read(path),z);assert.deepEqual(one.read(copy),y);
        assert.equal(Object.keys((await ctx.remote()).files).length,6);
      }else{
        assert.equal(after.error,"remaining");assert.equal(after.verified,1);
        await ctx.third("replace",T,"第三方附件\n");await delay(2100);
        for(const c of [one,two]){
          await c.sync();
          assert.deepEqual(c.read(N),V.N乙);assert.deepEqual(c.read(K),x);
          assert.equal(c.read(T).toString(),"第三方附件\n");
        }
      }
      return reopen(ctx);
    });
  }
}

async function scenarios(){
  await example("equal-and-time",async({a,b,remote})=>{
    const u="周报.md";
    for(const [i,c] of [a,b].entries()){
      c.add(u,V.U);c.write(N,V.N甲);
      for(const path of [N,J,u])utimesSync(c.path(path),1700000000+i,1700000000+i);
    }
    await a.sync();
    const before=await remote(),old=b.state();
    const v=await b.preview();
    assert.deepEqual(v.items,{[N]:"align",[u]:"align"});
    await b.call({action:"cancel"});assert.deepEqual(b.state(),old);
    await b.sync();assert.deepEqual(writes(await remote()),writes(before));
    for(const [send,take,data] of [[a,b,V.N乙],[b,a,V.N合]]){
      send.write(N,data);utimesSync(send.path(N),1700000000,1700000000);
      assert.equal((await send.sync()).verified,1);
      assert.equal((await take.sync()).verified,1);
      assert.deepEqual(take.read(N),data);
    }
  });
  await example("delete-recreate",async({a,b})=>{
    a.remove(K);b.remove(K);
    await a.confirm(await a.preview(),{approval:{confirm_deletes:[K]}});
    assert.deepEqual((await b.preview()).items,{[K]:"align"});
    await b.sync();b.add(K,V.K甲);
    await b.sync();await a.sync();assert.deepEqual(a.read(K),V.K甲);
  });
  await example("offline-journey",async ctx=>{
    const {a,b,remote}=ctx;
    a.write(N,V.N甲);b.write(N,V.N乙);
    b.write(T,"离线附件\n");await b.sync();
    const v=await a.preview();
    assert.deepEqual(v.items,{[N]:"conflict",[T]:"download"});
    await a.confirm(v,{approval:{updates:true,selected:[v.plan.steps.findIndex(s=>s.path===T)]},error:"remaining"});
    const candidate=await a.call({action:"review",token:(await a.preview()).token,choices:{decisions:{[N]:"both_remote"}}});
    const taken=candidate.copies[N][1];
    await ctx.third("PUT",taken,"已占名");await delay(2100);
    const u=await a.preview();
    await a.confirm(u,{approval:{updates:true,selected:[u.plan.steps.findIndex(s=>s.path===taken)]},error:"remaining"});
    const copy=await both(a,await a.preview(),N);
    assert.notEqual(copy,taken);
    await b.sync();
    for(const c of [a,b]){
      assert.deepEqual(c.read(copy),V.N甲);assert.deepEqual(c.read(N),V.N乙);
      assert.equal(c.read(taken).toString(),"已占名");assert.equal(c.read(T).toString(),"离线附件\n");
      for(const p of [P,J])assert.deepEqual(c.read(p),F[p]);
    }
    assert.equal(Object.keys((await remote()).files).length,7);
    return reopen(ctx);
  });
}

async function rollback(){
  await example("offline-view",async({a,b,root,trace})=>{
    a.add(article,body);a.write(J,F[J].toString()+"\n[返回]("+article+")\n");
    await a.sync();await b.sync();
    trace.push(await open(exe,root("B"),true));
  });
  await example("rollback",async ctx=>{
    const {a,b,root,remote,trace}=ctx;
    const copy=async(side,label)=>{
      const dest=root("evidence/"+label);
      cpSync(root(side),dest,{recursive:true,errorOnExist:true,force:false});
      const orig=await inventory(root(side)),after=await inventory(dest);
      assert.deepEqual(content(after),content(orig));
      for(const k of Object.keys(orig)){
        assert.deepEqual(readFileSync(join(dest,k)),readFileSync(root(side+"/"+k)));
        assert.notDeepEqual(after[k].id,orig[k].id);
      }
      return dest;
    };
    const stable=await copy("A","stable");
    b.write(T,"附件已修改\n");b.write(N,V.N乙);await b.sync();
    const v=await a.preview();
    assert.deepEqual(v.plan.steps.map(s=>s.path),[T,N]);
    const r=await a.call({action:"confirm",token:v.token,approval:{updates:true},pause:{at:"between",path:N}});
    assert.equal(r.pause,"between");await a.kill();
    const pending=await copy("A","pending");
    for(const side of ["PA","B","PB"])await copy(side,"pending-"+side);
    assert.deepEqual(a.read(N),F[N]);assert.deepEqual(a.read(T),b.read(T));
    const start=await remote();
    assert.deepEqual(content(start.files),content(await ctx.local("B")));
    for(const dir of [stable,pending])trace.push(await open(old,dir,false));
    assert.deepEqual((await remote()).http,start.http);
    const resumed=await ctx.connect("A");
    const next=await resumed.preview();
    assert.deepEqual(next.items,{[N]:"download"});
    assert.equal((await resumed.confirm(next)).verified,1);
    const backups=resumed.backups();
    for(const k of [T,N]){
      const bytes=backups.find(buf=>buf.equals(F[k]));
      assert.ok(bytes);put(root("evidence"),"restored/"+k,bytes);
    }
    trace.push(await open(exe,root("A"),false));
    return {a:resumed};
  });
}


async function scope(){
  await example("empty-repeat",async({a,b,local,remote,connect})=>{
    const before=await local("A");
    const v=await a.preview();
    assert.equal(v.plan.transfer_bytes,243);
    assert.equal(Object.keys(v.items).length,5);
    assert.deepEqual((await a.preview()).plan,v.plan);
    await a.call({action:"cancel"});await a.kill();
    const fresh=await connect("A");
    assert.deepEqual((await fresh.preview()).plan,v.plan);
    assert.deepEqual(await local("A"),before);assert.deepEqual(await local("B"),{});
    assert.deepEqual((await remote()).files,{});
    assert.equal(writes(await remote()).length,0);
    await fresh.sync();await b.sync();
    return {a:fresh};
  },{initial:false});
  await example("group-recovery",async({a,b,remote,connect,root,trace})=>{
    const img="项目 甲/旁图.png",page="项目 甲/相册.md",extra="_attachments/独立.pdf";
    const ignored=[".git/config",".omv/trash/1/item.md",".omv-test.tmp","cache/x.md","drafts/d.md",
      "history/k.md","index-v1/entry.md","sync-state/db.md","target/result.md","build/log.md",".ssh/id_rsa",
      "_resources/credentials.txt","_attachments/secret.txt","_resources/key.pem","_resources/笔记.md",
      "node_modules/example/a.md","孤立.png","配置.json"];
    for(const path of ignored)a.add(path,"fiction");
    a.add(extra,pdf());a.add(img,F[P]);
    a.add(page,"![旁图](旁图.png)\n![](../.git/image.png)\n`![假](../孤立.png)`");
    const plain=await a.preview();
    assert.deepEqual(plain.items,{[extra]:"upload",[page]:"upload"});
    assert.equal(plain.local.skipped[img],"confirmation");
    for(const path of ignored)assert.ok(plain.local.skipped[path]||plain.local.skipped[path.split("/")[0]],path);
    for(let i=0;i<17;i++)a.add("批量"+i+".md",V.U);
    const v=await a.call({action:"preview",images:true});
    assert.equal(Object.keys(v.items).length,20);assert.equal(v.items[img],"upload");
    const result=await a.call({action:"confirm",token:v.token,approval:{updates:true},pause:{at:"readback",path:extra}});
    assert.equal(result.pause,"readback");
    await a.kill();
    const start=await remote();
    assert.equal(Object.keys(start.files).length,7);
    assert.ok(start.files[img]&&!start.files[page]);
    const fresh=await connect("A");
    await fresh.preview("pending");
    assert.equal((await fresh.call({action:"recover"})).status,"verified");
    assert.deepEqual(writes(await remote()),writes(start));
    for(const key of new Set(ignored.map(p=>p.split("/")[0]))){
      if(key==="_attachments"||key==="_resources")continue;
      renameSync(root("A/"+key),root("held-"+key));
    }
    for(const key of ignored.filter(k=>k.startsWith("_")))renameSync(root("A/"+key),root("held-"+key.split("/")[1]));
    assert.equal((await fresh.sync()).verified,18);
    const get=await b.call({action:"preview",images:true});
    assert.equal(get.items[img],"download");
    await b.confirm(get);
    assert.deepEqual(b.read(img),F[P]);assert.deepEqual(b.read(extra),Buffer.from(pdf()));
    fresh.write(page,"无图");
    assert.equal((await fresh.sync()).verified,1);await b.sync();
    assert.deepEqual(b.read(img),F[P]);
    fresh.write(T,Buffer.from([0]));await fresh.preview("attachment");fresh.write(T,F[T]);
    trace.push({ignored:ignored.length,retained:img,recovered:2});
    return {a:fresh};
  });
  await example("boundaries",async({a,b,root,remote,trace})=>{
    const initial=await remote();
    for(const phase of ["before","after"]){
      for(const kind of ["root","parent","junction","symlink","hardlink","depth"]){
        const moved=kind==="root"||kind==="parent";
        const path=root(kind==="root"?"A":kind==="parent"?"A/项目 甲":"A/x.md");
        const spare=root("spare-"+phase+"-"+kind),sentinel=root("outside/哨兵.md");
        const v=phase==="after"?await a.preview():null;
        if(moved){
          renameSync(path,spare);mkdirSync(path);put(path,"无关.md","不可采用");
        }else if(kind==="junction")symlinkSync(root("outside"),path,"junction");
        else if(kind==="symlink")symlinkSync(sentinel,path,"file");
        else if(kind==="hardlink")linkSync(sentinel,path);
        else mkdirSync(join(path,...Array(64).fill("x")),{recursive:true});
        try{
          const result=await a.call(v?{action:"confirm",token:v.token,approval:{updates:true}}:{action:"preview"});
          trace.push({phase,kind,error:result.error});
          assert.ok(result.error,phase+kind+" accepted");
          if(v)await a.confirm(v,{error:"stale"});
          assert.deepEqual((await remote()).files,initial.files);
        }finally{
          if(kind==="hardlink")unlinkSync(path);
          else renameSync(path,spare+"-rejected");
          if(moved)renameSync(spare,path);
        }
      }
    }
    assert.deepEqual(a.read(N),b.read(N));
  });
  await example("formats",async({a,b,root,remote})=>{
    const start=await remote();
    for(const [path,data,code] of [["_resources/伪装.png","plain","image"],["_resources/短.png",F[P].subarray(0,8),"image"],["坏.md",Buffer.from([255,192]),"utf8"]]){
      a.add(path,data);await a.preview(code);a.remove(path);
    }
    const sid=execFileSync("powershell.exe",["-NoProfile","-Command","[Security.Principal.WindowsIdentity]::GetCurrent().User.Value"],{encoding:"utf8",windowsHide:true}).trim();
    assert.match(sid,/^S-[0-9-]+$/);
    const acl=(...args)=>execFileSync("icacls.exe",[root("A/"+K),...args],{windowsHide:true});
    acl("/deny","*"+sid+":(RD)");
    try{await a.preview("unreadable");}finally{acl("/remove:d","*"+sid);}
    const big="_attachments/边界.txt",limit=128*1024*1024;
    a.add(big,Buffer.alloc(limit,65));appendFileSync(a.path(big),"x");await a.preview("oversize");
    truncateSync(a.path(big),limit);
    assert.deepEqual(writes(await remote()),writes(start));
    for(const [ext,b64] of Object.entries(colors))a.add("_resources/图片."+ext,Buffer.from(b64,"base64"));
    await a.sync();await b.sync();
    assert.deepEqual(a.read(big),b.read(big));
    for(const ext of Object.keys(colors))assert.deepEqual(b.read("_resources/图片."+ext),Buffer.from(colors[ext],"base64"));
  });
}
await suite(async()=>{await races();await scenarios();await rollback();await scope();await variants();await interrupted();await listing();await transactions();});

async function variants(){
  const del=path=>({approval:{confirm_deletes:[path]}});
  await example("independent",async({a,b,third,remote,root,connect})=>{
    const u="周报.md";
    await third("MKCOL","项目 甲");await third("PUT",N,V.N乙);
    await third("PUT",J,F[J]);await third("PUT",u,V.U);
    await delay(2100);
    const v=await a.preview();
    assert.deepEqual(v.items,{[N]:"conflict",[J]:"align",[K]:"upload",[u]:"download",[P]:"upload",[T]:"upload"});
    a.write(N,V.N乙);
    await a.sync();await b.sync();
    await a.kill();
    for(const path of ["dav-initialized","dav-transfer.json"])renameSync(root("PA/"+path),root("evidence/"+path));
    await third("DELETE",K);
    const fresh=await connect("A");
    const next=await fresh.preview();
    assert.equal(next.items[K],"upload");assert.ok(Object.values(next.items).every(x=>["upload","align"].includes(x)));
    await fresh.confirm(next);
    assert.equal((await remote()).files[K].sha256,hash(F[K]));
    return {a:fresh};
  },{initial:false});
  await example("clocks",async({a,b,remote})=>{
    for(const i of [0,1]){
      const u="周报"+i+".md",target=i?V.N合:V.N甲;
      for(const [j,c] of [a,b].entries()){
        const time=1700000000+(i===j?0:86400);
        c.add(u,j?V.U乙:V.U);utimesSync(c.path(u),time,time);
      }
      await b.sync();
      const v=await a.preview();
      assert.deepEqual(v.items,{[u]:"conflict"});
      assert.equal((await remote()).files[u].sha256,hash(V.U乙));assert.deepEqual(a.read(u),V.U);
      await both(a,v,u,"local");await b.sync();
      a.write(N,target);b.write(N,V.N乙);
      utimesSync(a.path(N),1700000000+i,1700000000+i);
      utimesSync(b.path(N),1700000001-i,1700000001-i);
      await b.sync();
      assert.deepEqual((await a.preview()).items,{[N]:"conflict"});
      const next=await a.preview();
      const local=await a.call({action:"review",token:next.token,choices:{decisions:{[N]:"local"}}});
      await a.confirm(local);await b.sync();
      assert.deepEqual(b.read(N),target);
    }
  });
  await example("occupy",async({a,b,connect,third})=>{
    a.write(N,V.N甲);b.write(N,V.N乙);await b.sync();
    const inspect=await a.call({action:"review",token:(await a.preview()).token,choices:{decisions:{[N]:"both_local"}}});
    const original=inspect.copies[N][1];
    await third("PUT",original,"保留");await delay(2100);await a.kill();
    const fresh=await connect("A");
    const v=await fresh.preview();
    await fresh.confirm(v,{approval:{selected:[v.plan.steps.findIndex(s=>s.path===original)]},error:"remaining"});
    const copy=await both(fresh,await fresh.preview(),N,"local");
    await b.sync();
    for(const c of [b,fresh]){
      assert.equal(c.read(original).toString(),"保留");assert.notEqual(original,copy);
      assert.deepEqual(c.read(copy),V.N乙);assert.deepEqual(c.read(N),V.N甲);
      assert.deepEqual(c.read(J),F[J]);
    }
    return {a:fresh};
  });
  await example("restore",async({a,b,remote})=>{
    a.write(N,"# 会议\n\n附件已移除\n");await a.sync();await b.sync();
    for(const path of [K,T]){
      a.remove(path);
      const before=await remote();
      const v=await a.preview();
      assert.deepEqual(v.items,{[path]:"delete_remote"});
      await a.call({action:"cancel"});await a.confirm(v,{error:"stale"});
      await a.sync({error:"delete-confirmation"});
      assert.deepEqual(writes(await remote()),writes(before));
      await a.sync(del(path));await b.sync(del(path));
      const saved=a.backups().find(data=>data.equals(F[path]));
      assert.ok(saved&&b.backups().some(data=>data.equals(saved)));
      a.add(path,saved);await a.sync();await b.sync();assert.deepEqual(b.read(path),F[path]);
    }
  });
  await example("binary-copies",async({a,b})=>{
    for(const [path,one,two] of [["_resources/表格.pdf",Buffer.from(pdf()),Buffer.from(pdf()+"\n")],[T,V.U,V.U乙]]){
      if(path===T){a.write(path,one);b.write(path,two);}
      else{a.add(path,one);b.add(path,two);}
      await b.sync();const copy=await both(a,await a.preview(),path,"local");await b.sync();
      for(const c of [a,b]){assert.deepEqual(c.read(path),one);assert.deepEqual(c.read(copy),two);}
    }
  });
  await example("after-first",async ctx=>{
    const {a,b,remote,fault}=ctx;
    a.write(P,V.blue);a.write(T,V.U乙);a.write(N,V.N甲);
    const before=a.state(),v=await a.preview();
    const paths=v.plan.steps.map(s=>s.path);
    assert.deepEqual(paths,[P,T,N]);
    await fault("hold","PUT",T);
    a.signal({action:"interruptible",token:v.token});
    const held=await remote({wait:true});
    assert.equal(held.events.at(-1)[5],"hold");
    const completed=held.files[P];
    assert.equal(completed.sha256,hash(V.blue));assert.equal(held.files[T].sha256,hash(F[T]));
    assert.equal(a.state().success,before.success);
    await a.kill();await b.kill();await fault("off","none","");
    const c=await ctx.connect("A"),other=await ctx.connect("B");
    assert.equal((await c.call({action:"recover"})).status,"reconfirm");
    assert.deepEqual((await c.preview()).items,{[T]:"upload",[N]:"upload"});
    assert.equal((await c.sync()).verified,2);await other.sync();assert.deepEqual((await remote()).files[P],completed);
    return {a:c,b:other};
  });
}

async function interrupted(){
  // Faults in NTFS transactions, including recovery after a process exit.
  await example("journal-points",async({a,b,root,remote,connect,trace})=>{
    const dummy=".omv-独立.tmp";
    a.add(dummy,"外部文件");
    for(const [i,stage] of ["submit","stage","readback","progress"].entries()){
      const before=a.read(N),after=i%2?V.N甲:V.N乙;
      b.write(N,after);await b.sync();
      const start=await remote(),v=await a.preview();
      const r=await a.call({action:"confirm",token:v.token,approval:{updates:true},pause:{at:stage,path:N}});
      assert.equal(r.pause,stage);await a.kill();
      const committed=i>=2;
      assert.deepEqual(a.read(N),committed?after:before);
      assert.equal(a.read(dummy).toString(),"外部文件");
      a=await connect("A");
      if(stage!=="progress"){
        await a.preview("pending");
        assert.equal((await a.call({action:"recover"})).status,committed?"verified":"reconfirm");
      }
      assert.equal((await a.sync()).verified,committed?0:1);
      assert.deepEqual(writes(await remote()),writes(start));
      assert.deepEqual(a.read(N),after);
      trace.push({stage,committed});
    }
    renameSync(a.path(dummy),root("evidence/"+dummy));
    return {a};
  });
  await example("repeat-offline",async({a,b,connect,fault,remote})=>{
    const before=await remote();
    for(let i=0;i<2;i++){
      await fault("offline","PROPFIND","");await a.preview("offline");
      a.write(N,i?V.N甲:V.N合);
      await a.kill();a=await connect("A");
      assert.deepEqual(a.read(N),i?V.N甲:V.N合);
    }
    assert.deepEqual(writes(await remote()),writes(before));
    b.write(N,V.N乙);await b.sync();
    assert.deepEqual((await a.preview()).items,{[N]:"conflict"});
    const copy=await both(a,await a.preview(),N,"local");await b.sync();
    assert.deepEqual(b.read(copy),V.N乙);
    return {a};
  });
  await example("time-and-version",async({a,b,remote,third})=>{
    for(const [i,[source,target]] of [[a,b],[b,a]].entries()){
      const u="新增"+i+".md",name=i?V.N合:V.N甲;
      const time=1700000000;
      utimesSync(source.path(N),time,time);
      source.write(N,name);utimesSync(source.path(N),time,time);
      source.add(u,V.U);utimesSync(source.path(J),time,time);
      const before=await remote();
      assert.deepEqual((await source.preview()).items,{[u]:"upload",[N]:"upload"});
      assert.equal((await source.sync()).verified,2);assert.equal((await target.sync()).verified,2);
      assert.deepEqual(target.read(u),V.U);assert.deepEqual(target.read(N),name);
      assert.deepEqual((await remote()).files[J],before.files[J]);
    }
    a.write(N,V.N乙);
    const v=await a.preview();
    await third("replace",N,F[N]);await third("replace",N,V.N合);await delay(2100);
    await a.confirm(v,{error:"stale"});
    assert.equal((await remote()).files[N].sha256,hash(V.N合));
    await a.sync();await b.sync();
  });
  await example("occupied-download",async({a,b,remote})=>{
    const path="占用.md";
    b.add(path,V.U);await b.sync();
    const v=await a.preview();
    await a.confirm(v,{pause:{at:"verified",path},inject:()=>a.add(path,V.U乙),error:"stale"});
    assert.deepEqual(a.read(path),V.U乙);
    assert.equal((await remote()).files[path].sha256,hash(V.U));
    await both(a,await a.preview(),path);await b.sync();
  });
  await example("offline-packages",async({a,b,root,trace,setup,worker,remote})=>{
    a.add(article,body);a.write(J,F[J].toString()+"\n[返回]("+article+")\n");
    await a.sync();await b.sync();
    const before=await remote();
    trace.push(await open(exe,root("A"),true));
    process.env.OMV_TEST_DAV_CA=setup.ca;
    try{
      trace.push(await open(worker,root("B"),true,["--ignored","--exact","library::dav::tests::dav02_desktop_worker","--nocapture"]));
    }finally{delete process.env.OMV_TEST_DAV_CA;}
    assert.deepEqual((await remote()).http,before.http);
  });
}

async function listing(){
  await example("invalid-listings",async({a,fault,remote,local,trace})=>{
    const original=await remote(),receipt=a.state(),before=await local("A");
    for(const kind of ["reverse","repeat","denied","empty","truncated","omit","root","paged"]){
      await fault("listing-"+kind,"PROPFIND","");
      const v=await a.call({action:"preview"});
      assert.ok((await remote()).events.some(e=>e[5]==="listing-"+kind));
      trace.push({kind,code:v.error});
      if(kind==="reverse")assert.deepEqual(v.items,{});
      else assert.ok(v.error&&!v.token,kind);
      assert.deepEqual(a.state(),receipt);
      assert.deepEqual(writes(await remote()),writes(original));
    }
    assert.deepEqual(await local("A"),before);
  });
  await example("expired-plan",async({a,b,remote})=>{
    b.write(N,V.N乙);await b.sync();
    const start=await remote(),v=await a.preview();
    await delay(121000);
    await a.confirm(v,{error:"stale"});
    assert.deepEqual(a.read(N),F[N]);assert.deepEqual(writes(await remote()),writes(start));
    assert.equal((await a.sync()).verified,1);
    assert.deepEqual(a.read(N),V.N乙);
  });
}

async function transactions(){
  await example("transactions",async({a,b,root,local,remote,trace})=>{
    const path="事务.md";
    for(const mode of ["create","replace","delete"]){
      const remove=mode==="delete";
      if(remove)b.remove(path);
      else if(mode==="create")b.add(path,V.U);
      else b.write(path,V.U乙);
      const approval={updates:true,confirm_deletes:remove?[path]:[]};
      await b.sync({approval});
      const before=await local("A"),base=a.state().base,r=await remote();
      const failed=async(at,answer,error)=>{
        const res=await a.sync({approval,error,pause:{at,path},inject:()=>answer});
        assert.equal(res.verified,0);
        assert.deepEqual(a.state().base,base);
        assert.deepEqual(await local("A"),before);
        trace.push({mode,at,error});
      };
      if(!remove){
        await failed("stage","truncate","digest");
        await failed("stage","flush-error","flush");
        await failed("stage","stage-error","no-space");
        const undo=denyCreation({dir:()=>root("A")});
        try{await a.sync({approval,error:"locked"});}finally{undo();}
      }else{
        await failed("backup","stage-error","no-space");
        await failed("submit","cancel","cancelled");
      }
      assert.deepEqual(a.state().base,base);
      assert.deepEqual(await local("A"),before);
      assert.deepEqual((await remote()).files,r.files);
      assert.equal((await a.sync({approval})).verified,1);
      if(mode!=="create")assert.ok(a.backups().some(data=>data.equals(remove?V.U乙:V.U)));
    }
  });
}
