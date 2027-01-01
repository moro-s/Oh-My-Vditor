import assert from "node:assert/strict";
import {readFileSync,writeFileSync,unlinkSync} from "node:fs";
import {compile,openCase,settle} from "./harness.mjs";
import {drive,button,bind,close,idle,prefs,start,state,wait} from "./ui-driver.mjs";
import {pick,menu,click,select} from "../m2/stage24.mjs";
import {F,N,K,J,P,variants as V,put} from "./fixtures.mjs";
const build=compile();
const read=(ctx,side,path)=>readFileSync(ctx.dir(side+"/"+path));
const change=(ctx,side,path,data)=>writeFileSync(ctx.dir(side+"/"+path),data);
const upload=async(b,deletes=[])=>b.fill(await b.preview(),undefined,undefined,{updates:true,confirm_deletes:deletes});
await openCase(build,"SY06.3-selection",async ctx=>{
  await settle(ctx);
  const a=await ctx.connect(),b=await ctx.connect("B");
  // Drop one still-unmodified note and change an image and its referring note.
  unlinkSync(ctx.dir("A/"+K));change(ctx,"A",P,V.blue);change(ctx,"A",N,V.N甲);
  const before=await ctx.snapshot("prepared");
  for(const [selected,code] of [[[],"selection"],[[1,1],"selection"],[[99],"selection"],
    [[2],"selection"],[[1],"dependency"]]){
    const v=await a.preview();
    assert.deepEqual(v.ok.plan.steps.map(s=>s.path),[P,N,K]);
    await a.fill(v,code,undefined,{updates:true,selected});
  }
  assert.deepEqual(await ctx.snapshot("refused"),before);
  const v=await a.preview();
  const response=await a.fill(v,undefined,undefined,{updates:true,selected:[0,1]});
  assert.equal(response.ok.remaining,1);
  const after=await ctx.snapshot("partial");
  assert.deepEqual(after.R[K],before.R[K]);
  assert.deepEqual(read(ctx,"R",P),V.blue);assert.deepEqual(read(ctx,"R",N),V.N甲);
  await a.fill(await a.preview(),undefined,undefined,{confirm_deletes:[K]});
  await b.fill(await b.preview(),undefined,undefined,{updates:true,confirm_deletes:[K]});
  await settle(ctx,a,b);
});

async function entries(p,c){
  for(const file of [false,true]){
    if(file){await p.locator("#menus button").first().click();await menu(p,"同步");}
    else await p.locator("#sync").click();
    await p.locator("#syncPrefs").waitFor();
    assert.match(await p.locator("#syncPrefs").innerText(),/仅本地/);
    assert.equal(c.requestCount,0);
    await p.keyboard.press("Escape");
    await p.locator(".preferences").waitFor({state:"detached"});
    assert.equal(await p.evaluate(()=>document.activeElement?.textContent?.trim()),file?"文件":"同步");
  }
}
await drive(build,"SY06.1",()=>{},async({p,c,ctx})=>{
  await entries(p,c);
  await pick(p);await entries(p,c);
  await bind(p);
  const before=await ctx.snapshot("ready");
  for(const file of [false,true]){
    await start(p,file);
    assert.deepEqual(await p.evaluate(()=>panel.view.items),{});
    await close(p);
    assert.equal(await p.evaluate(()=>document.activeElement?.textContent?.trim()),file?"文件":"同步");
  }
  assert.deepEqual(c.events,["bind","preview","cancel","preview","cancel"]);
  await p.locator('[title="全局设置"]').click();await click(p,"#tabs","同步");
  assert.match(await p.locator("#syncPrefs").innerText(),/中文 库[\s\S]*模拟端 R/);
  assert.deepEqual(await ctx.snapshot("cancelled"),before);
});

await drive(build,"SY06.2",ctx=>unlinkSync(ctx.dir("A/"+K)),async({p,c,ctx})=>{
  await pick(p);await bind(p);await start(p);
  assert.equal(await p.evaluate(k=>panel.view.items[k],K),"delete_remote");
  assert.ok((await state(p)).info.last);
  assert.equal(await p.evaluate(()=>panel.bind("模拟端 R2")),false);
  await close(p);
  for(const [name,action] of [["模拟端 R2","upload"],["模拟端 R","align"]]){
    await bind(p,name);
    const info=(await state(p)).info;
    assert.deepEqual(info,{endpoint:name,last:null,pending:null,error:"",log:[]});
    await start(p);
    const items=await p.evaluate(()=>panel.view.items);
    assert.equal(items[J],action);assert.equal(items[K],action==="upload"?undefined:"download");
    assert.ok(!(await state(p)).info.last);
    await close(p);
  }
  await bind(p,"");assert.equal((await state(p)).status,"仅本地");
  assert.equal(c.requestCount,6);
  assert.deepEqual(read(ctx,"R",K),F[K]);
  put(ctx.dir("A"),K,F[K]);
});

