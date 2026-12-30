import { Upload } from "@lucide/vue";
import type { Item } from "./Menu.vue";
import { invoke } from "./persistence";
import { useWorkspace, type Note } from "./workspace";
import { renderExport } from "./export.js";

type Subject={note?:Note;node?:string;name:string};
const formats=[["图片","png"],["Markdown","md"],["PDF","pdf"],["HTML","html"]] as const;

export function exportMenu(subject?:Subject):Item{
  const epoch=useWorkspace().book;
  return {label:"导出",icon:Upload,children:formats.map(([label,ext])=>({
    label,key:"."+ext,run:subject?()=>save(subject,epoch,ext):undefined
  }))};
}

async function save(subject:Subject,epoch:string|undefined,ext:string){
  const w=useWorkspace();
  if(w.busy || w.book!==epoch)return;
  const node=subject.node || subject.note?.node;
  const n=subject.note || (node?w.notes.find(item=>item.node===node):undefined);
  const editor=n && w.session(n)?.editor;
  if(editor && (!editor.ready || editor.composing)){w.notice="请等待载入或选词完成";return;}
  if(ext==="pdf" && !window.confirm("导出 A4 分页图片 PDF，文字不可搜索。继续导出？"))return;
  editor?.refresh();
  w.busy=true;
  w.notice="正在准备导出…";
  const name=subject.name.replace(/\.(markdown|md)$/i,"");
  const attachment=<T>(action:string,params={})=>invoke<T>("attachment",{epoch,node,request:{action,...params}});
  try{
    const text=n?n.draft.text:await attachment<string>("export_source");
    let result:string|null;
    if(ext==="md"){
      const copy=await invoke<{name:string}|null>("save_copy",{text,bind:false});
      result=copy?.name??null;
    }else{
      const events=await invoke<[string,string][]>("layout",{text});
      const images=node?(await attachment<{images:Record<string,string>}>("resources",{text})).images:n?.images||{};
      const {encoded,warnings}=await renderExport(name,events,images,ext);
      if(warnings && !window.confirm("有 "+warnings+" 处资源或内容无法安全显示，已用提示或源码替代。继续导出？")){
        w.notice="已取消导出";return;
      }
      result=await invoke<string|null>("save_export",{name,ext,encoded});
    }
    w.notice=result?"已导出副本 · "+result:"已取消导出";
  }catch(e){w.notice="导出失败，可重试 · "+String(e);}
  finally{w.busy=false;}
}
