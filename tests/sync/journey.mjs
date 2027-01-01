import assert from "node:assert/strict";
import {writeFileSync,readFileSync} from "node:fs";
import {compile,openCase,settle} from "./harness.mjs";
import {drive,bind,start,button,close,wait} from "./ui-driver.mjs";
import {pick} from "../m2/stage24.mjs";
import {F,N,J,K,P,variants as V} from "./fixtures.mjs";

const build=compile();
const edit=(ctx,side,path,bytes)=>writeFileSync(ctx.dir(side+"/"+path),bytes);
const all=direction=>Object.fromEntries(Object.keys(F).map(k=>[k,direction]));
const send=async(c,items)=>{
  const view=await c.preview();
  assert.deepEqual(view.ok.items,items);
  await c.fill(view,undefined,undefined,{updates:true});
};
async function keep(client,view,path,picks){
  assert.deepEqual(view.ok.items,{[path]:"conflict"});
  const {ok:{token,review}}=await client.call({action:"review",token:view.ok.token,
    options:{decisions:{[path]:"keep_remote"},picks}});
  assert.deepEqual(review.pending,[]);
  assert.deepEqual(review.edits,{});
  const copy=review.copies[path].path;
  assert.match(copy,/冲突-本机-[0-9a-f]{8}/);
  await client.call({action:"resolve",token,edits:[],confirm_deletes:[]});
  return copy;
}
function bytes(ctx,side,expected){
  for(const [k,v] of Object.entries(expected))
    assert.deepEqual(readFileSync(ctx.dir(side+"/"+k)),v,k);
}
async function verify(ctx,expected){
  const state=await ctx.snapshot("agreed");
  for(const side of ["A","B","R"]){
    assert.deepEqual(Object.keys(state[side]).sort(),Object.keys(expected).sort());
    bytes(ctx,side,expected);
  }
  for(const key of ["PA","PB"]){
    const progress=JSON.parse(readFileSync(ctx.dir(key+"/progress-R.json")));
    assert.ok(progress.complete&&!progress.error);
  }
}
// A operates the real desktop panel, B runs a separate native session.
await drive(build,"SY07.1",()=>{},async({p,ctx,b,c})=>{
  await pick(p);await bind(p);
  const act=async expected=>{
    await start(p);
    assert.deepEqual(c.preview.ok.items,expected);
    await button(p,"确认同步");await wait(p,"complete");await close(p);
  };
  const before=await ctx.snapshot("linked");
  await start(p);assert.deepEqual(c.preview.ok.items,all("upload"));
  await close(p);assert.deepEqual(await ctx.snapshot("cancel"),before);
  await act(all("upload"));bytes(ctx,"R",F);
  await ctx.snapshot("uploaded");
  await send(b,all("download"));bytes(ctx,"B",F);
  await ctx.snapshot("downloaded");
  edit(ctx,"B",N,V.N乙);
  await b.preview({fault:"disconnect"},"offline");
  edit(ctx,"A",N,V.N甲);
  await act({[N]:"upload"});bytes(ctx,"R",{...F,[N]:V.N甲});
  await ctx.snapshot("offline-edit");
  const copy=await keep(b,await b.preview(),N,{[J+"@"+F[J].indexOf("项目")]:"remote"});
  await ctx.snapshot("preserved");
  bytes(ctx,"R",{...F,[N]:V.N甲,[copy]:V.N乙});
  edit(ctx,"B",N,V.N合);
  await send(b,{[N]:"upload"});
  await ctx.snapshot("combined");
  await act({[N]:"download",[copy]:"download"});
  await verify(ctx,{...F,[N]:V.N合,[copy]:V.N乙});
},{initial:false});

// Hold the winning transaction before commit and submit the other client's
// already-issued token while the endpoint lease is actually held.
async function race(ctx,one,two,itemsA,itemsB){
  const [v,w]=await Promise.all([one.preview(),two.preview()]);
  assert.deepEqual(v.ok.items,itemsA);assert.deepEqual(w.ok.items,itemsB);
  let blocked=false;
  const result=await one.call({action:"fill",updates:true,token:v.ok.token,
    fault:{barrier:{at:"staged",index:1}}},undefined,async event=>{
      assert.equal(event.event,"staged");
      const other=await two.fill(w,"busy",undefined,{updates:true});
      assert.equal(other.counts.attempts,w.counts.attempts);
      assert.equal(other.counts.verified,w.counts.verified);
      blocked=true;
      return "continue";
    });
  assert.ok(blocked);assert.equal(result.error,undefined);
  assert.equal(result.counts.verified-v.counts.verified,Object.keys(itemsA).length);
  await ctx.snapshot("race");
}
for(const first of ["A","B"])await openCase(build,"SY07.2-"+first,async ctx=>{
  await settle(ctx);
  const second=first==="A"?"B":"A";
  const one=await ctx.connect(first),two=await ctx.connect(second);
  edit(ctx,"A",N,V.N甲);edit(ctx,"B",K,V.K甲);
  const [left,right]=first==="A"?[N,K]:[K,N];
  await race(ctx,one,two,{[left]:"upload"},{[right]:"upload"});
  // The other writer now uploads and pulls in the same transaction batch.
  await race(ctx,two,one,{[right]:"upload",[left]:"download"},{});
  await send(one,{[right]:"download"});
  const agreed={...F,[N]:V.N甲,[K]:V.K甲};
  await verify(ctx,agreed);
  const colors={A:V.blue,B:V.green};
  for(const side of ["A","B"])edit(ctx,side,P,colors[side]);
  await race(ctx,one,two,{[P]:"upload"},{[P]:"upload"});
  bytes(ctx,"R",{...agreed,[P]:colors[first]});
  const copy=await keep(two,await two.preview(),P,{[N+"@"+F[N].indexOf("../_attachments")]:"remote"});
  await send(one,{[copy]:"download"});
  await verify(ctx,{...agreed,[P]:colors[first],[copy]:colors[second]});
  await settle(ctx,one,two);
});