const U="新增/周报.md",T="_resources/说明.txt";
async function conflict(ctx,b){
  change(ctx,"A",N,V.N甲);change(ctx,"B",N,V.N乙);await upload(b);
}
const ready=p=>p.locator("#syncDialog .inspect").first();
async function merge(p){
  await ready(p).click();
  await button(p,"手动合并");
  const edit=p.locator("#mergeBody");
  await edit.fill((await edit.inputValue()).replace("甲稿","合稿"));
  await button(p,"应用合并稿");await idle(p);
}
await drive(build,"SY06.3",async(ctx,b)=>{
  put(ctx.dir("A"),U,V.U);unlinkSync(ctx.dir("A/"+K));
  change(ctx,"B",T,Buffer.from("另一份文本"));
  await conflict(ctx,b);
},async({p,ctx,c,b})=>{
  await pick(p);await bind(p);
  const before=await ctx.snapshot("ready");
  await start(p);
  assert.deepEqual(await p.evaluate(()=>panel.view.items),{[U]:"upload",[N]:"conflict",[T]:"download",[K]:"delete_remote"});
  assert.match(await p.locator(".summary").innerText(),new RegExp((V.U.length+Buffer.byteLength("另一份文本"))+" B"));
  const old=(await state(p)).info.last;
  await close(p);assert.deepEqual(await ctx.snapshot("cancelled"),before);
  // A single checked row must not bypass a pending conflict it links to.
  change(ctx,"A",U,Buffer.from("[会议](../项目%20甲/会议.md)\n"));
  await start(p,true);
  for(const path of [K,T,N])await p.getByLabel("选择 "+path,{exact:true}).uncheck();
  await button(p,"确认同步");await wait(p,"failed");
  assert.equal((await state(p)).error,"dependency");
  assert.deepEqual((await ctx.snapshot("blocked")).R,before.R);
  change(ctx,"A",U,V.U);
  await button(p,"重新比较");await wait(p,"preview");
  const ok=p.locator("#syncDialog .foot .primary");
  assert.ok(await ok.isDisabled());
  for(const path of [K,T,N])await p.getByLabel("选择 "+path,{exact:true}).uncheck();
  const calls=c.events.filter(v=>v==="confirm").length;
  await ok.evaluate(el=>{el.click();el.click();});
  await wait(p,"partial");
  assert.equal(c.events.filter(v=>v==="confirm").length,calls+1);
  assert.deepEqual(read(ctx,"R",U),V.U);
  assert.deepEqual(read(ctx,"R",N),V.N乙);
  assert.deepEqual(read(ctx,"R",K),F[K]);
  assert.deepEqual(read(ctx,"A",T),F[T]);
  assert.equal((await state(p)).info.pending,3);
  assert.equal((await state(p)).info.last,old);
  await button(p,"重新比较");await wait(p,"preview");await merge(p);
  assert.ok(await ok.isDisabled());await p.getByLabel("确认删除").check();
  c.signal=({event})=>event==="intent"?"offline":undefined;
  await ok.click();await wait(p,"failed");
  assert.equal((await state(p)).error,"offline");assert.equal((await state(p)).info.last,old);
  c.signal=()=>{};
  await button(p,"重新比较");await wait(p,"preview");await merge(p);
  await p.getByLabel("确认删除").check();
  await ok.click();await wait(p,"complete");
  assert.equal((await state(p)).count,3);
  assert.ok((await state(p)).info.last>old);
  assert.deepEqual(c.progress,[1,1,2,3]);
  for(const side of ["A","R"]){
    assert.deepEqual(read(ctx,side,N),V.N合);
    assert.deepEqual(read(ctx,side,T),Buffer.from("另一份文本"));
    assert.throws(()=>read(ctx,side,K),{code:"ENOENT"});
  }
  await close(p);
  await b.fill(await b.preview(),undefined,undefined,{updates:true,confirm_deletes:[K]});
});

