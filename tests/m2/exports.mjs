import {runDesktop} from "../desktop.mjs";
import {pick,select,at,click,menu,register} from "./stage24.mjs";
import {generate,manifest} from "./fixtures.mjs";
import {join,resolve} from "node:path";
import {writeFile,readFile,mkdir} from "node:fs/promises";
import assert from "node:assert/strict";

const dir=generate(resolve(".m0-test"),["A"]),a=join(dir,"A/库"),out=join(dir,"导出");
await mkdir(out);console.log("Copies",out);
const demo=await readFile("samples/demo.md","utf8");
const md="\uFEFF"+(demo+"\n\n![正常](共享.png)\n\n"+
  "```js\nconst count = 42; // "+"测试".repeat(130)+"\n```\n\n"+
  "|项目|状态|说明|版本|预期|实测|记录|人员|\n|---|---|---|---|---|---|---|---|\n"+
  Array.from({length:40},(_,i)=>"|编号"+i+"|正常|记录|二|通过|一致|记录|甲|").join("\n")+
  "\n\n![远程](https://invalid.example/private.png) ![非法](../../越界.png) ![损坏](损坏.png) ![超限](超限.png)\n\n"+
  "<script>document.title='unsafe'</script>\n\n文末标记").replace(/\r?\n/g,"\r\n");
const doc="排版演练.md";
await writeFile(join(a,doc),md);
await writeFile(join(a,"后台.md"),"原始");
await writeFile(join(a,"未打开.md"),"\uFEFF未打开\r\n");
await writeFile(join(a,"超长.md"),"很长的笔记\n\n".repeat(1100));
const initial=manifest(a);
await runDesktop(async p=>{
  p.setDefaultTimeout(30000);
  p.on("dialog",d=>d.accept());
  // Capture only the final IPC payload. The native dialog is exercised separately.
  await p.evaluate(()=>{
    const core=window.__TAURI__.core;
    window.outputs=[];
    window.__TAURI__.core={...core,invoke:async(cmd,args,...rest)=>{
      if(cmd==="save_export" || cmd==="save_copy"){
        window.outputs.push(args);
        return cmd==="save_copy"?{name:"副本.md"}:"副本."+args.ext;
      }
      return core.invoke(cmd,args,...rest);
    }};
  });
  await pick(p);
  await p.locator('#tools [title="全局设置"]').click();
  await click(p,"#tabs","保存与恢复");
  await p.locator(".savePrefs input").first().uncheck();await click(p,".preferences","完成");
  await select(p,"后台.md");await p.locator("#editor [data-view=sv]").click();
  const source=p.locator("#editor textarea.vditor-sv");
  await source.fill("后台缓冲");await p.locator(".current .dot").waitFor();
  await select(p,doc);
  const labels=["图片","Markdown","PDF","HTML"], ext=["png","md","pdf","html"];
  async function copy(where,i,fail=false){
    if(where==="更多")await p.locator('#editor [title="更多操作"]').click();
    else if(where.endsWith(".md"))await at(p,where).click({button:"right"});
    else await click(p,"#menus",where);
    await menu(p,"导出");
    assert.deepEqual(await p.locator("#formats button span:first-child").allTextContents(),labels);
    await click(p,"#formats",labels[i]);
    await p.waitForFunction(()=>!document.querySelector("#layout[inert]"));
    const notice=await p.locator("#notice").innerText();
    const result=await p.evaluate(()=>window.outputs.shift());
    if(fail){assert.ok(!result);assert.match(notice,/过长/);return;}
    assert.ok(result,notice);
    assert.equal(result.ext??"md",ext[i]);
    assert.equal(await p.locator("#editor .bookPath").getAttribute("title"),doc);
    return i===1?result.text:Buffer.from(result.encoded,"base64");
  }
  assert.equal(await copy("后台.md",1),"后台缓冲");
  assert.equal(await copy("未打开.md",1),"\uFEFF未打开\r\n");
  assert.equal(await copy("文件",1),md);
  for(const [path,text] of [["后台.md","后台缓冲"],["未打开.md","未打开"]]){
    for(const i of [3,0,2]){
      const data=await copy(path,i);
      assert.ok(data.length>100);
      if(i===3)assert.ok(data.toString().includes(text));
      if(i===0)assert.equal(data.toString("ascii",1,4),"PNG");
      if(i===2)assert.equal(data.toString("ascii",0,5),"%PDF-");
    }
  }
  assert.equal(await p.locator(".docTab").count(),2);
  await copy("超长.md",0,true);
  for(const mode of ["sv","ir","wysiwyg"]){
    await p.locator("#editor [data-view="+mode+"]").click();await p.waitForTimeout(500);
    for(const i of [3,0,2]){
      const bytes=await copy(["文件","","笔记","更多"][i],i);
      await writeFile(join(out,mode+"."+ext[i]),bytes);
      if(i===3){
        const html=bytes.toString();
        assert.doesNotMatch(html,/<script|https:\/\/invalid|越界.png|file:\/\/|document\.title|流程图无法|公式未渲染/i);
        for(const part of ["<math","hljs-","文末标记","编号39","流程图","插图"])assert.ok(html.includes(part),part);
        assert.equal((html.match(/class="fallback"/g)||[]).filter(Boolean).length>=5,true);
      }else if(i===0)assert.equal(bytes.toString("ascii",1,4),"PNG");
      else {
        const pages=(bytes.toString("latin1").match(/\/Type \/Page /g)??[]).length;
        assert.ok(pages>=2 && pages<=4,"unexpected A4 pagination: "+pages);
      }
      console.log(mode,ext[i],bytes.length);
    }
  }
  await p.locator("#editor [data-view=sv]").click();
  // The mocked picker can return before Vditor adds its debounced undo entry.
  const undo=p.locator("#editor [data-type=undo]:not(.vditor-menu--disabled)");
  await source.fill("前台编辑");await p.locator(".current .dot").waitFor();
  assert.match(await copy("笔记",1),/前台编辑/);
  await p.locator(".current .dot").waitFor();
  assert.deepEqual(manifest(a),initial);
  await undo.click();
  await p.waitForFunction(()=>document.querySelector("#editor textarea.vditor-sv").value.includes("文末标记"));
  console.log("O01/O02/O03 current, background, unopened, three modes, no writes, undo OK");
  await select(p,"后台.md");
  await undo.click();
  await p.waitForFunction(()=>document.querySelector("#editor textarea.vditor-sv").value==="原始");
  await p.locator('#tools [title="全局设置"]').click();
  await click(p,"#tabs","保存与恢复");
  await p.locator(".savePrefs input").first().check();await click(p,".preferences","完成");
  await select(p,doc);
  await source.fill("自动保存时导出");
  await p.locator(".current .dot").waitFor();
  assert.ok((await copy("更多",3)).toString().includes("自动保存时导出"));
  await source.fill("导出后继续编辑");
  await p.waitForFunction(()=>document.querySelector("#state").innerText==="已保存");
  assert.equal(await readFile(join(a,doc),"utf8"),"\uFEFF导出后继续编辑");
  assert.equal(await readFile(join(a,"后台.md"),"utf8"),"原始");
  console.log("O04 auto-save retained the original binding after export");
},{prepare:dir=>register(dir,{a}),blockedImage:"https://invalid.example/private.png"});
