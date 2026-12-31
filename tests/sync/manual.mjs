// Operator-only checks. The helper never generates input in manual mode.
import {compile} from "./harness.mjs";
import {drive,bind,idle} from "./ui-driver.mjs";
import {pick} from "../m2/stage24.mjs";
import {K,variants as V,put} from "./fixtures.mjs";
import {writeFileSync,readFileSync} from "node:fs";
import assert from "node:assert/strict";
const real=process.env.OMV_REHEARSE!=="1";
const timeout=real?1200000:12000;
const build=compile(),path="整理资料/工作区同步与引用检查记录.md";
await drive(build,real?"SY06.manual":"SY06.rehearsal",async(ctx,b)=>{
  writeFileSync(ctx.dir("A/"+K),V.K甲);
  writeFileSync(ctx.dir("B/"+K),"待办事项 · 远端版本\n");
  await b.fill(await b.preview(),undefined,undefined,{updates:true});
  put(ctx.dir("A"),path,"测试副本");
},async({p,ctx,b,pid})=>{
  await pick(p);await bind(p);
  await p.evaluate(()=>{
    const bar=document.createElement("button");
    bar.id="operator";bar.popover="manual";
    bar.style.cssText="position:fixed;inset:auto 0 0;margin:0;width:100%;font-size:15px;min-height:30px;background:#174da0;color:white;white-space:normal;border:0";
    bar.textContent="M3.5 · 点此开始验证（仅虚构笔记）";
    document.body.append(bar);
    bar.showPopover();
    bar.onclick=()=>{window.started=true;bar.style.pointerEvents="none";bar.tabIndex=-1;};
    window.events=[];
    for(const name of ["compositionstart","compositionend","keydown","click"]){
      window.addEventListener(name,e=>{
        if(name==="click"&&e.target.closest("button"))events.push(["click",e.detail]);
        if(name==="keydown"&&["Escape","Enter","Tab"].includes(e.key))events.push([e.key,e.isComposing||e.keyCode===229]);
        if(name.startsWith("composition")&&e.target.id==="mergeBody")events.push([name,!e.data,/\p{Script=Han}/u.test(e.data)]);
      },true);
    }
  });
  const prompt=async text=>{
    console.log(text);
    await p.evaluate(text=>{
      const bar=document.getElementById("operator");bar.hidePopover();bar.textContent=text;bar.showPopover();
    },text);
  };
  const until=condition=>p.waitForFunction(condition,null,{timeout});
  const locate=label=>p.locator("#syncDialog").getByRole("button",{name:label,exact:true});
  const act=async(text,loc,after,key)=>{
    if(key)await loc.focus();
    await prompt(text);
    if(!real){if(key)await p.keyboard.press(key);else await loc.click();}
    await until(after);
  };
  const bar=p.locator("#operator");
  if(real)await p.bringToFront();
  await bar.waitFor({state:"visible"});
  console.log(real?"READY Windows":"REHEARSAL",pid);
  if(!real)await p.locator("#operator").click();
  await until(()=>window.started);
  await idle(p);
  const preview=()=>panel.visible&&panel.stage==="preview"&&!panel.working;
  const diff=()=>!!document.querySelector("#goBack");
  const hidden=()=>!panel.visible&&!panel.working;
  await act("1 · 鼠标点左下角「同步」",p.locator("#sync"),preview);
  await act("2 · 核对上传与冲突，鼠标点「取消」",locate("取消"),hidden);
  await act("3 · 鼠标点左上角「文件」再点「同步」",p.locator("#menus button").first(),()=>!!document.querySelector("#popup")||panel.visible);
  if(!real)await p.locator("#popup").getByText("同步",{exact:true}).click();
  await until(preview);
  await act("4 · 鼠标点「查看差异」",locate("查看差异"),diff);
  await act("5 · 核对两栏内容，鼠标点「保留双方 · 本机为原件」",locate("保留双方 · 本机为原件"),()=>!!panel.choices.decisions["归档/待办.md"]&&!panel.working);
  await act("6 · 确认已显示副本路径，按 Esc 取消预览",locate("取消"),hidden,"Escape");
  await p.evaluate(()=>{space.prefs.compact=true;space.prefs.light=true;});
  await act("7 · 紧凑浅色，按 Enter 打开同步",p.locator("#sync"),preview,"Enter");
  await act("8 · 按 Enter 查看差异",locate("查看差异"),diff,"Enter");
  await act("9 · 按 Enter 手动合并",locate("手动合并"),()=>!!document.querySelector("#mergeBody"),"Enter");
  await p.locator("#mergeBody").focus();
  const original=await p.locator("#mergeBody").inputValue();
  await prompt("10 · 微软拼音中文模式输入 xin，候选出现后按 Esc 取消拼音。不要再按 Esc。");
  if(!real){
    const cdp=await p.context().newCDPSession(p);
    const compose=text=>cdp.send("Input.imeSetComposition",{text,selectionStart:text.length,selectionEnd:text.length});
    await compose("xin");await compose("");
  }
  await until(()=>events.some(e=>e[0]==="compositionend"&&e[1])&&!!document.querySelector("#mergeBody"));
  assert.equal(await p.locator("#mergeBody").inputValue(),original);
  await prompt("11 · 再输入 xin，按空格选一个汉字，等待提示。");
  if(!real){
    const cdp=await p.context().newCDPSession(p);
    await cdp.send("Input.imeSetComposition",{text:"xin",selectionStart:3,selectionEnd:3});
    await cdp.send("Input.insertText",{text:"新"});
  }
  await until(()=>events.some(e=>e[0]==="compositionend"&&e[2])&&!!document.querySelector("#mergeBody"));
  const text=await p.locator("#mergeBody").inputValue();
  await act("12 · 现在按 Esc，检查是否询问放弃修改",p.locator("#mergeBody"),()=>!!document.querySelector("#continueEdit"),"Escape");
  await act("13 · 按 Enter 继续编辑，检查刚选的字还在",locate("继续编辑"),()=>!!document.querySelector("#mergeBody"),"Enter");
  assert.equal(await p.locator("#mergeBody").inputValue(),text);
  await act("14 · 按 Enter 应用合并稿",locate("应用合并稿"),()=>!document.querySelector("#mergeBody")&&!!document.querySelector(".inspect:focus"),"Enter");
  await act("15 · 焦点已回到冲突行。鼠标点「确认同步」，仅写入临时库",locate("确认同步"),()=>panel.stage==="complete"&&!panel.working);
  await act("16 · 核对已核验数量，鼠标点「关闭」结束",locate("关闭").last(),hidden);
  const log=await p.evaluate(()=>({events,screen:[screen.width,screen.height,devicePixelRatio]}));
  ctx.save("operator",{real,...log});
  assert.deepEqual(readFileSync(ctx.dir("R/"+K)),readFileSync(ctx.dir("A/"+K)));
  // K is LF-terminated, so merging must preserve the final newline.
  assert.equal(readFileSync(ctx.dir("R/"+K),"utf8"),text.endsWith("\n")?text:text+"\n");
  await b.fill(await b.preview(),undefined,undefined,{updates:true});
  console.log("完成",log);
});
