import {defineStore} from "pinia";
import {computed,nextTick,ref,shallowRef,watch} from "vue";
import {useBooks} from "./books";
import {dirty,useWorkspace,type Note} from "./workspace";
import {invoke} from "./persistence";
import type {mountEditor} from "./editor";

export type Row={source:string;ordinal:number;digest:string;target:string|null;issue:string|null;
  left:string;right:string;text:string;section:string|null;wiki:boolean;repairable:boolean};
export type Panel={digest:string;sources:number;total:number;incoming:Row[];outgoing:Row[]};
type Destination={id:string;anchor?:{offset:number;length:number;line:string}};
type Position=NonNullable<ReturnType<ReturnType<typeof mountEditor>["linkSelection"]>>;
type Choice={row?:Row;position?:Position;trigger:boolean;button?:HTMLElement;revision:number};
export function request<T>(epoch:string,requestData:Record<string,unknown>){
  return invoke<T>("reference",{epoch,requestData});
}
function bookmark(n:Note){
  const el=document.querySelector("#editor")!;
  const input=el.querySelector<HTMLTextAreaElement>("textarea.vditor-sv")!;
  const start=input.selectionStart,end=input.selectionEnd;
  const sel=window.getSelection();
  const range=sel?.rangeCount && el.contains(sel.anchorNode)?sel.getRangeAt(0).cloneRange():null;
  const focus=document.activeElement as HTMLElement;
  const place=focus?.dataset.place;
  const panel=place?{place,count:focus.closest("section")?.querySelectorAll("[data-place]").length??0}:null;
  return {id:n.id,revision:n.revision,mode:n.mode,top:n.scroll,source:n.sourceScroll,panel,
    restore(){
      if(n.mode==="sv")input.setSelectionRange(start,end);
      else if(range && el.contains(range.startContainer)){sel?.removeAllRanges();sel?.addRange(range);}
      if(!panel)focus?.focus({preventScroll:true});
    }};
}
export const useCitations=defineStore("citations",()=>{
  const w=useWorkspace(),books=useBooks();
  const visible=ref(false),chooser=shallowRef<Choice>();
  const returnFocus=shallowRef<{place:string;count:number;from:Element|null}>();
  watch(()=>[w.current,w.book,visible.value],()=>{returnFocus.value=undefined;},{flush:"sync"});
  const history=shallowRef<ReturnType<typeof bookmark>[]>([]);
  let layout:{focus:boolean;right:boolean;button:HTMLElement|null}|undefined;
  let seq=0;
  function show(more=false){
    if(!layout)layout={focus:w.focus,right:w.prefs.right,button:document.querySelector(more?'#editor [title="更多操作"]':'#showRefs')};
    w.focus=false;w.prefs.right=true;visible.value=true;
    nextTick(()=>document.querySelector<HTMLElement>("#refClose")?.focus());
  }
  function hide(){
    visible.value=false;
    if(layout){
      w.focus=layout.focus;w.prefs.right=layout.right;
      const button=layout.button;
      nextTick(()=>button?.focus({preventScroll:true}));
      layout=undefined;
    }
  }
  watch(()=>w.book,()=>{history.value=[];chooser.value=undefined;seq++;},{flush:"sync"});
  watch(()=>books.key,()=>hide());
  watch(()=>[w.current,w.active?.mode,w.active?.revision,w.busy],()=>{
    chooser.value=undefined;
  },{flush:"sync"});
  function choose(trigger=false,row?:Row,button?:HTMLElement){
    const n=w.active,editor=w.session()?.editor;
    if(!n?.node || !w.book || !editor?.ready || w.busy || books.byId.get(n.node)?.readonly){
      if(!trigger)w.notice="请先在可写笔记库内打开已保存的笔记";
      return;
    }
    const position=row?undefined:editor.linkSelection(trigger);
    if(!row && !position){
      if(!trigger)w.notice="请选择单行普通文本，或切换到源码分屏定位";
      return;
    }
    chooser.value={position,row,button,trigger,revision:n.revision};
  }
  function cancel(){
    const old=chooser.value;
    chooser.value=undefined;
    if(old?.position?.valid())old.position.restore();
    else old?.button?.focus();
  }
  function safe(id:string){
    const n=w.notes.find(n=>n.node===id);
    if(n){
      w.session(n)?.editor.refresh();
      if(dirty(n)||n.recovered||n.failure||n.writing||w.session(n)?.editor.composing)
        throw Error("笔记有未保存的修改，请先保存再定位");
    }
    return true;
  }
  async function navigate(destination:Destination|Promise<Destination>,source?:string){
    const n=w.active,epoch=w.book,token=++seq;
    if(!n?.node || !epoch || w.busy)return;
    const saved=bookmark(n);
    try{
      const {id,anchor}=await destination;
      const valid=()=>epoch===w.book && token===seq && w.active===n && !w.busy && n.revision===saved.revision &&
        (!source||safe(source)) && safe(id);
      if(!valid())return;
      const opened=await books.open(id,undefined,anchor,valid);
      if(opened && token===seq && w.active===opened){
        history.value=[...history.value.slice(-49),saved];
      }
    }catch(e){if(epoch===w.book && token===seq)w.notice=String(e);}
  }
  function jump(row:Row,back=false){
    const {source,ordinal,digest,target}=row;
    return navigate(request<Destination>(w.book,{action:"locate",source,ordinal,digest,back,target}),source);
  }
  async function goBack(){
    const step=history.value.at(-1);
    if(!step || w.busy)return;
    history.value=history.value.slice(0,-1);
    const n=w.opened.find(n=>n.id===step.id),token=++seq;
    if(!n?.node || n.revision!==step.revision){w.notice="返回位置已失效，请刷新后定位";return;}
    try{
      await request(w.book,{action:"headings",id:n.node});
      if(token!==seq || w.busy || !w.opened.includes(n) || n.revision!==step.revision)return;
      w.select(n);
      await nextTick();
      if(w.active!==n)return;
      if(n.mode!==step.mode)w.mode(step.mode);
      await nextTick();
      requestAnimationFrame(()=>{
        if(w.active!==n || token!==seq)return;
        const el=document.querySelector("#editor");
        const body=el?.querySelector(n.mode==="sv"?".vditor-preview":".paper");
        const input=el?.querySelector("textarea.vditor-sv");
        if(body)body.scrollTop=step.top;
        if(input)input.scrollTop=step.source;
        step.restore();
        if(step.panel && visible.value)returnFocus.value={...step.panel,from:document.activeElement};
        w.notice="已返回 · "+n.relative;
      });
    }catch(e){if(token===seq)w.notice=String(e);}
  }
  const canReturn=computed(()=>!!history.value.length);
  return {visible,chooser,choose,cancel,show,hide,navigate,jump,canReturn,goBack,returnFocus};
});
