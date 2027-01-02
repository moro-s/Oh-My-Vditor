<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { exportMenu } from "./exportMenu";
import { FilePlus2, FolderPlus, FolderOpen, Save, Star, Tags, Folder, FilePenLine, Trash2,
  ArrowLeftRight, PanelLeft, PanelRight, Columns3, History } from "@lucide/vue";
import Menu, { type Item } from "./Menu.vue";
import Preferences from "./Preferences.vue";
import SyncDialog from "./SyncDialog.vue";
import {useSyncPanel} from "./syncPanel";
import JoplinExchange from "./JoplinExchange.vue";
const exchange=ref(false);
import {RefreshCw,LockKeyhole} from "@lucide/vue";
const sync=useSyncPanel();
import { desktop, dirty, shortcuts, useWorkspace, type Action, type FileData, type Note } from "./workspace";

const emit=defineEmits<{files:[kind:string]}>();
import {useCitations} from "./citations";
import { useBooks } from "./books";
const books=useBooks(),refs=useCitations();
const w = useWorkspace();
const menu = ref<InstanceType<typeof Menu>>();
const settings = ref("");
const review = ref<HTMLDialogElement>();
const dialog = ref<HTMLDialogElement>();
const raw = ref("");
const title = ref("");
const input = ref("");
const error = ref("");
const field = ref<HTMLInputElement>();
const target = ref<Note>();
const folder = ref("");
const deleted = computed(() => w.notes.filter(n => n.deleted));
const summary = computed(() => {
  const n = w.active;
  if (!n) return "";
  if (n.draft.review) return "部分格式可能被重排，请逐段核对。";
  return [n.text.startsWith("\uFEFF") ? "UTF-8 BOM" : "UTF-8", n.text.includes("\r\n") ? "CRLF" : "LF",
    n.draft.text === n.text ? "副本与原文一致" : "副本含修改"].join(" · ");
});

