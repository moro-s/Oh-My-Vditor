import type Editor from "vditor";
import { project, encode, unpack, mixed } from "./markdown.js";
import { setPreviews } from "./images.js";
import { capture } from "./linkSelection";
import { installSourceHistory } from "./sourceHistory";

export type Mode = ReturnType<Editor["getCurrentMode"]>;
export type Snapshot = { text: string; source: string; review: boolean };
declare const Vditor: typeof Editor;
declare const mermaid: { initialize(options: Record<string, unknown>): void };

// Preloaded locally so Vditor cannot initialize a diagram with loose HTML handling.
const initialize = mermaid.initialize.bind(mermaid);
mermaid.initialize = options => initialize({ ...options, securityLevel: "strict" });

// Vditor 4.0.1 schedules a separate timer per mode but records the undo
// snapshot against the mode active when the timer fires. Retire stale work
// when we seed a fresh stack so it cannot capture the next mode's IME text.
function cancelPendingHistory(editor: Editor) {
  const { sv, ir, wysiwyg } = editor.vditor;
  clearTimeout(sv?.processTimeoutId);
  clearTimeout(ir?.processTimeoutId);
  clearTimeout(wysiwyg?.afterRenderTimeoutId);
}

// The source textarea preserves intentional trailing newlines that getValue() trims.
function value(editor: Editor) {
  const mode = editor.getCurrentMode();
  if (mode === "sv") return editor.vditor.element.querySelector<HTMLTextAreaElement>(".vditor-sv")!.value;

  // Vditor 4.0.1 appends reference definitions and footnotes on every input,
  // including IME cancellation. Compare the same layout on both sides without
  // moving live nodes (selection/undo) or changing the raw export in Compare.
  const { element } = editor.vditor[mode]!;
  const definitions = [":scope > [data-type=link-ref-defs-block]", ":scope > [data-type=footnotes-block]"];
  const blocks = definitions.flatMap(selector => [...element.querySelectorAll(selector)]);
  if (blocks.every((block, i) => block === element.children[element.children.length - blocks.length + i])) {
    return editor.getValue();
  }
  const copy = element.cloneNode(true) as HTMLElement;
  for (const selector of definitions) copy.append(...copy.querySelectorAll(selector));
  const { lute } = editor.vditor;
  const markdown = mode === "ir" ? lute.VditorIRDOM2Md(copy.innerHTML) : lute.VditorDOM2Md(copy.innerHTML);
  return markdown.replaceAll("\u00a0", " ");
}

