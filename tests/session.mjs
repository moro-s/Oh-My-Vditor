import { randomUUID } from "node:crypto";
import { mkdir, writeFile, stat } from "node:fs/promises";
import { join, dirname, toNamespacedPath } from "node:path";
export async function identity(file) {
  const {dev,ino}=await stat(file,{bigint:true});
  return [Number(dev),Number(ino>>32n),Number(ino&0xffffffffn)];
}
export async function prepareSession(dir,files) {
  const recent=[],tabs=[];
  for(const {path,text,mode="sv",active=true,pinned=false} of files) {
    await mkdir(dirname(path),{recursive:true});
    await writeFile(path,text);
    const key=randomUUID();
    recent.push({key,path:toNamespacedPath(path),parent:await identity(dirname(path)),identity:await identity(path)});
    tabs.push({key,mode,active,pinned,scroll:0});
  }
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,"catalog.json"),JSON.stringify({recent,tabs}));
}
