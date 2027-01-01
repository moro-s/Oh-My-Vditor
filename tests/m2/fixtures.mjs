// Synthetic data only. Always allocate a new root, never populate a supplied library.
import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { mkdirSync, mkdtempSync, lstatSync, readdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import links from "./links.json" with {type:"json"};
import colors from "./colors.json" with {type:"json"};

export const hash = data => createHash("sha256").update(data).digest("hex");
const number = n => String(n).padStart(4,"0");
const word = value => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(value);
  return b;
};
export function png(width, color) {
  const chunk = (type, data) => {
    const bytes = Buffer.concat([Buffer.from(type),data]);
    return Buffer.concat([word(data.length),bytes,word(crc32(bytes))]);
  };
  const row = Buffer.alloc(1 + 4*width);
  row.fill(Buffer.from([...color,255]),1);
  const pixels = Buffer.concat(Array(width).fill(row));
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a","hex"),
    chunk("IHDR",Buffer.concat([word(width),word(width),Buffer.from([8,6,0,0,0])])),
    chunk("IDAT",deflateSync(pixels,{level:0})),chunk("IEND",Buffer.alloc(0))
  ]);
}

export function pdf() {
  let doc = "%PDF-1.4\n";
  const offsets = [];
  for (const entry of ["/Type /Catalog /Pages 2 0 R", "/Type /Pages /Count 1 /Kids [3 0 R]",
    "/Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >>"]) {
    offsets.push(String(doc.length).padStart(10,"0"));
    doc += offsets.length+" 0 obj\n<< "+entry+" >>\nendobj\n";
  }
  return doc+"xref\n0 4\n0000000000 65535 f \n"+offsets.map(x=>x+" 00000 n \n").join("")+
    "trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n"+doc.length+"\n%%EOF\n";
}

export function manifest(root) {
  const rows = [];
  function visit(path) {
    const item = join(root,path);
    const st = lstatSync(item);
    if (st.isSymbolicLink() || (st.isFile() && st.nlink!==1)) throw Error("Unexpected link "+path);
    if (st.isDirectory()) {
      if (path) rows.push({path:path+"/"});
      for (const name of readdirSync(item).sort()) visit(path ? path+"/"+name : name);
    } else {
      rows.push({path,bytes:st.size,sha256:hash(readFileSync(item))});
    }
  }
  visit("");
  return {version:1, digest:hash(JSON.stringify(rows)), rows};
}

export function performanceLibrary(put) {
  for (let i=0;i<1000;i++) {
    const id = number(i);
    const prefix = "P/组"+number(Math.floor(i/50))+"/";
    let text = "# 笔记 "+id+"\n\n唯一标记"+id+"\n\n~~~js\nconst Alpha = "+i+";\n~~~\n";
    if (i%10===0) text += "\n公共词会议纪要\n";
    if (i%5===0) {
      put(prefix+id+".png",png(128,[i%256,i>>8,128]));
      text += "\n![图]("+id+".png)\n";
    }
    text += "本地中文笔记用于检索已保存的内容。\n".repeat(140);
    put(prefix+id+".md",text+"x".repeat(8191-Buffer.byteLength(text))+"\n");
  }
}

export function generate(parent, groups=["T","D","A","X","P"]) {
  const root = mkdtempSync(join(parent,"m2-"));
  function put(path,bytes) {
    const full = join(root,path);
    mkdirSync(dirname(full),{recursive:true});
    writeFileSync(full,bytes,{flag:"wx"});
  }
  if (groups.includes("T")) {
    for (const n of ["甲","乙"]) {
      const base = "T/"+n+"/中文 库/";
      put(base+"首页.md","[周报](项目甲/周报.md#结论)\n");
      put(base+"项目甲/周报.md","\uFEFF"+n+"库甲篇 会议纪要 Alpha %_ \r\n## 结论\r\n");
      put(base+"项目乙/周报.md",n+"库乙篇 会议纪要 beta\n");
      put(base+"一/二/三/四/清单.markdown","深层文件");
      put(base+"记录.txt","不索引");
      put(base+"只读.md","只读");
      chmodSync(join(root,base,"只读.md"),0o444);
      for (const path of ["空目录","归档/一季度"]) mkdirSync(join(root,base,path),{recursive:true});
    }
    put("T/单独.md","普通文件");
    put("T/哨兵.md","库外标记");
  }
  if (groups.includes("D")) {
    for (const name of ["demo","footnote-cancel","extended"]) {
      put("D/"+name+".md",readFileSync("samples/"+name+".md"));
    }
    links.forEach(([left,path,right],i)=>{
      put("D/源/"+i+".md",left+path+right);
      put("D/预期/"+i+".md",left+links[i][3]+right);
    });
    put("D/混合.md","\uFEFF[内](a.md)\r\n\n~~~\n[x](b)\n~~~\r\n<img src='c'>\n\n");
    put("D/无映射.md","[未知](:/unknown) ![重名](:/ambiguous)");
  }
  if (groups.includes("A")) {
    for (const [name,width] of [["甲",32],["乙",64]]) {
      put("A/库/"+name+"/图.png",png(width,[width,64,255]));
      put("A/库/"+name+"/笔记.md","![同名](图.png)\n![共享](../共享.png)");
    }
    put("A/库/共享.png",png(32,[255,0,0]));
    put("A/来源/图.png",png(32,[255,0,0]));
    put("A/来源/报告 (1).pdf",pdf());
    put("A/来源/文本.txt","普通附件");
    for (const [ext,data] of Object.entries(colors)) put("A/库/色块."+ext,Buffer.from(data,"base64"));
    put("A/库/损坏.png",Buffer.from("89504e470d0a1a0a","hex"));
    put("A/库/伪装.jpg","plain text");
    put("A/库/超限.png",png(1450,[255,255,255]));
  }
  if (groups.includes("X")) {
    put("X/编码/坏.md",Buffer.from([0xff,0xc0]));
    put("X/库外/哨兵.md","不可读写");
    put("X/库/越界.md","[越界](../库外/哨兵.md) [编码](%2e%2e/库外/哨兵.md)");
    put("X/抢占/目标.md","先到");
    put("X/权限/受限/文件.md","限本次夹具");
    put("X/缓存/index.db","broken");
    put("X/回收/.omv/trash/1/manifest.json",JSON.stringify({path:"../../库外/哨兵.md"}));
  }
  if (groups.includes("P")) performanceLibrary(put);
  return root;
}

if (import.meta.main) {
  mkdirSync(".m0-test",{recursive:true});
  const root=generate(resolve(".m0-test"));
  console.log(root);
  for(const name of ["T","T/甲/中文 库","T/乙/中文 库","D","A","X","P"]) {
    const data=manifest(join(root,name));
    putReport(name.replaceAll("/","-"), data);
    console.log(name,data.digest,data.rows.length,data.rows.reduce((sum,r)=>sum+(r.bytes||0),0));
  }
  function putReport(name,data) {
    writeFileSync(join(root,name+".json"),JSON.stringify(data,null,2),{flag:"wx"});
  }
}
