<script setup lang="ts">
import { computed } from "vue";
import { ChevronDown, ChevronRight, FileText, Folder, RefreshCw, Search, X, NotebookText, LockKeyhole } from "@lucide/vue";
import { useBooks } from "./books";
import { useWorkspace } from "./workspace";

const w=useWorkspace(), books=useBooks();
const visible=computed(()=>books.nodes.flatMap(node=>{
  const parts=node.path.split("/");
  const name=parts.pop();
  if(parts.length && !parts.every((_,i)=>books.expanded.has(parts.slice(0,i+1).join("/")))) return [];
  return [{...node,name,depth:parts.length}];
}));
const count=computed(()=>books.nodes.filter(n=>!n.directory).length);
function fold(path:string) {
  if(books.expanded.has(path)) books.expanded.delete(path);
  else books.expanded.add(path);
}
</script>

<template>
  <label id="finder"><Search/><input id="search" placeholder="搜索当前笔记库" v-model="w.query" @keydown.esc="w.query=''">
    <kbd v-if="!w.query && w.keys.search">{{ w.keys.search.replaceAll('+',' ') }}</kbd>
    <button v-if="w.query" title="清除搜索" @click="w.query=''"><X/></button>
  </label>
  <div class="caption"><NotebookText/>{{ w.query?'搜索结果':'笔记列表' }}
    <span class="count">{{ w.query?books.hits.length:count }}</span><span class="spacer"></span>
    <button class="tool" title="重新扫描" @click="books.run('refresh')"><RefreshCw/></button>
  </div>
  <details class="skipped" v-if="books.warnings.length">
    <summary>未加载 {{books.warnings.length}} 项 · 查看原因</summary>
    <div v-for="(warning,i) in books.warnings" :key="i">{{warning}}</div>
  </details>
  <div id="list" class="scroller">
    <template v-if="w.query">
      <span class="empty" v-if="books.searching">正在搜索…</span>
      <span class="empty" v-else-if="books.searchError">{{books.searchError}}</span>
      <span class="empty" v-else-if="!books.hits.length">{{books.warnings.length?'可访问的笔记中无匹配':'未找到笔记'}}</span>
      <button v-for="hit in books.hits" :key="hit.id" class="bookHit" :class="{active:w.active?.node===hit.id}"
        :title="books.byId.get(hit.id)?.path" @click="books.open(hit.id,hit)">
        <span class="truncate">{{books.byId.get(hit.id)?.path}}</span>
        <small class="truncate">{{hit.body?'正文':'路径'}} · {{hit.offset+1}}　{{hit.snippet}}</small>
      </button>
    </template>
    <template v-else>
      <button v-for="n in visible" :key="n.id" class="entry" :style="{'--depth':n.depth}"
        :class="{directory:n.directory,document:!n.directory,active:w.active?.node===n.id}"
        :aria-expanded="n.directory ? books.expanded.has(n.path) : undefined"
        :title="n.path" @click="n.directory?fold(n.path):books.open(n.id)">
        <template v-if="n.directory">
          <ChevronDown v-if="books.expanded.has(n.path)" class="down"/><ChevronRight v-else class="right"/>
          <Folder class="folder"/>
        </template>
        <FileText v-else class="file"/>
        <span class="truncate">{{n.name}}</span>
        <LockKeyhole v-if="!n.directory && n.readonly" class="file" aria-label="文件只读"/>
      </button>
      <span v-if="!books.nodes.length" class="empty">{{books.warnings.length?'没有可浏览的项目':'空笔记库'}}</span>
    </template>
  </div>
</template>
