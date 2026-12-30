// Isolated diagnostic. A real cancellation and a focus-induced commit are different events.
import {runDesktop} from "./desktop.mjs";
import {prepareSession} from "./session.mjs";
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import assert from "node:assert/strict";
const text=await readFile("samples/footnote-cancel.md","utf8");
let path;
await runDesktop(async(page,context)=>{
  const session=await context.newCDPSession(page);
  const compose=text=>session.send("Input.imeSetComposition",{text,selectionStart:text.length,selectionEnd:text.length});
  await page.evaluate(()=>{
    window.events=[];
    for(const name of ["compositionstart","compositionend","blur","focus","input"])
      window.addEventListener(name,e=>window.events.push([name,Math.round(e.timeStamp),e.data??"",e.isComposing,document.hasFocus()]),true);
  });
  for(let i=0;i<7;i++){
    await page.locator("#editor pre[contenteditable=true]:visible li").first().evaluate(el=>{
      el.closest("pre").focus();
      const it=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
      while(it.nextNode()){
        const j=it.currentNode.data.indexOf("项目");
        if(j>=0){getSelection().collapse(it.currentNode,j);break;}
      }
      window.events=[];
    });
    await compose("xin");
    await page.waitForTimeout(2400);
    assert.equal(await readFile(path,"utf8"),text);
    if(i===6) await page.locator("#search").focus();
    await compose("");
    await page.waitForTimeout(460);
    await page.keyboard.press("Control+s");
    await page.waitForTimeout(350);
    const actual=await readFile(path,"utf8");
    console.log(i,JSON.stringify(await page.evaluate(()=>window.events)),actual===text?"unchanged":"contains xin="+actual.includes("xin"));
    const end=await page.evaluate(()=>window.events.find(event=>event[0]==="compositionend")?.[2]);
    if(i<6) assert.equal(end,"");
    assert.ok(end==="" || end==="xin");
    assert.equal(actual,text.replace("列表项目","列表"+end+"项目"));
  }
},{prepare:async dir=>{path=join(dir,"test.md");await prepareSession(dir,[{path,text,mode:"wysiwyg"}]);}});
