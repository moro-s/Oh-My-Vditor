import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {compile} from "./harness.mjs";
import {drive,bind,button,close,start,wait} from "./ui-driver.mjs";
import {pick,select} from "../m2/stage24.mjs";
import {K,T,F} from "./fixtures.mjs";

const build=compile();
const get=(ctx,s,k)=>readFileSync(ctx.dir(s+"/"+k));
const data=Buffer.alloc(65536,65);
await drive(build,"SY07.3-responsiveness",ctx=>writeFileSync(ctx.dir("A/"+T),data),async({p,c,ctx,b})=>{
  await pick(p);await bind(p);
  await p.evaluate(()=>{space.options.mode="sv";space.options.auto=true;space.options.delay=1;});
  await select(p,K);
  const src=p.locator("#editor textarea.vditor-sv");await src.waitFor();
  const metrics=[];
  async function hold(event,action){
    // A mid-stream pause must be armed before copying starts.
    c.transferFault=event==="half"?{barrier:{at:"half",index:1}}:undefined;
    let entered,release;
    const signal=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
    c.signal=async e=>{if(e.event===event){entered();await gate;}};
    try{
      if(event==="listing")await p.locator("#sync").click();
      else {await start(p);await button(p,"确认同步");}
      const timeout=AbortSignal.timeout(15000);
      await Promise.race([signal,new Promise((_,reject)=>timeout.onabort=()=>reject(Error(event)))]);
      await action();
    }finally{release();c.signal=()=>{};c.transferFault=undefined;}
  }
  for(const event of ["listing","half"]){
    await hold(event,async()=>{
      const t=performance.now();
      await button(p,"取消");
      await p.getByText("正在安全停止…",{exact:true}).waitFor();
      const ms=Math.ceil(performance.now()-t);
      const n=c.events.length;
      await p.evaluate(()=>panel.compare());assert.equal(c.events.length,n);
      metrics.push({event,ms});assert.ok(ms<=2000);
    });
    await wait(p,"failed");
    assert.equal(await p.evaluate(()=>panel.error),"cancelled");
    await close(p);assert.deepEqual(get(ctx,"R",T),F[T]);
  }
  const next="已保存 · 与当前传输无关\n";
  await hold("staged",async()=>{
    await button(p,"继续编辑当前笔记");
    await src.fill(next);
    const t=performance.now();
    while(!get(ctx,"A",K).equals(Buffer.from(next))){
      assert.ok(performance.now()-t<3000,"autosave timeout");
      await p.waitForTimeout(20);
    }
    const ms=Math.ceil(performance.now()-t);assert.ok(ms<=3000);
    metrics.push({event:"save",ms});
    assert.equal(await p.evaluate(()=>books.run("switch","b")),false);
    assert.deepEqual(get(ctx,"R",K),F[K]);
  });
  await wait(p,"partial");
  await button(p,"查看结果");await close(p);
  assert.deepEqual(get(ctx,"R",T),data);assert.deepEqual(get(ctx,"R",K),F[K]);
  await start(p);assert.deepEqual(c.preview.ok.items,{[K]:"upload"});
  await button(p,"确认同步");await wait(p,"complete");await close(p);
  assert.equal(get(ctx,"R",K).toString(),next);
  console.log(metrics);ctx.save("latency",metrics);
  await b.fill(await b.preview(),undefined,undefined,{updates:true});
});
