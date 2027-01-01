// Inspect the changed controls only. No system display changes or user data.
import assert from "node:assert/strict";
import {compile} from "./harness.mjs";
import {drive,bind,start,close} from "./ui-driver.mjs";
import {pick,select} from "../m2/stage24.mjs";
import {put} from "./fixtures.mjs";
import {unlinkSync} from "node:fs";

const paths=Array.from({length:24},(_,i)=>"中文资料与系统设计".repeat(5)+"-"+i+".md");
await drive(compile(),"SY07.4-scroll",ctx=>{
  for(const path of paths)put(ctx.dir("A"),path,("## "+path+"\n\n内容\n\n").repeat(40));
},async({p,ctx})=>{
  await pick(p);await bind(p);
  await p.evaluate(()=>{space.prefs.wrapTabs=true;space.options.mode="sv";});
  for(const path of paths.slice(0,9))await select(p,path);
  const result=[];
  const cdp=await p.context().newCDPSession(p);
  for(const [width,height,deviceScaleFactor] of [[1164,591,1.65],[1165,590,1.1]]){
    await cdp.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor,mobile:false});
    for(const light of [false,true]){
      await p.evaluate(light=>{space.prefs.light=light;space.prefs.compact=light;},light);
      await p.waitForTimeout(200);
      const bar=p.locator("#documents");
      const tabs=await bar.evaluate(el=>{
        const rows=[...el.children].filter(t=>t.offsetTop===el.firstElementChild.offsetTop);
        return {count:rows.length,width:el.scrollWidth-el.clientWidth,
          overflow:el.scrollHeight-el.clientHeight,native:getComputedStyle(el).scrollbarWidth,
          ends:rows.map(t=>t.querySelector(".tabEnd")?.innerText)};
      });
      assert.ok(tabs.count>=2&&tabs.width<=1&&tabs.overflow>0);
      assert.equal(tabs.native,"none");
      assert.ok(tabs.ends.every(Boolean)&&new Set(tabs.ends).size===tabs.count);
      await bar.evaluate(el=>el.scrollTop=0);
      await bar.hover();await p.mouse.wheel(0,480);
      await p.waitForFunction(()=>document.querySelector("#documents").scrollTop>0);
      await start(p);
      const rails=await p.evaluate(()=>["#syncDialog .body","#list","#outline",".paper","#editor textarea.vditor-sv"].map(selector=>{
        const el=document.querySelector(selector);
        const css=part=>getComputedStyle(el,"::-webkit-scrollbar"+part);
        return {selector,size:css("").width,button:css("-button").display,color:css("-thumb").backgroundColor,
          radius:css("-thumb").borderRadius,track:css("-track").backgroundColor};
      }));
      for(const item of rails){
        assert.equal(item.size,"10px");assert.equal(item.button,"none");
        assert.equal(item.radius,"10px");assert.equal(item.track,"rgba(0, 0, 0, 0)");
      }
      const body=p.locator("#syncDialog .body");
      await body.hover();await p.mouse.wheel(0,420);
      await p.waitForFunction(()=>document.querySelector("#syncDialog .body").scrollTop>0);
      const id=width+"-"+light;
      await p.locator("#syncDialog").screenshot({path:ctx.dir("evidence/rail-"+id+".png")});
      await close(p);
      await p.locator("#tabStrip").screenshot({path:ctx.dir("evidence/tab-"+id+".png")});
      result.push({id,tabs,rails});
    }
  }
  assert.notEqual(result[0].rails[0].color,result[1].rails[0].color);
  ctx.save("scroll",result);
  for(const path of paths)unlinkSync(ctx.dir("A/"+path));
});
