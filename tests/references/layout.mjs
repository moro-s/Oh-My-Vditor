import {runDesktop} from "../desktop.mjs";
import {fixture,A,B,D} from "./fixture.mjs";
import {pick,select,click,menu} from "../m2/stage24.mjs";
import assert from "node:assert/strict";
const extras=Array.from({length:27},(_,i)=>"测试/长标题-"+i+"-数据治理与版本控制管理和多栏显示测试.md");
const f=await fixture(Object.fromEntries(extras.map(path=>[path,"# 标题\n\n测试专用\n"])));
const tool='#editor [title="插入笔记链接"]';
await runDesktop(async p=>{
  const c=await p.context().newCDPSession(p);
  const viewport=(width,height,deviceScaleFactor)=>c.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor,mobile:false});
  await viewport(1524,1083,1);
  await pick(p);await select(p,B);
  await p.locator(".current .pinTab").click();
  await select(p,D);await select(p,A);
  for(const n of extras)await select(p,n);
  assert.equal(await p.locator(".docTab").count(),30);
  await p.locator('#editor [data-view=sv]').click();
  const prefs=()=>p.locator('#tools [title="全局设置"]').click();
  await prefs();await click(p,"#tabs","保存与恢复");
  await p.locator(".savePrefs input").first().uncheck();await click(p,".preferences","完成");
  await p.locator("#editor textarea.vditor-sv").fill("保留草稿");
  await p.locator(".current .dot").waitFor();
  await select(p,B);
  await p.locator('#editor [data-view=sv]').click();
  let count=0;
  for(const style of ["现代","紧凑"])for(const theme of ["深色","浅色"])for(const wrap of ["单行","多行"]){
    await prefs();
    for(const val of [style,theme,wrap])await click(p,".appearance",val);
    await click(p,".preferences","完成");
    for(const [width,height] of [[760,540],[1524,1083]])for(const scale of [1,1.5]){
      await viewport(width,height,scale);
      await p.locator("#showRefs").press("Enter");
      await p.locator("#references").getByText("2 篇 · 3 处").waitFor();
      await p.locator("#references").getByText(/有修改未保存/).waitFor();
      await p.locator(tool).click();
      await p.locator("#linkChooser [role=option]").first().waitFor();
      if(width===1524 && scale===1 && wrap==="单行"){
        await p.locator("#linkChooser").screenshot({path:".m0-test/m27/"+style+theme+".png"});
      }
      const problems=await p.evaluate(()=>{
        const problems=[];
        for(const el of document.querySelectorAll("#linkChooser button,.refTabs button,.refTools button,#references button")){
          if(!el.getClientRects().length)continue;
          if(el.offsetHeight<24 || el.offsetWidth<24)problems.push([el.title||el.innerText,el.offsetWidth,el.offsetHeight]);
        }
        for(const el of document.querySelectorAll("#linkChooser,#references,#editor .refTools,#right .caption")){
          const r=el.getBoundingClientRect();
          if(r.left<-1 || r.top<-1 || r.right>innerWidth+1 || r.bottom>innerHeight+1 || el.scrollWidth>el.clientWidth+1)problems.push([el.className,r.toJSON(),el.scrollWidth]);
        }
        const option=document.querySelector("#linkChooser [aria-selected=true]");
        if(!option.querySelector(".tick") || parseFloat(getComputedStyle(option).borderLeftWidth)>0)problems.push("legacy selection");
        return problems;
      });
      assert.deepEqual(problems,[]);
      if(width===1524 && scale===1 && wrap==="单行"){
        const box=p.locator("#linkChooser");
        await box.getByText("资料/周报 #1(终).markdown",{exact:true}).click();
        await box.getByText("# 结果 100%",{exact:true}).waitFor();
        await box.screenshot({path:".m0-test/m27/"+style+theme+"-标题.png"});
      }
      await p.keyboard.press("Escape");await p.locator("#linkChooser").waitFor({state:"detached"});
      await p.locator("#refClose").press("Escape");await p.locator("#showRefs:focus").waitFor();
      count++;
    }
    console.log(style,theme,wrap,count);
  }
  assert.equal(count,32);
  await select(p,D);await p.locator("#showRefs").click();
  await p.locator("#references").getByText("0 篇 · 0 处").waitFor();
  await p.locator("#refClose").click();
  const layout=()=>p.locator('#tools [title="布局"]').click();
  await layout();await menu(p,"左右互换");
  await layout();await menu(p,"隐藏目录");
  await p.locator('#tools [title="专注模式"]').click();
  await p.locator('#editor [title="更多操作"]').press("Enter");
  await p.locator("#popup button:focus").waitFor();
  for(const k of ["ArrowUp","ArrowUp","Enter"])await p.keyboard.press(k);
  await p.locator("#refClose:focus").waitFor();
  await p.keyboard.press("Escape");
  await p.locator("body.swapped.noright.noleft").waitFor();
  await p.locator('#editor [title="更多操作"]:focus').waitFor();
  await p.locator('#tools [title="专注模式"]').click();
  await select(p,extras.at(-1));
  assert.equal(await p.locator("#editor textarea.vditor-sv").inputValue(),"保留草稿");
  await f.verify(true);
  console.log("REF06 32 combinations, 30 tabs, draft, swap, focus and keyboard");
},{prepare:f.prepare});
