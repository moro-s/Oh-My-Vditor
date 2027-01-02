import assert from "node:assert/strict";
import {join,dirname} from "node:path";
import {mkdirSync,writeFileSync} from "node:fs";
import {crc32,deflateSync} from "node:zlib";
import {medium,large} from "../editor-samples.mjs";
import {addReferences,hash as graphHash} from "../references/performance-fixture.mjs";
import {hash,performanceLibrary,manifest,png} from "../m2/fixtures.mjs";

const be=n=>{const b=Buffer.alloc(4); b.writeUInt32BE(n); return b;};
function chunk(type,data){
  const body=Buffer.concat([Buffer.from(type),data]);
  return Buffer.concat([be(data.length),body,be(crc32(body))]);
}
// Seed 6001. Each scanline begins with PNG filter 0. No metadata or clock.
function picture(i){
  const pixels=Buffer.alloc(480*1921);
  for(let y=0;y<480;y++){
    for(let x=0;x<640;x++){
      const k=1921*y+1+3*x;
      pixels[k]=6001+i*17+x;
      pixels[k+1]=y+i;
      pixels[k+2]=(x>>4)^(y>>4)^i;
    }
  }
  return Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),
    chunk("IHDR",Buffer.concat([be(640),be(480),Buffer.from([8,2,0,0,0])])),
    chunk("IDAT",deflateSync(pixels,{level:6})),chunk("IEND",Buffer.alloc(0))]);
}

export function createSamples(dir,{onlyF=false}={}){
  const put=(name,data)=>{
    const path=join(dir,name);
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,data,{flag:"wx"});
  };
  for(const name of ["甲","乙"]){
    const base="F/"+name+"/中文 库/";
    put(base+"文档/周报.md","\uFEFF# 周报\r\n\r\n"+name+"库[^1]\r\n\r\n[^1]: 脚注\r\n\r\n[首页](../首页.md)\r\n");
    put(base+"归档/周报.md","历史周报");
    put(base+"待删除.md","可恢复\n");
    put(base+"首页.md","# 首页\n\n[周报](文档/周报.md)\n\n| 周 | 人 |\n| --- | --- |\n| 一 | 甲 |\n\n$x^2$\n\n~~~mermaid\ngraph LR\nA-->B\n~~~\n\n![图](图.png)\n\n[甲](文档/附件.txt) [乙](归档/附件.txt)\n");
    put(base+"图.png",png(16,[5,7,8]));
    for(const part of ["文档","归档"])put(base+part+"/附件.txt",part);
  }
  put("F/哨兵.txt","outside\n");
  if(onlyF)return;
  put("G/本地/笔记.md","离线\n");
  put("G/WebDAV/笔记.md","只读\n");
  put("E/medium.md",medium);
  put("E/large.md",large);
  assert.equal(Buffer.byteLength(large),1048576);
  const hits=[[],[],[]];
  performanceLibrary((name,data)=>{
    put(name,data); put("R"+name.slice(1),data);
    if(name.endsWith(".md"))["公共词会议纪要","唯一标记0579","无此关键词"].forEach((q,i)=>{
      if(data.includes(q))hits[i].push(name.slice(2));
    });
  });
  assert.deepEqual(hits.map(h=>h.length),[100,1,0]);
  assert.deepEqual(hits[1],["组0011/0579.md"]);
  addReferences(join(dir,"R"));
  let text="# 图集开始\n\n";
  const images=[];
  for(let i=0;i<100;i++){
    const id=String(i+1).padStart(3,"0"),path="图片/"+id+".png";
    const data=picture(i);
    images.push({path,offset:text.length,bytes:data.length,sha256:hash(data)});
    put("I/"+path,data);
    text+="![图"+id+"]("+path+")\n\n";
  }
  assert.equal(new Set(images.map(r=>r.sha256)).size,100);
  put("I/图集.md",text+"图集结束\n");
  put("I/缺图.md",text.replace("图片/050.png","图片/不存在.png")+"图集结束\n");
  const groups={};
  for(const key of ["F","G","E","P","R","I"]){
    const {rows,digest}=manifest(join(dir,key));
    const files=rows.filter(r=>r.sha256);
    groups[key]={digest,files:files.length,bytes:files.reduce((n,r)=>n+r.bytes,0)};
  }
  assert.equal(groups.P.files,1200);
  assert.equal(groups.R.files,1200);
  return {groups,images,hits,graphHash};
}
