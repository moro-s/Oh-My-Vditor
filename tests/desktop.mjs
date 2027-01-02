import { chromium } from "playwright-core";
import { spawn, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";

// Run only the prototype with an isolated profile. The proxy blocks external HTTP(S)
// from the first navigation, without changing the system network configuration.
export async function runDesktop(test, { replacedImage, afterRestart, beforeRestart, prepare, benchmark, blockedImage, cwd, privateData=false, installed=false, args=[] } = {}) {
  await mkdir(".m0-test", { recursive: true });
  if(installed && (process.env.RUNNER_ENVIRONMENT!=="github-hosted"||process.env.OMV_CLEAN_VM!=="1"||process.env.OMV_TEST_PROFILE))
    throw Error("Installed profile requires a disposable Windows runner");
  const profile = await mkdtemp(resolve(".m0-test/profile-"));
  const id=randomUUID();
  try {
    if (prepare) await prepare(resolve(tmpdir(),"omv-test-"+id));
    await runInstance(profile, test, replacedImage,installed?undefined:id,benchmark,blockedImage,cwd,privateData,args);
    for (const restart of [afterRestart].flat().filter(Boolean)) {
      if(beforeRestart)await beforeRestart(profile);
      // Give WebView2 time to release the previous process's profile and CDP port.
      await delay(1000);
      await runInstance(profile, restart, replacedImage,installed?undefined:id,false,blockedImage,cwd,privateData,args);
    }
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    await rm(resolve(tmpdir(),"omv-test-"+id), { recursive:true,force:true,maxRetries:8,retryDelay:200 });
  }
}

async function runInstance(profile, test, replacedImage,id,benchmark,blockedImage,cwd,privateData,args) {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  server.close();
  const executable = resolve(process.env.M0_TEST_EXE || "src-tauri/target/debug/oh-my-vditor.exe");
  console.log("Testing", executable);
  const started=performance.now();
  const child = spawn(executable, args, {
    cwd, stdio: "inherit", env: { ...process.env, OMV_TEST_PROFILE:id, WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${id?"":"--disk-cache-size=1 --disable-application-cache --disable-gpu "}--remote-debugging-port=${port} --proxy-server=http://127.0.0.1:9 --disable-background-networking` },
  });
  let browser, page;
  const errors = [];
  try {
    const attempts=id?100:900;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if(!id && [150,600].includes(attempt)){
        execFileSync("pwsh",["-NoProfile","-Command",`
          Get-Process -Id ${child.pid} | Select-Object Responding,SessionId,MainWindowTitle
          Get-CimInstance Win32_Process -Filter "ParentProcessId=${child.pid}" |
            Select-Object Name,@{n="portRequested";e={$_.CommandLine.Contains("--remote-debugging-port=${port}")}} | Format-Table
        `],{stdio:"inherit",windowsHide:true});
      }
      if (child.exitCode !== null) throw Error(`应用提前退出 ${child.exitCode}`);
      const ready = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json()).catch(() => []);
      if (ready.some(t => t.url.includes("tauri.localhost"))) break;
      await delay(100);
    }
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const context = browser.contexts()[0];
    page = context.pages()[0] ?? await context.waitForEvent("page", { timeout: 6000 });
    await page.waitForURL("http://tauri.localhost/**", { timeout: 6000 });
    const session = await context.newCDPSession(page);
    await session.send("Network.enable");
    await session.send("Network.setCacheDisabled", { cacheDisabled: true });
    page.setDefaultTimeout(benchmark ? 60000 : 12000);
    await page.waitForSelector("#editor .format [data-type=undo], #editor .bookPath, #left [title=重新扫描]");
    const startup=Math.round(performance.now()-started);
    await page.waitForLoadState("networkidle");
    page.on("pageerror", error => errors.push(error.stack || error.message));
    let denied=false;
    page.on("console", m => {
      if (m.type() !== "error") return;
      if(blockedImage && m.text().includes(blockedImage) && m.text().includes("Content Security Policy") && m.text().includes("blocked")) {
        denied=true;
        return;
      }
      errors.push(m.text().slice(0,300));
    });
    page.on("response", r=>{if(blockedImage && r.url()===blockedImage) errors.push("Remote image loaded");});
    page.on("requestfailed", r => {
      if(blockedImage && r.url()===blockedImage && r.resourceType()==="image") return;
      // Replacing the relative src with a local srcset can cancel the initial
      // request. The preview test checks the replacement's decoded dimensions.
      if ((replacedImage instanceof RegExp ? replacedImage.test(r.url()) : r.url() === replacedImage) && r.resourceType() === "image" &&
          r.failure()?.errorText === "net::ERR_ABORTED") return;
      errors.push(r.url().slice(0, 200));
    });
    if(!benchmark) {
      // The initial tab snapshot runs 500 ms after the last layout change.
      // Do not abort its IPC by racing the first reload against that timer.
      await page.waitForTimeout(650);
      await page.reload();
      await page.waitForSelector("#editor .format [data-type=undo], #editor .bookPath, #left [title=重新扫描]");
    }
    await test(page, context, child.pid, startup);
    if(blockedImage && !denied) throw Error("No CSP denial for the remote image");
    if (errors.length) throw Error([...new Set(errors)].join("\n"));
  } catch (error) {
    if(privateData)throw Error('私有样本验证失败，已禁用正文、文件名和截图输出');
    if (page && !page.isClosed()) {
      console.error(errors.slice(0, 8), await page.locator("body").innerText().then(t => t.slice(0, 320)));
      await page.screenshot({ path: ".m0-test/failure.png" });
    }
    throw error;
  } finally {
    await browser?.close();
    if (child.exitCode === null) { child.kill(); await once(child, "exit"); }
  }
}
