// M3.0 freezes the 1,300-file input and measures native preview only.
// End-to-end transfer, cancellation and UI timing are SY07.3.
import {performanceLibrary} from "../m2/fixtures.mjs";
import {compile,openCase} from "./harness.mjs";
import {put,hash,inventory,content,frozen} from "./fixtures.mjs";
import assert from "node:assert/strict";
import {renameSync} from "node:fs";

export function sample(write){
  const rows={},approve=[];
  function add(path,data){
    rows[path]={bytes:Buffer.byteLength(data),sha256:hash(data)};
    write?.(path,data);
    if(path.endsWith(".png"))approve.push(path);
  }
  performanceLibrary((path,data)=>add(path.slice(2),data));
  for(let i=0;i<100;i++)add("_resources/"+i+".txt",Buffer.alloc(65536,65+i%26));
  assert.equal(approve.length,200);
  assert.equal(Object.keys(rows).length,1300);
  const digest=hash(JSON.stringify(Object.keys(rows).sort().map(k=>[k,rows[k]])));
  return {rows,digest,approve};
}

if(import.meta.main){
  const build=compile(),times=[];
  for(let i=0;i<=5;i++){
    await openCase(build,"P-"+i,async({dir,connect,save})=>{
      for(const name of ["项目 甲","_attachments","_resources","归档","索引.markdown"]){
        renameSync(dir("A/"+name),dir("held-"+name));
      }
      const {rows,approve,digest}=sample((p,b)=>put(dir("A"),p,b));
      assert.equal(digest,frozen().performance);
      const before=await inventory(dir("A"));
      assert.deepEqual(content(before),rows);
      const a=await connect();
      const start=performance.now();
      const preview=await a.preview({approve});
      const ms=Math.round(performance.now()-start);
      assert.deepEqual(content(preview.ok.local.files),rows);
      assert.equal(Object.keys(preview.ok.items).length,1300);
      assert.ok(Object.values(preview.ok.items).every(d=>d==="upload"));
      const cancelled=await a.call({action:"cancel"});
      assert.equal(cancelled.counts.attempts,0);
      await a.close();
      assert.deepEqual(await inventory(dir("A")),before);
      assert.deepEqual(await inventory(dir("R")),{});
      save("preview",{iteration:i,ms,digest});
      if(i)times.push(ms);
    });
  }
  console.log("1,300 files; native preview ms",times,"median",times.toSorted((a,b)=>a-b)[2]);
}
