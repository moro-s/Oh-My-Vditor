// Geometry only. No real workspace is opened or modified.
import assert from "node:assert/strict";
import {runDesktop} from "../desktop.mjs";

export async function checkWorkspaceLayout(p){
  const c=await p.context().newCDPSession(p);
  const path="D:\\资料\\"+"跨团队文档与会议纪要\\".repeat(10)+"产品设计";
  await p.evaluate(path=>{
    const books=document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s.get("books");
    books.list=[{key:"a",name:"产品设计",path},{key:"b",name:"工作区".repeat(30),path:path+"二"}];
  },path);
  for(const [width,height,dense] of [[1376,1083,false],[900,680,true],[700,550,false]]){
    await c.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
    await p.evaluate(dense=>document.body.classList.toggle("denseUI",dense),dense);
    await p.locator('header [title="全局设置"]').click();
    await p.locator("#tabs").getByText("工作区",{exact:true}).click();
    await p.locator(".workspaceRow").first().waitFor();
    const ok=await p.evaluate(()=>{
      const box=el=>el.getBoundingClientRect();
      const pane=document.querySelector("#settingsPane"),label=document.querySelector(".restoreBook");
      const input=box(label.querySelector("input"));
      return {width:pane.clientWidth,scroll:pane.scrollWidth,checkbox:[input.width,input.height],line:label.clientHeight,
        fit:pane.scrollWidth<=pane.clientWidth && Math.abs(input.width-16)<1 && Math.abs(input.height-16)<1 &&
        label.clientHeight<30 && Math.abs(input.left-box(label).left)<2 &&
        [...pane.querySelectorAll(".workspaceRow")].every(row=>{
          const [name,rename,remove]=row.children;
          const path=name.querySelector("small");
          return box(name).right<=box(rename).left && box(remove).right<=box(pane).right &&
            box(path).right<box(rename).left && path.scrollWidth>path.clientWidth &&
            getComputedStyle(path).textOverflow==="ellipsis";
        })};
    });
    assert.ok(ok.fit,"settings width="+width+" "+JSON.stringify(ok));
    assert.equal(await p.locator(".workspaceName").first().getAttribute("title"),path);
    if(width===1376){
      const clip=await p.locator(".preferences").boundingBox();
      await p.screenshot({clip,path:".m0-test/workspace-settings.png"});
    }
    await p.keyboard.press("Escape");
    await p.locator("#space").click();
    await p.locator("#popup").getByText("最近工作区").click();
    const recent=p.locator("#formats");
    assert.equal(await recent.locator("button").first().getAttribute("title"),path);
    assert.ok(await recent.evaluate(el=>el.offsetWidth<=300&&el.scrollWidth<=el.clientWidth&&el.getBoundingClientRect().right<=innerWidth));
    if(width===1376)await recent.screenshot({path:".m0-test/workspace-recent.png"});
    await p.keyboard.press("Escape");
    await p.locator("#menus").getByText("文件",{exact:true}).click();
    await p.locator("#popup").getByText("导出",{exact:true}).click();
    const extensions=p.locator("#formats .extension");
    assert.equal(await extensions.count(),4);
    assert.ok(await extensions.evaluateAll(list=>list.every(el=>{
      const gap=el.parentElement.getBoundingClientRect().right-el.getBoundingClientRect().right;
      return gap>=6 && gap<=12 && getComputedStyle(el).textAlign==="right";
    })));
    if(width===1376)await recent.screenshot({path:".m0-test/workspace-export.png"});
    await p.keyboard.press("Escape");
    assert.ok(await p.locator("#editor .toolbar").evaluate(el=>{
      const [format,links,mode]=[...el.children].map(x=>x.getBoundingClientRect());
      return links.left-format.right<=6 && links.left>=format.right && links.right<=mode.left;
    }));
    if(width===1376)await p.locator("#editor .toolbar").screenshot({path:".m0-test/workspace-toolbar.png"});
    console.log("workspace layout OK",width,height,dense);
  }
}
if(import.meta.main)await runDesktop(checkWorkspaceLayout);
