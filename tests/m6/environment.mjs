// RC01.2 only. A new profile does not establish that the machine is clean.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {join,resolve} from "node:path";
import {mkdirSync,mkdtempSync} from "node:fs";
import {runDesktop} from "../desktop.mjs";
import {put,verifyExe} from "./audit.mjs";
import baseline from "./baseline.json" with {type:"json"};

assert.equal(process.argv.length,2);
assert.ok(process.env.M0_TEST_EXE,"Set M0_TEST_EXE to the verified #17 program");
const exe=resolve(process.env.M0_TEST_EXE);
verifyExe(exe);
mkdirSync(".m0-test",{recursive:true});
const dir=mkdtempSync(resolve(".m0-test/rc01-env-"));
await runDesktop(async(p,context,pid)=>{
  const info=JSON.parse(execFileSync("pwsh",["-NoProfile","-File","tests/m6/environment.ps1","-ProcessId",String(pid)],
    {encoding:"utf8",windowsHide:true}));
  assert.equal(resolve(info.path),exe);
  assert.equal(info.sha256,baseline.exe);
  assert.match(info.webview,/^\d+(\.\d+){3}$/);
  assert.equal(info.exeVersion,baseline.versions[0].display);
  delete info.path;
  const out=join(dir,"environment.json");
  put(out,{run:process.env.GITHUB_RUN_ID??null,info});
  console.log(out,info);
});
