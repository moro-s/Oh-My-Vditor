// Timings include the round trip to a temporary WebView results panel.
// This measures feasibility, not the M2.4 production query path.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { generate, manifest } from "./fixtures.mjs";
import { build, snapshot } from "./search.mjs";
import { runDesktop } from "../desktop.mjs";

mkdirSync(".m0-test",{recursive:true});
const root=generate(resolve(".m0-test"),["P"]);
const folder=join(root,"P");
const baseline=manifest(folder);
console.log(root,baseline.digest,"SQLite",process.versions.sqlite);
const pad=n=>String(n).padStart(4,"0");
const pathFor=n=>"组"+pad(Math.floor(n/50))+"/"+pad(n)+".md";
const common=Array.from({length:100},(_,i)=>pathFor(i*10));
const changed=pathFor(999);
const file=join(folder,changed);
const original=readFileSync(file,"utf8");
const updated=original.replace("唯一标记0999","保存新增0999");
assert.notEqual(original,updated);
const runs=[];
let db;
await runDesktop(async page=>{
  await page.exposeFunction("lookup",value=>db.query(value));
  await page.evaluate(()=>{
    const panel=document.createElement("div");
    panel.style.cssText="position:fixed;inset:10%;z-index:9999;overflow:auto;background:#202630;color:white";
    document.body.append(panel);
    window.search=async value=>{
      const start=performance.now();
      const hits=await window.lookup(value);
      panel.replaceChildren();
      panel.append(value+"　"+hits.length+" 篇");
      for(const hit of hits) {
        const line=document.createElement("div");
        line.textContent=hit.path+"　"+hit.snippet;
        panel.append(line);
      }
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      return {ms:performance.now()-start,paths:hits.map(hit=>hit.path),count:panel.children.length};
    };
  });
  async function show(q,expected) {
    const {ms,paths,count}=await page.evaluate(value=>window.search(value),q);
    assert.deepEqual(paths,expected);
    assert.equal(count,expected.length);
    return ms;
  }
  for(let round=0;round<=5;round++) {
    for (const engine of ["segments","sqlite"]) {
      const cache=join(root,round+".db");
      const start=performance.now();
      db=build(folder,engine,cache);
      try {
        const row={engine,round,build:performance.now()-start,
          disk:engine==="sqlite"?statSync(cache).size:0};
        row.common=await show("公共词会议纪要",common);
        row.single=await show("唯一标记0999",[changed]);
        row.none=await show("绝无此词",[]);
        writeFileSync(file,updated,{flush:true});
        const saved=performance.now();
        db.put(snapshot(folder,changed));
        await show("保存新增0999",[changed]);
        row.update=performance.now()-saved;
        assert.deepEqual(db.query("唯一标记0999"),[]);
        console.log(JSON.stringify(row));
        if (round) runs.push(row);
      } finally {
        db.close();
        if (readFileSync(file,"utf8")===updated) writeFileSync(file,original,{flush:true});
      }
      assert.equal(manifest(folder).digest,baseline.digest);
    }
  }
},{benchmark:true});
for(const engine of ["segments","sqlite"]) {
  for(const field of ["build","common","single","none","update"]) {
    const values=runs.filter(r=>r.engine===engine).map(r=>r[field]).sort((a,b)=>a-b);
    assert.equal(values.length,5);
    console.log(engine,field,"ms median",values[2].toFixed(1),"max",values[4].toFixed(1));
  }
}
