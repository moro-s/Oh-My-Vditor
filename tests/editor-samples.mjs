import {readFile} from "node:fs/promises";
const sample=(await readFile("samples/demo.md","utf8")).split("|")[0].trim().replaceAll("\r\n","\n");
function generate(count){
  const sentence=sample.split("\n").at(-1);
  const row=[sentence,...Array(30).fill(sentence.replaceAll("*",""))].join(" ");
  const lines=Array.from({length:count},(_,i)=>(i+1)+" "+row);
  lines.splice(Math.floor(count/2),0,"定位中段");
  return "# 长文开始\n\n"+lines.join("\n\n")+"\n\n文档结束";
}
const medium=generate(Math.round(70000/generate(100).length*100));
let count=1200, large=generate(count);
while(Buffer.byteLength(large)>1048576) large=generate(--count);
while(Buffer.byteLength(generate(count+1))<=1048576) large=generate(++count);
large=large.replace("文档结束","x".repeat(1048576-Buffer.byteLength(large))+"文档结束");
export {medium,large};
