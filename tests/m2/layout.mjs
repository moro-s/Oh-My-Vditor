import {runDesktop} from "../desktop.mjs";
import {writable} from "./writable.mjs";
import {pick,select,at,click} from "./stage24.mjs";
import {join} from "node:path";
import {writeFile,readFile} from "node:fs/promises";
import assert from "node:assert/strict";

const {a,prepare,verify}=await writable();
const home="[项目](项目/周报.md#结论)\n";
await writeFile(join(a,"首页.md"),home);
await writeFile(join(a,"项目/周报.md"),"## 结论\n\n年度总结\n");
const names=Array.from({length:27},(_,i)=>"系统设计与数据治理长中文标题-"+i+".md");
for(const name of names)await writeFile(join(a,name),"## 摘要\n\n季度总结");
const prefs=p=>p.locator('#tools [title="全局设置"]').click();
const set=(p,label)=>click(p,".appearance",label);
const done=p=>click(p,".preferences","完成");
async function drag(p,from,to,esc=false){
  const start=at(p,from),end=at(p,to);
  await start.hover();
  const box=await end.boundingBox();
  await p.mouse.down();
  await p.mouse.move(box.x+24,box.y+8,{steps:10});
  if(esc)await p.keyboard.press("Escape");
  else await p.locator(".dropTarget").waitFor();
  await p.mouse.up();
}
await runDesktop(async p=>{
  const c=await p.context().newCDPSession(p);
  const viewport=(width,height,deviceScaleFactor=1)=>c.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor,mobile:false});
  await viewport(1100,820);
  await pick(p);
  await select(p,"项目/周报.md");
  await drag(p,"项目/周报.md","归档",true);
  assert.equal(await p.locator("#change").count(),0);
  for(const action of ["取消","确认移动到文件夹"]){
    await drag(p,"项目/周报.md","归档");
    await p.locator("#change .linkReview").getByText(/归档/).first().waitFor();
    assert.equal(await readFile(join(a,"首页.md"),"utf8"),home);
    await click(p,"#change .actions",action);
    await p.locator("#change").waitFor({state:"detached"});
  }
  assert.equal(await readFile(join(a,"首页.md"),"utf8"),home.replace("项目/","归档/"));
  console.log("V07 pointer escape, preview, cancel, confirmed move and inbound link OK");
  await p.locator(".current .pinTab").click();
  await select(p,"项目/嵌套/报告.md");
  await select(p,"备选/报告.md");
  for(const path of ["项目/嵌套/报告.md","备选/报告.md"]){
    assert.equal(await p.locator('.tabTitle[title="'+path+'"]').innerText(),path);
  }
  for(const path of names)await select(p,path);
  await p.waitForFunction(()=>document.querySelectorAll(".docTab").length===30);
  await p.locator("#editor [data-view=sv]").click();
  await prefs(p);await click(p,"#tabs","保存与恢复");
  await p.locator(".savePrefs input").first().uncheck();await done(p);
  const source=p.locator("#editor textarea.vditor-sv");
  await source.fill("保留未保存的文字");
  await p.locator(".current .dot").waitFor();
  const layout=()=>p.locator('#tools [title="布局"]').click();
  const swap=async()=>{await layout();await click(p,"#popup","左右互换");};
  const textSize=await p.evaluate(()=>["--font","--width","--l","--r","--h"].map(n=>document.body.style.getPropertyValue(n)));
  let count=0;
  for(const style of ["现代","紧凑"])for(const theme of ["深色","浅色"])for(const wrap of ["单行","多行"]){
    await prefs(p);await set(p,style);await set(p,theme);await set(p,wrap);await done(p);
    for(const [width,height] of [[760,540],[1100,820],[1524,1083]])for(const scale of [1,1.5]){
      await viewport(width,height,scale);
      await p.waitForFunction(()=>{
        const box=s=>document.querySelector(s).getBoundingClientRect();
        const a=box(".docTab.current"),b=box("#documents");
        return a.top>=b.top-1 && a.bottom<=b.bottom+1 && a.left>=b.left-1 && a.right<=b.right+1;
      });
      const [bar,rows,menu,overflow]=await p.evaluate(()=>{
        const d=document.querySelector("#documents");
        const small=[...document.querySelectorAll("#menus button,#tools button,#tabStrip button,#list button,.mode button,#outline .arrow,.format .vditor-toolbar__item>button,#syncBar button")].filter(b=>b.getClientRects().length && (b.offsetWidth<24 || b.offsetHeight<24));
        return [document.querySelector("header").offsetHeight,d.offsetHeight/document.querySelector(".docTab").offsetHeight,
          small.map(b=>[b.title||b.className,b.offsetWidth,b.offsetHeight]),
          document.body.scrollWidth-innerWidth];
      });
      assert.equal(bar,style==="现代"?40:32);
      assert.deepEqual(menu,[]);
      // Fractional device pixels can round body width up by a single CSS pixel.
      assert.ok(overflow<=1);
      assert.ok(wrap==="单行"?rows===1:rows>=2 && rows<=3);
      count++;
    }
    await swap();
    await p.locator("#tabList").click();
    assert.equal(await p.locator("#tabStrip #popup button").count(),30);
    await p.locator("#tabStrip #popup button").first().click();
    await p.locator(".docTab.pinned.current").waitFor();
    await p.locator("#tabList").click();await p.locator("#tabStrip #popup button").last().click();
    assert.equal(await source.inputValue(),"保留未保存的文字");
    assert.deepEqual(await p.evaluate(()=>["--font","--width","--l","--r","--h"].map(n=>document.body.style.getPropertyValue(n))),textSize);
    assert.equal(await p.locator(".docTab.pinned .closeTab").count(),0);
  }
  console.log("V03/V08/V09 dimensions, themes, density, layouts and active tabs",count);
  await p.locator(".docTab").nth(28).locator(".closeTab").click();
  await p.waitForFunction(()=>document.querySelectorAll(".docTab").length===29);
  assert.equal(await source.inputValue(),"保留未保存的文字");
  await verify();
},{prepare,afterRestart:async p=>{
  await p.locator("body.light.denseUI #tabStrip.wrapTabs").waitFor();
  console.log("Global appearance and wrapping restored after restart");
}});
