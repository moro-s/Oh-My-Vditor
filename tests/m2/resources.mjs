import {runDesktop} from "../desktop.mjs";
import {identity} from "../session.mjs";
import {generate,manifest} from "./fixtures.mjs";
import {readFile,writeFile,mkdir,readdir,copyFile} from "node:fs/promises";
import {join,resolve,toNamespacedPath} from "node:path";
import assert from "node:assert/strict";

import * as operator from "./resource-windows.mjs";
const manual=process.argv.includes("--windows");
const dropOnly=manual && process.argv.includes("--drop-only");
const pasteOnly=manual && process.argv.includes("--paste-only");
const skipPaste=dropOnly || process.argv.includes("--links");
assert.ok(!(pasteOnly && skipPaste),"Choose either --paste-only or --drop-only");
const root=generate(resolve(".m0-test"),["A"]);
const dir=join(root,"A/库"),source=join(root,"A/来源");
const original=manifest(source);
const md="段落位置\n\n- 列表位置\n\n| 标题 | 第二列 |\n| --- | --- |\n| 表格位置 | 内容 |\n";
const modes=["sv","ir","wysiwyg"];
const words=["段落位置","列表位置","表格位置"];
const special="中文 空格(1)#%.png";
await copyFile(join(dir,"共享.png"),join(source,special));
const baseline=manifest(source);
for(const mode of modes)await writeFile(join(dir,mode+".md"),md);
await writeFile(join(dir,"链接.md"),"[周报][a]\n\n[a]: <甲/笔记.md#结论>\n\n[本页](#段落)\n\n## 段落\n\n[重名](目标.md#重名)\n\n[缺失](找不到.md)");
await writeFile(join(dir,"投放.md"),"投放位置\n");
await writeFile(join(dir,"单项.md"),"单项位置\n");
await writeFile(join(dir,"目标.md"),"## 重名\n\n## 重名");
await writeFile(join(dir,"甲/笔记.md"),"## 结论\n\n![同名](图.png)\n![共享](../共享.png)");
const colors=Object.keys(JSON.parse(await readFile("tests/m2/colors.json","utf8")));
await writeFile(join(dir,"色块.md"),[...colors.map(k=>"色块."+k),"损坏.png","伪装.jpg","超限.png","../越界.png","不支持.svg"].map(s=>"![]("+s+")").join("\n\n"));
async function prepare(data){
  await mkdir(data,{recursive:true});
  await writeFile(join(data,"workspaces.json"),JSON.stringify({entries:[{key:"test",name:"测试库",path:toNamespacedPath(dir),identity:await identity(dir),tabs:[]}],last:null}));
}
const at=(p,path)=>p.locator('#list [title="'+path+'"]');
async function open(p){
  await p.locator("#space").click();
  await p.locator("#popup").getByText("工作区设置").click();
  await p.locator(".workspaceName").click();
  await at(p,"sv.md").waitFor();
}
async function select(p,path,mode){
  if(path.includes("/")){
    const folder=at(p,path.split("/")[0]);
    if(await folder.getAttribute("aria-expanded")==="false")await folder.click();
  }
  await at(p,path).click();
  await p.locator('#editor:not([inert]) .bookPath[title="'+path+'"]').waitFor();
  await p.locator("#editor [data-view="+mode+"]").click();
  await p.locator('#editor:not([inert]) [data-view='+mode+'][aria-pressed=true]').waitFor();
  await p.waitForTimeout(300);
}
const editor=(p,mode)=>p.locator(mode==="sv"?"#editor textarea.vditor-sv":"#editor pre[contenteditable=true]:visible").first();
async function caret(p,mode,word){
  return editor(p,mode).evaluate((el,word)=>{
    el.focus();
    function locate(){
      if(el instanceof HTMLTextAreaElement){
        const i=el.value.indexOf(word);if(i<0)throw Error("missing "+word);
        el.setSelectionRange(i+2,i+2);return;
      }
      const it=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
      while(it.nextNode()){
        const node=it.currentNode,i=node.data.indexOf(word);
        if(i<0)continue;
        getSelection().setBaseAndExtent(node,i+2,node,i+2);return;
      }
      throw Error("missing "+word);
    }
    locate();
    // The operator may click to focus the native window. Reposition the
    // test caret just before the OS paste without fabricating an event.
    if(window.operatorStarted){
      const handler=e=>{
        if(e.ctrlKey && e.key.toLowerCase()==="v"){
          window.removeEventListener("keydown",handler,true);
          locate();
        }
      };
      window.addEventListener("keydown",handler,true);
    }
  },word);
}
const saved=async p=>{
  await p.waitForTimeout(450);
  await p.keyboard.press("Control+s");
  await p.waitForFunction(()=>document.querySelector("#state")?.textContent==="已保存" && !document.querySelector(".current .dot"));
};
async function paste(p,mode){
  await editor(p,mode).evaluate(async el=>{
    const canvas=document.createElement("canvas");canvas.width=canvas.height=32;
    const ctx=canvas.getContext("2d");ctx.fillStyle="#ff0000";ctx.fillRect(0,0,32,32);
    const data=new DataTransfer();
    data.items.add(new File([await new Promise(r=>canvas.toBlob(r))],"图.png",{type:"image/png"}));
    el.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));
  });
  await p.locator("#editor .imports").getByText(/已插入/).first().waitFor();
}
async function images(p,widths){
  await p.waitForFunction(expected=>{
    const list=[...document.querySelectorAll("#editor .vditor-preview img")].filter(i=>i.naturalWidth);
    return JSON.stringify(list.map(i=>i.naturalWidth))===JSON.stringify(expected);
  },widths);
}
async function drag(session,target,items,last="drop",x=40){
  const box=await target.boundingBox();
  const data={items:[],files:items.map(name=>join(source,name)),dragOperationsMask:1};
  for(const type of ["dragEnter","dragOver",last])
    await session.send("Input.dispatchDragEvent",{type,x:box.x+x,y:box.y+14,data});
}
async function verifyPaste(p){
  for(const mode of modes){
    await select(p,mode+".md","sv");
    await images(p,[32,32,32]);
    const pixels=await p.locator("#editor .vditor-preview img").evaluateAll(list=>list.map(img=>{
      const c=document.createElement("canvas").getContext("2d");c.drawImage(img,0,0);
      return img.naturalHeight===32 && c.getImageData(0,0,32,32).data.every((v,i)=>v===[255,0,0,255][i%4]);
    }));
    assert.deepEqual(pixels,[true,true,true]);
  }
  console.log("A01 three modes pixel check after restart OK");
}
async function verify(p){
  await open(p);
  if(!skipPaste)await verifyPaste(p);
  if(pasteOnly)return;
  await select(p,"色块.md","sv");
  await images(p,colors.map(()=>16));
  await select(p,"单项.md","sv");
  await images(p,[32]);
  const labels=await p.locator("#editor .vditor-preview a").allTextContents();
  assert.deepEqual(labels.sort(),["报告 (1) (2).pdf","文本 (2).txt"]);
  console.log("A02/A06 offline restart: PNG, JPEG, GIF, WebP and individual imports OK");
}
await runDesktop(async(p,context)=>{
  console.log("fixture",root);
  await open(p);
  let index=0;
  if(manual)await operator.start(p,dropOnly);
  if(!skipPaste){
    for(const mode of modes){
      const path=mode+".md";
      await select(p,path,mode);
      let expected=md;
      for(const word of words){
        await caret(p,mode,word);
        if(manual)await operator.paste(p,++index,mode,word);
        else await paste(p,mode);
        await saved(p);
        const disk=await readFile(join(dir,path),"utf8");
        const link=disk.match(/!\[[^\]]*\]\(_attachments\/[^)]+\)/g)?.at(-1);
        assert.ok(link,disk);
        const next=expected.replace(word,word.slice(0,2)+link+word.slice(2));
        assert.equal(disk,next);
        await editor(p,mode).focus();
        await p.keyboard.press("Control+z");await saved(p);
        assert.equal(await readFile(join(dir,path),"utf8"),expected);
        await p.locator('#editor [data-type=redo]:not(.vditor-menu--disabled)').click();await saved(p);
        assert.equal(await readFile(join(dir,path),"utf8"),next);
        expected=next;
        console.log("A01",mode,word,"insert/save/undo/redo OK");
      }
    }
    assert.equal((await readdir(join(dir,"_attachments"))).length,9);
    if(pasteOnly)return;
  }
  await select(p,"链接.md","sv");
  const click=label=>p.locator("#editor .vditor-preview a").getByText(label,{exact:true}).click();
  for(const word of ["重名","缺失"]){
    await click(word);
    await p.locator("#notice").getByText(/重名|未找到/).waitFor();
    assert.equal(await p.locator("#editor .bookPath").innerText(),"链接.md");
  }
  await click("本页");
  await p.waitForFunction(()=>document.querySelector("#notice").innerText.includes("已定位"));
  await click("周报");
  await p.locator('#editor .bookPath[title="甲/笔记.md"]').waitFor();
  await p.waitForFunction(()=>{const el=document.querySelector("#editor textarea.vditor-sv");return el?.value.slice(el.selectionStart,el.selectionEnd)==="## 结论";});
  await images(p,[32,32]);
  await select(p,"乙/笔记.md","sv");await images(p,[64,32]);
  await select(p,"色块.md","sv");await images(p,colors.map(()=>16));
  console.log("L01 navigation and A03/A06 independent images, malformed and unsupported sources OK");
  await select(p,"投放.md","sv");
  if(manual)await operator.drop(p,[special,"图.png","报告 (1).pdf","文本.txt"]);
  else {
    const session=await context.newCDPSession(p);
    const names=[special,"报告 (1).pdf","文本.txt"];
    const before=manifest(dir);
    await editor(p,"sv").evaluate(el=>{
      el.setSelectionRange(0,2);
      const dataTransfer=new DataTransfer();
      dataTransfer.setData("text/plain",el.value.slice(0,2));
      for(const type of ["dragover","drop"]){
        el.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer}));
      }
    });
    await drag(session,p.locator("#left"),names);
    await drag(session,editor(p,"sv"),names,"dragCancel");
    await p.waitForTimeout(350);
    assert.deepEqual(manifest(dir),before);
    assert.equal(await editor(p,"sv").inputValue(),"投放位置\n");
    assert.equal(await p.locator("#editor .imports").count(),0);
    await drag(session,editor(p,"sv"),names);
  }
  await p.waitForFunction(n=>document.querySelector("#editor .imports")?.innerText.match(/已插入/g)?.length===n,manual?4:3);
  await saved(p);
  const text=await readFile(join(dir,"投放.md"),"utf8");
  assert.ok(text.includes("中文%20空格%281%29%23%25.png")&&text.includes("报告%20%281%29.pdf")&&text.includes("文本.txt"),text);
  for(const name of [special,"报告 (1).pdf","文本.txt"])
    assert.deepEqual(await readFile(join(dir,"_attachments",name)),await readFile(join(source,name)));
  if(manual){
    assert.deepEqual(await readFile(join(dir,"_attachments","图.png")),await readFile(join(source,"图.png")));
  }
  {
    await select(p,"单项.md","sv");
    const session=manual?null:await context.newCDPSession(p);
    const expectedLinks=[];
    const directory=join(dir,"_attachments");
    for(const name of ["图.png","报告 (1).pdf","文本.txt"]){
      const previous=await readFile(join(dir,"单项.md"),"utf8");
      const files=new Set(await readdir(directory));
      if(manual)await operator.drop(p,[name]);
      else await drag(session,editor(p,"sv"),[name],"drop",name.endsWith(".pdf")?130:40);
      await p.locator("#editor .imports").getByText(/已插入/).waitFor();
      await saved(p);
      const result=await readFile(join(dir,"单项.md"),"utf8");
      const added=(await readdir(directory)).filter(file=>!files.has(file));
      assert.equal(added.length,1);
      const [latest]=added;
      const encoded=latest.replaceAll(" ","%20").replaceAll("(","%28").replaceAll(")","%29");
      const link=(name.endsWith(".png")?"!":"")+"["+latest+"](_attachments/"+encoded+")";
      expectedLinks.push(link);
      for(const expected of expectedLinks)assert.ok(result.includes(expected),result);
      if(!manual && expectedLinks.length===2)assert.ok(result.includes(expectedLinks.join("")),result);
      assert.equal(result.replace(link,""),previous);
      assert.deepEqual(await readFile(join(directory,latest)),await readFile(join(source,name)));
      await p.locator("#editor .imports").getByText("关闭").click();
    }
    await images(p,[32]);
    await p.waitForFunction(()=>document.querySelectorAll("#editor .vditor-preview a").length===2);
    console.log("A02 individual PNG, PDF, TXT OK");
  }
  if(manual){
    await select(p,"投放.md","sv");
    await operator.launch(p);
  }
  assert.deepEqual(manifest(source),baseline);
  assert.equal(original.rows.length,3);
  console.log("A02/A03 multi-file drag, exact bytes and encoded names OK");
},{prepare,replacedImage:/^http:\/\/tauri\.localhost\/(?:_attachments\/|(?:%[\dA-F]{2})+\/|(?:%[\dA-F]{2})+\.(?:png|jpg|webp|gif)$)/i,afterRestart:verify});
