<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, nextTick } from "vue";
import {useCitations,request,type Panel} from "./citations";
import { ArrowLeft, FileSymlink, Calendar, Columns2, Ellipsis, Eye, Hash, Pencil, Star } from "@lucide/vue";
import { useBooks } from "./books";
import { useAttachments } from "./attachments";
import { mountEditor } from "./editor";
import { dirty, useWorkspace, shortcuts, tagColor, type Note, type Heading } from "./workspace";

const props = defineProps<{ note: Note; active: boolean }>();
defineEmits<{ more: [event: MouseEvent] }>();
const w = useWorkspace();
const note = props.note;
const books=useBooks(),refs=useCitations();
let promptFrame=0;
function suggest(e:Event){
  if(!props.active || !note.node || (e as InputEvent).isComposing)return;
  const el=e.target as HTMLElement;
  const sel=window.getSelection();
  const prefix=el instanceof HTMLTextAreaElement?el.value.slice(Math.max(0,el.selectionStart-124),el.selectionStart)
    :sel?.anchorNode?.textContent?.slice(Math.max(0,sel.anchorOffset-124),sel.anchorOffset);
  if(!prefix?.includes("[["))return;
  cancelAnimationFrame(promptFrame);
  promptFrame=requestAnimationFrame(()=>{if(props.active && !w.busy)refs.choose(true);});
}
async function wiki(e:MouseEvent){
  if(!note.node || !props.active || (e.target as Element).closest("a,code") || dirty(note))return;
  const el=e.target;
  const r=document.caretRangeFromPoint(e.clientX,e.clientY);
  if(el instanceof HTMLTextAreaElement && !e.ctrlKey)return;
  const text=el instanceof HTMLTextAreaElement?el.value:r?.startContainer.nodeValue;
  const at=el instanceof HTMLTextAreaElement?el.selectionStart:r?.startOffset;
  if(!text || at===undefined || !text.includes("[["))return;
  const match=[...text.matchAll(/\[\[[^\[\]\n]+\]\]/g)].find(m=>m.index<=at && m.index+m[0].length>=at);
  if(!match || text[match.index-1]==="!" || text[match.index-1]==="\\")return;
  const epoch=w.book;
  try{
    const panel=await request<Panel>(epoch,{action:"panel",id:note.node,limit:0});
    if(w.book!==epoch || !props.active)return;
    const row=panel.outgoing.find(u=>u.wiki && u.text===match[0]);
    if(row)await refs.jump(row);
  }catch(error){if(epoch===w.book)w.notice=String(error);}
}
const flags=computed(()=>note.node?books.prefs.notes[note.node]:undefined);
const favorite=computed(()=>note.node?!!flags.value?.star:note.star);
const labels=computed(()=>note.node?books.prefs.tags.filter(t=>flags.value?.tags.includes(t.id)):
  note.tags.map(tag=>({id:tag,name:tag,color:tagColor(tag)})));