async function tabTo(p,text){
  for(let i=0;i<24;i++){
    if(await p.evaluate(t=>document.activeElement.textContent.trim()===t,text))return;
    await p.keyboard.press("Tab");
  }
  throw Error("Tab focus "+text);
}
await drive(build,"SY06.4",conflict,async({p,ctx,b})=>{
  await pick(p);await bind(p);await start(p);
  const snap=await ctx.snapshot("ready");
  await ready(p).click();await button(p,"返回");
  assert.ok(await ready(p).evaluate(e=>e===document.activeElement));
  await p.keyboard.press("Enter");await tabTo(p,"手动合并");await p.keyboard.press("Enter");
  await p.locator("#mergeBody:focus").waitFor();
  await p.keyboard.type("test");
  await p.evaluate(()=>{
    const el=document.activeElement;
    el.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true}));
    el.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",isComposing:true,bubbles:true}));
    el.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",isComposing:true,bubbles:true}));
    el.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true}));
  });
  assert.match(await p.locator("#mergeBody").inputValue(),/test/);
  await p.keyboard.press("Escape");
  await p.locator("#continueEdit:focus").waitFor();
  await p.keyboard.press("Enter");
  assert.match(await p.locator("#mergeBody").inputValue(),/test/);
  await p.keyboard.press("Escape");await button(p,"放弃修改");
  await close(p);
  assert.deepEqual(await ctx.snapshot("cancelled"),snap);
  await start(p);
  await tabTo(p,"查看差异");await p.keyboard.press("Enter");await p.locator("#goBack:focus").waitFor();
  await p.keyboard.press("Escape");await p.locator(".inspect:focus").waitFor();
  await p.keyboard.press("Enter");await p.locator("#goBack:focus").waitFor();
  await tabTo(p,"保留双方 · 远端为原件");await p.keyboard.press("Enter");await idle(p);
  assert.equal(await p.evaluate(k=>panel.choices.decisions[k],N),"keep_remote");
  await close(p);
  assert.deepEqual(await ctx.snapshot("keyboard-cancelled"),snap);
  await start(p);await ready(p).click();await button(p,"保留双方 · 本机为原件");await idle(p);
  await click(p,".linkChoice","远端");await idle(p);
  await p.getByLabel("确认更新以上引用").check();
  const copy=await p.evaluate(n=>panel.review.copies[n].path,N);
  await button(p,"确认同步");await wait(p,"complete");
  for(const side of ["A","R"]){
    assert.deepEqual(read(ctx,side,copy),V.N乙);
    assert.deepEqual(read(ctx,side,N),V.N甲);
    assert.notDeepEqual(read(ctx,side,J),F[J]);
  }
  await close(p);
  await b.fill(await b.preview(),undefined,undefined,{updates:true});
});

const secret="SYNTHETIC_TOKEN_6824";
await drive(build,"SY06.5",ctx=>put(ctx.dir("A"),secret+".md",secret),async({p,c,ctx})=>{
  await pick(p);await bind(p);
  const before=await ctx.snapshot("ready");
  const leak="https://user:"+secret+"@invalid.example/?token="+secret;
  let late;
  for(const stage of ["checking","running","failed"]){
    let held=false,release;
    const gate=new Promise(resolve=>release=resolve);
    c.signal=async({event},seq)=>{
      late=seq;
      if(!held && event===(stage==="running"?"staged":"listing")){
        held=true;
        if(stage==="failed")return "denied";
        await gate;
      }
    };
    c.faultText=stage==="failed"?leak:undefined;
    if(stage==="running"){
      await start(p);await button(p,"确认同步");
    }else await p.locator("#sync").click();
    await p.waitForFunction(stage=>panel.stage===stage,stage);
    if(stage!=="failed"){
      try{
        await assertWait(()=>held);
        assert.equal(await p.evaluate(()=>books.run("switch","b")),false);
        await p.keyboard.press("Escape");
        await p.waitForFunction(()=>panel.stopping);
      }finally{release();}
      await wait(p,"failed");
      assert.equal((await state(p)).error,"cancelled");
    }else await wait(p,"failed");
    await close(p);
    const a=(await state(p)).info;
    assert.ok(!JSON.stringify(a).includes(secret));
    await prefs(p);
    await p.evaluate(()=>{
      window.__TAURI__.core={...window.__TAURI__.core,invoke:((run)=>(cmd,args,...rest)=>{
        if(cmd==="save_copy"){window.diagnostic=args.text;return Promise.resolve(null);}
        return run(cmd,args,...rest);
      })(window.__TAURI__.core.invoke)};
    });
    await click(p,"#syncPrefs","导出脱敏诊断");
    const diagnostic=await p.evaluate(()=>window.diagnostic);
    assert.ok(diagnostic.includes("stage")&&!diagnostic.includes(secret)&&!diagnostic.includes("://")&&!diagnostic.includes(".md"));
    ctx.save("diagnostic-"+stage,{diagnostic});
    await p.keyboard.press("Escape");
    await pick(p,await p.evaluate(()=>books.list.findIndex(x=>x.key==="b")));
    assert.equal(await p.evaluate(seq=>window.notify(seq,700),late),false);
    assert.deepEqual((await state(p)).info,{endpoint:"",error:"",pending:null,last:null,log:[]});
    await pick(p,await p.evaluate(()=>books.list.findIndex(x=>x.key==="a")));
    assert.deepEqual((await state(p)).info,a);
    console.log("isolated",stage);
  }
  const after=await ctx.snapshot("stopped");
  for(const side of ["A","B","R"])assert.deepEqual(after[side],before[side]);
  assert.ok(!readFileSync(ctx.dir("evidence/requests.jsonl"),"utf8").includes(secret));
  unlinkSync(ctx.dir("A/"+secret+".md"));
},{privateData:true});
async function assertWait(fn){
  const deadline=Date.now()+10000;
  while(!fn()){
    assert.ok(Date.now()<deadline,"missing phase");
    await new Promise(resolve=>setTimeout(resolve,20));
  }
}