function compare() {
  const editor = w.session()?.editor;
  if (!editor?.ready) return;
  editor.refresh();
  raw.value = editor.raw();
  review.value?.showModal();
}
async function file(action: "open" | "save" | "saveAs", n = w.active) {
  if (!desktop || w.busy || w.session()?.editor.composing) return;
  if(w.book && action==="open"){
    if(!window.confirm("关闭当前笔记库并返回本次会话打开文件？") || !await books.run("close")) return;
  }
  w.busy = true;
  try {
    if (action === "open") {
      const data = await desktop.core.invoke<FileData | null>("open_document");
      w.busy = false;
      if (data) w.add(data);
    } else if (n) {
      const editor = w.session(n)?.editor;
      if (editor && !editor.ready) return;
      editor?.refresh();
      // A library copy keeps its original binding and pending autosave.
      const request=n.node && action==="saveAs" ? "export" : action;
      if (!await w.channel(n).flush(request) && n.failure && action==="save" && n.handle) emit("files","比较磁盘版本");
    }
  } catch (e) { w.notice = String(e); }
  finally { w.busy = false; }
}
function create(group = w.active?.folder || w.folders[0]) {
  if(w.book)return books.edit("note");
  if (w.busy || w.session()?.editor.composing) return;
  let name = "无标题笔记", i = 1;
  while (w.live.some(n => n.name === name)) name = "无标题笔记 " + (++i);
  edit("新建笔记", undefined, group);
  input.value = name;
}
function edit(kind: string, n?: Note, group = "") {
  title.value = kind;
  target.value = n;
  folder.value = group;
  error.value = "";
  input.value = kind === "编辑标签" ? n!.tags.join("，") : kind === "移动到文件夹" ? n!.folder :
    kind === "更名" ? n?.name || group : "";
  dialog.value!.showModal();
  nextTick(() => { field.value?.focus(); field.value?.select(); });
}
function submit() {
  const name = input.value.trim();
  const n = target.value;
  const group = folder.value;
  if (title.value === "删除") {
    const victims = n ? [n] : w.live.filter(v => v.folder === group);
    for (const v of victims) {
      w.session(v)?.editor.refresh();
      w.detach(v);
      v.deleted = true;
    }
    if (!n) {
      w.folders.splice(w.folders.indexOf(group), 1);
      if (!w.folders.length) w.folders.push("本次打开");
      w.collapsed.delete(group);
    }
    w.tag = "";
  } else if (title.value === "编辑标签") {
    n!.tags = [...new Set(name.split(/[,，]/).map(t => t.trim()).filter(Boolean))];
    w.tag = "";
  } else if (!name) {
    error.value = "名称不能为空";
    return;
  } else if (title.value === "新建笔记") {
    w.add({ name, text: "", images: {} }, group);
  } else if (title.value === "移动到文件夹") {
    n!.folder = name;
    w.collapsed.delete(name);
  } else if (n) n.name = name;
  else if (w.folders.includes(name) && name !== group) {
    error.value = "文件夹名称已存在";
    return;
  } else if (group) {
    w.folders[w.folders.indexOf(group)] = name;
    for (const item of w.notes) if (item.folder === group) item.folder = name;
    w.collapsed.delete(group);
  } else w.folders.push(name);
  dialog.value?.close();
}
function restore(n: Note) {
  if (!w.folders.includes(n.folder)) w.folders.push(n.folder);
  n.deleted = false;
  w.select(n);
  dialog.value?.close();
}
function synchronize(){
  if(sync.info.endpoint&&sync.info.endpoint!=="Git")void sync.compare();
  else preferences("同步");
}
function preferences(page = "外观与编辑") { settings.value = page; }
function run(action: Action) {
  if(w.book && action==="folder") return books.edit("folder");
  switch (action) {
    case "open": case "save": case "saveAs": return file(action);
    case "find": case "replace": return emit("files",action==="find"?"查找":"替换");
    case "note": return create();
    case "folder": return edit("新建文件夹");
    case "focus": w.focus = !w.focus; return;
    case "settings": return preferences();
    case "search":
      w.focus = false;
      w.prefs.left = true;
      return nextTick(() => document.getElementById("search")?.focus());
    default: w.mode(action);
  }
}
function command(action: Action, icon?: Item["icon"]): Item {
  return { label: shortcuts[action][0], icon, key: w.keys[action], run: () => run(action) };
}
function show(event: MouseEvent, kind: string, subject?: Note | string) {
  if (w.busy || w.session()?.editor.composing) return;
  const n = typeof subject === "object" ? subject : w.active;
  const group = typeof subject === "string" ? subject : "";
  const p = w.prefs;
  const newItems = [command("note", FilePlus2), command("folder", FolderPlus)];
  const recent = { label: "最近删除", icon: History, run: () => edit("最近删除") };
  const comparison = { label: "对比源码", run: n && compare };
  const layout: Item[] = [
    { label: (p.left ? "隐藏" : "显示") + "笔记列表", icon: PanelLeft, run: () => { p.left = !p.left; w.focus = false; } },
    { label: (p.right ? "隐藏" : "显示") + "目录", icon: PanelRight, run: () => { p.right = !p.right; w.focus = false; } },
    { label: (p.left || p.right ? "隐藏" : "显示") + "两侧", icon: Columns3,
      run: () => { p.left = p.right = !(p.left || p.right); w.focus = false; } },
    { label: "左右互换", icon: ArrowLeftRight, run: () => { p.swapped = !p.swapped; } },
  ];
  const output=exportMenu(n?{note:n,name:n.name}:undefined);
  const noteItems: Item[] = n ? [
    { label: "更名", icon: FilePenLine, run: () => edit("更名", n) },
    { label: "移动到文件夹", icon: Folder, run: () => edit("移动到文件夹", n) },
    output,
    { label: "删除", icon: Trash2, danger: true, run: () => edit("删除", n) },
  ] : [];
  const menus: Record<string, Item[]> = {
    文件: [command("open", FolderOpen), ...newItems, { ...command("save", Save), run: n && (() => file("save")) },
      {...command("saveAs"),label:n?.node?"另存副本":"另存为",run:n && (()=>file("saveAs"))},
      output, {label:"Joplin 加密交换",icon:LockKeyhole,run:()=>{exchange.value=true;}}, {label:"同步",icon:RefreshCw,run:()=>{
        document.querySelector<HTMLButtonElement>("#menus button")?.focus();
        synchronize();
      }}, {label:"最近打开",run:()=>emit("files","最近打开")},
      {label:"恢复草稿",run:()=>emit("files","恢复草稿")},
      {label:"历史版本",run:n?.handle ? ()=>emit("files","历史版本") : undefined},
      {label:"比较磁盘版本",run:n?.handle ? ()=>emit("files","比较磁盘版本") : undefined},
      comparison, recent, {label:"退出",run:()=>w.close()}],
    编辑: [command("find"),command("replace"),...[["撤销","undo"],["重做","redo"],["粗体","bold"],["斜体","italic"]].map(([label, key]) =>
      ({ label, run: n && (() => w.session()?.format(key)) }))],
    视图: [...layout, command("focus"), command("wysiwyg"), command("ir"), command("sv")],
    笔记: [...newItems, ...noteItems, recent],
    帮助: [{ label: "关于 Oh-My-Vditor", run: () => edit("关于 Oh-My-Vditor") }],
    space: [command("open", FolderOpen), {label: "工作区设置", run: () => preferences("工作区")}, recent],
    new: newItems, note: noteItems, layout,
    folder: [
      { label: "添加文档", icon: FilePlus2, run: () => create(group) },
      { label: "更名", icon: FilePenLine, run: () => edit("更名", undefined, group) },
      { label: "删除", icon: Trash2, danger: true, run: () => edit("删除", undefined, group) },
    ],
    more: n ? [
      { label: n.star ? "取消收藏" : "收藏笔记", icon: Star, run: () => { n.star = !n.star; } },
      { label: "编辑标签", icon: Tags, run: () => edit("编辑标签", n) }, ...noteItems.slice(1),
    ] : [],
    tab: n ? [
      { label: n.pinned ? "取消固定" : "固定标签", run: () => { n.pinned = !n.pinned; } },
      { label: "关闭标签", run: n.pinned ? undefined : () => w.close(n) },
    ] : [],
  };
  const openBook:Item={label:"打开笔记库",icon:FolderOpen,run:()=>books.run("choose")};
  const settingsItem:Item={label:"工作区设置",run:()=>preferences("工作区")};
  const newSpace:Item={label:"新建工作区",icon:FolderPlus,run:()=>preferences("新建工作区")};
  const workspaces:Item[]=[openBook,newSpace,settingsItem];
  if(books.list.length) workspaces.push({label:"最近工作区",children:books.list.map(item=>({
    label:item.name,path:item.path,run:()=>books.run("switch",item.key),
  }))});
  if(w.book){
    workspaces.push({label:"重新扫描",run:()=>books.run("refresh")},{label:"关闭笔记库",run:()=>books.run("close")});
    const bin={label:"最近删除",icon:History,run:()=>books.edit("trash")};
    menus.文件=menus.文件.filter(item=>item!==recent);
    menus.文件.splice(1,0,...workspaces);
    menus.笔记=[...newItems,output,bin,comparison];
    if(n?.node){
      const item=books.byId.get(n.node);
      menus.more=[
        {label:books.prefs.notes[n.node]?.star?"取消收藏":"收藏笔记",icon:Star,run:()=>books.organize("star",{node:n.node})},
        {label:"编辑标签",icon:Tags,run:()=>{books.sheet={kind:"assign",node:n.node!};}},
        {label:"更名",icon:FilePenLine,run:()=>books.edit("rename",item)},
        {label:"移动到文件夹",icon:Folder,run:()=>books.edit("move",item)},
        output,
        {label:"查看引用",run:()=>refs.show(true)},
        {label:"删除",icon:Trash2,danger:true,run:()=>books.edit("delete",item)},
      ];
    }
    menus.space=workspaces;
  }else{
    menus.space=[...workspaces,command("open",FolderOpen),recent];
    menus.文件.splice(1,0,openBook,newSpace);
  }
  menu.value?.show(event, menus[kind]);
}
defineExpose({ synchronize, show, compare, create, edit, run, preferences });
</script>

