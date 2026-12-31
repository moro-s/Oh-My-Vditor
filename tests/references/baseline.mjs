import {runDesktop} from "../desktop.mjs";
import {fixture,A,B,C,E,F,originals} from "./fixture.mjs";
import {select,pick} from "../m2/stage24.mjs";
import assert from "node:assert/strict";
const f=await fixture();
await runDesktop(async p=>{
  await pick(p);
  for(const path of [A,B,C,E,F]){
    await select(p,path);
    for(const mode of ["sv","ir","wysiwyg","sv"]){
      await p.locator('#editor [data-view="'+mode+'"]').click();
      await p.locator('#editor:not([inert]) [data-view="'+mode+'"][aria-pressed=true]').waitFor();
      await p.keyboard.press("Escape");
      assert.equal(await p.locator(".current .dot").count(),0);
    }
    assert.equal(await p.locator("#editor textarea.vditor-sv").inputValue(),f.files[path].replace(/^\uFEFF/,"").replaceAll("\r\n","\n"));
  }
  await f.verify(true);
  console.log("R0 5 notes, all modes, Esc and tabs preserved");
},{prepare:f.prepare,replacedImage:/\/(%E5%9B%BE|%E8%B5%84%E6%96%99).*png/i});

// Exercise links and visible wiki text outside the reference panel, including after restart.
const linked=await fixture({[B]:originals[B]+"\n[[#结论]]\n"});
const path=note=>'#editor:not([inert]) .bookPath[title="'+note+'"]';
const verify=async p=>{
  if(!await p.locator('#left [title="重新扫描"]').count())await pick(p);
  for(const mode of ["sv","ir","wysiwyg"]){
    for(const [note,heading,text] of [[A,true,"查看结论"],[A,false,"周报"],[C,true,"查阅"],[B,true,"[[#结论]]"]]){
      await select(p,note);
      await p.locator('#editor [data-view='+mode+']').click();
      const body=p.locator("#editor "+(mode==="sv"?".vditor-preview":".vditor-"+mode+" pre[contenteditable]"));
      await body.getByText(text,{exact:false}).filter({visible:true}).first().waitFor({timeout:2600});
      if(note===A){
        await p.locator("#editor .noteLinks summary").click();
        await p.locator("#editor .noteLinks button").getByText(heading?"../项目甲/周报.md#结论":"../项目甲/周报.md",{exact:true}).click();
        await p.locator(path(B)).waitFor({timeout:2600});
      }else{
        const point=await body.evaluate((root,word)=>{
          const w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
          for(let t=w.nextNode();t;t=w.nextNode()){
            const start=t.data.indexOf(word);if(start<0)continue;
            const r=document.createRange();r.setStart(t,start);r.setEnd(t,start+word.length);
            const rect=r.getBoundingClientRect();
            if(rect.width>0)return {x:rect.x+rect.width/2,y:rect.y+rect.height/2};
          }
        },text);
        assert.ok(point);
        await p.mouse.click(point.x,point.y);
        await p.locator('#editor [title="返回引用位置"]').waitFor({timeout:2300});
      }
      if(heading)await p.waitForFunction(()=>{
        const t=document.querySelector("#editor textarea.vditor-sv");
        return t?.value.slice(t.selectionStart,t.selectionEnd).trimEnd()==="## 结论";
      },null,{timeout:2600});
      await p.locator(path(B)).waitFor({timeout:2600});
      await p.locator('#editor [title="返回引用位置"]').click({timeout:1800});
      await p.locator(path(note)).waitFor({timeout:2400});
      await p.locator('#editor [data-view='+mode+'][aria-pressed=true]').waitFor();
      if(note===A)await p.locator("#editor .noteLinks[open] summary").click();
      console.log(mode,text,"OK");
      await linked.verify(true);
    }
  }
};
await runDesktop(verify,{prepare:linked.prepare,afterRestart:verify});
