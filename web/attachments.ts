import {ref,watch,onBeforeUnmount,onMounted,type Ref} from "vue";
import {useWorkspace,type Note} from "./workspace";
import {useBooks} from "./books";
import {invoke} from "./persistence";
import {setPreviews,renderedLink} from "./images.js";
import {attachmentDropOffset} from "./markdown.js";

type Resources={images:Record<string,string>;warnings:string[];targets:string[]};
type Result={name:string;href:string;markdown:string};
type Destination={id:string;anchor?:{offset:number;length:number;line:string}};
type Task={file:File;screenshot?:boolean;state:string;done?:Result;retry?:boolean};

async function asPng(file:File){
  const bitmap=await createImageBitmap(file);
  try{
    const canvas=document.createElement("canvas");
    canvas.width=bitmap.width;canvas.height=bitmap.height;
    canvas.getContext("2d")!.drawImage(bitmap,0,0);
    const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error("无法生成截图"))));
    return new File([blob],"截图.png",{type:"image/png"});
  }finally{bitmap.close();}
}

function chunk(file:File,offset:number,size:number){
  return new Promise<string>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onerror=()=>reject(reader.error);
    reader.onload=()=>resolve(String(reader.result).split(",")[1]);
    reader.readAsDataURL(file.slice(offset,offset+size));
  });
}

function atDrop(el:HTMLElement,e:DragEvent){
  const doc=document as Document & {caretRangeFromPoint:(x:number,y:number)=>Range|null};
  el.focus({preventScroll:true});
  if(el instanceof HTMLTextAreaElement){
    const style=getComputedStyle(el),rect=el.getBoundingClientRect();
    const mirror=document.createElement("div");
    for(const key of ["font","letter-spacing","line-height","white-space","word-break","overflow-wrap","padding","tab-size","text-align"])
      mirror.style.setProperty(key,style.getPropertyValue(key));
    Object.assign(mirror.style,{position:"fixed",left:rect.left+"px",top:rect.top+"px",width:el.clientWidth+"px",
      height:el.clientHeight+"px",boxSizing:"border-box",overflow:"hidden",zIndex:"999",opacity:"0"});
    mirror.textContent=el.value+"\u200b";
    document.body.append(mirror);
    mirror.scrollTop=el.scrollTop;mirror.scrollLeft=el.scrollLeft;
    const r=doc.caretRangeFromPoint(e.clientX,e.clientY);
    // Removing the mirror also relocates live Range endpoints.
    const offset=r && r.startContainer===mirror.firstChild ? r.startOffset : -1;
    mirror.remove();
    if(offset<0)return false;
    const position=attachmentDropOffset(el.value,offset);
    el.setSelectionRange(position,position);
  }else{
    const r=doc.caretRangeFromPoint(e.clientX,e.clientY);
    if(!r || !el.contains(r.startContainer))return false;
    const selection=getSelection()!;
    selection.removeAllRanges();selection.addRange(r);
  }
  return true;
}

