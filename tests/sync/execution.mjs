// SY03. Desktop persistence and refresh run separately in queue.mjs.
import assert from "node:assert/strict";
import {readFileSync,renameSync,writeFileSync,chmodSync,readdirSync} from "node:fs";
import {setTimeout as wait} from "node:timers/promises";
import {compile,openCase,settle} from "./harness.mjs";
import {F,J,K,N,P,T,variants as V,put,hash,expected,frozen} from "./fixtures.mjs";

const build=compile();
const {performance:ignored,...fixed}=frozen();
assert.deepEqual(expected(),fixed);
const U="新增/周报.md",attachment=Buffer.from("新版附件\n");
const update={updates:true},del={confirm_deletes:[K]};
const read=(ctx,path)=>readFileSync(ctx.dir(path));
const receipt=(ctx,side="A")=>JSON.parse(read(ctx,"P"+side+"/verified-R.json")).files;
const write=(ctx,side,path,value)=>writeFileSync(ctx.dir(side+"/"+path),value);
const hide=(ctx,side,path)=>renameSync(ctx.dir(side+"/"+path),ctx.dir("held-"+side+"-"+path.split("/").at(-1)));
const scripts=(ctx,side)=>readdirSync(ctx.dir("P"+side)).filter(k=>k.endsWith(".intent"));
function backup(ctx,side,path,bytes){
  assert.ok(scripts(ctx,side).some(name=>{
    const prefix="P"+side+"/";
    const {path:p,action,expected}=JSON.parse(read(ctx,prefix+name));
    const old=expected[action==="upload"||action==="delete_remote"?"remote":"local"];
    if(p!==path||!old||old.sha256!==hash(bytes)||!readdirSync(ctx.dir("P"+side)).includes(name.replace(".intent",".backup")))return false;
    assert.deepEqual(read(ctx,prefix+name.replace(".intent",".backup")),bytes);
    return true;
  }),"missing independent backup "+path);
}
async function preview(c,items,opts={}){
  const v=await c.preview(opts);
  assert.deepEqual(v.ok.items,items);
  return v;
}
async function send(c,items,options={}){
  const v=await preview(c,items);
  const r=await c.fill(v,undefined,undefined,options);
  assert.equal(r.counts.verified-v.counts.verified,Object.keys(items).length);
  return r;
}
async function finish(ctx,a,b,files){
  const end=await settle(ctx,a,b);
  for(const side of ["A","B","R"]){
    assert.deepEqual(Object.keys(end[side]).sort(),Object.keys(files).sort());
    for(const [p,buf] of Object.entries(files))assert.deepEqual(read(ctx,side+"/"+p),buf);
  }
}
async function unchanged(ctx,c,v,err,fault,options=update){
  const before=await ctx.snapshot("before-refusal");
  const r=await c.fill(v,err,fault,options);
  for(const k of ["verified","replacements","removals","creates"])assert.equal(r.counts[k],v.counts[k]);
  const after=await ctx.snapshot("refused");
  for(const k of ["A","B","R"])assert.deepEqual(after[k],before[k]);
  for(const k of ["PA","PB"])assert.deepEqual(after[k]["verified-R.json"],before[k]["verified-R.json"]);
}
const common=(id,test)=>openCase(build,id,async ctx=>{
  await settle(ctx);
  await test(ctx,await ctx.connect(),await ctx.connect("B"));
});
const all=action=>Object.fromEntries(Object.keys(F).map(p=>[p,action]));

await openCase(build,"SY03.1-transfer",async ctx=>{
  const a=await ctx.connect(),b=await ctx.connect("B");
  const up=await send(a,all("upload"));
  assert.equal(up.counts.creates,5);
  assert.deepEqual(readdirSync(ctx.dir("B")),[]);
  const down=await send(b,all("download"));
  assert.equal(down.counts.reads,5);
  for(const p of Object.keys(F))assert.deepEqual(read(ctx,"B/"+p),F[p]);
  write(ctx,"A",T,attachment);write(ctx,"A",N,V.N甲);
  for(const [c,d] of [[a,"upload"],[b,"download"]]){
    const v=await preview(c,{[N]:d,[T]:d});
    assert.deepEqual(v.ok.plan.steps.map(s=>s.path),[T,N]);
    assert.equal(v.ok.plan.transfer_bytes,V.N甲.length+attachment.length);
    const done=await c.fill(v,undefined,undefined,update);
    assert.equal(done.counts.replacements,2);
    backup(ctx,c.side,T,F[T]);backup(ctx,c.side,N,F[N]);
  }
  await finish(ctx,a,b,{...F,[N]:V.N甲,[T]:attachment});
});

for(const id of ["replace","occupy","expired"]){
  await common("SY03.3-"+id,async(ctx,a,b)=>{
    const occupied=id==="occupy",path=occupied?U:N;
    if(occupied)put(ctx.dir("B"),U,V.U);else write(ctx,"B",N,V.N甲);
    await send(b,{[path]:"upload"},update);
    const proposal=await preview(a,{[path]:"download"});
    if(id==="replace"){hide(ctx,"A",N);put(ctx.dir("A"),N,V.N乙);}
    if(occupied)put(ctx.dir("A"),U,V.U乙);
    await unchanged(ctx,a,proposal,"stale",id==="expired"?"expired":undefined);
    await a.close();a=await ctx.connect();
    if(id!=="expired"){
      await preview(a,{[path]:"conflict"});
      // Operator keeps the external bytes outside the lab's live roots.
      renameSync(ctx.dir("A/"+path),ctx.dir("external"));
      if(!occupied)put(ctx.dir("A"),N,F[N]);
    }
    await send(a,{[path]:"download"},update);
    await finish(ctx,a,b,occupied?{...F,[U]:V.U}:{...F,[N]:V.N甲});
  });
}

