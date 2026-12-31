<script setup lang="ts">
import { computed,ref,watch } from "vue";
import { useTreeDrag } from "./treeDrag";
import { exportMenu } from "./exportMenu";
import Organize from './Organize.vue';
import { Star, Hash, Tags, ListFilter, Ellipsis, ChevronDown, ChevronRight, FileText, Folder, RefreshCw, Search, X, NotebookText, LockKeyhole, Plus, Trash2, FilePlus2, FolderPlus, FilePenLine } from "@lucide/vue";
import Menu, {type Item} from "./Menu.vue";
import { useBooks, type Node } from "./books";
import { useWorkspace } from "./workspace";

const w=useWorkspace(), books=useBooks();
defineEmits<{drag:[e:PointerEvent]}>();
const filtered=computed(()=>books.nodes.filter(n=>!n.directory && books.matches(n.id)));
const hits=computed(()=>books.hits.filter(h=>books.matches(h.id)).sort((a,b)=>books.compare(books.byId.get(a.id)!,books.byId.get(b.id)!)));
const folded=ref(new Set<string>());
watch(()=>[books.selected,books.starred,w.book],()=>folded.value.clear());
const expanded=(path:string)=>books.filtering?!folded.value.has(path):books.expanded.has(path);
const visible=computed(()=>{
  const groups=new Map<string,Node[]>();
  const parents=new Set<string>();
  for(const node of filtered.value){
    const parts=node.path.split("/");
    for(let i=1;i<parts.length;i++)parents.add(parts.slice(0,i).join("/"));
  }
  for(const n of books.nodes){
    if(books.filtering && !(n.directory?parents.has(n.path):books.matches(n.id)))continue;
    const path=n.path.slice(0,Math.max(0,n.path.lastIndexOf("/")));
    if(!groups.has(path))groups.set(path,[]);
    groups.get(path)!.push(n);
  }
  const rows:(Node & {name:string;depth:number})[]=[];
  function visit(path:string,depth:number){
    for(const node of (groups.get(path)||[]).sort((a,b)=>Number(b.directory)-Number(a.directory)||books.compare(a,b))){
      rows.push({...node,name:node.path.split("/").at(-1)!,depth});
      if(node.directory && expanded(node.path))visit(node.path,depth+1);
    }
  }
  visit("",0);return rows;
});
const {startDrag,drag}=useTreeDrag(expanded,fold);
function sorting(e:MouseEvent){
  const orders={default:"默认顺序",name:"按名称",modified:"按修改时间",created:"按创建时间"} as const;
  menu.value?.show(e,[
    ...Object.entries(orders).map(([order,label])=>({label,key:books.prefs.sort===order?"✓":"",run:()=>books.organize("sort",{order})})),
    {label:"只看收藏",icon:Star,key:books.starred?"✓":"",run:()=>{books.starred=!books.starred;}},
    {label:"重建索引",run:()=>books.rebuild()},
    {label:"链接检查",run:()=>{books.sheet={kind:"report"};}}
  ]);
}
const count=computed(()=>books.nodes.filter(n=>!n.directory).length);
const menu=ref<InstanceType<typeof Menu>>();
function show(event:MouseEvent,node:Node){
  const entries:Item[]=node.directory?[
    {label:"添加文档",icon:FilePlus2,run:()=>books.edit("note",node)},
    {label:"新建子目录",icon:FolderPlus,run:()=>books.edit("folder",node)}
  ]:[];
  entries.push({label:"更名",icon:FilePenLine,run:()=>books.edit("rename",node)},
    {label:"移动到文件夹",icon:Folder,run:()=>books.edit("move",node)},
    {label:"删除",icon:Trash2,danger:true,run:()=>books.edit("delete",node)});
  if(!node.directory)entries.splice(-1,0,exportMenu({node:node.id,name:node.path.split("/").at(-1)!}));
  menu.value?.show(event,entries);
}
function fold(path:string) {
  const target=books.filtering?folded.value:books.expanded;
  if(target.has(path))target.delete(path);else target.add(path);
}
</script>