export function useAttachments(host:Ref<HTMLElement|undefined>,n:Note){
  const w=useWorkspace(),books=useBooks();
  const tasks=ref<Task[]>([]),running=ref(false),warnings=ref<string[]>([]),targets=ref<string[]>([]);
  let version=0,disposed=false;
  const events=new AbortController();
  function request<T>(action:string,args:Record<string,unknown>,epoch=n.scope,node=n.node){
    return invoke<T>("attachment",{epoch,node,request:{action,...args}});
  }
  let loadTargets:(()=>Promise<void>)|undefined;
  watch(()=>[n.ready,n.scope,n.draft.source,n.mode] as const,([ready,scope,text],_,cleanup)=>{
    if(!ready || !scope || !host.value)return;
    let live=true, pending:Promise<void>|undefined;
    async function refresh(){
      try{
        const data=await request<Resources>("resources",{text});
        if(!live || disposed || scope!==w.book || !host.value)return;
        setPreviews(host.value,data.images);
        warnings.value=data.warnings;targets.value=data.targets;
      }catch(e){if(live){warnings.value=[String(e)];targets.value=[];}}
    }
    // Preview HTML can appear before the debounced Markdown targets arrive.
    // An early click starts or joins the same request for this source revision.
    const load=()=>pending??=refresh();
    loadTargets=load;
    const timer=setTimeout(load,150);
    cleanup(()=>{live=false;clearTimeout(timer);loadTargets=undefined;});
  },{immediate:true,flush:"post"});
  async function follow(href:string){
    if(w.active!==n || w.busy || !n.node)return;
    const epoch=w.book;
    try{
      const expected=href.startsWith(":/")?await request<string>("resolve_id",{href}):undefined;
      if(epoch!==w.book || w.active!==n)return;
      if(/\.(pdf|txt)(?:#|$)/i.test(expected||href)){
        const name=expected?.split("/").at(-1)??decodeURIComponent(href.split("#")[0].split("/").at(-1)!);
        if(!window.confirm("使用系统默认应用打开 "+name+"（"+name.split(".").at(-1)?.toUpperCase()+"）？"))return;
        await request("open",{href,expected});
      }else{
        const dest=await request<Destination>("navigate",{href});
        if(epoch===w.book && w.active===n)await books.open(dest.id,undefined,dest.anchor);
      }
    }catch(e){if(epoch===w.book)w.notice=String(e);}
  }
  async function click(e:MouseEvent){
    const link=(e.target as Element)?.closest("a");
    if(!link || !n.node)return;
    e.preventDefault();e.stopImmediatePropagation();
    const href=link.getAttribute("href")||"",load=loadTargets;
    if(!load || w.active!==n || w.busy)return;
    await load();
    if(disposed || load!==loadTargets || w.active!==n || n.scope!==w.book)return;
    const target=targets.value.find(t=>t===href || renderedLink(t)===href);
    if(!target){w.notice="链接已变化，请保存后重新打开";return;}
    await follow(target);
  }
  function cancel(){version++;}
  async function transfer(el:HTMLElement,items:Task[]){
    const editor=w.session(n)?.editor;
    if(!editor?.ready || running.value || w.busy || !items.length)return;
    editor.refresh();
    const scope=n.scope,node=n.node,rev=n.revision,mode=n.mode;
    const seq=++version;
    const input=el instanceof HTMLTextAreaElement?el:null;
    const start=input?.selectionStart,end=input?.selectionEnd;
    const selection=getSelection();
    const range=!input && selection?.rangeCount ? selection.getRangeAt(0).cloneRange():null;
    if(!input && (!range || !el.contains(range.commonAncestorContainer))){
      w.notice="请先在正文中定位光标";return;
    }
    const valid=()=>!disposed && version===seq && w.active===n && n.scope===scope && n.mode===mode &&
      w.book===scope && !w.busy && n.revision===rev && editor.ready && !document.querySelector("dialog[open]");
    const ordered=()=>input ? start===input.selectionStart && end===input.selectionEnd && input===document.activeElement
      : !!range && !!selection?.rangeCount && el.contains(range.commonAncestorContainer)
        && selection.getRangeAt(0).compareBoundaryPoints(Range.START_TO_START,range)===0
        && selection.getRangeAt(0).compareBoundaryPoints(Range.END_TO_END,range)===0;
    running.value=n.importing=true;
    const copied:Result[]=[];
    try{
      for(const item of items){
        let token:string|undefined;
        item.retry=false;
        try{
          if(!valid())throw Error("已取消");
          if(!item.done){
            item.state="复制中";
            const file=item.screenshot?await asPng(item.file):item.file;
            if(!valid())throw Error("已取消");
            token=await request<string>("start",{name:file.name,size:file.size},scope,node);
            const size=256*1024;
            for(let i=0;i<file.size;i+=size){
              if(!valid())throw Error("已取消");
              const data=await chunk(file,i,size);
              await request("append",{token,chunk:data},scope,node);
            }
            if(!valid())throw Error("已取消");
            item.done=await request<Result>("finish",{token},scope,node);
            token=undefined;
          }
          copied.push(item.done);item.state="已复制";
        }catch(e){item.state=String(e);item.retry=true;}
        finally{if(token)await request("cancel",{token},scope,node).catch(()=>{});}
      }
      if(!copied.length)return;
      editor.refresh();
      const inserted=valid() && ordered() && editor.insertAttachment(copied.map(c=>c.markdown).join(" "));
      for(const item of items)if(item.done){
        item.retry=!inserted;item.state=inserted?"已插入":"已复制，选区改变，请重新定位后插入";
      }
      if(inserted){
        n.copied=copied.map(c=>c.name).join("、");
        w.notice="已插入附件 · "+n.copied;
      }
    }finally{running.value=n.importing=false;}
  }
  function take(e:DragEvent|ClipboardEvent){
    const data="clipboardData" in e?e.clipboardData:e.dataTransfer;
    if(!data?.types.includes("Files"))return;
    e.preventDefault();e.stopImmediatePropagation();
    const el=(e.target as Element).closest<HTMLElement>('textarea.vditor-sv,pre[contenteditable="true"]');
    if(e.type==="dragover"){data.dropEffect=el && n.node?"copy":"none";return;}
    if(w.active!==n || !el || !data.files.length)return;
    if(!n.node){w.notice="请先在本地笔记库中打开或新建笔记，再插入附件";return;}
    if(running.value || w.busy || !w.session(n)?.editor.ready){w.notice="请等待当前操作或输入法选词完成";return;}
    if(e instanceof DragEvent && !atDrop(el,e)){w.notice="未找到投放位置，请拖到正文中";return;}
    tasks.value=Array.from(data.files,file=>({file,state:"等待复制",
      screenshot:e.type==="paste" && /^image\/(jpeg|webp|gif)$/i.test(file.type)}));
    void transfer(el,tasks.value);
  }
  function retry(item:Task){
    const el=host.value?.querySelector<HTMLElement>(n.mode==="sv"?"textarea.vditor-sv":".vditor-"+n.mode+' pre[contenteditable="true"]');
    if(el){el.focus({preventScroll:true});void transfer(el,[item]);}
  }
  watch(()=>[w.current,n.mode,w.book],cancel,{flush:"sync"});
  onMounted(()=>{
    const root=host.value!,opt={signal:events.signal,capture:true};
    for(const type of ["paste","dragover","drop"])root.addEventListener(type,take as EventListener,opt);
    root.addEventListener("compositionstart",cancel,opt);
    root.addEventListener("click",click,opt);
    root.addEventListener("error",e=>{
      if(n.node && e.target instanceof HTMLImageElement && e.target.currentSrc.startsWith("blob:")){
        const warning="图片解码失败，已保留原链接 · "+(e.target.getAttribute("src")||"");
        if(!warnings.value.includes(warning))warnings.value.push(warning);
      }
    },opt);
  });
  onBeforeUnmount(()=>{disposed=true;cancel();events.abort();});
  return {tasks,targets,running,warnings,cancel,retry,follow};
}
