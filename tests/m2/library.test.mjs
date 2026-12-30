import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { generate, manifest } from "./fixtures.mjs";
import { build, snapshot } from "./search.mjs";

function fixture(t, groups) {
  const root=generate(tmpdir(),groups);
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:5}));
  return root;
}
test("M2 P reproducible bytes, directories and markers", t=>{
  const base=fixture(t,["P"]);
  const p=join(base,"P");
  const {digest,rows}=manifest(p);
  assert.equal(digest,manifest(join(fixture(t,["P"]),"P")).digest);
  assert.equal(rows.filter(r=>r.path.endsWith("/")).length,20);
  assert.equal(rows.filter(r=>r.path.endsWith(".png")).length,200);
  const notes=rows.filter(r=>r.path.endsWith(".md"));
  assert.equal(notes.length,1000);
  notes.forEach(({path,bytes},i)=>{
    const id=String(i).padStart(4,"0");
    assert.equal(path,"组"+String(Math.floor(i/50)).padStart(4,"0")+"/"+id+".md");
    assert.equal(bytes,8192);
    const body=readFileSync(join(p,path),"utf8");
    assert.ok(body.includes("唯一标记"+id));
    assert.equal(body.includes("公共词会议纪要"),i%10===0);
    if(i%5===0) {
      const image=readFileSync(join(p,path.replace(".md",".png")));
      assert.ok(Math.abs(image.length-65536)<500);
      assert.equal(image.readUInt32BE(16),128);
      assert.ok(body.includes("("+id+".png)"));
    }
  });
});

for (const engine of ["segments","sqlite"]) test("M2 "+engine+" saved literal hits and failures", t=>{
  let db;
  t.after(()=>db?.close());
  const root=fixture(t,["T","X"]);
  const folder=join(root,"T/甲/中文 库");
  const before=manifest(folder);
  db=build(folder,engine,join(root,"test.db"));
  const a="项目甲/周报.md", b="项目乙/周报.md";
  for(const [query,expected] of [["会议纪要",[a,b]],["纪",[a,b]],["ALPHA",[a]],["%_",[a]],
    ["项目乙/周报",[b]],["周报.md",["首页.md",a,b]],["不存在",[]],["深层",["一/二/三/四/清单.markdown"]]]) {
    const results=db.query(query);
    assert.deepEqual(results.map(x=>x.path).sort(),expected.sort());
    for (const hit of results) {
      const source=hit.field==="path"?hit.path:readFileSync(join(folder,hit.path),"utf8");
      assert.equal(source.slice(hit.offset,hit.offset+query.length).toLowerCase(),query.toLowerCase());
      assert.ok(hit.snippet.toLowerCase().includes(query.toLowerCase()));
    }
  }
  assert.deepEqual(manifest(folder),before);
  assert.throws(()=>snapshot(join(root,"X/编码"),"坏.md"),/encoded data/);
  assert.throws(()=>build(join(root,"X/编码"),engine,join(root,"invalid.db")),/encoded data/);
  const controller=new AbortController();
  controller.abort();
  assert.throws(()=>build(folder,engine,join(root,"cancel.db"),controller.signal),{name:"AbortError"});
  assert.throws(()=>writeFileSync(join(root,"X/抢占/目标.md"),"冲突",{flag:"wx"}),{code:"EEXIST"});
  assert.equal(readFileSync(join(root,"X/抢占/目标.md"),"utf8"),"先到");
  assert.deepEqual(db.query("新词"),[]);
  writeFileSync(join(folder,a),"𠮷新词");
  assert.deepEqual(db.query("新词"),[]);
  db.put(snapshot(folder,a));
  assert.equal(db.query("新词")[0].offset,2);
  assert.deepEqual(db.query("Alpha"),[]);
  db.remove(a);
  assert.deepEqual(db.query("新词"),[]);
});
test("M2 resource and format inventory, damaged cache stays isolated", t=>{
  const root=fixture(t,["A","D","X"]);
  const row=name=>readFileSync(join(root,name));
  const a=row("A/库/甲/图.png"), b=row("A/库/乙/图.png");
  assert.equal(a.readUInt32BE(16),32);
  assert.equal(b.readUInt32BE(16),64);
  assert.notDeepEqual(a,b);
  assert.equal(row("A/来源/报告 (1).pdf").subarray(0,5).toString(),"%PDF-");
  assert.ok(row("A/库/超限.png").length>8*1024*1024);
  assert.deepEqual(row("D/源/0.md").subarray(0,3),Buffer.from([0xef,0xbb,0xbf]));
  const before=manifest(root);
  assert.throws(()=>build(join(root,"D"),"sqlite",join(root,"X/缓存/index.db")),/not a database/);
  assert.deepEqual(manifest(root),before);
});
