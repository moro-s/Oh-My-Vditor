import assert from "node:assert/strict";
import {createHash,randomUUID} from "node:crypto";
import {inflateSync} from "node:zlib";
import {tmpdir} from "node:os";
import {join,dirname} from "node:path";
import {chmodSync,copyFileSync,createReadStream,lstatSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from "node:fs";
import {png} from "../m2/fixtures.mjs";
import {identity} from "../session.mjs";

export const N="项目 甲/会议.md",J="索引.markdown",K="归档/待办.md",P="_attachments/图.png",T="_resources/说明.txt";
const note="\ufeff# 会议\r\n\r\n结论：原稿\r\n\r\n![图](../_attachments/图.png)\r\n[附件](../_resources/说明.txt)";
export const F={
  [N]:Buffer.from(note),[J]:Buffer.from("[去会议](项目%20甲/会议.md#会议)\n"),
  [K]:Buffer.from("- [ ] 核对\n"),[P]:png(1,[255,0,0]),[T]:Buffer.from("普通附件\n"),
};
export const variants={
  N甲:Buffer.from(note.replace("原稿","甲稿")),N乙:Buffer.from(note.replace("原稿","乙稿")),
  N合:Buffer.from(note.replace("原稿","合稿")),K甲:Buffer.from("- [x] 核对\n"),
  U:Buffer.from("周报\n"),U乙:Buffer.from("月报\n"),blue:png(1,[0,0,255]),green:png(1,[0,255,0]),
};
export const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
export function expected(){
  for(const [bytes,rgb] of [[F[P],[255,0,0]],[variants.blue,[0,0,255]],[variants.green,[0,255,0]]]){
    assert.equal(bytes.readUInt32BE(16),1);
    assert.equal(bytes.readUInt32BE(20),1);
    assert.deepEqual([...inflateSync(bytes.subarray(41,41+bytes.readUInt32BE(33)))],[0,...rgb,255]);
  }
  const describe=obj=>Object.fromEntries(Object.keys(obj).sort().map(k=>[k,{bytes:obj[k].length,sha256:hash(obj[k])}]));
  const files=describe(F);
  return {files,digest:hash(JSON.stringify(files)),variants:describe(variants)};
}

export function put(dir,path,bytes){
  const target=join(dir,path);
  mkdirSync(dirname(target),{recursive:true});
  writeFileSync(target,bytes,{flag:"wx"});
}

// Never accept a caller-supplied root. All case data is synthetic.
export async function createFixture(){
  const run=randomUUID(),home=join(tmpdir(),"omv-sync-"+run);
  mkdirSync(home);
  writeFileSync(join(home,"writer.lock"),"",{flag:"wx"});
  for(const name of ["A","B","R","R2","PA","PB","seed","outside","evidence"])mkdirSync(join(home,name));
  for(const [path,bytes] of Object.entries(F)){
    const seed=join(home,"seed",path),target=join(home,"A",path);
    put(join(home,"seed"),path,bytes);
    mkdirSync(dirname(target),{recursive:true});
    copyFileSync(seed,target);
    chmodSync(seed,0o444);
  }
  const sentinel=join(home,"outside","哨兵.md");
  writeFileSync(sentinel,"不可读写",{flag:"wx"});
  chmodSync(sentinel,0o444);
  const grants=new Map();
  for(const key of ["A","B","R","R2","PA","PB",""])grants.set(key,await identity(join(home,key)));
  return {
    home,run,
    async grant(side="A",endpoint="R",fresh=false){
      assert.ok(["A","B"].includes(side)&&["R","R2"].includes(endpoint));
      const profile="P"+side,ticket=randomUUID(),parents={};
      for(const key of ["",side,profile,endpoint])assert.deepEqual(await identity(join(home,key)),grants.get(key));
      for(const name of readdirSync(join(home,side),{withFileTypes:true})){
        if(name.isDirectory()&&!name.isSymbolicLink())parents[name.name]=await identity(join(home,side,name.name));
      }
      put(join(home,profile),ticket+".grant",run+":"+endpoint+":"+ticket+(fresh?":fresh":""));
      return {run,side,endpoint,ticket,...(fresh?{fresh}:{}),home:grants.get(""),profile:grants.get(profile),local:grants.get(side),remote:grants.get(endpoint),parents};
    },
  };
}

// Independent of the Rust scanner. Never dereference a reparse point or hard link.
export async function inventory(dir){
  const rows={};
  async function visit(rel){
    const path=join(dir,rel),stat=lstatSync(path,{bigint:true});
    if(stat.isSymbolicLink()||(!stat.isDirectory()&&stat.nlink!==1n)){
      rows[rel]={link:true};return;
    }
    if(stat.isDirectory()){
      for(const name of readdirSync(path).sort())await visit(rel?rel+"/"+name:name);
      return;
    }
    const h=createHash("sha256");
    for await(const chunk of createReadStream(path))h.update(chunk);
    rows[rel]={bytes:Number(stat.size),sha256:h.digest("hex"),id:await identity(path),mtime:String(stat.mtimeNs)};
  }
  await visit("");
  return rows;
}
export function content(rows){
  return Object.fromEntries(Object.entries(rows).map(([path,{bytes,sha256}])=>[path,{bytes,sha256}]));
}
export const frozen=()=>JSON.parse(readFileSync(new URL("expected.json",import.meta.url),"utf8"));
