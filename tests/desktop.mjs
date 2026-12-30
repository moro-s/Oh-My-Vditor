import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { resolve } from "node:path";

// Run only the prototype with an isolated profile. The proxy blocks external HTTP(S)
// from the first navigation, without changing the system network configuration.
export async function runDesktop(test, { replacedImage, afterRestart } = {}) {
  await mkdir(".m0-test", { recursive: true });
  const profile = await mkdtemp(resolve(".m0-test/profile-"));
  try {
    await runInstance(profile, test, replacedImage);
    if (afterRestart) {
      // Give WebView2 time to release the previous process's profile and CDP port.
      await delay(1000);
      await runInstance(profile, afterRestart, replacedImage);
    }
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
}

async function runInstance(profile, test, replacedImage) {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  server.close();
  const executable = resolve(process.env.M0_TEST_EXE || "src-tauri/target/debug/oh-my-vditor.exe");
  console.log("Testing", executable);
  const child = spawn(executable, [], {
    stdio: "inherit", env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --proxy-server=http://127.0.0.1:9 --disable-background-networking` },
  });
  let browser, page;
  const errors = [];
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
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
    page.setDefaultTimeout(6000);
    await page.waitForSelector("#editor .katex");
    page.on("pageerror", error => errors.push(error.stack || error.message));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text().slice(0, 300)); });
    page.on("requestfailed", r => {
      // Replacing the relative src with a local srcset can cancel the initial
      // request. The preview test checks the replacement's decoded dimensions.
      if (r.url() === replacedImage && r.resourceType() === "image" &&
          r.failure()?.errorText === "net::ERR_ABORTED") return;
      errors.push(r.url().slice(0, 200));
    });
    await page.reload();
    await test(page, context);
    if (errors.length) throw Error([...new Set(errors)].join("\n"));
  } catch (error) {
    if (page) {
      console.error(errors.slice(0, 8), await page.locator("body").innerText().then(t => t.slice(0, 320)));
      await page.screenshot({ path: ".m0-test/failure.png" });
    }
    throw error;
  } finally {
    await browser?.close();
    if (child.exitCode === null) { child.kill(); await once(child, "exit"); }
  }
}