export function mountEditor(root: HTMLElement, tools: HTMLElement, text: string,
  images: Record<string, string>, initial: Snapshot, mode: Mode, update: (s: Snapshot) => void, readOnly=false) {
  function protect() {
    if(!readOnly) return;
    root.querySelectorAll<HTMLElement>('[contenteditable="true"]').forEach(el=>el.contentEditable="false");
    root.querySelectorAll("textarea").forEach(el=>el.readOnly=true);
    root.querySelectorAll("input").forEach(el=>el.disabled=true);
  }
  const original = unpack(text);
  let { source, review } = initial;
  let baseline: string | undefined;
  let composing = false;
  let disposed = false;
  let range: Range | undefined;
  setPreviews(root, images);

  // Rich undo restores normalized DOM, not the original Markdown bytes.
  const exact=new Map<string,{source:string;review:boolean}>();
  function remember(rendered:string,raw:string,needsReview:boolean){
    // Even identical snapshots may precede a later, non-identical projection.
    exact.set(rendered,{source:raw,review:needsReview});
    const budget=Math.min(32,Math.max(2,Math.floor(8_000_000/(1+rendered.length+raw.length))));
    while(exact.size>budget)exact.delete(exact.keys().next().value!);
  }
  function currentValue(rendered:string){
    return exact.get(rendered) ?? project(source,baseline!,rendered);
  }
  function refresh() {
    if (disposed || composing || baseline === undefined) return;
    if(readOnly) {update(initial);return;}
    const next = currentValue(value(editor));
    const ambiguous = mixed(original) && original.source.split("\n").length !== next.source.split("\n").length;
    update({ source: next.source, review: review || next.review || ambiguous, text: encode(original, next.source) });
  }
  const editor: Editor = new Vditor(root, {
    cdn: new URL("./vendor", location.href).href,
    lang: "zh_CN", mode, value: source, height: "auto", placeholder: "开始写作…",
    cache: { enable: false }, link: { isOpen: false }, image: { isPreview: false },
    toolbar: ["undo", "redo", "|", "headings", "bold", "italic", "strike", "|", "list",
      "ordered-list", "check", "quote", "|", "inline-code", "code", "link", "table", "edit-mode"],
    toolbarConfig: { pin: false },
    preview: { mode: "both", actions: [], delay: 120, math: { engine: "KaTeX" },
      hljs: { renderMenu(_code, menu) { menu.replaceChildren(); menu.hidden = true; } },
      markdown: { sanitize: true }, render: { media: { enable: false } } },
    undoDelay: 250, input: refresh,
    after() {
      if (disposed) return;
      const bar = root.querySelector(".vditor-toolbar")!;
      for (const item of Array.from(bar.children)) {
        if (!item.querySelector("[data-type=edit-mode]")) tools.append(item);
      }
      if(!readOnly) {
        installSourceHistory(editor,tools,refresh);
        // Vditor 4.0.1 stores rich-mode DOM in history. Blob URLs belong
        // only to the live preview and can be revoked before a redo.
        const undo=editor.vditor.undo;
        const snapshot=undo && Reflect.get(undo,"addCaret");
        if(undo && typeof snapshot==="function"){
          Reflect.set(undo,"addCaret",(...args:unknown[])=>{
            const html:string=snapshot.apply(undo,args);
            return editor.getCurrentMode()==="sv"?html:html.replace(/ srcset="blob:[^"]*"/g,"");
          });
        }
      }
      protect();
      editor.clearStack();
      cancelPendingHistory(editor);
      baseline = value(editor);
      refresh();
    },
  });
  const events = new AbortController();
  const { signal } = events;
  if(readOnly){
    for(const event of ["beforeinput","cut","paste","drop","dragover"]) root.addEventListener(event,e=>{
      e.preventDefault();e.stopImmediatePropagation();
    },{capture:true,signal});
    root.addEventListener("keydown",e=>{
      if(e.ctrlKey && ["a","c"].includes(e.key.toLowerCase())) return;
      if(["ArrowUp","ArrowDown","ArrowLeft","ArrowRight","PageDown","PageUp","Home","End","Tab"].includes(e.key)) return;
      e.preventDefault();e.stopImmediatePropagation();
    },{capture:true,signal});
  }
  tools.addEventListener("click", event => {
    if (!(event.target instanceof Element) || !event.target.closest("[data-type=undo],[data-type=redo]")) return;
    const mode = editor.getCurrentMode();
    if (mode === "sv") return;
    // renderDiff expects a range even for a snapshot without a caret. A
    // modal can clear selection or leave it in a different document.
    const selection = window.getSelection();
    const body = editor.vditor[mode]!.element;
    if (selection && (!selection.rangeCount || !body.contains(selection.anchorNode))) {
      selection.collapse(body, 0);
    }
  }, { capture: true, signal });
  // Vditor 4.0.1 cancels Escape even during composition. Leave the native
  // default action intact and keep candidate controls out of its key handler.
  root.addEventListener("keydown", e => {
    if ((composing || e.isComposing || e.keyCode === 229) &&
        ["Escape", "Enter", " ", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
      e.stopPropagation();
    }
  }, { capture: true, signal });
  root.addEventListener("compositionstart", () => { composing = true; }, { signal });
  root.addEventListener("compositionend", () => {
    composing = false;
    requestAnimationFrame(refresh);
  }, { signal });
  document.addEventListener("selectionchange", () => {
    const selection = window.getSelection();
    if (selection?.rangeCount && root.contains(selection.anchorNode)) {
      range = selection.getRangeAt(0).cloneRange();
    }
  }, { signal });
  return {
    refresh,
    get ready() { return !composing && baseline !== undefined; },
    get composing() { return composing; },
    raw: () => editor.getValue(),
    linkSelection(trigger:boolean){
      if(readOnly || disposed || !this.ready)return;
      refresh();
      const before=value(editor), current=currentValue(before);
      const position=capture(editor,range,current.source,before,trigger);
      if(!position)return;
      const mode=editor.getCurrentMode();
      const valid=()=>!disposed && !composing && mode===editor.getCurrentMode() && position.valid() && value(editor)===before;
      return {...position,valid,insert(markdown:string){
        if(!valid())return false;
        position.restore();
        const v=editor.vditor;
        const {left,right}=position.parts;
        const next=left+markdown+right;
        cancelPendingHistory(editor);
        v.undo?.addToUndoStack(v);
        remember(before,current.source,current.review);
        if(mode==="sv"){
          const el=v.sv!.element;
          el.setRangeText(markdown,left.length,current.source.length-right.length,"end");
          el.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:markdown}));
        }else{
          editor.setValue(next);
          cancelPendingHistory(editor);
          const el=v[mode]!.element;
          const links=el.querySelectorAll('a,[data-type=link]');
          const link=Array.from(links).find(a=>a.getAttribute("href")===markdown.slice(markdown.lastIndexOf("](")+2,-1));
          const caret=document.createRange();
          if(link)caret.setStartAfter(link);
          else caret.setStart(el,el.childNodes.length);
          caret.collapse(true);
          const sel=window.getSelection();
          sel?.removeAllRanges();sel?.addRange(caret);
        }
        source=next;
        review ||= current.review;
        baseline=value(editor);
        remember(baseline,next,review);
        refresh();
        v.undo?.addToUndoStack(v);
        return true;
      }};
    },
    insertAttachment(markdown:string) {
      if(disposed || !this.ready) return false;
      const v=editor.vditor;
      // Compare this insertion with the immediately preceding text. A
      // previous edit outside the table must not prevent a one-cell patch.
      const before=value(editor);
      const current=currentValue(before);
      source=current.source;
      review ||= current.review;
      baseline=before;
      cancelPendingHistory(editor);
      v.undo?.addToUndoStack(v);
      if(editor.getCurrentMode()==="sv"){
        const input=v.sv!.element;
        input.setRangeText(markdown,input.selectionStart,input.selectionEnd,"end");
        input.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:markdown}));
      }else {
        editor.insertMD(markdown);
        // Do not record a second undo step when preview URLs arrive.
        cancelPendingHistory(editor);
      }
      refresh();
      v.undo?.addToUndoStack(v);
      return true;
    },
    restore() {
      if (editor.getCurrentMode() === "sv") {
        root.querySelector<HTMLTextAreaElement>(".vditor-sv")?.focus({ preventScroll: true });
      } else if (range && root.contains(range.commonAncestorContainer)) {
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
    },
    switchMode(next: Mode) {
      if (!this.ready || next === editor.getCurrentMode()) return;
      const current = readOnly ? initial : currentValue(value(editor));
      source = current.source;
      review ||= current.review;
      baseline = undefined;
      range = undefined;
      exact.clear();
      root.querySelector<HTMLButtonElement>('.vditor-toolbar button[data-mode="' + next + '"]')!.click();
      editor.setValue(source, true);
      protect();
      cancelPendingHistory(editor);
      baseline = value(editor);
      refresh();
    },
    destroy() {
      disposed = true;
      events.abort();
      cancelPendingHistory(editor);
      setPreviews(root, {});
      editor.destroy();
    },
  };
}
