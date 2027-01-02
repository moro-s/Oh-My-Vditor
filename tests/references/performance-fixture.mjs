import assert from "node:assert/strict";
import {join,posix} from "node:path";
import {createHash} from "node:crypto";
import {readFileSync,appendFileSync} from "node:fs";
const pad=i=>String(i).padStart(4,"0");
const names=Array.from({length:1000},(_,i)=>"组"+pad(Math.floor(i/50))+"/"+pad(i)+".md");
const digest=list=>createHash("sha256").update(JSON.stringify(list)).digest("hex");
const graph=names.map((name,i)=>{
  const links=Array.from({length:10},(_,j)=>names[(i+j+1)%1000]);
  if(i)links.push(names[0]);
  if(i<100)links.push(null);
  return links;
});
const all=graph.flat();
assert.deepEqual([all.filter(Boolean).length,all.filter(x=>!x).length,all.filter(x=>x===names[0]).length],[10999,100,1009]);
const hash=digest(graph);
assert.equal(hash,"3e730b885e88f0930a92a6efaf1849fc83003455a71992a416a9f86f14a5a118");
export {graph,names,digest,hash};
export function addReferences(dir){
  for(const [i,name] of names.entries()){
    const path=join(dir,name);
    assert.doesNotMatch(readFileSync(path,"utf8"),/\[\[|(?<!!)\[[^\]]*\]\(/);
    const extra=graph[i].map((s,j)=>"["+(i && j===10?"额外":"引用")+"]("+(s?posix.relative(posix.dirname(name),s):"不存在.md")+")");
    appendFileSync(path,"\n"+extra.join("\n")+"\n");
  }
}
