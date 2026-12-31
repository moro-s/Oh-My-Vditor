import { computed, reactive, ref, shallowRef, watch } from "vue";
import { defineStore } from "pinia";
import { desktop, invoke, scoped } from "./persistence";
import { useWorkspace, dirty, type FileData } from "./workspace";
import {organization} from "./organization";
import type { Mode } from "./editor";

export type Workspace = { key:string; name:string; path:string };
type List = { entries:Workspace[]; last?:string };
export type Node = { id:string; path:string; directory:boolean; readonly:boolean; created:number; modified:number };
type Page = { id:string; active:boolean; pinned:boolean; scroll:number; source_scroll:number; mode:Mode };
type Tree = { epoch:string; nodes:Node[]; warnings:string[]; tabs:Page[] };
type Hit = { id:string; body:boolean; offset:number; snippet:string };
export type Operation = "choose"|"create"|"switch"|"rename"|"remove"|"refresh"|"close";
export type Kind="note"|"folder"|"rename"|"move"|"delete"|"trash"|"restore"|"repair";
export type Repair={ordinal:number;digest:string;target:string;heading:string};
export type Target={id:string;path:string;directory:boolean};

export const useBooks = defineStore("books",()=>{
  const w=useWorkspace();
  const org=organization();
  const list=ref<Workspace[]>([]);
  const key=ref("");
  const current=computed(()=>list.value.find(b=>b.key===key.value));
  const nodes=shallowRef<Node[]>([]);
  const byId=computed(()=>new Map(nodes.value.map(n=>[n.id,n])));
  const expanded=reactive(new Set<string>());
  const warnings=ref<string[]>([]);
  const request=ref("");
  const hits=shallowRef<Hit[]>([]);
  const searching=ref(false);
  const searchError=ref("");
  const problem=ref("");
  const operation=ref<{kind:Kind;target?:Target;destination?:string;selection?:Repair}>();
  const recovery=ref(0);
  function edit(kind:Kind,target?:Target,destination?:string){
    if(w.book && !w.busy && !w.session()?.editor.composing) operation.value={kind,target,destination};
  }
  let opening=0;

  async function catalog(){
    const data=await invoke<List>("workspaces");
    list.value=data.entries;
    return data.last;
  }
  function reset(){
    opening++;
    org.resetPrefs();
    key.value="";
    nodes.value=[]; warnings.value=[]; hits.value=[];
    expanded.clear();
    w.resumeSession();
  }
  function reveal(path:string) {
    const parts=path.split("/");
    for(let i=1;i<parts.length;i++) expanded.add(parts.slice(0,i).join("/"));
  }
  watch(()=>w.active?.relative,path=>{
    if(path) reveal(path);
  });
  watch(()=>[w.book,w.query,w.savedRevision] as const,([epoch,query],_,cleanup)=>{
    hits.value=[];
    searchError.value="";
    searching.value=!!(epoch && query);
    if(!searching.value) return;
    let live=true;
    const timeout=setTimeout(async()=>{
      try {
        const rows=await invoke<Hit[]>("search_library",{epoch,query});
        if(live) hits.value=rows;
      } catch(e){if(live) searchError.value=String(e);}
      finally {if(live) searching.value=false;}
    },100);
    cleanup(()=>{live=false;clearTimeout(timeout);});
  },{flush:"sync"});

  let rebuildRequested=false;
  async function rebuild(){
    if(w.busy || !w.book)return;
    rebuildRequested=true;
    try{
      if(await run("refresh"))w.notice="正在重建检索缓存，授权、标签、草稿和历史均保留";
    }finally{rebuildRequested=false;}
  }
  watch(()=>[w.book,w.savedRevision] as const,([epoch],_,cleanup)=>{
    if(!epoch)return;
    const force=rebuildRequested;
    const timer=setTimeout(async()=>{
      const times=await org.syncIndex(force);
      if(times && w.book===epoch)nodes.value=nodes.value.map(n=>times[n.id]?{...n,created:times[n.id][0],modified:times[n.id][1]}:n);
    },180);
    cleanup(()=>clearTimeout(timer));
  });

  async function open(id:string,hit?:Hit,anchor?:{offset:number;length:number;line:string},guard?:()=>boolean){
    if(w.busy || !w.book) return;
    const seq=++opening, epoch=w.book, query=w.query;
    const node=byId.value.get(id);
    if(!node || node.directory) return;
    try{
      const file=await invoke<FileData>("open_node",{epoch,id});
      if(epoch!==w.book || seq!==opening || guard?.()===false || w.busy || (hit && query!==w.query)) return;
      const existing=w.notes.find(n=>n.node===id);
      if(existing && existing.text!==file.text){
        if(await run("refresh")) w.notice="文件内容有变化，已重新读取，请核对命中位置";
        return;
      }
      if(anchor && (existing?.draft.source ?? file.text.replace(/^\uFEFF/,"").replaceAll("\r\n","\n")).slice(anchor.offset,anchor.offset+anchor.length)!==anchor.line){
        w.notice="目标标题已改变，请先保存并重新扫描";return;
      }
      if(existing) w.select(existing);
      const n=existing || add(node,file);
      reveal(node.path);
      if(hit?.body || anchor) {
        let offset=anchor?.offset??hit!.offset;
        const actual=n.draft.source.slice(offset,offset+query.length);
        if(!anchor && actual.toLowerCase()!==query.toLowerCase()){
          const lower=(s:string)=>s.replace(/[A-Z]/g,c=>c.toLowerCase());
          offset=lower(n.draft.source).indexOf(lower(query));
          if(offset<0){w.notice="已保存的命中在当前编辑稿中不存在，已保留缓冲";return;}
        }
        n.locate={offset,length:anchor?.length??query.length};
        if(n.mode!=="sv"){
          if(n.ready) w.mode("sv");
          else { n.mode="sv"; if(existing) n.epoch++; }
        }
        w.notice=anchor?"已定位原文 · "+node.path:"已在源码分屏中定位匹配文字";
      } else w.notice=node.path;
      return n;
    }catch(e){if(seq===opening && epoch===w.book) w.notice=String(e);}
  }
  function add(node:Node,file:FileData,tab?:Page){
    return w.add({...file,node:node.id,relative:node.path,scope:w.book},
      "",tab && {...tab,key:node.id});
  }

  async function activate(target:string,refresh:boolean,applied=false){
    const previous=applied?null:w.book || null;
    if(!applied) {
      if(previous) await w.rememberBook();
      else await w.remember();
    }
    const query=refresh?w.query:"";
    request.value=crypto.randomUUID();
    let tree:Tree;
    try {
      tree=await invoke<Tree>("scan_library",{key:target,previous,request:request.value});
    }finally{request.value="";}
    opening++;
    const pages=refresh || w.options.restore ? tree.tabs : [];
    const loaded=new Map<string,FileData>();
    for(const tab of pages){
      try {loaded.set(tab.id,await invoke<FileData>("open_node",{epoch:tree.epoch,id:tab.id}));}
      catch(e){tree.warnings.push(String(e));}
    }
    // Keep the editor and its undo stack when a focus refresh only rotated
    // capabilities. Never carry a buffer across a changed identity or text.
    const unchanged=refresh && !applied && pages.length===w.notes.length
      && pages.every(tab=>{
        const file=loaded.get(tab.id);
        return file && w.notes.some(n=>n.key===file.key && n.saved===file.text && !dirty(n) && !n.recovered && !n.failure);
      });
    if(unchanged) w.book=tree.epoch;
    else w.enterBook(tree.epoch);
    nodes.value=tree.nodes;
    w.paths=Object.fromEntries(tree.nodes.map(n=>[n.id,n.path]));
    key.value=target;
    if(!refresh){expanded.clear();org.resetPrefs();}
    await org.organize("list");
    warnings.value=tree.warnings;
    let selected=0;
    for(const tab of pages) {
      const text=loaded.get(tab.id), node=byId.value.get(tab.id);
      if(node && text!==undefined) {
        const existing=unchanged && w.notes.find(n=>n.key===text.key);
        const note=existing ? Object.assign(existing,{scope:tree.epoch,node:tab.id,handle:text.handle}) : add(node,text,tab);
        if(tab.active) selected=note.id;
      }
    }
    if(selected) w.current=selected;
    w.query=query;
    w.notice=tree.warnings.length?"部分项目未加载，请查看左栏明细":"本地笔记库";
    const info=await w.catalog();
    if(!refresh && (info.drafts.length || info.warnings.length)) recovery.value++;
    await catalog();
  }
  async function run(action:Operation,target=key.value,name?:string){
    if(w.busy || !desktop) return false;
    problem.value="";
    if(action==="refresh" && w.book){
      const pending=w.notes.filter(n=>dirty(n)||n.recovered||n.failure||n.writing);
      if(pending.length){
        const epoch=w.book;
        for(const n of pending){
          if(n.writing) continue;
          try{
            const text=await scoped<string>(epoch,"disk_version",{node:n.node,handle:n.handle});
            if(epoch===w.book && dirty(n) && n.saved!==text) n.failure="文件已在外部修改，请比较后再保存";
          }catch(e){if(w.book===epoch)n.failure=String(e);}
        }
        w.notice="请先保存或处理未保存的笔记，再重新扫描";
        return false;
      }
    }
    const changing=action!=="rename" && !(action==="remove" && target!==key.value);
    if(changing) {
      if(!await w.prepareSwitch()) return false;
    } else w.busy=true;
    try {
      if(action==="choose" || action==="create"){
        const id=await invoke<string|null>("choose_library",{name:action==="create"?name:null});
        if(!id) return false;
        target=id;
        await catalog();
      }
      if(action==="rename" || action==="remove"){
        const data=await invoke<List>("manage_library",{key:target,name:action==="rename"?name:null});
        list.value=data.entries;
        if(action==="remove" && target===key.value) reset();
        w.notice=action==="rename"?"工作区名称已更新":"已移除工作区，磁盘文件保持不变";
      }else if(action==="close"){
        await w.rememberBook();
        await invoke("close_library",{epoch:w.book});
        reset();
        w.notice="已返回本次会话";
      }else{
        await activate(target,!!w.book && key.value===target);
        if(action!=="refresh"){w.prefs.left=true;w.focus=false;}
      }
      return true;
    }catch(e){
      const reason=String(e);
      if(action==="refresh" && !reason.includes("取消") && w.book){
        // Never leave a substituted or inaccessible root visible as current.
        await invoke("close_library",{epoch:w.book}).catch(()=>invoke("begin_workspace_session"));
        reset();
      }
      problem.value=w.notice=reason;
      return false;
    }finally{w.busy=false;}
  }
  async function start(){
    if(!desktop) return;
    try{
      await invoke("begin_workspace_session");
      const last=await catalog();
      if(last && w.options.restoreWorkspace && !w.library?.drafts.length && !w.library?.warnings.length)
        await run("switch",last);
    }catch(e){problem.value=w.notice=String(e);}
    window.addEventListener("focus",()=>{
      if(w.book && !w.busy && !w.notes.some(n=>n.importing) && !document.querySelector("dialog[open]")) void run("refresh");
    });
  }
  async function apply(token:string,kind:Kind,only=false){
    await w.rememberBook();
    const path=await invoke<string>("apply_change",{epoch:w.book,token,only});
    w.query="";
    try {
      await activate(key.value,true,true);
    }catch(e){
      await invoke("begin_workspace_session");
      reset();
      w.notice="磁盘操作已完成，请重新打开工作区核对 · "+String(e);
      return;
    }
    if(path) reveal(path);
    const node=nodes.value.find(n=>n.path===path);
    if(node?.directory)expanded.add(path);
    else if(node && kind==="note"){
      w.busy=false;
      await open(node.id);
    }
    w.notice=path?"已完成 · "+path:"已移至最近删除";
  }
  function cancel(){
    if(request.value) void invoke("cancel_scan",{request:request.value}).catch(e=>w.notice=String(e));
  }
  return { ...org,rebuild,edit,operation,apply,recovery,list,current,key,nodes,byId,hits,expanded,warnings,request,problem,searching,searchError,open,run,start,cancel };
});
