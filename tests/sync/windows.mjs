import assert from "node:assert/strict";
import {resolve} from "node:path";
import {runDesktop} from "../desktop.mjs";

export async function normal(exe){
  process.env.M0_TEST_EXE=exe;
  // An ambient switch and a forged WebView request must never enable the lab.
  process.env.OMV_SYNC_LAB="pipe-v1";
  try{
    await runDesktop(async(page,context)=>{
      const external=[];
      const check=name=>{
        const url=new URL(name);
        if(["http:","https:"].includes(url.protocol)&&!["http://tauri.localhost","http://ipc.localhost"].includes(url.origin))external.push(url.hostname);
      };
      context.on("request",req=>check(req.url()));
      for(const name of await page.evaluate(()=>performance.getEntriesByType("resource").map(e=>e.name)))check(name);
      await page.locator("#sync").waitFor();
      assert.equal(await page.locator("#syncStatus").innerText(),"仅本地");
      await page.locator("#sync").click();
      await page.getByText("同步尚未启用。",{exact:false}).waitFor();
      const denied=await page.evaluate(async()=>{
        const result=[];
        for(const name of ["sync","sync_lab","sync_preview","sync_fill"]){
          try{await window.__TAURI__.core.invoke(name,{action:"preview",root:"R",endpoint:"R"});}
          catch(e){if(String(e).includes("not found"))result.push(name);}
        }
        return result;
      });
      assert.equal(denied.length,4);
      assert.deepEqual(external,[]);
      console.log("SY01.1 regular WebView: local only, absent commands",denied,"external",external.length);
    });
  }finally{delete process.env.OMV_SYNC_LAB;}
}
if(import.meta.main)await normal(resolve("src-tauri/target/release/oh-my-vditor.exe"));
