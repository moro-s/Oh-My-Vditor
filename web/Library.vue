<script setup lang="ts">
import { computed, ref } from "vue";
import { Library, Plus, ChevronRight, ChevronDown, Search, NotebookText, Folder, FileText, Star,
  Tags, Hash, RefreshCw, ListFilter, X } from "@lucide/vue";
import { useWorkspace, tagColor, dirty, type Note } from "./workspace";
import BookTree from "./BookTree.vue";
import { useBooks } from "./books";
import {useSyncPanel} from "./syncPanel";
const sync=useSyncPanel();
const books=useBooks();
const w = useWorkspace();
defineEmits<{
  menu: [event: MouseEvent, type: "folder" | "note" | "new" | "space", target?: Note | string];
  synchronize: []; settings: [page: string]; tags: []; create: [folder: string]; drag: [event: PointerEvent, key: "l" | "h"];
}>();
const sorted = ref(false);
const tags = computed(() => Array.from(new Set(w.live.flatMap(n => n.tags))));
const groups = computed(() => {
  const term = w.query.trim().toLowerCase();
  return w.folders.map(folder => {
    const notes = w.live.filter(n => n.folder === folder && (!w.tag || n.tags.includes(w.tag))
      && (!term || [n.name, n.draft.source, ...n.tags].some(s => s.toLowerCase().includes(term))));
    if (sorted.value) notes.sort((a,b) => a.name.localeCompare(b.name, "zh-CN"));
    return { folder, notes };
  }).filter(g => g.notes.length || !(term || w.tag));
});
function fold(folder: string) {
  if (w.collapsed.has(folder)) w.collapsed.delete(folder);
  else w.collapsed.add(folder);
}
</script>

<template>
  <aside id="left">
    <div class="shelf">
      <button id="space" :title="books.current?.path || '工作区'" @click="$emit('menu',$event,'space')"><Library class="library"/><span class="truncate">{{books.current?.name || '本次会话'}}</span><ChevronDown class="down"/></button>
      <button id="add" @click="$emit('menu',$event,'new')"><Plus class="plus"/>新建<ChevronDown class="down"/></button>
    </div>
    <BookTree v-if="w.book" @drag="$emit('drag',$event,'h')"/>
    <template v-else>
    <label id="finder"><Search/><input id="search" placeholder="搜索本次会话" v-model="w.query" @input="w.collapsed.clear()">
      <kbd v-if="!w.query && w.keys.search">{{ w.keys.search.replaceAll('+',' ') }}</kbd>
      <button v-if="w.query" title="清除搜索" @click="w.query = ''"><X/></button>
    </label>
    <div class="caption"><NotebookText/>笔记列表<span class="count">{{ w.live.length }}</span><span class="spacer"></span>
      <button class="tool" title="按名称排序" :aria-pressed="sorted" @click="sorted = !sorted"><ListFilter/></button>
    </div>
    <div id="filter" v-if="w.tag"><button @click="w.tag = ''">{{ w.tag }}<X/></button></div>
    <div id="list" class="scroller">
      <template v-for="{folder,notes} in groups" :key="folder">
        <div class="folderLine" @contextmenu.prevent="$emit('menu',$event,'folder',folder)">
          <button class="entry directory" @click="fold(folder)" :aria-expanded="!w.collapsed.has(folder)">
            <ChevronRight v-if="w.collapsed.has(folder)" class="right"/><ChevronDown v-else class="down"/>
            <Folder class="folder"/><span class="truncate">{{ folder }}</span><span class="number">{{ notes.length }}</span>
          </button>
          <button class="quickAdd" :title="'在' + folder + '添加文档'" @click="$emit('create',folder)"><Plus/></button>
        </div>
        <template v-if="!w.collapsed.has(folder)">
          <button v-for="n in notes" :key="n.id" class="entry document" :class="{active:w.current === n.id}"
            @click="w.select(n)" @contextmenu.prevent="$emit('menu',$event,'note',n)" :title="n.name">
            <FileText class="file"/><span class="truncate">{{ n.name }}</span><i v-if="dirty(n)" class="dot"/>
            <Star v-if="n.star" class="star"/>
          </button>
        </template>
      </template>
      <span v-if="!groups.length" class="empty">未找到笔记</span>
    </div>
    <div id="labels">
      <div class="grip" id="tagGrip" @pointerdown="$emit('drag',$event,'h')" @dblclick="w.prefs.h = 232"></div>
      <div class="caption"><Tags/>标签<span class="count">{{ tags.length }}</span><span class="spacer"></span>
        <button class="tool" title="编辑当前笔记标签" :disabled="!w.active" @click="$emit('tags')"><Plus/></button>
      </div>
      <div class="scroller" id="tags">
        <button class="entry" v-for="tag in tags" :key="tag" :class="{active:w.tag === tag}"
          @click="w.tag = w.tag === tag ? '' : tag; w.collapsed.clear()">
          <Hash class="hash" :style="{'--tag':tagColor(tag)}"/><span class="truncate">{{ tag }}</span>
          <span class="number">{{ w.live.filter(n => n.tags.includes(tag)).length }}</span>
        </button>
        <span class="empty" v-if="!tags.length">暂无标签</span>
      </div>
    </div>
    </template>
    <div id="syncBar"><button id="sync" @click="$emit('synchronize')"><RefreshCw/>同步</button>
      <button id="syncStatus" @click="$emit('settings','同步')">{{ sync.status }}</button></div>
    <div id="leftGrip" class="grip" @pointerdown="$emit('drag',$event,'l')" @dblclick="w.prefs.l = 286"></div>
  </aside>
</template>
