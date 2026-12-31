// Keyboard composition and physical mouse evidence require a Windows operator.
// Without --windows this is a rehearsal, never a substitute for the manual run.
import {runDesktop} from "../desktop.mjs";
import {fixture,A,B} from "./fixture.mjs";
import {select,pick,click} from "../m2/stage24.mjs";
import assert from "node:assert/strict";
const real=process.argv.includes("--windows");
const resume=process.argv.includes("--resume");
const modes={sv:"源码分屏",ir:"即时渲染",wysiwyg:"所见即所得"};
const f=await fixture(Object.fromEntries(Object.keys(modes).map(m=>[m+".md","输入位置"])));
const wait=real?900000:6000;
await runDesktop(async p=>{
  await pick(p);await select(p,B);
  await p.locator('#tools [title="全局设置"]').click();
  await click(p,"#tabs","保存与恢复");
  await p.locator(".savePrefs input").first().uncheck();
  await click(p,".preferences","完成");
  await p.evaluate(()=>{
    const bar=document.createElement("button");bar.id="operator";
    Object.assign(bar.style,{position:"fixed",bottom:0,left:0,right:0,minHeight:"34px",whiteSpace:"normal",background:"#1751b0",color:"white",zIndex:100});
    bar.textContent="M2.7 · 点击开始验证（仅测试副本）";
    document.body.append(bar);bar.onclick=()=>{window.started=true;};
    window.log=[];
    let start=0;
    for(const event of ["compositionstart","compositionend","click","keydown"]){
      window.addEventListener(event,e=>{
        if(event==="compositionstart")start=performance.now();
        if(event==="compositionend")window.log.push(["composition",Math.round(performance.now()-start),e.data==="周报"]);
        if(event==="click" && e.target.closest("button"))window.log.push(["click",e.detail,e.target.closest("button").title||"button"]);
        if(event==="keydown" && ["Escape","Enter","ArrowDown","ArrowUp"].includes(e.key))window.log.push([e.key,e.isComposing]);
      },true);
    }
  });
  const prompt=async text=>{
    console.log(text);
    await p.locator("#operator").evaluate((el,s)=>el.textContent=s,text);
  };
  console.log(real?"READY Windows":"REHEARSAL");
  if(!real)await p.locator("#operator").click();
  await p.waitForFunction(()=>window.started,null,{timeout:wait});
  const step=async(label,selector,after,keyboard)=>{
    if(keyboard)await p.locator(selector).focus();
    await prompt(label);
    if(!real){if(keyboard)await p.keyboard.press(keyboard);else await p.locator(selector).click();}
    await p.locator(after).first().waitFor({timeout:wait});
  };
  for(const key of resume?[]:[false,true]){
    const prefix=key?"键盘 · 焦点已定位，按 Enter ":"鼠标 · 请点击";
    await step(prefix+"右侧「引用」","#showRefs","[data-group=in] button[data-place]",key&&"Enter");
    await step(prefix+"第一条「查看结论」","[data-group=in] .refRow:first-of-type [data-place]",'#editor .bookPath[title="'+A+'"]',key&&"Enter");
    await p.waitForTimeout(380);
    await step(prefix+"编辑工具栏的 ← 返回引用位置",'#editor [title="返回引用位置"]','#editor .bookPath[title="'+B+'"]',key&&"Enter");
    await step(key?"键盘 · 按 Esc 关闭引用":"鼠标 · 请点击右侧引用栏的 ×","#refClose","#showRefs[aria-pressed=false]",key&&"Escape");
    await p.waitForTimeout(300);
  }
  await f.verify(true);
  console.log("REF06 navigation",await p.evaluate(()=>window.log));
  for(const [mode,name] of Object.entries(modes)){
    await prompt(name+" · 准备中，请稍候");
    await select(p,mode+".md");
    await p.locator("#editor [data-view="+mode+"]").click();
    await p.waitForTimeout(400);
    const position=async collapse=>p.evaluate(({mode,collapse})=>{
      const el=document.querySelector(mode==="sv"?"#editor textarea.vditor-sv":"#editor .vditor-"+mode+" pre[contenteditable]");
      el.focus();
      if(mode==="sv")el.setSelectionRange(collapse?4:0,4);
      else{
        const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
        while(walker.nextNode()){
          const t=walker.currentNode;
          if(t.data==="输入位置"){getSelection().setBaseAndExtent(t,collapse?4:0,t,4);break;}
        }
      }
    },{mode,collapse});
    for(const body of resume && mode==="sv"?[true]:[false,true]){
      for(;;){
        await position(body);
        if(body)await p.keyboard.type("[[",{delay:75});
        else await p.locator('#editor [title="插入笔记链接"]').click();
        const box=p.locator("#linkChooser");
        await box.waitFor({timeout:3500});
        if(!body)await box.locator("input").first().focus();
        const count=await p.evaluate(()=>window.log.length);
        await prompt(name+(body?" · 正文光标已定位，不点搜索框":" · 搜索框已就绪")+" · 直接输入拼音 xin，停 3 秒，空格选一个汉字，再按 Esc。不要按 Enter");
        if(!real){
          await p.keyboard.insertText("周报");
          await p.waitForTimeout(500);
          await p.keyboard.press("Escape");
        }
        await p.waitForFunction(i=>window.log.slice(i).some(e=>e[0]==="Escape" && !e[1]) && !document.querySelector("#linkChooser"),count,{timeout:wait});
        await p.waitForTimeout(500);
        const actual=await p.evaluate(mode=>{
          const el=document.querySelector(mode==="sv"?"#editor textarea.vditor-sv":"#editor .vditor-"+mode+" pre[contenteditable]");
          return mode==="sv"?[el.value,el.value.slice(el.selectionStart,el.selectionEnd)]:[el.innerText.trim(),getSelection().toString()];
        },mode);
        console.log(name,body?"body":"toolbar",actual,await p.evaluate(()=>window.log.slice(-5)));
        const ok=body?/^输入位置\[\[\p{Script=Han}+$/u.test(actual[0]):actual[0]==="输入位置";
        const evidence=await p.evaluate(count=>window.log.slice(count).filter(row=>row[0]==="composition"),count);
        if(real && (!ok || !evidence.length)){
          await prompt(name+" · 未检测到目标位置选词，将重新定位本步。稍候…");
          await p.waitForTimeout(1600);
          await p.locator("#editor [data-view=sv]").click();
          await p.locator("#editor textarea.vditor-sv").fill("输入位置");await p.waitForTimeout(420);
          await p.locator("#editor [data-view="+mode+"]").click();await p.waitForTimeout(450);
          continue;
        }
        assert.ok(ok);
        if(!body)assert.equal(actual[1],"输入位置");
        await f.verify(true);
        break;
      }
    }
  }
  await prompt("验证结束，正在核对临时库…");
  console.log(real?"Windows operator log":"rehearsal only",await p.evaluate(()=>window.log));
},{prepare:f.prepare});