<template>
  <Menu ref="menu"/>
  <Organize v-if="books.sheet"/>
  <label id="finder"><Search/><input id="search" placeholder="搜索当前笔记库" title="搜索磁盘上已保存的内容" v-model="w.query" @keydown.esc="w.query=''">
    <kbd v-if="!w.query && w.keys.search">{{ w.keys.search.replaceAll('+',' ') }}</kbd>
    <button v-if="w.query" title="清除搜索" @click="w.query=''"><X/></button>
  </label>
  <div class="caption"><NotebookText/>{{ w.query?'搜索结果':'笔记列表' }}
    <span class="count">{{ w.query?hits.length:filtered.length }}</span><span class="spacer"></span>
    <button class="tool" title="排序和筛选" :class="{on:books.filtering || books.prefs.sort!=='default'}" @click="sorting"><ListFilter/></button>
    <button class="tool" title="最近删除" @click="books.edit('trash')"><Trash2/></button>
    <button class="tool" title="重新扫描" @click="books.run('refresh')"><RefreshCw/></button>
  </div>
  <div class="bookFilters" v-if="books.filtering || w.query">
    <button v-for="t in books.prefs.tags.filter(t=>books.selected.includes(t.id))" :key="t.id" @click="books.toggleTag(t.id)"><span class="truncate">{{t.name}}</span><X/></button>
    <button v-if="books.starred" @click="books.starred=false">只看收藏<X/></button>
    <button @click="books.resetFilters">全部清除</button>
  </div>
  <div class="cacheInfo" v-if="books.indexing"><progress :max="Math.max(count,1)" :value="books.progress"/> {{books.progress}} / {{count}} <button @click="books.cancelIndex">取消索引</button></div>
  <div v-else-if="books.indexError" class="cacheInfo problem">{{books.indexStatus}} <button @click="books.rebuild">重试</button></div>
  <div class="cacheInfo" v-else-if="w.query">{{books.indexStatus || '当前扫描结果'}} · 仅搜索已保存版本</div>
  <details class="skipped" v-if="books.warnings.length">
    <summary>未加载 {{books.warnings.length}} 项 · 查看原因</summary>
    <div v-for="(warning,i) in books.warnings" :key="i">{{warning}}</div>
  </details>
  <div v-if="drag" class="dragLabel" :style="{left:drag.x+'px',top:drag.y+'px'}">{{drag.label}}</div>
  <div id="list" class="scroller" :class="{moving:drag}">
    <template v-if="w.query">
      <span class="empty" v-if="books.searching">正在搜索…</span>
      <span class="empty" v-else-if="books.searchError">{{books.searchError}}</span>
      <span class="empty" v-else-if="!hits.length">{{books.warnings.length?'可访问的笔记中无匹配':'未找到笔记'}}</span>
      <button v-for="hit in hits" :key="hit.id" class="bookHit" :class="{active:w.active?.node===hit.id}"
        @contextmenu.prevent="show($event,books.byId.get(hit.id)!)" :title="books.byId.get(hit.id)?.path" @click="books.open(hit.id,hit)">
        <span class="truncate">{{books.byId.get(hit.id)?.path}}</span>
        <small class="truncate">{{hit.body?'正文':'路径'}} · {{hit.offset+1}}　{{hit.snippet}}</small>
      </button>
    </template>
    <template v-else>
      <div v-for="n in visible" :key="n.id" :data-folder="n.directory?n.id:undefined"
        :class="{folderLine:n.directory,dropTarget:drag?.folder===n.id}">
      <button @pointerdown="startDrag($event,n)" @contextmenu.prevent="show($event,n)" class="entry" :style="{'--depth':n.depth}"
        :class="{directory:n.directory,document:!n.directory,active:w.active?.node===n.id}"
        :aria-expanded="n.directory ? expanded(n.path) : undefined"
        :title="n.path" @click="n.directory?fold(n.path):books.open(n.id)">
        <template v-if="n.directory">
          <ChevronDown v-if="expanded(n.path)" class="down"/><ChevronRight v-else class="right"/>
          <Folder class="folder"/>
        </template>
        <FileText v-else class="file"/>
        <span class="truncate">{{n.name}}</span><Star v-if="books.prefs.notes[n.id]?.star" class="star"/>
        <LockKeyhole v-if="!n.directory && n.readonly" class="file" aria-label="文件只读"/>
      </button>
      <button v-if="n.directory" class="quickAdd" :title="'在'+n.path+'添加文档'" @click="books.edit('note',n)"><Plus/></button>
      </div>
      <span v-if="books.filtering && !visible.length" class="empty">未找到笔记</span>
      <span v-else-if="!books.nodes.length" class="empty">{{books.warnings.length?'没有可浏览的项目':'空笔记库'}}</span>
    </template>
  </div>
  <div id="labels">
    <div id="tagGrip" class="grip" @pointerdown="$emit('drag',$event)" @dblclick="w.prefs.h=232"/>
    <div class="caption"><Tags/>标签<span class="count">{{books.prefs.tags.length}}</span><span class="spacer"/>
      <button class="tool" title="新建标签" @click="books.sheet={kind:'label'}"><Plus/></button>
    </div>
    <div class="scroller" id="tags">
      <div class="labelRow" v-for="t in books.prefs.tags" :key="t.id">
        <button class="entry" :class="{active:books.selected.includes(t.id)}" @click="books.toggleTag(t.id)" @contextmenu.prevent="books.sheet={kind:'label',label:t}">
          <Hash class="hash" :style="{'--tag':t.color}"/><span class="truncate">{{t.name}}</span><span class="number">{{books.counts.get(t.id)||0}}</span>
        </button>
        <button class="quickAdd" :title="'管理标签 '+t.name" @click="books.sheet={kind:'label',label:t}"><Ellipsis/></button>
      </div>
      <button class="empty" v-if="!books.prefs.tags.length" @click="books.sheet={kind:'label'}">新建第一个标签</button>
    </div>
  </div>
</template>
