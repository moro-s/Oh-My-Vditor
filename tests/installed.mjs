// W05 is run only on an isolated test machine. Use the installed program's
// actual private data directory across the two installations and uninstall.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright-core";
import { join } from "node:path";
import { readFile, stat, readdir } from "node:fs/promises";
import { prepareSession } from "./session.mjs";
const [phase,root,app,dir]=process.argv.slice(2);
assert.ok(["seed","upgrade","restore"].includes(phase));
assert.equal(process.env.OMV_CLEAN_VM,"1","Only run inside a clean disposable Windows VM");
assert.ok(!process.env.OMV_TEST_PROFILE);
const target=join(root,"测试文件","验收.md");
const original="# Windows 安装测试\r\n\r\n原稿";
const saved=original.replace("原稿","已保存");
const draft="升级前的未保存草稿";
if(phase==="seed") await prepareSession(dir,[{path:target,text:original}]);
if(phase==="restore") {
  assert.equal(await readFile(join(root,"恢复副本","验收.md"),"utf8"),saved);
  console.log("Restored UTF-8 Markdown verified");
} else {
  const server=createServer().listen(0,"127.0.0.1");
  await once(server,"listening");
  const port=server.address().port;
  server.close();
  const before=await stat(join(dir,"catalog.json"),{bigint:true});
  // Pass only the Windows user environment needed by the installed app.
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
    /^(SystemRoot|SystemDrive|windir|USERPROFILE|USERDOMAIN|USERNAME|LOCALAPPDATA|APPDATA|ProgramData|ProgramFiles.*|CommonProgramFiles.*|ALLUSERSPROFILE|PUBLIC|Path|PATHEXT|ComSpec|TEMP|TMP|HOMEDRIVE|HOMEPATH|OS|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS)$/i.test(key)));
  const child=spawn(app,[],{cwd:root,stdio:"inherit",env:{...env,
    WEBVIEW2_USER_DATA_FOLDER:join(root,"WebView2"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-port="+port+" --disable-gpu --proxy-server=http://127.0.0.1:9 --disable-background-networking"}});
  let browser;
  console.log("Testing installed program",phase,child.pid);
  try {
    let ready=false;
    let host="127.0.0.1";
    for(let i=0;i<450;i++){
      if(child.exitCode!==null) throw Error("Installed app exited "+child.exitCode);
      host=i%2===0?"127.0.0.1":"[::1]";
      const targets=await fetch("http://"+host+":"+port+"/json/list").then(r=>r.json()).catch(e=>{
        if(i===70||i===71) console.log("WebView connection",host,e.cause?.code);
        return [];
      });
      if(i===70||i===300) {
        const after=await stat(join(dir,"catalog.json"),{bigint:true});
        console.log("Startup catalog refreshed",before.ino!==after.ino,
          "profile present",!!(await readdir(join(root,"WebView2")).catch(()=>[])).length,
          "session started",(await readdir(dir)).includes("session.lock"));
        console.log("WebView targets",targets.map(t=>[t.type,t.url?.slice(0,60)]));
        console.log(execFileSync("powershell.exe",["-NoProfile","-Command",
          "Get-CimInstance Win32_Process -Filter 'Name = \"msedgewebview2.exe\"' | Where-Object ParentProcessId -eq "+child.pid+
          " | ForEach-Object {Write-Output ('Test runtime received isolation argument: '+$_.CommandLine.Contains('--proxy-server=http://127.0.0.1:9')+' and CDP argument: '+$_.CommandLine.Contains('--remote-debugging-port="+port+"')); Write-Output ('WebView argument names: '+(([regex]::Matches($_.CommandLine,'(?:^| )--[a-z0-9-]+').Value) -join ','))}; exit 0"
        ],{encoding:"utf8",windowsHide:true}));
      }
      if(targets.some(t=>t.url.includes("tauri.localhost"))) {ready=true;break;}
      await wait(100);
    }
    assert.ok(ready,"Installed WebView did not expose the application within 45 s");
    browser=await chromium.connectOverCDP("http://"+host+":"+port);
    const page=browser.contexts()[0].pages()[0];
    console.log("WebView",browser.version());
    const input=page.locator("#editor textarea.vditor-sv");
    await input.waitFor();
    if(phase==="seed"){
      await input.fill(saved.replaceAll("\r\n","\n"));
      await page.keyboard.press("Control+s");
      await page.waitForFunction(()=>document.querySelector("#state").innerText==="已保存");
      assert.equal(await readFile(target,"utf8"),saved);
      await page.locator("#tools [title=全局设置]").click();
      await page.locator("#tabs").getByText("保存与恢复").click();
      await page.locator(".savePrefs input").first().uncheck();
      await page.locator(".preferences").getByText("完成").click();
      await input.fill(draft);
      await page.waitForFunction(()=>document.querySelector("#state").innerText.includes("草稿"));
    }else{
      const preview=page.locator("#files textarea");
      assert.equal(await preview.inputValue(),draft);
      await page.getByText("恢复到编辑区",{exact:true}).click();
      await page.waitForFunction(value=>document.querySelector("#editor textarea.vditor-sv")?.value===value,draft);
    }
    assert.equal(await readFile(target,"utf8"),saved);
    console.log("Installed app offline",phase,"OK");
  } finally {
    await browser?.close();
    if(child.exitCode===null){child.kill();await once(child,"exit");}
  }
}
