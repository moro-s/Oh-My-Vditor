// Optional private run. Input is a desensitized Markdown subfolder adjacent
// to _resources. Copy only the PNGs referenced by this two-note M0 fixture.
import {mkdtemp,mkdir,copyFile,readFile,lstat,readdir,rm} from "node:fs/promises";
import {join,resolve,relative,dirname,sep} from "node:path";
import {tmpdir} from "node:os";
import {runDesktop} from "../desktop.mjs";
import {register,select,pick} from "./stage24.mjs";
import {hash} from "./fixtures.mjs";
import assert from "node:assert/strict";

if(!process.env.OMV_EXPORT_SAMPLE)throw Error("Set OMV_EXPORT_SAMPLE to the desensitized M0 export subfolder");
const temp=await mkdtemp(join(tmpdir(),"omv-export-"));
let stage="prepare";
try{
  const original=resolve(process.env.OMV_EXPORT_SAMPLE),root=dirname(original);
  const paths=[];
  async function collect(dir){
    for(const name of await readdir(dir)){
      const path=join(dir,name),info=await lstat(path);
      if(info.isSymbolicLink())throw Error();
      if(info.isDirectory())await collect(path);
      else if(/\.md$/i.test(name))paths.push(relative(root,path));
    }
  }
  for(const dir of [original,join(root,"_resources")])assert.ok((await lstat(dir)).isDirectory());
  await collect(original);assert.equal(paths.length,2);
  const files=new Set(paths);
  let sample,edited;
  for(const path of paths){
    const text=await readFile(join(root,path),"utf8");
    for(const [,url] of text.matchAll(/!\[.*?\]\(((?:\.\.\/)+_resources\/[a-f0-9]{32}\.png)\)/gi)){
      const target=relative(root,resolve(dirname(join(root,path)),url));
      assert.ok(target.startsWith("_resources"+sep));
      files.add(target);
      sample=path;
    }
  }
  assert.equal(files.size,16);
  async function snapshot(base){
    return Promise.all([...files].map(async path=>{
      const file=join(base,path),st=await lstat(file,{bigint:true});
      assert.ok(st.isFile() && st.nlink===1n);
      return [st.ino,st.mtimeNs,hash(await readFile(file))];
    }));
  }
  const baseline=await snapshot(root);
  for(const path of files){
    await mkdir(dirname(join(temp,path)),{recursive:true});
    await copyFile(join(root,path),join(temp,path));
  }
  const before=await snapshot(temp);
  assert.deepEqual(before.map(x=>x[2]),baseline.map(x=>x[2]));
  const source="#editor textarea.vditor-sv";
  const open=(p,path)=>select(p,path.replaceAll("\\","/"));
  await runDesktop(async(p,ctx)=>{
    stage="three modes";
    await pick(p);
    // Obtain only aggregate counts in test output. Never log paths.
    await p.locator('[title="排序和筛选"]').click();await p.locator("#popup").getByText("链接检查").click();
    await p.locator("#organize .reportItem").first().waitFor();
    const rows=await p.locator("#organize .reportItem small").allTextContents();
    assert.equal(rows.length,14);assert.ok(rows.every(s=>s.includes("图片 · 成功")));
    await p.locator('#organize [title="关闭"]').click();
    for(const path of paths){
      await open(p,path);
      for(const mode of ["wysiwyg","ir","sv"]){
        stage="preview "+mode;
        await p.locator("#editor [data-view="+mode+"]").click();
        await p.waitForTimeout(400);
        await p.waitForFunction(({mode,n})=>{
          const view=document.querySelector(mode==="sv"?"#editor .vditor-preview":"#editor .vditor-"+mode);
          return view && [...view.querySelectorAll("img")].filter(i=>i.naturalWidth>0).length===n;
        },{mode,n:path===sample?14:0});
        await p.keyboard.press("Control+s");
      }
    }
    assert.deepEqual(await snapshot(temp),before);
    console.log("J01 private copy: two notes, PNG 14/14 in each mode, hashes/identities/mtimes unchanged");
    stage="level 4 edit";
    await open(p,sample);
    const text=await readFile(join(temp,sample),"utf8");
    const m=/^(?:\t{3}| {12})[-*+] +(?=\p{Script=Han})/mu.exec(text);
    assert.ok(m);
    const i=m.index+m[0].length+1;
    const offset=text.slice(0,i).replace(/^\uFEFF/,"").replaceAll("\r\n","\n").length;
    const caret=()=>p.locator(source).evaluate((el,i)=>{el.focus();el.setSelectionRange(i,i);},offset);
    const session=await ctx.newCDPSession(p);
    await caret();
    for(const value of ["pin",""])await session.send("Input.imeSetComposition",{text:value,selectionStart:value.length,selectionEnd:value.length});
    await p.keyboard.press("Control+s");await p.waitForTimeout(450);
    assert.deepEqual(await snapshot(temp),before);
    await caret();await p.keyboard.insertText("新");await p.keyboard.press("Control+s");
    await p.waitForFunction(()=>document.querySelector("#state")?.innerText==="已保存");
    edited=text.slice(0,i)+"新"+text.slice(i);
    assert.equal(await readFile(join(temp,sample),"utf8"),edited);
  },{privateData:true,prepare:dir=>register(dir,{test:temp}),replacedImage:/^http:\/\/tauri\.localhost\/_resources\//,afterRestart:async p=>{
    stage="reopen";
    await pick(p);await open(p,sample);
    await p.locator("#editor [data-view=sv]").click();
    assert.equal(await p.locator(source).inputValue(),edited.replace(/^\uFEFF/,"").replaceAll("\r\n","\n"));
  }});
  assert.deepEqual(await snapshot(root),baseline);
  console.log("J02 WebView composition cancelled, one character saved, reopened and original verified");
}catch{
  throw Error("Private fixture failed at "+stage+" (redacted)");
}finally{
  await rm(temp,{recursive:true,force:true});
}
