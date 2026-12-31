import { markRaw, computed, reactive, ref, watch } from "vue";
import { defineStore } from "pinia";
import { desktop, invoke, scoped, persistence, type Catalog } from "./persistence";
export { desktop };
import { unpack } from "./markdown.js";
import type { Mode, Snapshot, mountEditor } from "./editor";

export interface FileData {
  node?: string;
  scope?: string;
  copied?:string;
  importing?:boolean;
  locate?: {offset:number; length:number};
  relative?: string;
  key?: string;
  handle?: string;
  name: string;
  text: string;
  images: Record<string, string>;
}
export interface Note extends FileData {
  id: number;
  key: string;
  draftKey: string;
  conflict: boolean;
  revision: number;
  epoch: number;
  writing: boolean;
  recovered: boolean;
  retained?: boolean;
  failure: string;
  checkpoint?: string;
  stamp: number;
  scroll: number;
  sourceScroll: number;
  folder: string;
  tags: string[];
  star: boolean;
  pinned: boolean;
  deleted: boolean;
  mode: Mode;
  opened: string;
  saved: string;
  draft: Snapshot;
  ready: boolean;
}
export interface Heading { level: number; title: string; target: HTMLElement }
export interface Session {
  editor: ReturnType<typeof mountEditor>;
  format: (command: string) => void;
  jump: (index: number) => void;
}


export const defaults = { l: 286, r: 228, h: 232, font: 16, width: 900,
  compact: false, wrapTabs: false, light: false, left: true, right: true, swapped: false };
