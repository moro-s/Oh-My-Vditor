// Windows 11. Read DWMWA_USE_IMMERSIVE_DARK_MODE on the isolated app's own window.
import {execFileSync} from "node:child_process";
import assert from "node:assert/strict";
import {runDesktop} from "../desktop.mjs";
import {click} from "./stage24.mjs";

async function check(p,pid,light,step){
  await p.locator(light?"body.light":"body:not(.light)").waitFor();
  const dark=execFileSync("powershell.exe",["-NoProfile","-NonInteractive","-Command",`
    $ErrorActionPreference = 'Stop'
    Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices;
      public static class FrameTheme {
        [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(
          IntPtr hwnd, int attribute, out int value, int size);
      }'
    $h = (Get-Process -Id ([int]$env:OMV_TEST_PID)).MainWindowHandle
    if (!$h) { throw 'Missing test window' }
    $value = 0
    $hr = [FrameTheme]::DwmGetWindowAttribute($h,20,[ref]$value,4)
    if ($hr -ne 0) { throw "DwmGetWindowAttribute failed: $hr" }
    [int]($value -ne 0)
  `],{encoding:"utf8",windowsHide:true,env:{...process.env,OMV_TEST_PID:String(pid)}}).trim();
  assert.equal(dark,light?"0":"1",step);
  console.log(step,"DWM dark =",dark);
}

const settings='#tools [title="全局设置"]';
await runDesktop(async (p,_,pid)=>{
  await check(p,pid,false,"startup");
  await p.locator('#tools [title="切换主题"]').click();
  await check(p,pid,true,"toolbar");
  await p.locator(settings).click();
  await click(p,".appearance","深色");
  await check(p,pid,false,"preferences dark");
  await click(p,".appearance","浅色");
  await check(p,pid,true,"preferences light");
  await click(p,".preferences","完成");
},{afterRestart:async (p,_,pid)=>{
  await check(p,pid,true,"restart");
  await p.locator(settings).click();
  await click(p,".preferences","恢复默认布局");
  await check(p,pid,false,"reset");
}});
