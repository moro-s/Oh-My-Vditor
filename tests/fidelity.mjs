import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { prepareSession } from "./session.mjs";
import { runDesktop } from "./desktop.mjs";

const sample=(await readFile("samples/demo.md","utf8")).trimEnd().replaceAll("\r\n","\n");
const mini=await readFile("samples/footnote-cancel.md","utf8");
const nested="- 一级\n\t- 二级\n\t\t- 三级\n\t\t\t- 列表项目\n";
const extended="- [ ]  任务\n\n|名称|备注|\n|---|---|\n|甲|乙|\n\n"+mini;
const inputs=[];
for(const mode of ["sv","ir","wysiwyg"]) {
  for(const bom of ["","\uFEFF"]) for(const eol of ["\n","\r\n"]) for(const count of [0,1,2])
    inputs.push({mode,text:bom+sample.replaceAll("\n",eol)+eol.repeat(count)});
  inputs.push({mode,text:sample.replace("\n","\r\n")});
  for(const text of [mini,nested,...(mode==="sv"?[]:[extended])])
    inputs.push({mode,text,list:true});
}
for(const mode of ["sv","ir","wysiwyg"]) {
  const entries=inputs.filter(d=>d.mode===mode);
  await runDesktop(async(page,context)=>{
    const session=await context.newCDPSession(page);
    const compose=text=>session.send("Input.imeSetComposition",{text,selectionStart:text.length,selectionEnd:text.length});
    const ui=s=>page.locator(s);
    await ui(".tabTitle").nth(entries.length-1).waitFor();
    await page.waitForLoadState("networkidle");
    for(const [index,d] of entries.entries()) {
      await ui(".tabTitle").nth(index).click();
      await ui("#editor .format [data-type=undo]").waitFor();
      await page.waitForFunction(()=>document.querySelector("#state").innerText==="已保存");
      const word=d.list?"项目":"下周";
      const before=await stat(d.path,{bigint:true});
      async function caret(){
        if(mode==="sv") await ui("#editor textarea.vditor-sv").evaluate((el,word)=>{
          el.focus();const i=el.value.indexOf(word);if(i<0) throw Error(word);el.setSelectionRange(i,i+(word==="下周"?2:0));
        },word);
        else await ui("#editor pre[contenteditable=true]:visible").first().evaluate((el,word)=>{
          el.focus();const it=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
          while(it.nextNode()){
            const i=it.currentNode.data.indexOf(word);
            if(i!==-1){getSelection().setBaseAndExtent(it.currentNode,i,it.currentNode,i+(word==="下周"?2:0));return;}
          }
          throw Error(word);
        },word);
      }
      await caret();
      if(d.list) {
        await page.evaluate(()=>{
          window.stopTrace?.abort();
          window.stopTrace=new AbortController();
          window.imeTrace=[];
          for(const event of ["compositionstart","compositionend","blur","focus","input"]) {
            window.addEventListener(event,e=>window.imeTrace.push([event,Math.round(e.timeStamp),e.data??"",e.isComposing,document.hasFocus()]),
              {capture:true,signal:window.stopTrace.signal});
          }
        });
        await compose("xin");
        if(d.text===mini) {
          await page.waitForTimeout(2350);
          console.log("Before cancellation",mode,JSON.stringify(await page.evaluate(()=>window.imeTrace)));
          assert.equal(await readFile(d.path,"utf8"),d.text);
        }
        await compose("");
        await page.waitForTimeout(350);
        const trace=await page.evaluate(()=>{window.stopTrace.abort();return window.imeTrace;});
        console.log("After cancellation",mode,JSON.stringify(trace));
        assert.deepEqual(trace.filter(event=>event[0]==="compositionend").map(event=>event[2]),[""],
          "Expected a real cancellation. An earlier focus change may commit the composition.");
        assert.equal(await readFile(d.path,"utf8"),d.text);
        await page.keyboard.press("Control+s");
        await page.waitForTimeout(200);
        assert.equal(await readFile(d.path,"utf8"),d.text);
        assert.equal((await stat(d.path,{bigint:true})).mtimeNs,before.mtimeNs);
        await caret();
        await compose("xin");
      }
      await session.send("Input.insertText",{text:d.list?"新":"周五"});
      await page.waitForTimeout(360);
      await ui(".docTab.current .dot").waitFor();
      await page.keyboard.press("Control+s");
      await page.waitForFunction(()=>document.querySelector("#state").innerText==="已保存");
      const expected=d.text.replace(word,d.list?"新"+word:"周五");
      assert.equal(await readFile(d.path,"utf8"),expected,d.path);
      console.log(mode,index,d.list?"cancel + insert":"insert","bytes OK");
    }
  },{
    async prepare(dir){
      entries.forEach((d,i)=>Object.assign(d,{path:join(dir,"测试 副本",i+".md"),active:i===0}));
      await prepareSession(dir,entries);
    }
  });
}