function filterTag(id:string){
  if(note.node)books.toggleTag(id);else w.tag=id;
  w.prefs.left=true;w.focus=false;
}
const name = computed(() => note.name.replace(/\.md$|\.markdown$/i, ""));
// Keep the actual heading editable while avoiding a second display title.
const sameTitle = computed(() => note.draft.source.match(/^#\s+([^\n]+)/)?.[1].trim() === name.value);
const host = ref<HTMLElement>();
const paper = ref<HTMLElement>();
const tools = ref<HTMLElement>();
const {tasks,targets,running,warnings,cancel,retry,follow}=useAttachments(host,note);
const modes = { wysiwyg: Eye, ir: Pencil, sv: Columns2 };
let headings: Heading[] = [];
let preview: HTMLElement;
let observer: MutationObserver;
let frame = 0;
let resume = note.scroll;
let source: HTMLTextAreaElement | null;
let resumeSource = note.sourceScroll;

function trackSource() {
  if (source && props.active && note.mode==="sv") note.sourceScroll=source.scrollTop;
}

function scroller() { return note.mode === "sv" ? preview : paper.value!; }
function track() {
  if (!props.active || !note.ready) return;
  const el = scroller();
  if (note.mode==="sv" && source && resumeSource>0 && source.scrollHeight>source.clientHeight) {
    source.scrollTop=resumeSource;
    resumeSource=0;
  }
  if(note.locate && note.mode==="sv" && source && source.clientHeight) {
    const {offset,length}=note.locate;
    note.locate=undefined;
    resume=resumeSource=0;
    source.focus({preventScroll:true});
    source.setSelectionRange(offset,offset+length);
    const lines=source.value.slice(0,offset).split("\n").length-1;
    source.scrollTop=lines*parseFloat(getComputedStyle(source).lineHeight)-source.clientHeight/3;
    el.scrollTop=el.scrollHeight*(lines/source.value.split("\n").length);
  }
  if(resume>0) {
    if(el.scrollHeight<=el.clientHeight) return;
    el.scrollTop=resume;
    resume=0;
  }
  const top = el.getBoundingClientRect().top;
  const height = el.scrollHeight - el.clientHeight;
  note.scroll=el.scrollTop;
  w.progress = height > 0 ? Math.min(100, Math.round(el.scrollTop * 100 / height)) : 100;
  w.position = Math.max(0, headings.findLastIndex(h => h.target.getBoundingClientRect().top <= top + 40));
}
function outline() {
  if (!props.active || !note.ready) return;
  const container = note.mode === "sv" ? preview : host.value!.querySelector(".vditor-" + note.mode + " pre[contenteditable]");
  if (!container) return;
  headings = Array.from(container.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6"), target => ({
    target, title: target.innerText.replace(/^#+\s*/, "").trim(), level: Number(target.tagName[1]),
  })).filter(h => h.title);
  w.headings = headings;
  track();
}
function schedule() {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(outline);
}
function jump(index: number) {
  const target = headings[index]?.target;
  if (!target) return;
  const el = scroller();
  el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top - 18;
  w.position = index;
}
onMounted(() => {
  const root = host.value!;
  const editor = mountEditor(root, tools.value!, note.text, note.images, note.draft, note.mode, snapshot => {
    w.update(note,snapshot);
    if (!note.ready) {
      preview = root.querySelector<HTMLElement>(".vditor-preview")!;
      source = root.querySelector<HTMLTextAreaElement>("textarea.vditor-sv");
      source?.addEventListener("scroll",trackSource);
      observer = new MutationObserver(schedule);
      observer.observe(preview, { subtree: true, childList: true });
      preview.addEventListener("scroll", track);
      note.ready = true;
    }
    schedule();
  });
  function format(command: string) {
    tools.value?.querySelector<HTMLButtonElement>('[data-type="' + command + '"]')?.click();
  }
  w.sessions.set(note.id, { editor, format, jump });
});
watch(() => props.active, async active => {
  if (!active) return;
  await nextTick();
  w.session(note)?.editor.restore();
  schedule();
});
watch(() => [note.mode,note.locate], schedule);
onBeforeUnmount(() => {
  cancelAnimationFrame(frame);
  cancelAnimationFrame(promptFrame);
  observer?.disconnect();
  preview?.removeEventListener("scroll", track);
  source?.removeEventListener("scroll",trackSource);
  w.session(note)?.editor.destroy();
  w.sessions.delete(note.id);
  note.ready=false;
});
</script>

<template>
  <section :inert="!note.ready" v-show="active" :id="active ? 'editor' : undefined" class="pane" :class="{ splitview: note.mode === 'sv' }">
    <div class="toolbar" :inert="w.busy">
      <div class="format" ref="tools"></div>
      <div class="refTools">
        <button v-if="refs.canReturn" class="tool" title="返回引用位置" @mousedown.prevent @click="refs.goBack"><ArrowLeft/></button>
        <button class="tool" title="插入笔记链接" @mousedown.prevent @click="refs.choose(false,undefined,$event.currentTarget as HTMLElement)"><FileSymlink/></button>
      </div>
      <div class="mode" role="group" aria-label="编辑模式">
        <button v-for="(icon,id) in modes" :key="id" :data-view="id" :aria-pressed="id === note.mode"
          :aria-label="shortcuts[id][0]" :title="[shortcuts[id][0], w.keys[id]].filter(Boolean).join(' · ')"
          @click="w.mode(id)"><component :is="icon"/></button>
      </div>
    </div>
    <div class="paper scroller" ref="paper" @scroll="track">
      <article :class="{ compact: sameTitle }">
        <div class="heading" :inert="w.busy">
          <span v-if="!sameTitle" class="title truncate" :title="note.name">{{ name }}</span>
          <button class="tool favorite" :class="{on:favorite}" :title="favorite?'取消收藏':'收藏笔记'" :aria-pressed="favorite"
            @click="note.node?books.organize('star',{node:note.node}):note.star=!note.star"><Star class="star"/></button>
          <button class="tool" title="更多操作" @click="$emit('more', $event)"><Ellipsis/></button>
        </div>
        <div class="meta" :inert="w.busy"><span v-if="note.node" class="bookPath truncate" :title="note.relative">{{ note.relative }}</span><Calendar class="date"/><span title="本次打开时间">{{ note.opened }}</span>
          <span v-if="labels.length" class="sep"></span>
          <button v-for="tag in labels" :key="tag.id" class="chip" :style="{'--tag':tag.color}"
            @click="filterTag(tag.id)"><Hash class="hash"/>{{tag.name}}</button>
        </div>
        <details v-if="targets.length || warnings.length" class="noteLinks" :inert="w.busy">
          <summary>链接 {{targets.length}}<span v-if="warnings.length"> · {{warnings.length}} 处资源提示</span></summary>
          <button v-for="href in targets" :key="href" @click="follow(href)">{{href}}</button>
          <p v-for="(warning,i) in warnings" :key="i">{{warning}}</p>
        </details>
        <div v-if="tasks.length" class="imports" aria-live="polite">
          <button v-if="running" @mousedown.prevent @click="cancel">取消导入</button>
          <button v-else @click="tasks=[]">关闭</button>
          <div v-for="(item,i) in tasks" :key="i">{{item.done?.name || item.file.name}} · {{item.state}}
            <button v-if="item.retry && !running" @mousedown.prevent @click="retry(item)">{{item.done?'插入链接':'重试'}}</button>
          </div>
        </div>
        <div ref="host" @input="suggest" @compositionend="suggest" @click="wiki"></div>
      </article>
    </div>
  </section>
</template>
