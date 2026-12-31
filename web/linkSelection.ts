import type Editor from "vditor";
import {triggerAt} from "./referenceSearch.js";
import { project } from "./markdown.js";

// Project a marker through a detached copy. The live DOM (and thus Vditor's
// undo stack) must stay untouched until Rust validates the actual insertion.
export function capture(editor:Editor, remembered:Range|undefined, raw:string, before:string, trigger:boolean) {
  const v=editor.vditor, mode=editor.getCurrentMode();
  let start:number,end:number,restore:()=>void,valid:()=>boolean,rect:DOMRect;
  if(mode==="sv"){
    const el=v.sv!.element;
    start=el.selectionStart; end=el.selectionEnd;
    const from=start;
    restore=()=>{el.focus({preventScroll:true});el.setSelectionRange(from,end);};
    valid=()=>el.selectionStart===from && el.selectionEnd===end;
    const bounds=el.getBoundingClientRect();
    const style=getComputedStyle(el);
    const mirror=document.createElement("div");
    Object.assign(mirror.style,{position:"fixed",visibility:"hidden",font:style.font,lineHeight:style.lineHeight,
      padding:style.padding,width:el.clientWidth+"px",whiteSpace:"pre-wrap",overflowWrap:"anywhere"});
    mirror.textContent=el.value.slice(0,end);
    const mark=document.createElement("span");
    mark.textContent="|"; mirror.append(mark); document.body.append(mirror);
    rect=new DOMRect(bounds.left+mark.offsetLeft-el.scrollLeft,bounds.top+mark.offsetTop-el.scrollTop,1,mark.offsetHeight);
    mirror.remove();
  }else{
    const body=v[mode]!.element, sel=window.getSelection();
    const r=sel?.rangeCount && body.contains(sel.anchorNode)?sel.getRangeAt(0).cloneRange():remembered?.cloneRange();
    if(!r || !body.contains(r.commonAncestorContainer) || r.startContainer!==r.endContainer ||
        r.startContainer.parentElement?.closest("code,a,[data-type=link],[data-type=code-block]")) return;
    const copy=body.cloneNode(true) as HTMLElement;
    let target:Node=copy;
    const path:number[]=[];
    for(let node=r.startContainer;node!==body;node=node.parentNode!)
      path.unshift(Array.prototype.indexOf.call(node.parentNode!.childNodes,node));
    for(const i of path) target=target.childNodes[i];
    const clone=document.createRange();
    clone.setStart(target,r.startOffset);clone.setEnd(target,r.endOffset);
    const marker="OMV"+crypto.randomUUID().replaceAll("-","");
    const text=r.toString();
    clone.deleteContents();clone.insertNode(document.createTextNode(marker));
    for(const type of ["link-ref-defs-block","footnotes-block"])
      copy.append(...copy.querySelectorAll(":scope > [data-type="+type+"]"));
    const md=mode==="ir"?v.lute.VditorIRDOM2Md(copy.innerHTML):v.lute.VditorDOM2Md(copy.innerHTML);
    const mapped=project(raw,before,md.replaceAll("\u00a0"," "));
    start=mapped.source.indexOf(marker);
    if(start<0 || mapped.review || mapped.source.replace(marker,()=>text)!==raw)return;
    end=start+text.length;
    rect=r.getBoundingClientRect();
    restore=()=>{body.focus({preventScroll:true});sel?.removeAllRanges();sel?.addRange(r);};
    valid=()=>body.contains(r.startContainer) && (!sel?.rangeCount || !body.contains(sel.anchorNode) ||
      (sel.getRangeAt(0).compareBoundaryPoints(Range.START_TO_START,r)===0 &&
       sel.getRangeAt(0).compareBoundaryPoints(Range.END_TO_END,r)===0));
  }
  let query="";
  if(trigger){
    if(end!==start)return;
    const term=triggerAt(raw,start);
    if(term===undefined)return;
    query=term;
    start-=query.length+2;
  }
  const selected=raw.slice(start,end);
  if(selected.includes("\n"))return;
  return {restore,valid,rect,query,parts:{selected,left:raw.slice(0,start),right:raw.slice(end)}};
}