const paths=Array.from({length:9},(_,i)=>"中文资料与系统设计".repeat(5)+"-"+i+".md");
await drive(build,"SY06.6",ctx=>{
  for(const path of paths)put(ctx.dir("A"),path,("## "+path+"\n\n内容\n\n").repeat(38));
},async({p,ctx,c})=>{
  const cdp=await p.context().newCDPSession(p);
  await pick(p);await bind(p);
  await p.evaluate(()=>{space.prefs.wrapTabs=true;space.options.mode="sv";});
  for(const path of paths)await select(p,path);
  const src=p.locator("#editor textarea.vditor-sv");
  await src.waitFor();
  const stats=[];
  const native=await p.evaluate(()=>[screen.width,screen.height,devicePixelRatio,innerWidth,innerHeight]);
  const snapshot=()=>src.evaluate(el=>[el.value,el.scrollTop,document.querySelector("#editor").scrollTop]);
  for(const scale of [1,1.5]){
    await cdp.send("Emulation.setDeviceMetricsOverride",{width:1280,height:720,deviceScaleFactor:scale,mobile:false});
    for(const compact of [false,true])for(const light of [false,true]){
      await p.evaluate(([compact,light])=>Object.assign(space.prefs,{compact,light}),[compact,light]);
      await p.waitForFunction(([compact,light])=>document.body.classList.contains("denseUI")===compact&&document.body.classList.contains("light")===light,[compact,light]);
      await src.evaluate(el=>{el.scrollTop=140;document.querySelector("#editor").scrollTop=140;});
      await p.waitForTimeout(160);
      const before=await snapshot();
      assert.ok(before[1]||before[2]);
      await start(p);
      const check=async()=>{
        const metrics=await p.evaluate(()=>{
          const box=document.querySelector("#syncDialog"),rows=document.querySelector("#documents").offsetHeight/document.querySelector(".docTab").offsetHeight;
          const buttons=[...box.querySelectorAll(".foot button")].map(el=>{
            const r=el.getBoundingClientRect();
            return [el.textContent.trim(),r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight+1&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el];
          });
          return {buttons,rows,scale:devicePixelRatio,overflow:box.scrollWidth-box.clientWidth};
        });
        assert.ok(Math.abs(metrics.scale-scale)<0.00001,JSON.stringify(metrics));assert.ok(metrics.rows>=2);assert.ok(metrics.overflow<=1);
        assert.ok(metrics.buttons.length&&metrics.buttons.every(v=>v[1]));
        stats.push({compact,light,...metrics});
      };
      await check();
      assert.deepEqual((await p.locator("#syncDialog .path").allTextContents()).toSorted(),paths.toSorted());
      await p.keyboard.press("Tab");
      assert.ok(await p.evaluate(()=>getComputedStyle(document.activeElement).outlineStyle!=="none"));
      const image=Buffer.from((await cdp.send("Page.captureScreenshot",{format:"png",fromSurface:true})).data,"base64");
      writeFileSync(ctx.dir("evidence/layout-"+[scale,compact,light].join("-")+".png"),image);
      assert.deepEqual([image.readUInt32BE(16),image.readUInt32BE(20)],[1280*scale,720*scale]);
      console.log("layout",compact,light,scale,image.readUInt32BE(16),image.readUInt32BE(20));
      await close(p);
      c.signal=({event})=>event==="listing"?"offline":undefined;
      await start(p,false,"failed");await check();c.signal=()=>{};
      await button(p,"重新比较");await wait(p,"preview");await close(p);
      assert.deepEqual(await snapshot(),before);
    }
  }
  ctx.save("layout",{native,stats});
  console.log("8 WebView layouts OK, native",native);
  for(const path of paths)unlinkSync(ctx.dir("A/"+path));
});
console.log("SY06.1–SY06.6 automated OK");
