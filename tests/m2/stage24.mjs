import {mkdir,writeFile} from "node:fs/promises";
import {join,toNamespacedPath} from "node:path";
import {identity} from "../session.mjs";

export async function register(dir,paths){
  await mkdir(dir,{recursive:true});
  const entries=[];
  for(const [key,path] of Object.entries(paths)){
    entries.push({key,name:"中文 库",path:toNamespacedPath(path),identity:await identity(path),tabs:[]});
  }
  await writeFile(join(dir,"workspaces.json"),JSON.stringify({entries,last:null}));
}
export const invoke=p=>(cmd,args)=>p.evaluate(([cmd,args])=>window.__TAURI__.core.invoke(cmd,args),[cmd,args]);
export const click=(p,selector,label)=>p.locator(selector).getByText(label,{exact:true}).click();
export const menu=(p,label)=>click(p,"#popup",label);
export async function pick(p,index=0){
  await p.locator("#space").click();
  await menu(p,"工作区设置");
  const rows=p.locator(".workspaceName");
  await (typeof index==="string"?rows.filter({hasText:index}):rows.nth(index)).click();
  await p.locator("header:not([inert])").waitFor();
  await p.locator('#left [title="重新扫描"]').waitFor();
}
export const at=(p,path)=>p.locator("#list [title]").filter({visible:true}).and(p.locator('[title="'+path+'"]'));
export async function select(p,path){
  const parts=path.split("/");
  for(let i=1;i<parts.length;i++){
    const folder=at(p,parts.slice(0,i).join("/"));
    if(await folder.getAttribute("aria-expanded")==="false")await folder.click();
  }
  await at(p,path).click();
  await p.locator('#editor:not([inert]) .bookPath[title="'+path+'"]').waitFor();
}
export async function scan(call,key,previous=null){
  return call("scan_library",{key,previous,request:crypto.randomUUID()});
}
export const byPath=(tree,path)=>tree.nodes.find(n=>n.path===path)?.id;
export async function change(call,key,tree,kind,path,name="",folder=""){
  const {epoch}=tree;
  if(kind==="rename")folder=path.split("/").slice(0,-1).join("/");
  const source=kind==="restore"?path:byPath(tree,path)||"";
  const change={kind,source,name,parent:byPath(tree,folder)||""};
  const preview=await call("plan_change",{epoch,change});
  if(preview.issues.length)throw Error("unexpected unresolved references");
  await call("apply_change",{epoch,token:preview.token});
  return scan(call,key);
}
