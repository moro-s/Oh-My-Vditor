<script setup lang="ts">
import {computed,nextTick,onBeforeUnmount,onMounted,ref} from "vue";
import {ArrowUp,ArrowDown,Cloud,Monitor,FileDiff,X,Check,PencilLine} from "@lucide/vue";
import {highlight,options,pairedLines,type Difference,type Versions} from "./gitDiff";

const props=defineProps<{step:Difference;texts?:Versions;choice?:string;draft?:string}>();
const emit=defineEmits<{close:[];choose:[mode:string,body?:string]}>();
const dialog=ref<HTMLDialogElement>(),discard=ref<HTMLDialogElement>(),editor=ref<HTMLTextAreaElement>();
const scroll=ref<HTMLElement>(),index=ref(0);
const offset=props.step.path.lastIndexOf("/")+1;
const modes=options(props.step);
const selected=ref(props.choice??"");
const original=props.draft??props.texts?.[0]??"";
const draft=ref(original);
const sides=[props.step.expected.local,props.step.expected.remote];
const lines=computed(()=>props.texts?pairedLines(props.texts):null);
const fragments=computed(()=>{
  const v=lines.value;
  return v?.pairs.map(({left,right,changed})=>changed&&left>=0&&right>=0?highlight(v.a[left],v.b[right]):null);
});
const changes=computed(()=>lines.value?.changes??[]);
const editing=computed(()=>selected.value==="merge");
let composing=false,ending=false;
function ended(){composing=false;ending=true;setTimeout(()=>{ending=false;},0);}
function jump(delta:number){
  const box=scroll.value;
  if(!box||!changes.value.length)return;
  index.value=(index.value+delta+changes.value.length)%changes.value.length;
  const first=box.children[changes.value[index.value]] as HTMLElement;
  box.scrollTop=first.offsetTop-Math.floor(box.clientHeight/3);
}
function choose(mode:string){
  selected.value=mode;
  if(mode==="merge")void nextTick(()=>editor.value?.focus());
}
function leave(){
  if(composing||ending)return;
  if(draft.value!==original){discard.value?.showModal();return;}
  close();
}
function resume(){
  discard.value?.close();
  choose("merge");
}
function close(){
  discard.value?.close();
  dialog.value?.close();
  emit("close");
}
function accept(){
  if(!selected.value||composing||ending)return;
  if(!editing.value&&draft.value!==original){discard.value?.showModal();return;}
  dialog.value?.close();
  emit("choose",selected.value,editing.value?draft.value:undefined);
}
function format(s:string|null){
  if(s===null)return "";
  return (s.startsWith("\uFEFF")?"BOM · ":"")+(s.includes("\r\n")?"CRLF":s.includes("\n")?"LF":s.includes("\r")?"CR":"单行");
}
onMounted(()=>{dialog.value?.showModal();jump(0);});
onBeforeUnmount(()=>{discard.value?.close();dialog.value?.close();});
</script>

<template>
  <Teleport to="body">
    <dialog id="gitCompare" ref="dialog" aria-labelledby="compareFile" @cancel.prevent.stop="leave"
      @compositionstart="composing=true" @compositionend="ended">
      <div class="compareTop">
        <FileDiff class="fileIcon"/>
        <div class="file">
          <strong id="compareFile">{{step.path.slice(offset)}}</strong>
          <div v-if="offset" class="folder" :title="step.path">{{step.path.slice(0,offset-1)}}</div>
        </div>
        <div v-if="changes.length" class="jump">
          <span aria-live="polite">差异 {{index+1}} / {{changes.length}}</span>
          <button title="上一处差异" :disabled="changes.length<2" @click="jump(-1)"><ArrowUp/></button>
          <button title="下一处差异" :disabled="changes.length<2" @click="jump(1)"><ArrowDown/></button>
        </div>
        <button title="关闭对比" @click="leave"><X/></button>
      </div>
      <div class="versions">
        <div v-for="(side,i) in sides" :key="i" class="version">
          <component :is="i?Cloud:Monitor"/><strong>{{i?"远端":"本机"}}</strong>
          <span v-if="side">{{side.bytes}} B<template v-if="texts"> · {{format(texts[i])}}</template></span>
          <span v-else>已删除</span>
          <code v-if="side" :title="'SHA-256 · '+side.sha256">{{side.sha256.slice(0,10)}}</code>
        </div>
      </div>
      <div v-if="lines" ref="scroll" class="diff" tabindex="0" aria-label="本机与远端逐行对比">
        <div v-for="(pair,k) in lines.pairs" :key="k" class="pair" :class="{changed:pair.changed,currentChange:k===changes[index]}">
          <div v-for="(num,i) in [pair.left,pair.right]" :key="i" class="cell" :class="{gap:num<0}">
            <template v-if="num>=0">
              <span class="num">{{num+1}}</span>
              <span v-if="fragments?.[k]" class="code">{{fragments[k][i][0]}}<mark>{{fragments[k][i][1]}}</mark>{{fragments[k][i][2]}}</span>
              <span v-else class="code">{{(i?lines.b:lines.a)[num]}}</span>
            </template>
            <span v-else-if="!sides[i]&&!k" class="missing">此端文件已删除</span>
          </div>
        </div>
      </div>
      <div v-else class="fallback">
        <div v-for="(side,i) in sides" :key="i" tabindex="0">
          <template v-if="!side">此端文件已删除</template>
          <template v-else-if="texts"><small>长文以原文显示</small><pre>{{texts[i]}}</pre></template>
          <template v-else>附件 · SHA-256<pre>{{side.sha256}}</pre></template>
        </div>
      </div>
      <section v-if="editing" class="draft">
        <label for="mergeBody"><PencilLine/>合并稿</label>
        <textarea id="mergeBody" ref="editor" v-model="draft" spellcheck="false" aria-label="合并稿"/>
      </section>
      <div class="footer">
        <div class="methods" role="group" aria-label="处理方式">
          <button v-for="(label,key) in modes" :key="key" :aria-pressed="selected===key"
            :disabled="editing&&draft!==original&&key!=='merge'" @click="choose(String(key))">
            <Check v-if="selected===key"/>{{label}}
          </button>
        </div>
        <div class="end">
          <span>仅更新预览，确认同步后才写入</span>
          <button @click="leave">取消</button>
          <button class="primary" :disabled="!selected" @click="accept">应用到预览</button>
        </div>
      </div>
      <dialog ref="discard" class="discard" aria-label="放弃合并稿" @cancel.prevent.stop="resume">
        <strong>放弃合并稿？</strong>
        <p>本次编辑尚未应用到预览。</p>
        <div class="end"><button autofocus @click="resume">继续编辑</button><button @click="close">放弃合并稿</button></div>
      </dialog>
    </dialog>
  </Teleport>
