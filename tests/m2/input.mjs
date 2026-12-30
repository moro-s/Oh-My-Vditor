// Inject a capture probe only in the isolated WebView. Never grant the page path access.
import { runDesktop } from "../desktop.mjs";
import { prepareSession } from "../session.mjs";
import { join, resolve } from "node:path";
import { readFile, stat, mkdtemp, copyFile, mkdir } from "node:fs/promises";
import assert from "node:assert/strict";

const manual = process.argv.includes("--windows");
const modes = ["ir", "wysiwyg", "sv"];
const text = "插入位置\r\n";
const fixture = resolve("tests/m2/投放.txt");
await mkdir(".m0-test",{recursive:true});
const source = manual ? join(await mkdtemp(resolve(".m0-test/drag-")), "投放.txt") : fixture;
if (manual) { await copyFile(fixture,source); console.log(source); }
const bytes = [...await readFile(source)];
const files = [];
await runDesktop(async (page, context) => {
  const session = await context.newCDPSession(page);
  console.log(await page.evaluate(()=>[navigator.userAgent,devicePixelRatio]));
  await page.locator(".tabTitle").nth(2).waitFor();
  await page.evaluate(({manual, bytes}) => {
    const status = document.createElement("div");
    status.style.cssText = "position:fixed;bottom:48px;left:15%;right:15%;background:#254176;color:white;padding:20px;z-index:9999;text-align:center";
    if (manual) document.body.append(status);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(0, 0, 32, 32);
    const png = () => new Promise(resolve => canvas.toBlob(resolve));
    window.probe = {status, png, bytes, report: []};
    // Cancel only external files. Preserve internal text drags and editor shortcuts.
    for (const type of ["dragover","drop","paste"]) {
      window.addEventListener(type, async event => {
        const data = event.dataTransfer ?? event.clipboardData;
        if (!data.types.includes("Files")) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (type === "dragover") { data.dropEffect = "copy"; return; }
        const {editor, report, mode} = window.probe;
        if (!editor?.contains(event.target) || (manual && !event.isTrusted)) return;
        const [file] = data.files;
        if (data.files.length !== 1) return;
        if (type === "drop") {
          if (file.name !== "投放.txt" || file.size !== bytes.length) return;
          const actual = new Uint8Array(await file.arrayBuffer());
          if (!actual.every((b,i) => b === bytes[i])) return;
        } else {
          if (file.type !== "image/png" || file.size > 8192) return;
          const image = await createImageBitmap(file);
          if (image.width !== 32 || image.height !== 32) return;
          ctx.drawImage(image,0,0);
          image.close();
          if (!ctx.getImageData(0,0,32,32).data.every((n,i) => n === [255,0,0,255][i%4])) return;
        }
        report.push({mode, type, trusted:event.isTrusted, size:file.size});
        if (manual) status.textContent = mode + (type === "paste" ? "　图片已验证。请将 投放.txt 从资源管理器拖到正文文字上。" : "　拖放已验证");
      }, true);
    }
    if (manual) {
      if (!navigator.clipboard?.write) throw Error("Clipboard unavailable");
      const button = document.createElement("button");
      button.textContent = "开始测试（将用红色测试图替换系统剪贴板）";
      button.style.cssText = "background:white;color:black;padding:12px";
      button.onclick = async () => {
        await navigator.clipboard.write([new ClipboardItem({"image/png": await png()})]);
        window.probe.started = true;
      };
      status.append(button);
    }
  }, {manual,bytes});
  if (manual) console.log("Ready");
  if (manual) await page.waitForFunction(() => window.probe.started, null, {timeout:900000});
  for (const [i,mode] of modes.entries()) {
    await page.locator(".tabTitle").nth(i).click();
    const editor = page.locator(mode==="sv" ? "#editor textarea.vditor-sv" : "#editor pre[contenteditable=true]:visible").first();
    await editor.waitFor();
    await page.waitForFunction(() => document.querySelector("#state").innerText === "已保存");
    await editor.evaluate((el,mode) => {
      Object.assign(window.probe, {editor:el,mode});
      window.probe.status.textContent = mode + "　请按 Ctrl+V 粘贴测试图，再将 投放.txt 拖到正文。";
      el.focus();
      if (mode==="sv") el.setSelectionRange(2,2);
      else {
        const it=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
        while (it.nextNode()) if (it.currentNode.data.includes("插入位置")) {
          getSelection().setBaseAndExtent(it.currentNode,2,it.currentNode,2);
          break;
        }
      }
    },mode);
    if (!manual) {
      await editor.evaluate(async el => {
        const text = new DataTransfer();
        text.setData("text/plain","内部文本");
        let reached = false;
        window.addEventListener("dragover", e=>{reached = !e.defaultPrevented;}, {capture:true,once:true});
        el.dispatchEvent(new DragEvent("dragover",{dataTransfer:text,bubbles:true,cancelable:true}));
        if (!reached) throw Error("Attachment handler intercepted a text drag");
        const data = new DataTransfer();
        data.items.add(new File([await window.probe.png()],"test.png",{type:"image/png"}));
        el.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));
      });
      const {x,y} = await editor.boundingBox();
      const data = {items:[], files:[source],dragOperationsMask:1};
      for (const type of ["dragEnter","dragOver","dragCancel","dragEnter","dragOver","drop"])
        await session.send("Input.dispatchDragEvent",{type,x:x+25,y:y+12,data});
    }
    await page.waitForFunction(mode => ["paste","drop"].every(type =>
      window.probe.report.some(r=>r.mode===mode && r.type===type)),mode,{timeout:manual?900000:5000});
    const report=await page.evaluate(mode=>window.probe.report.filter(r=>r.mode===mode),mode);
    console.log(manual?"Windows":"DOM paste + CDP drag",report);
    assert.deepEqual(report.map(r=>r.type).sort(),["drop","paste"]);
    await page.waitForTimeout(350);
  }
  await page.waitForTimeout(2350);
  for (const f of files) {
    assert.equal(await readFile(f.path,"utf8"),text);
    assert.equal((await stat(f.path)).mtimeMs,f.time);
  }
  assert.deepEqual([...await readFile(source)],bytes);
  assert.equal(await page.locator(".docTab .dot").count(),0);
  if (manual) {
    await page.evaluate(()=>window.probe.status.textContent="三种模式全部验证通过，窗口将自动关闭。");
    await page.waitForTimeout(2000);
  }
}, {async prepare(dir) {
  modes.forEach((mode,i)=>files.push({mode,active:i===0,path:join(dir,mode+".md"),text}));
  await prepareSession(dir,files);
  for (const f of files) f.time=(await stat(f.path)).mtimeMs;
}});