export const ranges = [
  ["font", "正文字号", 13, 23], ["width", "正文最大宽度", 600, 1200],
  ["l", "笔记列表宽度", 224, 420], ["r", "目录宽度", 180, 360], ["h", "标签区域高度", 80, 400],
] as const;
export const shortcuts = {
  open: ["打开文件", "Ctrl+O"], save: ["保存", "Ctrl+S"], saveAs: ["另存为","Ctrl+Shift+S"],
  find: ["查找","Ctrl+F"], replace: ["替换","Ctrl+H"], search: ["搜索笔记", "Ctrl+K"],
  note: ["新建笔记", "Ctrl+N"], folder: ["新建文件夹", ""], focus: ["专注模式", "F8"],
  settings: ["全局设置", "Ctrl+,"], wysiwyg: ["所见即所得", "Ctrl+Alt+7"],
  ir: ["即时渲染", "Ctrl+Alt+8"], sv: ["源码分屏", "Ctrl+Alt+9"],
};
export type Action = keyof typeof shortcuts;
export const actions = Object.keys(shortcuts) as Action[];
export const defaultKeys = Object.fromEntries(actions.map(k => [k, shortcuts[k][1]])) as Record<Action, string>;
export function keyName(e: KeyboardEvent) {
  const key = e.code.replace(/^(Key|Digit)/, "").replace(/^Comma$/, ",");
  if (e.metaKey || !/^([A-Z0-9,]|F[1-9]|F1[0-2])$/.test(key)) return "";
  if (!e.ctrlKey && !e.altKey && !/^F\d+$/.test(key)) return "";
  return [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", key].filter(Boolean).join("+");
}
export function dirty(n: Note) { return n.draft.text !== n.saved; }
export function tagColor(tag: string) {
  return ["#95afff", "#b7a0ff", "#69c7a5", "#edb55f", "#ee94a6", "#73c8ee"][tag.charCodeAt(0) % 6];
}

export const useWorkspace = defineStore("workspace", () => {
  const prefs = reactive({ ...defaults });
  const keys = reactive({ ...defaultKeys });
  const notice = ref("");
  const options = reactive({ restoreWorkspace:false, auto:true, delay:2, restore:true, mode:"ir" as Mode });
  const prefKey = "workspace.preferences.v1";
  try {
    const data = JSON.parse(localStorage.getItem(prefKey) || "{}");
    if (typeof data.options?.restoreWorkspace==="boolean") options.restoreWorkspace=data.options.restoreWorkspace;
    if (typeof data.options?.auto==="boolean") options.auto=data.options.auto;
    if (typeof data.options?.restore==="boolean") options.restore=data.options.restore;
    if ([1,2,5,10,30].includes(data.options?.delay)) options.delay=data.options.delay;
    if (["sv","ir","wysiwyg"].includes(data.options?.mode)) options.mode=data.options.mode;
    for (const [id, , min, max] of ranges) {
      if (Number.isInteger(data.prefs?.[id])) prefs[id] = Math.min(max, Math.max(min, data.prefs[id]));
    }
    for (const id of ["compact", "wrapTabs", "light", "left", "right", "swapped"] as const) {
      if (typeof data.prefs?.[id] === "boolean") prefs[id] = data.prefs[id];
    }
    for (const id of actions) if (typeof data.keys?.[id] === "string") keys[id] = data.keys[id];
  } catch { notice.value = "无法读取界面偏好，已恢复默认"; }
  watch([prefs, keys, options], () => {
    try { localStorage.setItem(prefKey, JSON.stringify({ prefs, keys, options })); }
    catch { notice.value = "界面偏好仅在本次会话有效"; }
  });
  const focus = ref(false);
  const folders = ref(["本次打开"]);
  const collapsed = reactive(new Set<string>());
  const query = ref("");
  const tag = ref("");
  const notes = ref<Note[]>([]);
  const book = ref("");
  const savedRevision=ref(0);
  let nextId = 0;
  const live = computed(() => notes.value.filter(n => !n.deleted));
  const tabs = ref<number[]>([]);
  const opened = computed(() => tabs.value.map(id => notes.value.find(n => n.id === id)!)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned)));
  const current = ref(0);
  const active = computed(() => notes.value.find(n => n.id === current.value));
  // DOM handles and Vditor stay out of the reactive document graph.
  const sessions = markRaw(new Map<number, Session>());
  const session = (n = active.value) => n && sessions.get(n.id);
  const headings = ref<Heading[]>([]);
  const position = ref(0);
  const progress = ref(0);
  const busy = ref(false);
  const channels = markRaw(new Map<number, ReturnType<typeof persistence>>());
  function channel(n:Note) { return channels.get(n.id)!; }
  function update(n:Note, draft:Snapshot) {
    const changed=n.draft.text!==draft.text;
    n.draft=draft;
    if (!changed) return;
    n.revision++;
    channel(n).changed();
  }
  function leave(n=active.value) {
    if (!n || busy.value || session(n)?.editor.composing) return;
    session(n)?.editor.refresh();
    if (dirty(n) || n.checkpoint!==undefined) void channel(n).flush();
  }
  watch(()=>[options.auto,options.delay],()=>{
    for (const n of notes.value) if (dirty(n)) channel(n).changed();
  });
  function select(n: Note) {
    if ((busy.value && !n.node) || session()?.editor.composing || n.deleted) return;
    if (current.value!==n.id) {leave(); headings.value=[];position.value=progress.value=0;}
    n.retained=false;
    if (!tabs.value.includes(n.id)) tabs.value.push(n.id);
    current.value = n.id;
    collapsed.delete(n.folder);
  }
  function add(file: FileData, folder = folders.value[0], initial?:Catalog["tabs"][number]) {
    const existing=file.handle && notes.value.find(n=>n.handle===file.handle);
    if (existing) {
      existing.deleted=false;
      if (!folders.value.includes(existing.folder)) folders.value.push(existing.folder);
      select(existing);
      return existing;
    }
    const { text } = file;
    const id = ++nextId;
    notes.value.push({ ...file, id, folder, key:file.key || crypto.randomUUID(), draftKey:crypto.randomUUID(), conflict:false, revision:0, epoch:0,
      writing:false, recovered:false, failure:"", stamp:0, scroll:initial?.scroll??0, sourceScroll:initial?.source_scroll??0,
      tags: [], star: false, pinned: initial?.pinned??false, deleted: false,
      saved: text, draft: { source: unpack(text).source, text, review: false }, ready: false,
      mode: initial?.mode??options.mode, opened: new Date().toLocaleString("sv-SE").slice(0, 16) });
    if (!file.node) query.value = tag.value = "";
    const n=notes.value.at(-1)!;
    channels.set(id,persistence(n,()=>options.auto ? options.delay*1000 : 0,
      ()=>!!session(n)?.editor.composing, msg=>notice.value=msg,()=>savedRevision.value++));
    select(n);
    return n;
  }
  const closing=ref<Note[]>([]);
  const quitting=ref(false);
  const closeError=ref("");
  // Park single-file buffers while library channels use their own epoch.
  let parked: {catalog?:Catalog;notes:Note[]; tabs:number[]; current:number; query:string; tag:string}|undefined;
  function enterBook(epoch:string) {
    if(book.value) releaseBook();
    parked ??= {catalog:library.value,notes:notes.value,tabs:tabs.value,current:current.value,query:query.value,tag:tag.value};
    library.value=undefined;
    book.value=epoch;
    notes.value=[]; tabs.value=[]; current.value=0;
    query.value=tag.value="";
    headings.value=[]; position.value=progress.value=0;
  }
  function releaseBook(){
    for(const n of notes.value){channel(n)?.cancel();channels.delete(n.id);}
    recentNodes.value={};
  }
  function resumeSession(){
    if(!parked) return;
    releaseBook();
    library.value=parked.catalog;
    book.value="";
    notes.value=parked.notes; tabs.value=parked.tabs; current.value=parked.current;
    query.value=parked.query; tag.value=parked.tag;
    headings.value=[]; position.value=progress.value=0;
    parked=undefined;
  }
  const switching=ref(false);
  let decision: ((ok:boolean)=>void)|undefined;
  async function prepareSwitch(){
    if(busy.value || session()?.editor.composing) return false;
    busy.value=true;
    closeError.value="";
    for(const item of notes.value) session(item)?.editor.refresh();
    await Promise.all(notes.value.map(item=>channel(item).flush()));
    const pending=notes.value.filter(n=>!(n.retained && n.checkpoint===n.draft.text && !n.failure)
      && (dirty(n)||n.failure||n.recovered));
    if(!pending.length) return true;
    switching.value=true;
    quitting.value=false;
    closing.value=pending;
    return new Promise<boolean>(resolve=>{decision=resolve;});
  }
  function endSwitch(ok:boolean){
    closing.value=[];
    switching.value=false;
    busy.value=ok;
    decision?.(ok);
    decision=undefined;
  }
  async function rememberBook() {
    await invoke("remember_library",{epoch:book.value,tabs:opened.value.map(n=>({
      id:n.node,mode:n.mode,scroll:n.scroll,source_scroll:n.sourceScroll,pinned:n.pinned,active:n.id===current.value,
    }))});
  }
  async function remember() {
    if (!desktop) return;
    if(book.value){
      try {await rememberBook();} catch(e){notice.value="工作区标签页记录失败 · "+String(e);}
      return;
    }
    const tabs=options.restore ? opened.value.filter(n=>n.handle).map(n=>({
      key:n.key,mode:n.mode,scroll:n.scroll,source_scroll:n.sourceScroll,pinned:n.pinned,active:n.id===current.value,
    })) : [];
    try {await invoke("remember_tabs",{tabs});}
    catch(e){notice.value="标签页记录失败 · "+String(e);}
  }
  async function finishClose() {
    if(switching.value) return endSwitch(true);
    if (quitting.value && desktop) {
      await remember();
      await desktop.window.getCurrentWindow().destroy();
    } else {
      for(const n of closing.value) detach(n);
      closing.value=[];
      busy.value=false;
      await remember();
    }
  }
  function cancelClose() {
    if(switching.value) return endSwitch(false);
    closing.value=[];
    quitting.value=busy.value=false;
  }
  async function close(n?: Note) {
    if (busy.value || n?.pinned || session()?.editor.composing || document.querySelector("dialog[open]")) return;
    busy.value=true;
    quitting.value=!n;
    closeError.value="";
    const group=n?[n]:notes.value;
    for (const item of group) session(item)?.editor.refresh();
    await Promise.all(group.map(item=>channel(item).flush()));
    const pending=group.filter(item=>!(item.retained && item.checkpoint===item.draft.text && !item.failure)
      && (dirty(item)||item.failure||item.recovered));
    if (!pending.length) {
      if(n) detach(n);
      await finishClose();
    } else closing.value=pending;
  }
  const library=ref<Catalog>();
  const recentNodes=ref<Record<string,string>>({});
  const paths=ref<Record<string,string>>({});
  async function recent(key:string){
    if(!book.value)return invoke<FileData>("recent_document",{key});
    const scope=book.value,node=recentNodes.value[key];
    if(!node)throw Error("原文件已变化，不能绑定旧草稿");
    const file=await invoke<FileData>("open_node",{epoch:scope,id:node});
    if(scope!==book.value || file.key!==key)throw Error("文件已改变，请重新打开");
    return {...file,scope,node,relative:paths.value[node]};
  }
  async function catalog() {
    if(book.value){
      const data=await scoped<{catalog:Catalog;ids:Record<string,string>}>(book.value,"recovery");
      recentNodes.value=data.ids;
      library.value=data.catalog;
    }else library.value=await invoke<Catalog>("recovery");
    return library.value;
  }
  async function reopen(key:string, initial?:Catalog["tabs"][number]) {
    try {return add(await recent(key),folders.value[0],initial);}
    catch(e){notice.value=String(e);return undefined;}
  }
  async function start() {
    if(!desktop) return;
    try {
      const data=await catalog();
      let selected:Note|undefined;
      if(options.restore) for(const t of data.tabs) {
        const n=await reopen(t.key,t);
        if(!n) continue;
        if(t.active) selected=n;
      }
      if(selected) select(selected);
      if(data.warnings.length) notice.value=data.warnings.join("，");
    } catch(e) {notice.value=String(e);}
  }
  function detach(n: Note) {
    const index = opened.value.indexOf(n);
    if (index < 0) return;
    tabs.value = tabs.value.filter(id => id !== n.id);
    n.ready = n.pinned = false;
    if (current.value === n.id) current.value = (opened.value[index] || opened.value.at(-1))?.id || 0;
    if (!current.value) { headings.value = []; position.value = progress.value = 0; }
  }
  function mode(next: Mode) {
    const n = active.value;
    const editor = session()?.editor;
    if (!n || !editor?.ready || busy.value) return;
    editor.switchMode(next);
    n.mode = next;
  }
  return { book, savedRevision, recent, paths, switching, enterBook, resumeSession, prepareSwitch, rememberBook, options, channel, update, leave, closing, quitting, closeError, finishClose, cancelClose, library, catalog,
    reopen, start, remember, prefs, keys, focus, folders, collapsed, query, tag, notes, live, tabs, opened, current, active,
    sessions, session, headings, position, progress, notice, busy, select, add, close, detach, mode };
});
