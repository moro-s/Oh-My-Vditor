import {runDesktop} from "../desktop.mjs";
import {fixture,A,B,C,E,F} from "./fixture.mjs";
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
