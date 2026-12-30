<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch, watchEffect } from "vue";
import { ChevronDown, ChevronRight, ChevronsDownUp, CircleCheck, Columns3, FileText, List, Maximize,
  Minimize, Moon, Pin, Plus, Settings, Sun, X } from "@lucide/vue";
import Actions from "./Actions.vue";
import Library from "./Library.vue";
import EditorPane from "./EditorPane.vue";
import { actions, defaults, desktop, dirty, keyName, ranges, useWorkspace } from "./workspace";
import icon from "../src-tauri/icons/icon.png";

const w = useWorkspace();
const controls = ref<InstanceType<typeof Actions>>();
const folded = reactive(new Set<number>());
const p = w.prefs;
watchEffect(() => {
  for (const [id] of ranges) document.body.style.setProperty("--" + id, p[id] + "px");
  document.body.classList.toggle("light", p.light);
  document.body.classList.toggle("noleft", !p.left || w.focus);
  document.body.classList.toggle("noright", !p.right || w.focus);
  document.body.classList.toggle("swapped", p.swapped);
});
watch(() => w.current, () => folded.clear());
watch(() => [w.current, ...w.opened.map(n => n.id)], () => {
  nextTick(() => document.querySelector(".docTab.current")?.scrollIntoView({ block: "nearest", inline: "nearest" }));
});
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
function keydown(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229 || w.session()?.editor.composing || document.querySelector("dialog[open]")) return;
  if (e.key === "Escape" && !document.querySelector("#popup")) w.focus = false;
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
  if (desktop) {
    const win = desktop.window.getCurrentWindow();
    await win.onCloseRequested(e => {
      e.preventDefault();
      if (w.busy || w.session()?.editor.composing) return;
      for (const s of w.sessions.values()) s.editor.refresh();
      const count = w.notes.filter(dirty).length;
      if (!count || confirm("有 " + count + " 篇笔记尚未另存（含已关闭和最近删除）。退出将丢失这些修改，确认退出？")) {
        void win.destroy();
      }
    });
  }
  w.add({ name: "会议记录.md", text: await fetch("./demo.md").then(r => r.text()), images: {} });
});
</script>

<template>
  <header>
    <img class="brand" :src="icon" width="34" height="34" alt="Oh-My-Vditor">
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
  <div id="layout" :inert="w.busy">
    <Library @menu="(e,type,target) => controls?.show(e,type,target)" @create="group => controls?.create(group)" @drag="drag" @settings="page => controls?.preferences(page)"
      @tags="controls?.edit('编辑标签', w.active)"/>
    <main>
      <div id="tabStrip">
        <div id="documents" @wheel.prevent="($event.currentTarget as HTMLElement).scrollLeft += $event.deltaY || $event.deltaX">
          <div v-for="n in w.opened" :key="n.id" class="docTab" :class="{current:n.id === w.current,pinned:n.pinned}"
            @contextmenu.prevent="controls?.show($event,'tab',n)">
            <button class="pinTab" :title="n.pinned ? '取消固定' : '固定标签'" @click="n.pinned = !n.pinned">
              <Pin class="pin"/><FileText class="file"/></button>
            <button class="tabTitle" :title="n.name" @click="w.select(n)"><span class="truncate">{{ n.name }}</span>
              <i v-if="dirty(n)" class="dot"/></button>
            <button class="closeTab" v-if="!n.pinned" title="关闭标签" @click="w.close(n)"><X/></button>
          </div>
        </div>
        <button id="tabAdd" title="新建笔记" @click="controls?.create()"><Plus/></button>
      </div>
      <div v-if="!w.active" id="emptySpace"><FileText/>未打开笔记
        <button id="emptyCreate" @click="controls?.create()">新建笔记</button>
        <button @click="controls?.run('open')">打开文件</button>
      </div>
      <EditorPane v-for="n in w.opened" :key="n.id" :note="n" :active="w.current === n.id"
        @more="controls?.show($event,'more',n)"/>
    </main>
    <aside id="right">
      <div class="caption"><List/>目录<span class="spacer"></span>
        <button class="tool" title="折叠或展开目录" @click="folded.size ? folded.clear() : rows.filter(r => r.parent).forEach(r => folded.add(r.index))">
          <ChevronsDownUp/></button>
      </div>
      <div class="scroller" id="outline">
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
  <footer>
    <span id="status"><CircleCheck/><span id="state">{{ !w.active ? '无打开笔记' : !w.active.ready ? '正在载入…' : dirty(w.active) ? '未另存' : '无待保存修改' }}</span></span>
    <span id="count">{{ w.active?.draft.source.replace(/\s/g,'').length || 0 }} 字符</span>
    <span id="notice" class="truncate" role="status" :title="w.notice">{{ w.notice }}</span><span class="spacer"></span>
    <button id="compare" :disabled="!w.active?.ready" @click="controls?.compare()">对比源码</button>
    <span>阅读进度 {{ w.progress }}%</span><span class="sep"></span><span>Markdown</span>
    <span>{{ w.active?.text.startsWith('\uFEFF') ? 'UTF-8 BOM' : 'UTF-8' }}</span><span>{{ w.active?.text.includes('\r\n') ? 'CRLF' : 'LF' }}</span>
  </footer>
  <Actions ref="controls"/>
</template>
