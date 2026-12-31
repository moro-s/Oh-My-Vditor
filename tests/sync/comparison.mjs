// SY02. Synthetic copies only. First assert the exact preview and unchanged
// snapshots, then explicitly confirm the simulated writes and verify the bytes.
import assert from "node:assert/strict";
import {readFileSync,renameSync,writeFileSync,utimesSync,mkdirSync,readdirSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {compile,openCase,settle} from "./harness.mjs";
import {F,J,K,N,P,T,variants as V,hash,put,expected,frozen,content} from "./fixtures.mjs";

const build=compile();
const U="新增/周报.md",copy="项目 甲/会议 (冲突-甲).md";
const early=946684800,late=Math.floor(Date.now()/1000)+86400;
const {performance:perf,...fixed}=frozen();
assert.match(perf,/^[0-9a-f]{64}$/);
assert.deepEqual(expected(),fixed);
const fileMap=source=>Object.fromEntries(Object.entries(source).map(([p,b])=>[p,{bytes:b.length,sha256:hash(b)}]));
const read=(ctx,side,name)=>readFileSync(ctx.dir(side+"/"+name));
const record=(ctx,side)=>JSON.parse(read(ctx,"P"+side,"verified-R.json"));
const archive=(ctx,side,path)=>renameSync(ctx.dir(side+"/"+path),ctx.dir("held-"+randomUUID()));
const edit=(ctx,side,path,value)=>writeFileSync(ctx.dir(side+"/"+path),value,{flag:"w"});
const stamp=(ctx,side,path,t)=>utimesSync(ctx.dir(side+"/"+path),t,t);
const update={updates:true},removeK={confirm_deletes:[K]};
const operations={
  added_local:"upload",modified_local:"upload",
  added_remote:"download",modified_remote:"download",
  concurrent_edit:"conflict",concurrent_add:"conflict",
  removed_local_modified_remote:"conflict",modified_local_removed_remote:"conflict",
  same_content:"align",both_absent:"align",
  removed_local:"delete_remote",removed_remote:"delete_local",
};
const actionMap=reasons=>Object.fromEntries(Object.entries(reasons).map(([p,r])=>[p,operations[r]]));
const noWrites=(a,b)=>{
  for(const k of ["attempts","reads","creates","replacements","removals"])assert.equal(a[k],b[k],k);
};
async function preview(ctx,client,reasons,bytes=0){
  const before=await ctx.snapshot("before-preview");
  const view=await client.preview();
  assert.deepEqual(view.ok.items,actionMap(reasons));
  const side=client.side;
  const base=before["P"+side]["verified-R.json"]?record(ctx,side).files:{};
  assert.deepEqual(view.ok.baseline,base);
  for(const {path,expected} of view.ok.plan.steps){
    const observed=({bytes,sha256})=>({bytes,sha256,kind:[P,T].includes(path)?"attachment":"note"});
    assert.deepEqual(expected,{
      base:base[path]??null,
      local:before[side][path]?observed(before[side][path]):null,
      remote:before.R[path]?observed(before.R[path]):null,
    });
  }
  assert.deepEqual(view.ok.plan.steps.map(s=>[s.path,s.action,s.reason]),
    Object.entries(reasons).map(([path,reason])=>[path,operations[reason],reason]));
  assert.equal(view.ok.plan.transfer_bytes,bytes);
  const reversed=await client.preview({reverse:true});
  assert.deepEqual(reversed.ok.plan,view.ok.plan);
  assert.deepEqual(reversed.ok.baseline,view.ok.baseline);
  assert.equal(reversed.ok.version,view.ok.version);
  assert.notEqual(reversed.ok.token,view.ok.token);
  for(const side of ["local","remote"])assert.deepEqual(reversed.ok[side],view.ok[side]);
  assert.deepEqual(await ctx.snapshot("preview"),before);
  return reversed;
}
async function confirm(client,view,options={}){
  return client.fill(view,undefined,undefined,options);
}
async function reject(ctx,client,view,reason,options={}){
  const before=await ctx.snapshot("before-refusal");
  const result=await client.fill(view,reason,undefined,options);
  noWrites(result.counts,view.counts);
  assert.deepEqual(await ctx.snapshot("refused"),before);
}
async function finish(ctx,a,b,files=F){
  const final=await settle(ctx,a,b);
  for(const side of ["A","B","R"]){
    assert.deepEqual(content(final[side]),fileMap(files));
    for(const [path,bytes] of Object.entries(files))assert.deepEqual(read(ctx,side,path),bytes);
  }
}
async function common(id,fn){
  await openCase(build,id,async ctx=>{
    const start=await settle(ctx);
    for(const side of ["A","B","R"])assert.deepEqual(content(start[side]),fixed.files);
    const a=await ctx.connect(),b=await ctx.connect("B");
    await fn(ctx,a,b);
  });
}
const size=files=>Object.values(files).reduce((n,f)=>n+f.length,0);
const comparable=[P,T,K,J,N];
const alignedExcept=path=>Object.fromEntries(comparable.filter(p=>p!==path).map(p=>[p,"same_content"]));

// SY02.1: No common state. Neither endpoint can infer a deletion.
await openCase(build,"SY02.1-first",async ctx=>{
  const a=await ctx.connect(),b=await ctx.connect("B");
  const other={[N]:V.N乙,[J]:F[J],[U]:V.U};
  for(const [path,bytes] of Object.entries(other))put(ctx.dir("B"),path,bytes);
  const send=await preview(ctx,b,{[U]:"added_local",[J]:"added_local",[N]:"added_local"},size(other));
  await confirm(b,send);
  const first=await preview(ctx,a,{
    [P]:"added_local",[T]:"added_local",[K]:"added_local",[U]:"added_remote",
    [J]:"same_content",[N]:"concurrent_add",
  },size({p:F[P],t:F[T],k:F[K],u:V.U}));
  assert.deepEqual(first.ok.baseline,{});
  await reject(ctx,a,first,"conflict",update);
  // Operator simulation: keep A's original in a fresh file and accept B's copy.
  put(ctx.dir("A"),copy,F[N]);
  edit(ctx,"A",N,V.N乙);
  await finish(ctx,a,b,{...F,[N]:V.N乙,[U]:V.U,[copy]:F[N]});
});

for(const remote of [false,true]){
  const direction=remote?"remote":"local";
  await common("SY02.1-lost-"+direction,async(ctx,a,b)=>{
    await a.close();
    archive(ctx,remote?"B":"A",K);
    if(remote)await confirm(b,await preview(ctx,b,{[K]:"removed_local"}),removeK);
    archive(ctx,"PA","verified-R.json");
    a=await ctx.connect();
    const view=await preview(ctx,a,{[K]:remote?"added_local":"added_remote",...alignedExcept(K)},F[K].length);
    assert.deepEqual(view.ok.baseline,{});
    const result=await confirm(a,view);
    assert.equal(result.counts.removals,0);
    await finish(ctx,a,b);
  });

  await common("SY02.2-"+direction,async(ctx,a,b)=>{
    const side=remote?"B":"A";
    stamp(ctx,side,N,early);
    const initial=await ctx.snapshot("time-control");
    edit(ctx,side,N,V.N甲);
    stamp(ctx,side,N,early);
    stamp(ctx,side,J,late);
    put(ctx.dir(side),U,V.U);
    const modified=await ctx.snapshot("edited");
    assert.equal(initial[side][N].mtime,modified[side][N].mtime);
    assert.notEqual(initial[side][J].mtime,modified[side][J].mtime);
    const bytes=V.U.length+V.N甲.length;
    const outgoing={[U]:"added_local",[N]:"modified_local"};
    const incoming={[U]:"added_remote",[N]:"modified_remote"};
    const author=remote?b:a,reader=remote?a:b;
    const sent=await confirm(author,await preview(ctx,author,outgoing,bytes),update);
    assert.equal(sent.counts.replacements,1);
    const received=await confirm(reader,await preview(ctx,reader,incoming,bytes),update);
    assert.equal(received.counts.replacements,1);
    const after=await ctx.snapshot("copied");
    for(const key of ["A","B","R"])for(const path of [J,P,T,K])assert.deepEqual(after[key][path],modified[key][path]);
    for(const key of ["PA","PB"])assert.ok(Object.values(after[key]).some(e=>e.sha256===fixed.files[N].sha256));
    await finish(ctx,a,b,{...F,[U]:V.U,[N]:V.N甲});
  });
}

await common("SY02.3-same",async(ctx,a,b)=>{
  for(const side of ["A","B"]){
    archive(ctx,side,N);
    put(ctx.dir(side),N,V.N甲);put(ctx.dir(side),U,V.U);
    for(const p of [N,U])stamp(ctx,side,p,side==="A"?late:early);
  }
  await confirm(b,await preview(ctx,b,{[U]:"added_local",[N]:"modified_local"},V.N甲.length+V.U.length),update);
  const before=await ctx.snapshot("equal-data");
  for(const path of [N,U]){
    assert.notEqual(before.A[path].mtime,before.R[path].mtime);
    assert.notDeepEqual(before.A[path].id,before.R[path].id);
  }
  const changes={[U]:"same_content",[N]:"same_content"};
  await preview(ctx,a,changes);
  await a.call({action:"cancel"});
  assert.deepEqual(await ctx.snapshot("cancelled"),before);
  await a.close();
  a=await ctx.connect();
  const view=await preview(ctx,a,changes);
  const result=await confirm(a,view);
  noWrites(result.counts,view.counts);
  const after=await ctx.snapshot("aligned");
  for(const key of ["A","B","R"])assert.deepEqual(after[key],before[key]);
  assert.equal(record(ctx,"A").files[N].present.sha256,fixed.variants.N甲.sha256);
  assert.equal(record(ctx,"A").files[U].present.sha256,fixed.variants.U.sha256);
  await finish(ctx,a,b,{...F,[N]:V.N甲,[U]:V.U});
});

// SY02.4: A clock cannot decide a conflict. The operator, not the
// comparator, preserves a second copy in order to exercise convergence.
for(const [label,path,left,right,reason,sibling] of [
  ["edit",N,V.N甲,V.N乙,"concurrent_edit",copy],
  ["add",U,V.U,V.U乙,"concurrent_add","新增/周报 (冲突-甲).md"],
]){
  for(const earlier of [true,false]){
    await common("SY02.4-"+label+(earlier?"-early":"-late"),async(ctx,a,b)=>{
      const change=path===N?edit:(ctx,side,p,v)=>put(ctx.dir(side),p,v);
      change(ctx,"A",path,left);
      change(ctx,"B",path,right);
      stamp(ctx,"A",path,earlier?early:late);
      stamp(ctx,"B",path,earlier?late:early);
      const outgoing={[path]:path===N?"modified_local":"added_local"};
      await confirm(b,await preview(ctx,b,outgoing,right.length),update);
      const clocks=await ctx.snapshot("clocks");
      const time=side=>BigInt(clocks[side][path].mtime);
      for(const other of ["B","R"])assert.ok(earlier?time("A")<time(other):time("A")>time(other));
      const view=await preview(ctx,a,{[path]:reason});
      assert.equal(view.ok.local.files[path].sha256,hash(left));
      assert.equal(view.ok.remote.files[path].sha256,hash(right));
      await reject(ctx,a,view,"conflict",update);
      put(ctx.dir("A"),sibling,read(ctx,"A",path));
      edit(ctx,"A",path,read(ctx,"B",path));
      await finish(ctx,a,b,{...F,[path]:right,[sibling]:left});
    });
  }
}

const withoutK={...F};
delete withoutK[K];
for(const remote of [false,true]){
  const direction=remote?"remote":"local";
  await common("SY02.4-delete-"+direction,async(ctx,a,b)=>{
    archive(ctx,remote?"B":"A",K);
    edit(ctx,remote?"A":"B",K,V.K甲);
    if(remote)await confirm(b,await preview(ctx,b,{[K]:"removed_local"}),removeK);
    else await confirm(b,await preview(ctx,b,{[K]:"modified_local"},V.K甲.length),update);
    const reason=remote?"modified_local_removed_remote":"removed_local_modified_remote";
    await reject(ctx,a,await preview(ctx,a,{[K]:reason}),"conflict",{...update,...removeK});
    put(ctx.dir(remote?"B":"A"),K,V.K甲);
    if(remote)await confirm(b,await preview(ctx,b,{[K]:"added_local"},V.K甲.length));
    await finish(ctx,a,b,{...F,[K]:V.K甲});
  });

  // SY02.5: explicit confirmation on each client, including the reader.
  await common("SY02.5-delete-"+direction,async(ctx,a,b)=>{
    archive(ctx,remote?"B":"A",K);
    for(const [who,client,reason] of [
      [remote?"B":"A",remote?b:a,"removed_local"],
      [remote?"A":"B",remote?a:b,"removed_remote"],
    ]){
      const expected={[K]:reason};
      await reject(ctx,client,await preview(ctx,client,expected),"confirm-deletion");
      await reject(ctx,client,await preview(ctx,client,expected),"confirm-deletion",{confirm_deletes:[J]});
      const result=await confirm(client,await preview(ctx,client,expected),removeK);
      assert.equal(result.counts.removals,1);
      assert.equal(record(ctx,who).files[K],"absent");
      const backups=readdirSync(ctx.dir("P"+who)).filter(s=>s.endsWith(".backup"));
      assert.equal(backups.length,1);
      assert.deepEqual(read(ctx,"P"+who,backups[0]),F[K]);
      await ctx.snapshot("deleted-"+who);
    }
    await finish(ctx,a,b,withoutK);
  });

  await common("SY02.5-recreate-"+direction,async(ctx,a,b)=>{
    for(const side of ["A","B"])archive(ctx,side,K);
    await confirm(b,await preview(ctx,b,{[K]:"removed_local"}),removeK);
    const view=await preview(ctx,a,{[K]:"both_absent"});
    noWrites((await confirm(a,view)).counts,view.counts);
    for(const side of ["A","B"])assert.equal(record(ctx,side).files[K],"absent");
    await finish(ctx,a,b,withoutK);
    a=await ctx.connect();b=await ctx.connect("B");
    put(ctx.dir(remote?"B":"A"),K,V.K甲);
    for(const [client,reason] of [[remote?b:a,"added_local"],[remote?a:b,"added_remote"]]){
      const proposed=await preview(ctx,client,{[K]:reason},V.K甲.length);
      assert.equal(proposed.ok.baseline[K],"absent");
      const result=await confirm(client,proposed);
      assert.equal(result.counts.removals,0);
    }
    await finish(ctx,a,b,{...F,[K]:V.K甲});
  });
}

// SY02.6: a negative observation must invalidate every older authorization.
// Keep the actual directory identities when emptying and restoring R.
function hideRemote(ctx){
  const held=ctx.dir("held-"+randomUUID());
  mkdirSync(held);
  const names=readdirSync(ctx.dir("R"));
  for(const name of names)renameSync(ctx.dir("R/"+name),held+"/"+name);
  return ()=>{for(const name of names)renameSync(held+"/"+name,ctx.dir("R/"+name));};
}
async function blocked(ctx,a,old,options,error){
  const before=await ctx.snapshot("before-interruption");
  const result=await a.preview(options,error);
  assert.equal(result.ok,undefined);
  noWrites(result.counts,old.counts);
  await reject(ctx,a,old,error==="root"?"revoked":"stale",update);
  assert.deepEqual(await ctx.snapshot("interrupted"),before);
}
for(const [fault,error] of Object.entries({
  truncate:"incomplete",duplicate:"duplicate",contradiction:"contradiction",
  denied:"denied",disconnect:"offline",empty:"review-empty",
  replaced:"root",cleared:"review-empty",
})){
  await common("SY02.6-"+fault,async(ctx,a,b)=>{
    put(ctx.dir("A"),U,V.U);
    const old=await preview(ctx,a,{[U]:"added_local"},V.U.length);
    let restore=()=>{},options={fault};
    if(fault==="replaced"){
      const original=ctx.dir("original-R");
      renameSync(ctx.dir("R"),original);
      mkdirSync(ctx.dir("R"));
      restore=()=>{renameSync(ctx.dir("R"),ctx.dir("unused-R"));renameSync(original,ctx.dir("R"));};
      options={};
    }else if(fault==="cleared"){
      restore=hideRemote(ctx);
      options={};
    }
    await blocked(ctx,a,old,options,error);
    await a.close();
    restore();
    a=await ctx.connect();
    await finish(ctx,a,b,{...F,[U]:V.U});
  });
}

await openCase(build,"SY02.6-empty-first",async ctx=>{
  const a=await ctx.connect(),b=await ctx.connect("B");
  const all=Object.fromEntries(comparable.map(p=>[p,"added_local"]));
  await a.preview({fault:"disconnect"},"offline");
  await a.preview({fault:"truncate"},"incomplete");
  const first=await preview(ctx,a,all,size(F));
  assert.deepEqual(first.ok.baseline,{});
  assert.deepEqual(first.ok.remote.files,{});
  await confirm(a,first);
  const old=await preview(ctx,b,Object.fromEntries(comparable.map(p=>[p,"added_remote"])),size(F));
  assert.deepEqual(old.ok.baseline,{});
  const restore=hideRemote(ctx);
  await blocked(ctx,b,old,{},"review-empty");
  await b.close();
  restore();
  await finish(ctx,a,await ctx.connect("B"));
});

await common("SY02.6-baseline",async(ctx,a,b)=>{
  edit(ctx,"A",N,V.N甲);
  const proposal=await preview(ctx,a,{[N]:"modified_local"},V.N甲.length);
  await reject(ctx,a,proposal,"confirm-update");
  const view=await preview(ctx,a,{[N]:"modified_local"},V.N甲.length);
  const path=ctx.dir("PA/verified-R.json"),saved=ctx.dir("held-receipt");
  renameSync(path,saved);
  await reject(ctx,a,view,"receipt-changed",update);
  await a.close();
  renameSync(saved,path);
  a=await ctx.connect();
  await confirm(a,await preview(ctx,a,{[N]:"modified_local"},V.N甲.length),update);
  await confirm(b,await preview(ctx,b,{[N]:"modified_remote"},V.N甲.length),update);
  await finish(ctx,a,b,{...F,[N]:V.N甲});
});

await common("SY02.6-replaced-file",async(ctx,a,b)=>{
  edit(ctx,"A",N,V.N甲);
  const view=await preview(ctx,a,{[N]:"modified_local"},V.N甲.length);
  archive(ctx,"R",N);
  put(ctx.dir("R"),N,F[N]);
  await reject(ctx,a,view,"stale",update);
  await a.close();
  a=await ctx.connect();
  await confirm(a,await preview(ctx,a,{[N]:"modified_local"},V.N甲.length),update);
  await confirm(b,await preview(ctx,b,{[N]:"modified_remote"},V.N甲.length),update);
  await finish(ctx,a,b,{...F,[N]:V.N甲});
});

await openCase(build,"SY02.6-bulk",async ctx=>{
  for(const path of [P,T,N])archive(ctx,"A",path);
  await settle(ctx);
  const a=await ctx.connect(),b=await ctx.connect("B");
  for(const path of [K,J])archive(ctx,"A",path);
  const view=await preview(ctx,a,{[K]:"removed_local",[J]:"removed_local"});
  await reject(ctx,a,view,"review-empty",{confirm_deletes:[K,J]});
  for(const path of [K,J])put(ctx.dir("A"),path,F[path]);
  await finish(ctx,a,b,{[K]:F[K],[J]:F[J]});
});
console.log("SY02.1–SY02.6 OK");