for(const id of ["update","create","delete","revert","in-place"]){
  await common("SY03.4-"+id,async(ctx,a,b)=>{
    const p=id==="create"?U:id==="delete"?K:N;
    const added=p===U,removed=p===K,back=id==="revert"||id==="in-place";
    const left=added?V.U:removed?V.K甲:V.N甲,right=added?V.U乙:V.N乙;
    if(added){put(ctx.dir("A"),p,left);put(ctx.dir("B"),p,right);}
    else{
      write(ctx,"A",p,left);
      if(removed)hide(ctx,"B",p);else write(ctx,"B",p,right);
    }
    const outgoing=await preview(a,{[p]:"upload"});
    const pending=await preview(b,{[p]:removed?"delete_remote":"upload"});
    if(id==="in-place"){
      // Independent external writer reuses the same file ID and bytes.
      await wait(20);write(ctx,"R",p,left);await wait(20);write(ctx,"R",p,F[p]);
      await a.call({action:"cancel"});
    }else{
      await a.fill(outgoing,undefined,undefined,update);
      if(back){write(ctx,"A",p,F[p]);await send(a,{[p]:"upload"},update);}
    }
    await unchanged(ctx,b,pending,"stale",undefined,removed?del:update);
    await b.close();b=await ctx.connect("B");
    if(back){
      if(id==="in-place")write(ctx,"A",p,F[p]);
      await send(b,{[p]:"upload"},update);
      await send(a,{[p]:"download"},update);
    }else{
      await preview(b,{[p]:"conflict"});
      if(!removed)hide(ctx,"B",p);
      put(ctx.dir("B"),p,left);
    }
    await finish(ctx,a,b,{...F,[p]:back?right:left});
  });
}

for(const action of ["create","replace","delete"]){
  await common("SY03.5-"+action,async(ctx,a,b)=>{
    const creating=action==="create",removing=action==="delete";
    const p=creating?U:removing?K:P;
    if(creating)put(ctx.dir("A"),p,V.U);
    else if(removing)hide(ctx,"A",p);
    else write(ctx,"A",p,V.blue);
    const items={[p]:removing?"delete_remote":"upload"},choice=removing?del:update;
    const faults={read_only:"read-only",occupied:"occupied",no_space:"no-space",
      short_stage:"digest",flush:"flush",unsupported:"unsupported",before_commit:"before-commit"};
    for(const [fault,err] of Object.entries(faults)){
      const view=await preview(a,items,fault==="unsupported"?{fault}:{});
      assert.equal(view.ok.writable,fault!=="unsupported");
      await unchanged(ctx,a,view,err,fault==="unsupported"?undefined:fault,choice);
      if(creating)assert.ok(!readdirSync(ctx.dir("R")).includes("新增"));
    }
    if(!creating){
      assert.equal(JSON.parse(read(ctx,"PA/progress-R.json")).attempts.at(-1).phase,"aborted");
      backup(ctx,"A",p,F[p]);
      const file=ctx.dir("R/"+p);
      chmodSync(file,0o444);
      try {await unchanged(ctx,a,await preview(a,items),"locked",undefined,choice);}
      finally{chmodSync(file,0o644);}
    }
    await send(a,items,choice);
    await send(b,{[p]:removing?"delete_local":"download"},choice);
    const files={...F};
    if(removing)delete files[p];else files[p]=creating?V.U:V.blue;
    if(!creating)for(const side of ["A","B"])backup(ctx,side,p,F[p]);
    await finish(ctx,a,b,files);
  });
}

await common("SY03.5-partial",async(ctx,a,b)=>{
  write(ctx,"A",P,V.blue);write(ctx,"A",N,V.N甲);
  const view=await preview(a,{[P]:"upload",[N]:"upload"});
  const failed=await a.fill(view,"before-commit","second",update);
  assert.equal(failed.counts.verified,1);
  assert.equal(receipt(ctx)[P].present.sha256,hash(V.blue));
  assert.equal(receipt(ctx)[N].present.sha256,hash(F[N]));
  assert.deepEqual(read(ctx,"R/"+N),F[N]);
  assert.deepEqual(read(ctx,"R/"+P),V.blue);
  backup(ctx,"A",N,F[N]);backup(ctx,"A",P,F[P]);
  const partial=await ctx.snapshot("partial");
  await a.close();a=await ctx.connect();
  await send(a,{[N]:"upload"},update);
  assert.deepEqual((await ctx.snapshot("retry")).R[P],partial.R[P]);
  await send(b,{[P]:"download",[N]:"download"},update);
  await finish(ctx,a,b,{...F,[P]:V.blue,[N]:V.N甲});
});
console.log("SY03 native execution OK");
