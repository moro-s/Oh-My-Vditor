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
      status.textContent=window.operatorStarted?"红图已就绪，请点一下正文，再按一次 Ctrl+V":"正在准备，请稍候";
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
      const file=data.files[0];
      if(type==="paste" && (dropOnly || window.observed.length>=9)){
        e.preventDefault();e.stopImmediatePropagation();
        status.textContent="收到粘贴，已忽略。请按住鼠标左键拖入："+(window.expectedDrop||[]).join("、");
        return;
      }
      if(type==="paste" && !dropOnly && window.observed.length<9 &&
         (data.files.length!==1 || file.type!=="image/png" || file.name!=="image.png")){
        e.preventDefault();e.stopImmediatePropagation();
        status.textContent="未收到剪贴板位图，请点按钮重新准备红图，然后再按 Ctrl+V。";
        b.textContent="重新准备红图";
        status.append(b);
        return;
      }
      if(type==="drop" && window.expectedDrop){
        const names=Array.from(data.files,f=>f.name).sort();
        if(JSON.stringify(names)!==JSON.stringify(window.expectedDrop)){
          e.preventDefault();e.stopImmediatePropagation();
          status.textContent="请重新拖入："+window.expectedDrop.join("、");
          return;
        }
      }
      window.observed.push({type,count:data.files.length});
      status.textContent="正在自动校验，请等候下一条提示";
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
  console.log("Windows clipboard image.png",index);
  await p.locator("#editor .imports").getByText(/已插入/).first().waitFor();
}
export async function drop(p,names){
  const previous=await p.evaluate(list=>{
    window.expectedDrop=list.sort();
    document.querySelector("#operator").textContent=list.length===1 && list[0]==="报告 (1).pdf"
      ?"请只拖入「报告 (1).pdf」，放在左侧源码已有图片的 _attachments 路径中间"
      :list.length===1
      ?"请从「来源」只拖入「"+list[0]+"」，放在左侧源码文字上"
      :"请从「来源」同时拖入 4 个文件，放在左侧源码“投放位置”文字上";
    return window.observed.length;
  },names);
  console.log("Waiting for Windows drop",names);
  await p.waitForFunction(n=>window.observed.slice(n).some(e=>e.type==="drop"),previous,{timeout});
  assert.deepEqual(await p.evaluate(()=>window.observed.at(-1)),{type:"drop",count:names.length});
  console.log("Windows drop",names);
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
