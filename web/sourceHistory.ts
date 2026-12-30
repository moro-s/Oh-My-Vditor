import type Editor from "vditor";

// Vditor 4.0.1 diffs the complete source, including an inline caret marker.
// In long, repetitive Markdown a bulk replace can generate thousands of
// patches. Keep bounded plain-text snapshots for these source sessions.
export function installSourceHistory(editor:Editor, tools:HTMLElement, refresh:()=>void) {
  const undo=editor.vditor.undo;
  if(!undo) return;
  const original={
    reset:undo.resetIcon.bind(undo), clear:undo.clearStack.bind(undo),
    push:undo.addToUndoStack.bind(undo), position:undo.recordFirstPosition.bind(undo),
    back:undo.undo.bind(undo), forward:undo.redo.bind(undo),
  };
  type State={text:string,start:number,end:number};
  const stack:State[]=[];
  let index=-1;
  let size=0;
  let enabled=false;
  const active=()=>enabled && editor.getCurrentMode()==="sv";
  const input=()=>editor.vditor.sv!.element;
  function icons() {
    for(const [type,disabled] of [["undo",index<=0],["redo",index>=stack.length-1]] as const)
      tools.querySelector('[data-type="'+type+'"]')?.classList.toggle("vditor-menu--disabled",disabled);
  }
  function push() {
    const el=input();
    if(el.value===stack[index]?.text || editor.vditor.sv!.composingLock) return;
    for (const s of stack.splice(index+1)) size-=s.text.length;
    stack.push({text:el.value,start:el.selectionStart,end:el.selectionEnd});
    size+=el.value.length;
    while(stack.length>2 && (stack.length>50 || size>8*1024*1024)) size-=stack.shift()!.text.length;
    index=stack.length-1;
    icons();
  }
  function move(step:number) {
    const el=input();
    if(el.disabled || editor.vditor.sv!.composingLock) return;
    clearTimeout(editor.vditor.sv!.processTimeoutId);
    push();
    const next=stack[index+step];
    if(!next) return;
    index+=step;
    el.value=next.text;
    el.focus();
    el.setSelectionRange(next.start,next.end);
    editor.vditor.preview?.render(editor.vditor);
    refresh();
    icons();
  }
  undo.clearStack=v=>{
    stack.length=size=0;
    index=-1;
    enabled=v.currentMode==="sv" && input().value.length>=65536;
    original.clear(v);
  };
  undo.recordFirstPosition=(v,event)=>{
    if(!active()) return original.position(v,event);
    const el=input();
    if(stack[index]?.text===el.value) {
      stack[index].start=el.selectionStart;
      stack[index].end=el.selectionEnd;
    }
  };
  undo.addToUndoStack=v=>active()?push():original.push(v);
  undo.resetIcon=v=>active()?icons():original.reset(v);
  undo.undo=v=>active()?move(-1):original.back(v);
  undo.redo=v=>active()?move(1):original.forward(v);
}
