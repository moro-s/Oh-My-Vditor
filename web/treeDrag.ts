import { ref, watch, onBeforeUnmount } from "vue";
import { useBooks, type Node } from "./books";
import { useWorkspace } from "./workspace";

// Only a pointer starting on a member of this tree can request a move.
// External DataTransfer payloads are handled separately by the editor.
export function useTreeDrag(expanded:(path:string)=>boolean, fold:(path:string)=>void){
  const w=useWorkspace(), books=useBooks();
  const drag=ref<{x:number;y:number;label:string;folder?:string}>();
  let cancel=()=>{};
  watch(()=>[w.book,w.busy,w.query],()=>cancel(),{flush:"sync"});
  onBeforeUnmount(()=>cancel());
  function startDrag(e:PointerEvent,n:Node){
    if(e.button || !e.isPrimary || n.directory || w.busy || !w.book)return;
    cancel();
    const epoch=w.book, button=e.currentTarget as HTMLElement;
    const list=button.closest<HTMLElement>("#list")!;
    const events=new AbortController(), opts={signal:events.signal,capture:true};
    const parent=n.path.substring(0,n.path.lastIndexOf("/"));
    let x=e.clientX,y=e.clientY,frame=0,hover="",since=0;
    const valid=()=>w.book===epoch && !w.busy && books.byId.has(n.id) && button.isConnected;
    function target(){
      const id=document.elementFromPoint(x,y)?.closest<HTMLElement>("#list [data-folder]")?.dataset.folder;
      const folder=id && books.byId.get(id);
      return folder && folder.directory ? folder : undefined;
    }
    function paint(){
      if(!valid())return cancel();
      const r=list.getBoundingClientRect();
      if(x>=r.left && x<=r.right && y>=r.top && y<=r.bottom)
        list.scrollTop+=y<r.top+20 ? -6 : y>r.bottom-20 ? 6 : 0;
      const dir=target();
      if(hover!==dir?.id){hover=dir?.id||"";since=performance.now();}
      if(dir && !expanded(dir.path) && performance.now()-since>500)fold(dir.path);
      const ok=dir && dir.path!==parent;
      drag.value={x:Math.min(innerWidth-212,x+14),y:Math.min(innerHeight-44,y+14),folder:ok?dir.id:undefined,
        label:ok?"移动至 "+dir.path:dir?"已在此文件夹":"拖至文件夹 · Esc 取消"};
      frame=requestAnimationFrame(paint);
    }
    cancel=()=>{
      events.abort();
      cancelAnimationFrame(frame);
      if(button.hasPointerCapture(e.pointerId))button.releasePointerCapture(e.pointerId);
      drag.value=undefined;
    };
    window.addEventListener("pointermove",ev=>{
      if(ev.pointerId!==e.pointerId)return;
      x=ev.clientX;y=ev.clientY;
      if(!frame && Math.hypot(x-e.clientX,y-e.clientY)>5){
        button.setPointerCapture(e.pointerId);
        paint();
      }
    },opts);
    window.addEventListener("pointerup",ev=>{
      if(ev.pointerId!==e.pointerId)return;
      x=ev.clientX;y=ev.clientY;
      const dir=frame && valid()?target():undefined;
      if(frame){
        const suppress=(event:MouseEvent)=>{event.preventDefault();event.stopImmediatePropagation();};
        window.addEventListener("click",suppress,{capture:true,once:true});
        setTimeout(()=>window.removeEventListener("click",suppress,true),0);
      }
      cancel();
      if(dir && dir.path!==parent)books.edit("move",n,dir.id);
    },opts);
    window.addEventListener("keydown",ev=>{
      if(ev.key==="Escape" && frame){ev.preventDefault();ev.stopImmediatePropagation();cancel();}
    },opts);
    // Pointer down moves focus between tree buttons. Only leaving the window
    // should cancel the gesture, never a descendant's non-bubbling blur.
    window.addEventListener("blur",cancel,{signal:events.signal});
    window.addEventListener("pointercancel",cancel,opts);
  }
  return {startDrag,drag};
}
