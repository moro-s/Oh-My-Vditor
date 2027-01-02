import assert from "node:assert/strict";
import {readFileSync,writeFileSync,lstatSync} from "node:fs";
import {join,basename,resolve} from "node:path";
import {hash,manifest} from "../m2/fixtures.mjs";
import baseline from "./baseline.json" with {type:"json"};
import frozen from "./frozen.json" with {type:"json"};

export const cases=["RC01.1","RC01.2","RC01.3","RC01.4","RC01.5","RC01.6"];
export const read=p=>JSON.parse(readFileSync(p,"utf8"));
export const digest=p=>hash(readFileSync(p));
export const put=(p,data)=>writeFileSync(p,JSON.stringify(data,null,2)+"\n",{flag:"wx"});
export const scripts=["tests/performance.mjs","tests/editor-samples.mjs","tests/m2/performance.mjs",
  "tests/m2/fixtures.mjs","tests/references/performance.mjs","tests/references/performance-fixture.mjs",
  "tests/m6/baseline.json","tests/m6/fixtures.mjs","tests/m6/workspace.mjs","tests/m6/backends.mjs"];
export function verifyExe(exe){
  assert.ok(lstatSync(exe).isFile()&&digest(exe)===baseline.exe,"RC01.1 wrong executable");
}
export function verifyRows(dir,rows,run){
  const seen=new Set();
  for(const row of rows){
    assert.ok(cases.includes(row.id)&&!seen.has(row.id),row.id+" duplicate or unexpected");
    seen.add(row.id);
    const file=join(dir,row.id+".json");
    assert.ok(row.sha256===digest(file),row.id+" digest");
    const data=read(file);
    assert.ok(data.id===row.id&&data.run===run&&data.exe===baseline.exe,row.id+" stale");
    assert.equal(data.status,row.id==="RC01.2"?"partial":"pass",row.id);
    assert.ok(data.evidence&&Object.keys(data.evidence).length,row.id+" empty");
  }
  for(const id of cases)assert.ok(seen.has(id),id+" missing");
}

export function audit(dir){
  const ledger=read(join(dir,"ledger.json"));
  const run=basename(dir);
  verifyRows(dir,ledger.rows,run);
  if(run===frozen.ledger.run)assert.equal(digest(join(dir,"ledger.json")),frozen.ledger.sha256,"RC01.6 original ledger");
  verifyExe(join(dir,"oh-my-vditor.exe"));
  verifyExe(join(dir,"B/oh-my-vditor.exe"));
  assert.equal(digest(join(dir,"B/windows.zip")),baseline.zip);
  const evidence=id=>read(join(dir,id+".json")).evidence;
  assert.deepEqual(manifest(join(dir,"B")).digest,evidence("RC01.1").archive);
  assert.equal(evidence("RC01.1").actual,baseline.exe);
  assert.equal(evidence("RC01.2").local.sha256,baseline.exe);
  assert.match(evidence("RC01.2").local.webview,/^\d+(\.\d+){3}$/);
  const versions=baseline.versions.map(v=>v.display);
  assert.deepEqual(evidence("RC01.3").matrix,versions.flatMap((v,i)=>
    versions.map((old,j)=>old+" -> "+v+" = "+Math.sign(i-j))));
  const generated=evidence("RC01.4");
  for(const k of ["groups","inputs","sources","f","g"])assert.deepEqual(generated[k],frozen[k],"RC01.4 "+k);
  assert.deepEqual(evidence("RC01.5"),{...generated.f,git:generated.g.files,rebuilds:2});
  assert.deepEqual(evidence("RC01.6"),{rejected:["missing","duplicate","stale","substitution"],restored:true});
  for(const file of scripts)assert.equal(digest(file),generated.sources[file],file);
  for(const sample of ["first","second"]){
    const root=join(dir,sample);
    const {rows,digest:sum}=manifest(root);
    assert.equal(sum,generated.outputs[sample],sample+" changed");
    const inputs=read(join(root,"samples.json"));
    assert.equal(hash(JSON.stringify(inputs)),frozen.inputs);
    for(const [file,sha] of Object.entries(frozen.editor))assert.equal(digest(join(root,"E",file)),sha);
    const note=readFileSync(join(root,"I/图集.md"),"utf8");
    for(const [i,image] of inputs.images.entries()){
      const data=readFileSync(join(root,"I",image.path));
      assert.equal(hash(data),image.sha256);
      assert.equal(data.length,image.bytes);
      assert.deepEqual([data.readUInt32BE(16),data.readUInt32BE(20)],[640,480]);
      assert.ok(note.startsWith("![图"+String(i+1).padStart(3,"0")+"]("+image.path+")",image.offset));
    }
    assert.ok(rows.some(r=>/^pending-state\/git-batch-[^/]+\/intent\.json$/.test(r.path)));
    assert.ok(rows.some(r=>/^dav-state\/dav-v1-.*\.json$/.test(r.path)));
  }
  console.log("RC01 evidence verified",digest(join(dir,"ledger.json")),"5/6, RC01.2 partial");
}

if(import.meta.main){
  const name=process.argv[2];
  assert.match(name||"",/^rc01-[a-zA-Z0-9]{6}$/,"Supply the run name printed by test:m6:baseline");
  audit(resolve(".m0-test",name));
}
