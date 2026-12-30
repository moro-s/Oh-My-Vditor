// V05. Discard only test process state, restore an independent library backup.
import {runDesktop} from "../desktop.mjs";
import {prepareSession} from "../session.mjs";
import {pick,select,register} from "./stage24.mjs";
import {generate,manifest} from "./fixtures.mjs";
import {join,resolve} from "node:path";
import {readFile,cp,writeFile} from "node:fs/promises";
import assert from "node:assert/strict";
const root=generate(resolve(".m0-test"),["A"]),a=join(root,"A/库");
const backup=join(root,"独立备份"),restored=join(root,"新位置");
const file="回退验证.md",text="# 回退验证\r\n\r\n已保存内容\r\n";
const baseline=process.env.BASELINE_EXE;
assert.ok(baseline && process.env.M0_TEST_EXE && baseline!==process.env.M0_TEST_EXE);
await writeFile(join(a,file),text);
await cp(a,backup,{recursive:true});
const before=manifest(a);assert.deepEqual(manifest(backup),before);
await runDesktop(async p=>{
  await pick(p);await select(p,file);await p.locator("#editor [data-view=sv]").click();
  await p.locator("#editor textarea.vditor-sv").fill("中断时尚未保存");
  await p.locator(".current .dot").waitFor();
  await p.locator("#editor textarea.vditor-sv").evaluate(el=>el.blur());
},{prepare:d=>register(d,{a})});
assert.deepEqual(manifest(backup),before);
await cp(backup,restored,{recursive:true});
assert.deepEqual(manifest(restored),before);
process.env.M0_TEST_EXE=baseline;
await runDesktop(async p=>{
  assert.equal(await p.locator("#editor textarea.vditor-sv").inputValue(),text.replaceAll("\r\n","\n"));
  assert.equal(await readFile(join(restored,file),"utf8"),text);
  assert.deepEqual(manifest(restored),before);
  console.log("V05 independent backup, M1 read and full tree",before.digest);
},{prepare:async d=>{
  // Generate only the isolated M1 catalog. The restored target is never rewritten.
  await prepareSession(d,[{path:join(root,"占位.md"),text}]);
  const {identity}=await import("../session.mjs");
  const {toNamespacedPath}=await import("node:path");
  const catalog=join(d,"catalog.json");
  const data=JSON.parse(await readFile(catalog,"utf8"));
  Object.assign(data.recent[0],{path:toNamespacedPath(join(restored,file)),parent:await identity(restored),identity:await identity(join(restored,file))});
  await writeFile(catalog,JSON.stringify(data));
}});
