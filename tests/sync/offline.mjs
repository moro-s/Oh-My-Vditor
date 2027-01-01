import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {inventory,N,P,J,hash} from "./fixtures.mjs";
import {runDesktop} from "../desktop.mjs";
import {register,pick,select} from "../m2/stage24.mjs";

const article="综合验收.md";
const body="# 离线验证\n\n正文[^1]\n\n$$\nE=mc^2\n$$\n\n~~~mermaid\ngraph LR\n A[输入] --> B[输出]\n~~~\n\n![图]("+P+")\n\n[去索引]("+J+")\n\n[^1]: 中文脚注\n";
const read=(root,k)=>readFileSync(join(root,k));
async function open(exe,root,rich,args=[]){
  process.env.M0_TEST_EXE=exe;
  const before=await inventory(root);
  const seen=[];
  await runDesktop(async(p,context)=>{
    const watch=s=>{
      const u=new URL(s);
      if(["http:","https:"].includes(u.protocol)&&!["http://tauri.localhost","http://ipc.localhost"].includes(u.origin))seen.push(u.hostname);
    };
    context.on("request",req=>watch(req.url()));
    (await p.evaluate(()=>performance.getEntriesByType("resource").map(e=>e.name))).forEach(watch);
    await pick(p);
    await p.evaluate(()=>{
      const s=document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s;
      window.w=s.get("workspace");window.books=s.get("books");
      w.options.mode="sv";w.options.auto=false;
    });
    const path=rich?article:N;
    await select(p,path);
    await p.waitForFunction(()=>document.querySelector("#editor .vditor-preview img")?.naturalWidth===1);
    const src=p.locator("#editor textarea.vditor-sv");
    assert.equal((await src.inputValue()).trimEnd(),read(root,path).toString().replace(/^\uFEFF/,"").replaceAll("\r\n","\n").trimEnd());
    if(rich){
      const preview=p.locator("#editor .vditor-preview");
      await preview.locator(".katex").first().waitFor();
      await preview.locator("[data-processed=true] svg").first().waitFor();
      assert.match(await preview.innerText(),/中文脚注/);
    }
    const check=await p.evaluate(async pairs=>{
      const id=k=>books.nodes.find(n=>n.path===k).id;
      const ref=(action,data)=>window.__TAURI__.core.invoke("reference",{epoch:w.book,requestData:{action,...data}});
      for(const [from,to] of pairs){
        const row=(await ref("panel",{id:id(to)})).incoming.find(r=>r.source===id(from));
        if(!row)return false;
        const {source,digest,ordinal,target}=row;
        const found=await ref("locate",{source,digest,ordinal,target,back:false});
        if(found.id!==id(to))return false;
        if(to.endsWith("会议.md")&&found.anchor?.line.trim()!=="# 会议")return false;
      }
      return true;
    },rich?[[article,J],[J,article],[J,N]]:[[J,N]]);
    assert.ok(check);
    assert.equal(await p.locator("#syncStatus").innerText(),"仅本地");
    assert.deepEqual(seen,[]);
  },{args,prepare:d=>register(d,{a:root}),replacedImage:/^http:\/\/tauri\.localhost\/_attachments\/[^/]+\.png$/});
  assert.deepEqual(await inventory(root),before);
  return {exe:hash(readFileSync(exe)),rich,external:seen};
}

export {article,body,open};