<template>
  <Menu ref="menu"/>
  <JoplinExchange v-if="exchange" @close="exchange=false"/>
  <SyncDialog v-if="sync.visible"/>
  <Preferences v-if="settings" :page="settings" @close="settings = ''"/>
  <dialog id="review" ref="review">
    <form class="caption" method="dialog"><strong>源码对比</strong><span class="spacer"></span><button>关闭</button></form>
    <p id="summary">{{ summary }}</p>
    <section><label>原始文件<textarea readonly id="original" :value="w.active?.text"></textarea></label>
      <label>Vditor 导出<textarea readonly id="exported" :value="raw"></textarea></label>
      <label>拟保存内容<textarea readonly id="output" :value="w.active?.draft.text"></textarea></label></section>
  </dialog>
  <dialog ref="dialog" id="dialog">
    <div class="caption">{{ title }}</div>
    <form id="content" @submit.prevent="submit">
      <div id="deletedList" v-if="title === '最近删除'">
        <span class="empty" v-if="!deleted.length">暂无已删除笔记</span>
        <div v-for="n in deleted" :key="n.id"><div class="truncate">{{ n.name }}{{ dirty(n) ? ' · 未另存' : '' }}</div>
          <button type="button" @click="restore(n)">恢复</button></div>
      </div>
      <p v-else-if="title.startsWith('关于')">Oh-My-Vditor · M1 本地开发版<br>支持本机文件保存与草稿恢复。分组、移动和删除仅影响当前会话。</p>
      <template v-else>
        <p v-if="title === '删除'" class="deleteTitle">从本次会话删除“{{ target?.name || folder }}”{{ target ? '' : '及其中全部笔记' }}？退出前可在“最近删除”恢复。</p>
        <select v-else-if="title === '移动到文件夹'" v-model="input" class="field"><option v-for="f in w.folders" :key="f">{{ f }}</option></select>
        <label v-else class="field">{{ title === '编辑标签' ? '用逗号分隔标签' : '名称' }}
          <input ref="field" v-model="input" maxlength="150" @keydown.enter="e => e.isComposing && e.preventDefault()">
        </label>
        <span class="hint">{{ error || '仅影响本次会话，磁盘文件保持不变。' }}</span>
      </template>
      <div class="actions">
        <button type="button" @click="dialog?.close()">关闭</button>
        <button v-if="title !== '最近删除' && !title.startsWith('关于')" :class="title === '删除' ? 'deleteConfirm' : 'primary'">
          {{ title === '删除' ? '确认删除' : '确定' }}</button>
      </div>
    </form>
  </dialog>
</template>
