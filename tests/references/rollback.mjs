import {runDesktop} from "../desktop.mjs";
import {fixture,A,B,C,E,originals} from "./fixture.mjs";
import {pick,select,register} from "../m2/stage24.mjs";
import {join,resolve} from "node:path";
import {cp,readFile} from "node:fs/promises";
import {manifest} from "../m2/fixtures.mjs";
import assert from "node:assert/strict";
assert.ok(process.env.BASELINE_EXE && process.env.M0_TEST_EXE &&
  resolve(process.env.BASELINE_EXE)!==resolve(process.env.M0_TEST_EXE),"Specify M2 #12 and M2.7");
const f=await fixture({[A]:originals[A]+"\r\n\r\n[资料](../资料/周报%20%231%28终%29.markdown#结果%20100%25)"});
const backup=join(f.home,"备份"),copy=join(f.home,"独立还原");
await runDesktop(async p=>{
  await pick(p);await select(p,B);
  await p.locator("#showRefs").click();
  await p.locator("#references").getByText("2 篇 · 3 处").waitFor();
  await select(p,C);
  await p.locator("#editor [data-view=sv]").click();
  await p.locator("#editor textarea.vditor-sv").fill("仅测试进程的未保存稿");
  await p.locator(".current .dot").waitFor();
},{prepare:f.prepare});
await cp(backup,copy,{recursive:true});
assert.deepEqual(manifest(copy),manifest(backup));
process.env.M0_TEST_EXE=process.env.BASELINE_EXE;
await runDesktop(async p=>{
  await pick(p);
  for(const name of [C,A]){
    await select(p,name);await p.locator("#editor [data-view=sv]").click();
    assert.equal(await p.locator("#editor textarea.vditor-sv").inputValue(),f.files[name].replace(/^\uFEFF/,"").replaceAll("\r\n","\n"));
  }
  await p.locator("#editor .vditor-preview a").getByText("资料",{exact:true}).click();
  await p.locator('#editor .bookPath[title="'+E+'"]').waitFor();
  await p.locator("#editor .vditor-preview img").first().waitFor({state:"attached"});
  assert.equal(await readFile(join(copy,C),"utf8"),originals[C]);
  assert.deepEqual(manifest(copy),manifest(backup));
  console.log("REF06 #12 raw wiki, relative Markdown and local asset readback",manifest(copy).digest);
},{prepare:dir=>register(dir,{a:copy}),replacedImage:/png/i});