</template>

<style scoped>
#gitCompare{width:min(1120px,95vw);height:min(780px,88vh);max-height:calc(100vh - 60px);overflow:hidden;--pad:20px;--local:var(--accent);--remote:var(--green)}
#gitCompare[open]{display:flex;flex-direction:column}
.compareTop,.jump,.version,.end,.methods,.draft label{display:flex;align-items:center;gap:10px}
.compareTop{padding:14px var(--pad);border-bottom:1px solid var(--line)}
.fileIcon{width:22px;height:22px;color:var(--accent)}
.file{flex:1;min-width:0}
.file strong,.folder{display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.file strong{font-size:16px}
.folder,.jump,.version span,.version code,.end span,.missing,.fallback small,.discard p{font-size:12px;color:var(--muted)}
.folder{margin-top:3px}
.jump{gap:3px;padding-right:12px;border-right:1px solid var(--line)}
.jump span{margin-right:6px}
button{min-height:32px;padding:5px 11px;font-size:13px;color:var(--text);background:var(--soft)}
.compareTop button{padding:5px 7px;background:transparent}
button:hover:enabled{background:var(--hover);color:var(--fg)}
button:disabled{opacity:.45;cursor:default}
.versions,.pair,.fallback{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
.versions{border-bottom:1px solid var(--line)}
.version{padding:10px var(--pad);gap:8px;font-size:13px;color:var(--local)}
.version+div{color:var(--remote)}
.version code{margin-left:auto}
.version+div,.fallback>div+div{border-left:1px solid var(--line)}
.diff,.fallback{flex:1;min-height:0;background:var(--back);position:relative}
.diff{overflow:auto;padding-block:10px;background-image:linear-gradient(var(--line),var(--line));background-size:1px 100%;background-repeat:no-repeat;background-position:50%}
.cell,.fallback pre,textarea{font:14px/1.75 Consolas,"Microsoft YaHei UI",monospace;white-space:pre-wrap;overflow-wrap:anywhere;tab-size:4}
.cell{display:flex;gap:14px;padding-right:12px;min-width:0;color:var(--text)}
.code{min-width:0}
.num{flex:0 0 4em;text-align:right;color:var(--dim);font-size:12px;line-height:2;user-select:none}
.changed .cell{background:color-mix(in srgb,var(--local) 13%,transparent)}
.changed .cell+div{background:color-mix(in srgb,var(--remote) 13%,transparent)}
.currentChange .num{color:var(--fg);font-weight:700}
mark{background:color-mix(in srgb,var(--local) 28%,transparent);color:var(--fg);border-radius:2px}
.cell+div mark{background:color-mix(in srgb,var(--remote) 30%,transparent)}
.changed .gap{background:var(--panel)}
.missing{margin-left:var(--pad)}
.fallback>div{overflow:auto;padding:var(--pad)}
.draft{height:29%;display:flex;flex-direction:column;gap:8px;padding:12px var(--pad);border-top:1px solid var(--line)}
.draft label{font-weight:600;font-size:13px}
textarea{min-height:0;width:100%;flex:1;resize:none;background:var(--back);color:var(--fg);padding:8px 12px;border:1px solid var(--line);border-radius:var(--radius)}
textarea:focus,.diff:focus-visible{outline:1px solid var(--accent);outline-offset:-1px}
.footer{border-top:1px solid var(--line);padding:12px var(--pad)}
.methods{gap:6px;flex-wrap:wrap}
.methods button[aria-pressed=true]{background:var(--selection);color:var(--accent);font-weight:600}
.end{margin-top:12px;justify-content:flex-end}
.end span{margin-right:auto}
.primary,.primary:enabled:hover{background:var(--button);color:var(--ink);font-weight:600}
.discard{padding:20px}
:global(body.denseUI #gitCompare){--pad:14px}
:global(body.denseUI #gitCompare .compareTop),:global(body.denseUI #gitCompare .footer){padding-block:9px}
@media(max-width:740px){
  #gitCompare{--pad:10px}
  .version code,.fileIcon{display:none}
  .num{flex-basis:2.5em}
  .cell{gap:6px;padding-right:4px;font-size:13px}
  .methods button{font-size:12px;padding-inline:6px}
}
@media(max-height:540px){
  #gitCompare{overflow:auto}
  .diff,.fallback{min-height:145px}
  .draft{min-height:130px}
}
</style>
