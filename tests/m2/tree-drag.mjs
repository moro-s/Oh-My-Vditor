// V07. Pointer automation supplements the physical mouse check.
import {runDesktop} from "../desktop.mjs";
import {writable} from "./writable.mjs";
import {generate} from "./fixtures.mjs";
import {at,click,pick,select,menu} from "./stage24.mjs";
import {join,resolve} from "node:path";
import {writeFile,readFile,mkdir,copyFile,rmdir} from "node:fs/promises";
import assert from "node:assert/strict";

const {a,prepare,verify}=await writable();
const src="项目/快照.md",dst="归档/快照.md",collision="备选/快照.md";
const note="![图](图.png)\n\n本周小结",edited=note+"新增正文";
const index="[周报]("+src+")";
const image=join(generate(resolve(".m0-test"),["A"]),"A/来源/图.png");
await copyFile(image,join(a,"项目/图.png"));
await writeFile(join(a,"首页.md"),index);
await writeFile(join(a,src),note);
await writeFile(join(a,collision),"重名保护");
for(let i=0;i<32;i++)await mkdir(join(a,"项目/留档"+i));

await runDesktop(async p=>{
  const c=await p.context().newCDPSession(p);
  await c.send("Emulation.setDeviceMetricsOverride",{width:1100,height:820,deviceScaleFactor:1,mobile:false});
  const press=key=>p.keyboard.press(key);
  const act=label=>click(p,"#change .actions",label);
  const dismiss=()=>p.locator("#change").waitFor({state:"detached"});
  const settings=()=>p.locator('#tools [title="全局设置"]').click();
  async function start(path){
    await at(p,path).hover();await p.mouse.down();
  }
  async function over(path){
    const box=await at(p,path).boundingBox();
    await p.mouse.move(box.x+26,box.y+10,{steps:7});
  }
  async function drop(path){
    await start(src);await over(path);
    await p.locator(".dragLabel").waitFor();
    await p.mouse.up();
  }
  await pick(p,"甲");
  await settings();await click(p,".appearance","紧凑");await click(p,".appearance","多行");
  await click(p,"#tabs","保存与恢复");await p.locator(".savePrefs input").first().uncheck();
  await click(p,".preferences","完成");
  await select(p,src);
  // Edge scrolling while the original row is off screen.
  const box=await p.locator("#list").boundingBox();
  await start(src);
  await p.mouse.move(box.x+80,box.y+5,{steps:8});
  await p.waitForFunction(()=>document.querySelector("#list").scrollTop===0);
  await press("Escape");await p.mouse.up();await dismiss();
  await at(p,"项目").click();
  // Use a second source at the root for the hover/drop checks on the long tree.
  await start("首页.md");await over("归档");
  await p.locator(".dropTarget").waitFor();
  await p.locator('#list [title="归档"][aria-expanded=true]').waitFor();
  await p.mouse.move(560,360);await p.mouse.up();await dismiss();
  assert.equal(await readFile(join(a,"首页.md"),"utf8"),index);
  console.log("V07 edge scroll, Esc, hover expansion and outside drop OK");
  await at(p,"项目").click();
  // Simulate external removal of the empty test folders before the remaining moves.
  for(let i=0;i<32;i++)await rmdir(join(a,"项目/留档"+i));
  await p.locator('#left [title="重新扫描"]').click();
  await p.locator('header:not([inert])').waitFor();
  await select(p,src);
  await drop("项目");await dismiss();
  await drop("备选");await p.locator("#change [role=alert]").waitFor();
  await press("Escape");await dismiss();
  assert.equal(await readFile(join(a,collision),"utf8"),"重名保护");
  assert.equal(await readFile(join(a,src),"utf8"),note);
  console.log("V07 same folder, collision and cancellation OK");
  await p.locator('button[title="新建标签"]').click();
  await p.locator("#organize input:not([type=color])").fill("复核");
  await click(p,"#organize","保存");
  for(const label of ["收藏笔记","编辑标签"]){
    await p.locator('#editor [title="更多操作"]').click();await menu(p,label);
  }
  await click(p,"#organize","复核");await click(p,"#organize","保存");
  await p.locator("#editor [data-view=sv]").click();
  const imageVisible=()=>p.waitForFunction(()=>[...document.querySelectorAll("#editor .vditor-preview img")].some(i=>i.naturalWidth===32 && i.currentSrc.startsWith("blob:")));
  await imageVisible();
  await p.locator("#editor textarea.vditor-sv").fill(edited);
  await p.locator(".current .dot").waitFor();
  await drop("归档");await act("取消");await dismiss();
  assert.equal(await readFile(join(a,src),"utf8"),note);
  await drop("归档");await act("保存后继续");
  await p.locator("#change .linkReview").waitFor();
  assert.equal(await readFile(join(a,src),"utf8"),edited);
  assert.equal(await readFile(join(a,"首页.md"),"utf8"),index);
  await act("确认移动到文件夹");await dismiss();
  assert.equal(await readFile(join(a,"首页.md"),"utf8"),index.replace(src,dst));
  assert.equal(await readFile(join(a,dst),"utf8"),edited.replace("图.png","../项目/图.png"));
  assert.deepEqual(await readFile(join(a,"项目/图.png")),await readFile(image));
  await p.locator('#editor .bookPath[title="'+dst+'"]').waitFor();
  await imageVisible();
  await p.locator("#editor .favorite.on").waitFor();
  await click(p,"#tags","复核");await at(p,dst).waitFor();
  await p.locator("#search").fill("新增正文");
  await p.locator('.bookHit[title="'+dst+'"]').waitFor();
  await p.locator("#search").fill("");
  await click(p,"#tags","复核");
  await start(dst);
  await over("备选");await p.locator(".dropTarget").waitFor();
  await p.locator("#space").press("Enter");
  await p.locator("#popup button").filter({hasText:"最近工作区"}).press("ArrowRight");
  await p.locator("#formats button").filter({hasText:/^乙/}).press("Enter");
  await p.locator("#space").getByText("乙",{exact:true}).waitFor();
  await p.mouse.up();await dismiss();
  assert.equal(await p.locator(".dragLabel").count(),0);
  await p.locator("body.denseUI #tabStrip.wrapTabs").waitFor();
  assert.equal(await p.locator("#tags .entry").count(),0);
  await verify();
  console.log("V07 dirty cancel/save, links, tags, favorite, search and global settings after switch OK");
  // Loading an approved blob srcset can cancel the initial relative request.
  // The harness allows only ERR_ABORTED after both decoded previews are checked.
},{prepare,replacedImage:/^http:\/\/tauri\.localhost\/(?:%E9%A1%B9%E7%9B%AE\/)?%E5%9B%BE\.png$/i});
