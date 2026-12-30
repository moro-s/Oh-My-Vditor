import assert from "node:assert/strict";

const timeout=900000;
const prompt=(p,text)=>p.evaluate(t=>document.querySelector("#operator").textContent=t,text);
export async function start(p,dropOnly){
  await p.evaluate(dropOnly=>{
    const status=document.createElement("div");
    status.id="operator";
    status.style.cssText="position:fixed;bottom:36px;left:10%;right:10%;padding:16px;text-align:center;color:white;background:#254176;z-index:9999";
    document.body.append(status);
    const b=document.createElement("button");
    b.style.cssText="background:white;color:black;padding:10px";
    b.textContent="开始测试（用红色测试图替换剪贴板）";
    b.onclick=async()=>{
      const canvas=document.createElement("canvas");
      canvas.width=canvas.height=32;
      const ctx=canvas.getContext("2d");
      ctx.fillStyle="#ff0000";ctx.fillRect(0,0,32,32);
      const png=await new Promise(r=>canvas.toBlob(r));
      await navigator.clipboard.write([new ClipboardItem({"image/png":png})]);
      status.textContent="正在准备，请稍候";
      window.operatorStarted=true;
    };
    if(dropOnly){
      status.textContent="正在准备文件拖放测试，无需粘贴";
      window.operatorStarted=true;
    }else status.append(b);
    window.observed=[];
    for(const type of ["paste","drop"])window.addEventListener(type,e=>{
      if(!e.isTrusted || !e.target.closest("#editor textarea,#editor pre"))return;
      const data=e.clipboardData??e.dataTransfer;
      if(!data.files.length)return;
      window.observed.push({type,count:data.files.length});
      status.textContent=type==="paste" && (dropOnly || window.observed.length>9)
        ? "收到的是粘贴。请用鼠标从资源管理器同时拖入四个文件，不要按 Ctrl+V"
        : "正在自动校验，请等候下一条提示";
    },true);
  },dropOnly);
  console.log("Ready for operator");
  await p.waitForFunction(()=>window.operatorStarted,null,{timeout});
}
export async function paste(p,index,mode,word){
  const label={ir:"即时渲染",sv:"源码分屏",wysiwyg:"所见即所得"}[mode];
  await prompt(p,index+"/9　"+label+" · "+word+"　请按一次 Ctrl+V");
  await p.waitForFunction(i=>window.observed.length>=i,index,{timeout});
  assert.deepEqual(await p.evaluate(()=>window.observed.at(-1)),{type:"paste",count:1});
  await p.locator("#editor .imports").getByText(/已插入/).first().waitFor();
}
export async function drop(p){
  await prompt(p,"请从「来源」同时拖入 4 个文件，放在左侧源码“投放位置”文字上");
  await p.waitForFunction(()=>window.observed.some(e=>e.type==="drop"),null,{timeout});
  assert.deepEqual(await p.evaluate(()=>window.observed.at(-1)),{type:"drop",count:4});
}
export async function launch(p){
  // Only a click on a known fixture by the operator requests an open.
  const confirmed=new Set();
  p.on("dialog",async d=>{
    const name=["报告 (1).pdf","文本.txt"].find(s=>d.message().includes(s));
    if(d.type()!=="confirm" || !name)return d.dismiss();
    await d.accept();
    confirmed.add(name);
  });
  await prompt(p,"请依次点击右侧预览的「报告 (1).pdf」和「文本.txt」打开测试文件。脚本自动确认这两个文件，完成后点下方按钮。");
  await p.evaluate(()=>{
    const b=document.createElement("button");
    b.textContent="结束打开测试";b.style.cssText="padding:8px;color:black;background:white";
    b.onclick=()=>window.operatorDone=true;
    document.querySelector("#operator").append(b);
  });
  await p.waitForFunction(()=>window.operatorDone,null,{timeout});
  console.log("System open confirmations",Array.from(confirmed),await p.locator("#notice").innerText());
  assert.equal(confirmed.size,2);
}
