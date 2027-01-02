<script setup lang="ts">
import { computed, nextTick, onMounted, onBeforeUnmount, reactive, ref, watch, watchEffect } from "vue";
import { ChevronLeft, ChevronDown, ChevronRight, ChevronsDownUp, CircleCheck, Columns3, FileText, List, Maximize,
  Minimize, Moon, Pin, Plus, Settings, Sun, X } from "@lucide/vue";
import LinkChooser from "./LinkChooser.vue";
import ReferencePanel from "./ReferencePanel.vue";
import {useCitations} from "./citations";
import Menu from "./Menu.vue";
import { status } from "./persistence";
import BookOperations from "./BookOperations.vue";
import Files from "./Files.vue";
import Actions from "./Actions.vue";
import Library from "./Library.vue";
import EditorPane from "./EditorPane.vue";
import { actions, defaults, desktop, dirty, keyName, ranges, useWorkspace } from "./workspace";

import { useBooks } from "./books";
import {useSyncPanel} from "./syncPanel";
const sync=useSyncPanel();
const w = useWorkspace();
const books=useBooks();
const refs=useCitations();
const files=ref<InstanceType<typeof Files>>();
const controls = ref<InstanceType<typeof Actions>>();
watch(()=>books.recovery,()=>nextTick(()=>files.value?.show("恢复草稿")));
const folded = reactive(new Set<number>());
const p = w.prefs;
if (desktop) {
  const win = desktop.window.getCurrentWindow();
  watch(() => p.light, light => {
    win.setTheme(light ? "light" : "dark").catch(() => {
      w.notice = "系统标题栏未能切换主题，请重试";
    });
  }, { immediate: true });
}
watchEffect(() => {
  for (const [id] of ranges) document.body.style.setProperty("--" + id, p[id] + "px");
  document.body.classList.toggle("light", p.light);
  document.body.classList.toggle("denseUI", p.compact);
  document.body.classList.toggle("noleft", !p.left || w.focus);
  document.body.classList.toggle("noright", !p.right || w.focus);
  document.body.classList.toggle("swapped", p.swapped);
});
watch(() => w.current, () => folded.clear());
const documents=ref<HTMLElement>(), tabMenu=ref<InstanceType<typeof Menu>>();
const overflow=ref(false), previous=ref(false), more=ref(false);
function measure(){
  const el=documents.value;
  if(!el)return;
  const rest=el.scrollWidth-el.clientWidth;
  overflow.value=!p.wrapTabs && rest>(overflow.value?49:1);
  previous.value=el.scrollLeft>1;
  more.value=el.scrollLeft+1<rest;
}
function reveal(){
  measure();
  nextTick(()=>documents.value?.querySelector(".docTab.current")?.scrollIntoView({block:"nearest",inline:"nearest"}));
}
const resize=new ResizeObserver(reveal);
onMounted(()=>resize.observe(documents.value!));
onBeforeUnmount(()=>resize.disconnect());
watch(()=>[w.current,p.wrapTabs,p.compact,...w.opened.flatMap(n=>[n.id,n.name,n.relative,n.pinned,dirty(n)])],reveal,{flush:"post"});
function scrollByTab(direction:number){
  const el=documents.value!;
  el.scrollBy({left:direction*el.clientWidth*.8,behavior:"smooth"});
}
function wheel(e:WheelEvent){
  if(!p.wrapTabs){e.preventDefault();documents.value!.scrollLeft+=e.deltaY || e.deltaX;}
}
function showTabs(e:MouseEvent){
  tabMenu.value?.show(e,w.opened.map(n=>({label:n.relative||n.name,icon:n.pinned?Pin:FileText,
    key:n.id===w.current?"✓":dirty(n)?"●":"",run:()=>{w.select(n);reveal();}})));
}
const rows = computed(() => {
  const result = [];
  const base = Math.min(...w.headings.map(h => h.level));
  let hidden = 7;
  for (const [index, h] of w.headings.entries()) {
    if (h.level > hidden) continue;
    hidden = folded.has(index) ? h.level : 7;
    result.push({ index, title: h.title, depth: h.level - base, parent: w.headings[index+1]?.level > h.level });
  }
  return result;
});
function drag(e: PointerEvent, key: "l" | "r" | "h") {
  const grip = e.currentTarget as HTMLElement;
  const [, , min, max] = ranges.find(([id]) => id === key)!;
  const start = p[key];
  grip.setPointerCapture(e.pointerId);
  grip.onpointermove = event => {
    const delta = key === "h" ? e.clientY - event.clientY :
      (event.clientX - e.clientX) * ((key === "l") !== p.swapped ? 1 : -1);
    p[key] = Math.min(max, Math.max(min, Math.round(start + delta)));
  };
  grip.onlostpointercapture = () => { grip.onpointermove = null; };
}
function tabLabel(n:typeof w.opened[number]){
  const name=n.relative && w.opened.some(t=>t.name===n.name && t.id!==n.id) ? n.relative : n.name;
  const chars=Array.from(name);
  return p.wrapTabs && chars.length>20 ? [chars.slice(0,-6).join(""),chars.slice(-6).join("")] : [name];
}
function keydown(e: KeyboardEvent) {
  if (e.key==="Tab" && !e.ctrlKey && !e.altKey && !e.isComposing) {
    const modal=(e.target as Element).closest?.<HTMLDialogElement>("dialog[open]:not(.docked)")
      ?? document.querySelector<HTMLDialogElement>("dialog[open]:not(.docked)");
    if (modal) {
      const items=[...modal.querySelectorAll<HTMLElement>("button:enabled,input:enabled,textarea:enabled,select:enabled,details > summary,[tabindex='0']")]
        .filter(el=>el.tabIndex>=0 && el.getClientRects().length);
      const index=items.findIndex(el=>el===document.activeElement);
      if (items.length && (index===-1 || (e.shiftKey ? index===0 : index===items.length-1))) {
        e.preventDefault();
        items[e.shiftKey ? items.length-1 : 0].focus();
      }
      return;
    }
  }
  if (e.isComposing || e.keyCode === 229 || w.session()?.editor.composing || document.querySelector("dialog[open]")) return;
  if(refs.chooser && (e.target as Element).closest("#linkChooser"))return;
  if (e.key === "Escape" && !document.querySelector("#popup")) {
    if(refs.visible){refs.hide();e.preventDefault();return;}
    w.focus=false;
  }
  const combo = keyName(e);
  if (!combo) return;
  const action = actions.find(k => w.keys[k] === combo);
  // Vditor has built-in mode hotkeys which must never bypass projection.
  if (!action && !/^Ctrl\+Alt\+[789]$|^Ctrl\+(Shift\+)?[RSOW]$|^(Ctrl\+)?F5$/.test(combo)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (!w.busy && action && !e.repeat) controls.value?.run(action);
}
onMounted(async () => {
  document.addEventListener("keydown", keydown, true);
  for(const event of ["dragover","drop"] as const)window.addEventListener(event,e=>{
    if(e.dataTransfer?.types.includes("Files")) e.preventDefault();
  });
  if (desktop) {
    const win = desktop.window.getCurrentWindow();
    await win.onCloseRequested(e => {
      e.preventDefault();
      void w.close();
    });
  }
  window.addEventListener("blur",()=>w.leave());
  await w.start();
  if(!w.active) w.add({ name: "会议记录.md", text: await fetch("./demo.md").then(r => r.text()), images: {} });
  if(w.library?.drafts.length || w.library?.warnings.length) files.value?.show("恢复草稿");
  await books.start();
  let timer:number;
  watch(()=>[w.current,w.options.restore,...w.opened.map(n=>[n.key,n.pinned,n.mode,n.scroll,n.sourceScroll])],()=>{
    clearTimeout(timer);
    timer=window.setTimeout(()=>{if(!w.busy) void w.remember();},500);
  });
});
</script>

<template>
  <header :inert="w.busy">
    <nav id="menus"><button v-for="name in ['文件','编辑','视图','笔记','帮助']" :key="name"
      @click="controls?.show($event,name)">{{ name }}</button></nav>
    <span class="spacer"></span>
    <div id="tools">
      <button class="tool" title="布局" @click="controls?.show($event,'layout')"><Columns3/></button>
      <span class="sep"></span>
      <button class="tool" title="专注模式" @click="w.focus = !w.focus"><Minimize v-if="w.focus"/><Maximize v-else/></button>
      <button class="tool" title="切换主题" @click="p.light = !p.light"><Moon v-if="p.light"/><Sun v-else/></button>
      <button class="tool" title="全局设置" @click="controls?.preferences()"><Settings/></button>
    </div>
  </header>
  <div id="layout" :inert="w.busy && (!sync.editable || sync.editable!==w.current)">
    <Library :inert="w.busy" @synchronize="controls?.synchronize()" @menu="(e,type,target) => controls?.show(e,type,target)" @create="group => controls?.create(group)" @drag="drag" @settings="page => controls?.preferences(page)"
      @tags="controls?.edit('编辑标签', w.active)"/>
    <main>
      <div id="tabStrip" :inert="w.busy" :class="{wrapTabs:p.wrapTabs}">
        <Menu ref="tabMenu"/>
        <button v-if="overflow" class="tabArrow" title="向前滚动" :disabled="!previous" @click="scrollByTab(-1)"><ChevronLeft/></button>
        <div id="documents" ref="documents" @wheel="wheel" @scroll="measure">
          <div v-for="n in w.opened" :key="n.id" class="docTab" :class="{current:n.id === w.current,pinned:n.pinned}"
            @contextmenu.prevent="controls?.show($event,'tab',n)">
            <button class="pinTab" :title="n.pinned ? '取消固定' : '固定标签'" @click="n.pinned = !n.pinned">
              <Pin class="pin"/><FileText class="file"/></button>
            <button class="tabTitle" :title="n.relative || n.name" @click="w.select(n)"><span v-for="(part,i) in tabLabel(n)" :key="i" :class="i?'tabEnd':'truncate'">{{ part }}</span>
              <i v-if="dirty(n)" class="dot"/></button>
            <button class="closeTab" v-if="!n.pinned" title="关闭标签" @click="w.close(n)"><X/></button>
          </div>
        </div>
        <button v-if="overflow" class="tabArrow" title="向后滚动" :disabled="!more" @click="scrollByTab(1)"><ChevronRight/></button>
        <button id="tabAdd" title="新建笔记" @click="controls?.create()"><Plus/></button>
        <button v-if="w.opened.length>1" id="tabList" title="已打开的文档" @click="showTabs"><ChevronDown/></button>
      </div>
      <div v-if="!w.active" id="emptySpace"><FileText/>{{ w.book ? "请从笔记树选择文件，或搜索当前工作区" : "未打开笔记" }}
        <button v-if="!w.book" id="emptyCreate" @click="controls?.create()">新建笔记</button>
        <button v-if="!w.book" @click="controls?.run('open')">打开文件</button>
        <button v-else @click="controls?.run('search')">搜索笔记</button>
      </div>
      <EditorPane v-for="n in w.opened" :key="n.id+'-'+n.epoch" :note="n" :active="w.current === n.id"
        @more="controls?.show($event,'more',n)"/>
    </main>
    <aside id="right" :inert="w.busy" @keydown.alt.left.prevent="refs.goBack">
      <div class="caption" :class="{refTabs:w.book}">
        <template v-if="w.book">
          <button :aria-pressed="!refs.visible" @click="refs.hide">目录</button>
          <button id="showRefs" :aria-pressed="refs.visible" @click="refs.show()">引用</button>
        </template>
        <template v-else><List/>目录</template>
        <span class="spacer"></span>
        <button v-if="refs.visible" id="refClose" class="tool" title="关闭引用" @click="refs.hide"><X/></button>
        <button v-else class="tool" title="折叠或展开目录" @click="folded.size ? folded.clear() : rows.filter(r => r.parent).forEach(r => folded.add(r.index))">
          <ChevronsDownUp/></button>
      </div>
      <ReferencePanel v-if="refs.visible"/>
      <div v-else class="scroller" id="outline">
        <span v-if="!rows.length" class="empty">暂无标题</span>
        <div class="row" v-for="row in rows" :key="row.index" :style="{'--level':row.depth}"
          :class="{active:w.position === row.index,child:row.depth}">
          <button v-if="row.parent" class="arrow" title="折叠或展开" @click="folded.has(row.index) ? folded.delete(row.index) : folded.add(row.index)">
            <ChevronRight v-if="folded.has(row.index)"/><ChevronDown v-else/></button>
          <button class="truncate" :title="row.title" @click="w.session()?.jump(row.index)">{{ row.title }}</button>
        </div>
      </div>
      <div class="grip" id="rightGrip" @pointerdown="drag($event,'r')" @dblclick="p.r = defaults.r"></div>
    </aside>
  </div>
  <LinkChooser v-if="refs.chooser" :key="refs.chooser.revision"/>
  <footer :inert="w.busy">
    <button id="status" :class="{warning:w.active?.failure || w.active?.draft.review}"
      :title="w.active?.failure || '保存与恢复'" @click="files?.show(w.active?.failure ? '比较磁盘版本' : '恢复草稿')">
      <CircleCheck/><span id="state">{{ w.active ? status(w.active) : '无打开笔记' }}</span></button>
    <span id="count">{{ w.active?.draft.source.replace(/\s/g,'').length || 0 }} 字符</span>
    <span id="notice" class="truncate" role="status" :title="w.notice">{{ w.active?.failure || w.notice || (w.active?.stamp ? '草稿保留于 '+new Date(w.active.stamp).toLocaleTimeString() : w.active?.handle ? (w.options.auto ? '自动保存 · '+w.options.delay+' 秒' : '手动保存') : '首次保存请选择位置') }}</span><span class="spacer"></span>
    <button id="compare" :disabled="!w.active?.ready" @click="controls?.compare()">对比源码</button>
    <span>阅读进度 {{ w.progress }}%</span><span class="sep"></span><span>Markdown</span>
    <span>{{ w.active?.text.startsWith('\uFEFF') ? 'UTF-8 BOM' : 'UTF-8' }}</span><span>{{ w.active?.text.includes('\r\n') ? 'CRLF' : 'LF' }}</span>
  </footer>
  <Actions ref="controls" @files="kind=>files?.show(kind)"/>
  <Files ref="files"/>
  <BookOperations v-if="books.operation"/>
  <div class="scanProgress" role="status" v-if="books.request">正在扫描笔记库…<button @click="books.cancel">取消</button></div>
</template>
