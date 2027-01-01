import { saveChannel, type Operation } from "./saving.ts";
import type { FileData, Note } from "./workspace";
import type { Mode } from "./editor";
import { unpack } from "./markdown.js";

export type Version = { key:string; document?:string; name:string; text:string; time:number; review:boolean; base:string };
export type Catalog = {
  recent: {key:string; name:string; folder:string}[];
  tabs: {key:string; mode:Mode; scroll:number; source_scroll:number; pinned:boolean; active:boolean}[];
  drafts: Version[];
  warnings: string[];
  bytes: number;
  folder: string;
};
export const desktop = (window as Window & { __TAURI__?: {
  core: { Channel:new<T>()=>{onmessage:(message:T)=>void}; invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> };
  window: { getCurrentWindow(): {
    setTheme(theme: "light" | "dark"): Promise<void>;
    onCloseRequested(handler: (e: { preventDefault(): void }) => void): Promise<() => void>;
    destroy(): Promise<void>;
  }};
}}).__TAURI__;
export function invoke<T>(command: string,args?:Record<string,unknown>) {
  if (!desktop) return Promise.reject(new Error("请在桌面程序中操作"));
  return desktop.core.invoke<T>(command,args);
}

export function scoped<T>(epoch:string|undefined,action:string,args:Record<string,unknown>={}){
  return epoch ? invoke<T>("library_io",{epoch,request:{action,...args}}) : invoke<T>(action,args);
}

export function replaceBuffer(n: Note, text: string, review=false) {
  n.draft = { text, source: unpack(text).source, review };
  n.epoch++;
  n.ready = false;
  n.revision++;
}

export function status(n: Note) {
  if (!n.ready) return "正在载入…";
  if (n.writing) return "保存中…";
  if (n.failure) return "保存失败";
  if (n.saved === n.draft.text && !n.recovered) return n.handle ? "已保存" : "无待保存修改";
  if (n.draft.review) return "需核对格式";
  if (n.recovered) return "待确认恢复";
  if (n.checkpoint === n.draft.text) return n.handle ? "未保存 · 已留草稿" : "草稿已保留";
  return "未保存";
}

export function persistence(n:Note, delay:()=>number, composing:()=>boolean, notify:(s:string)=>void, saved?:()=>void) {
  async function discard() {
    if (n.checkpoint !== undefined) {
      await scoped(n.scope,"discard_draft",{key:n.draftKey});
      n.checkpoint=undefined;
      n.stamp=0;
    }
  }
  async function checkpoint() {
    if (n.saved === n.draft.text && !n.recovered) return discard();
    const {text,review}=n.draft;
    if (n.checkpoint===text) return;
    n.stamp=await scoped<number>(n.scope,"checkpoint",{key:n.draftKey,document:n.key,name:n.name,text,base:n.saved,review});
    n.checkpoint=text;
    // For unbound notes the only background write is the recovery draft.
    // Never clear a bound document’s disk failure on a draft acknowledgement.
    if(!n.handle && !n.conflict) n.failure="";
  }
  async function perform(kind:Operation) {
    if (kind==="discard") {
      await discard();
      n.failure="";
      n.conflict=false;
      n.recovered=false;
      replaceBuffer(n,n.saved);
      return true;
    }
    if (composing()) {
      channel.changed();
      return false;
    }
    if (kind==="checkpoint") {
      await checkpoint();
      return true;
    }
    const {text,review}=n.draft;
    if (kind==="saveAs" || kind==="export" || (kind==="save" && !n.handle)) {
      const bind=kind!=="export" && !n.node;
      if (review && !confirm("部分格式可能重排，请先核对源码。仍要写入新文件吗？")) {
        await checkpoint();
        return false;
      }
      const file=await invoke<FileData|null>("save_copy",{text,bind});
      if (!file) {
        if (bind) await checkpoint();
        return false;
      }
      if (bind) {
        if(!file.handle || !file.key || file.text!==text) throw Error("另存后的文件校验失败，请核对新路径");
        const previous=n.handle;
        await discard();
        Object.assign(n,file,{saved:text,failure:"",recovered:false,conflict:false,draftKey:crypto.randomUUID()});
        const latest=n.draft;
        replaceBuffer(n,latest.text,latest.text!==text && latest.review);
        if(latest.text!==text) await checkpoint();
        if (previous) await invoke("release_document",{handle:previous});
        notify("已另存为 "+n.name+"，请核对相对图片路径");
      } else {
        notify("已导出 "+file.name+(n.node?" · 当前笔记仍绑定原路径":""));
      }
      return true;
    }
    if (text===n.saved && !n.recovered) {
      await discard();
      return !n.failure;
    }
    if (kind==="auto" && (!delay() || !n.handle || n.failure || n.recovered || n.deleted || n.retained)) {
      await checkpoint();
      return false;
    }
    if (n.conflict) {
      await checkpoint();
      n.failure="恢复期间磁盘内容已变更，请比较后合并或另存";
      return false;
    }
    if (review) {
      await checkpoint();
      notify("可能重排格式，已暂停覆盖。请对比源码或另存为");
      return false;
    }
    const handle=n.handle;
    const revision=n.revision;
    n.writing=true;
    try {
      // Keep a durable copy even on an immediate save before the idle timer.
      await checkpoint();
      await scoped(n.scope,"save_document",n.node?{handle,text,node:n.node}:{handle,text});
      if (n.handle!==handle) return false;
      n.saved=n.text=text;
      if(n.draft.text===text) n.copied=undefined;
      if(n.node) saved?.();
      n.failure="";
      n.recovered=false;
      if (n.revision===revision || n.draft.text===text) await discard();
      else await checkpoint();
      return n.saved===n.draft.text;
    } finally {n.writing=false;}
  }
  const channel=saveChannel(async kind=>{
    try {return await perform(kind);}
    catch(e) {
      n.failure=(n.copied?"附件已复制，正文未保存 · "+n.copied+" · ":"")+String(e);
      notify(n.name+" · "+n.failure);
      return false;
    }
  },delay);
  return channel;
}
