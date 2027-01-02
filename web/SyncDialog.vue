<script setup lang="ts">
import {computed,ref,nextTick,onMounted,onBeforeUnmount,watch} from "vue";
import {ArrowUp,ArrowDown,Check,Columns2,RefreshCw,X,Trash2} from "@lucide/vue";
import {useBooks} from "./books";
import {useSyncPanel,type Step,type Decision} from "./syncPanel";
const b=useBooks(),s=useSyncPanel();
const box=ref<HTMLDialogElement>(),discard=ref(false),editing=ref(false),draft=ref(""),composing=ref(false);
const docked=ref(false);
function editDuringUpload(){
  if(!s.editable||!box.value||!s.working)return;
  box.value.close();
  docked.value=true;
  box.value.show();
  nextTick(()=>document.querySelector<HTMLElement>("#editor textarea.vditor-sv, #editor [contenteditable=true]")?.focus());
}
function restore(){
  docked.value=false;
  box.value?.close();box.value?.showModal();
}
const current=ref<Step>(),chosen=ref<number[]>([]),deletes=ref<string[]>([]),approved=ref(false);
const labels={upload:"上传",download:"下载",align:"对齐",delete_local:"删除本机",delete_remote:"删除远端",conflict:"冲突"};
const titles={checking:"检查变更",running:"正在同步",preview:"同步预览",failed:"同步暂停",complete:"同步完成",partial:"部分完成"};
const steps=computed(()=>s.view?.plan.steps??[]);
const full=computed(()=>chosen.value.length===steps.value.length);
const picked=computed(()=>steps.value.filter((_,i)=>chosen.value.includes(i)));
const remove=(step:Step)=>step.action.startsWith("delete");
const blocked=computed(()=>!s.view?.writable||s.working||(!chosen.value.length&&steps.value.length>0)||
  (full.value?!!s.review?.pending.length||!!Object.keys(s.review?.edits??{}).length&&!approved.value:
    picked.value.some(st=>remove(st)||st.action==="conflict"))||
  (!resolving.value&&picked.value.some(st=>remove(st)&&!deletes.value.includes(st.path))));
const resolving=computed(()=>["WebDAV","S3"].includes(s.info.endpoint)&&full.value&&(s.review||s.view?.resume));
const why:Record<string,string>={
  added_local:"本机新增",added_remote:"远端新增",modified_local:"本机修改",modified_remote:"远端修改",
  removed_local:"本机已删除",removed_remote:"远端已删除",concurrent_add:"同名新增",concurrent_edit:"两端均修改",
  removed_local_modified_remote:"本机删除，远端修改",modified_local_removed_remote:"远端删除，本机修改",
  same_content:"内容相同",both_absent:"两端均已删除",uncertain_change:"提交结果待确认"
};
const compare=computed(()=>current.value&&s.review?.conflicts[current.value.path]);
const draftText=(text="")=>text.replace(/^\uFEFF/,"").replaceAll("\r\n","\n");
const original=computed(()=>{
  const v=current.value&&s.choices.decisions[current.value.path];
  return typeof v==="object"?v.merge:draftText(compare.value?.local);
});
const sides=["local","remote"] as const;
const skipped=computed(()=>sides.flatMap(side=>Object.entries(s.view?.[side].skipped??{}).map(([path,reason])=>({side,path,reason}))));
const reasons:Record<string,string>={confirmation:"待授权附件",excluded:"已排除",type:"不支持的类型",unlinked:"未引用"};
const changes=computed(()=>Object.keys(labels).map(k=>{
  const action=k as Step["action"];
  const n=steps.value.filter(st=>st.action===action).length;
  return n?labels[action]+" "+n:"";
}).filter(Boolean).join("　"));
const pendingLinks=computed(()=>s.review?.pending.filter(p=>/@\d+$/.test(p))??[]);
const risks=computed(()=>s.review?.pending.filter(p=>!p.startsWith("choose:")&&!p.startsWith("preserve:")&&!/@\d+$/.test(p))??[]);
let trigger:HTMLElement|null=null,returnIndex=-1;
onMounted(()=>{trigger=s.origin??null;box.value?.showModal();window.addEventListener("keydown",escape,true);});
onBeforeUnmount(()=>{window.removeEventListener("keydown",escape,true);box.value?.close();nextTick(()=>{(trigger?.isConnected&&trigger!==document.body?trigger:document.getElementById("sync"))?.focus();});});
function focus(selector:string){nextTick(()=>box.value?.querySelector<HTMLElement>(selector)?.focus());}
watch(()=>s.view,()=>{
  chosen.value=steps.value.map((_,i)=>i);deletes.value=[];approved.value=false;
  current.value=undefined;editing.value=discard.value=false;
});
watch(()=>s.stage,stage=>{
  if(stage!=="preview"){current.value=undefined;discard.value=false;}
  if(docked.value)return;
  if(stage==="preview")focus(".inspect, .step input, .foot button:enabled");
  else focus(".foot button:enabled");
});
function inspect(st:Step,event:MouseEvent){
  returnIndex=Array.from(box.value!.querySelectorAll(".inspect")).indexOf(event.currentTarget as HTMLElement);
  current.value=st;draft.value=original.value;editing.value=false;
  focus("#goBack");
}
function back(){
  current.value=undefined;draft.value="";discard.value=editing.value=false;
  nextTick(()=>box.value?.querySelectorAll<HTMLButtonElement>(".inspect")[returnIndex]?.focus());
}
function cancel(){
  if(composing.value)return;
  if(discard.value){discard.value=false;focus(current.value?"#mergeBody":".inspect");return;}
  if(!current.value&&s.stage==="preview"&&!s.working&&Object.values(s.choices.decisions).some(d=>typeof d==="object")){discard.value=true;focus("#continueEdit");return;}
  if(current.value&&!s.working){
    if(editing.value&&draft.value!==original.value){discard.value=true;focus("#continueEdit");}
    else back();
    return;
  }
  void s.dismiss();
}
function escape(e:KeyboardEvent){
  if(e.key!=="Escape"||docked.value&&!box.value?.contains(e.target as Node))return;
  if(composing.value||e.isComposing||e.keyCode===229)return;
  e.preventDefault();e.stopPropagation();cancel();
}
async function decide(choice:Decision){
  if(!current.value||composing.value||s.working)return;
  const path=current.value.path;
  await s.revise({decisions:{...s.choices.decisions,[path]:choice},picks:{}});
  approved.value=false;
  if(s.stage==="preview")back();
}
async function pick(key:string,value:string){
  await s.revise({...s.choices,picks:{...s.choices.picks,[key]:value}});
  approved.value=false;focus(".linkChoice button,.foot .primary:enabled");
}
function bytes(st:Step){
  const sizes=[st.expected.local?.bytes,st.expected.remote?.bytes];
  return (st.action==="conflict"?sizes.map(v=>v??"—").join(" / "):st.action==="download"?sizes[1]:sizes[0]??sizes[1]??0)+" B";
}
</script>

<template>
  <dialog ref="box" id="syncDialog" :class="{docked}" :aria-label="current?'查看差异':titles[s.stage]" @cancel.prevent>
    <div class="caption"><Columns2 v-if="current"/><RefreshCw v-else/>{{current?"查看差异":titles[s.stage]}}
      <span class="truncate">{{b.current?.name}} · {{s.info.endpoint}}</span>
      <span class="spacer"/><button v-if="!s.working" title="关闭" @click="cancel"><X/></button>
    </div>
    <template v-if="docked">
      <div class="actions foot">
        <span role="status">{{s.stopping?"正在安全停止…":s.working?"已核验 "+s.count+" / "+s.total+" 项":titles[s.stage]}}</span>
        <button v-if="s.working" :disabled="s.stopping" @click="cancel">取消</button>
        <button @click="restore">{{s.working?"查看进度":"查看结果"}}</button>
      </div>
    </template>
    <template v-else-if="discard">
      <section class="message">合并稿尚未写入文件。放弃本次编辑？</section>
      <div class="actions foot"><button @click="current?back():s.dismiss()">放弃修改</button><button class="primary" id="continueEdit" @click="cancel">继续编辑</button></div>
    </template>
    <template v-else-if="current">
      <section class="body">
        <strong class="path">{{current.path}}</strong>
        <div class="versions">
          <section v-for="side in sides" :key="side">
            <strong>{{side==="local"?"本机":"远端"}}</strong>
            <template v-if="current.expected[side]">
              · {{current.expected[side]?.bytes}} B
              <small class="hash">SHA-256　{{current.expected[side]?.sha256}}</small>
              <textarea v-if="compare?.[side]!=null" readonly :aria-label="side==='local'?'本机版本':'远端版本'" :value="draftText(compare[side])"/>
              <p v-else>附件 · {{current.path.split('.').at(-1)?.toUpperCase()}}</p>
            </template>
            <p v-else>已删除</p>
          </section>
        </div>
        <template v-if="editing">
          <label for="mergeBody">合并稿 · 沿用本机 {{compare?.local?.startsWith('\uFEFF')?'UTF-8 BOM':'UTF-8'}} / {{compare?.local?.includes('\r\n')?'CRLF':'LF'}}</label>
          <textarea id="mergeBody" v-model="draft" @compositionstart="composing=true" @compositionend="composing=false" />
        </template>
        <p v-else-if="compare&&current.expected.local&&current.expected.remote">保留双方时，另一份会在同一目录另存为冲突副本。</p>
        <p v-else>一侧已删除，保留改动可将剩余版本恢复到两端。</p>
      </section>
      <div class="actions foot">
        <button id="goBack" @click="cancel">返回</button><span class="spacer"/>
        <button v-if="editing" :disabled="s.working||composing" class="primary" @click="decide({merge:draft})">应用合并稿</button>
        <template v-else-if="compare&&current.expected.local&&current.expected.remote">
          <button v-if="compare.local!=null" @click="editing=true;focus('#mergeBody')">手动合并</button>
          <button :disabled="s.working" @click="decide('keep_remote')">保留双方 · 远端为原件</button>
          <button class="primary" :disabled="s.working" @click="decide('keep_local')">保留双方 · 本机为原件</button>
        </template>
        <button v-else class="primary" :disabled="s.working" @click="decide('preserve')">保留改动</button>
      </div>
    </template>
    <template v-else-if="s.stage==='preview' && s.view">
      <div class="summary" role="status">{{changes||"两端内容一致"}}<span class="spacer"/>预计传输 {{s.view.plan.transfer_bytes}} B</div>
      <section class="body">
        <p v-if="s.view.compatible">兼容同步 · 请勿同时在其他设备同步，否则可能覆盖或删除新修改。</p>
        <p v-else-if="!s.view.writable">只读比较 · {{s.info.endpoint==="S3"?"可在全局设置 → 同步中启用写入。":"尚未核验部署或写入能力，不能应用变更。"}}</p>
        <template v-if="resolving">
          <p>本次仅处理冲突及关联引用，其他变更需重新比较后确认。</p>
          <p class="path" v-for="item in s.view.resume?.targets" :key="item.path">继续核验　{{item.path}}</p>
        </template>
        <div v-for="(st,i) in steps" :key="st.path" class="step">
          <input type="checkbox" :disabled="!s.view.writable||!!s.view.resume" v-model="chosen" :value="i" :aria-label="'选择 '+st.path"/>
          <span class="direction"><ArrowUp v-if="st.action==='upload'"/><ArrowDown v-if="st.action==='download'"/><Trash2 v-if="remove(st)"/>{{labels[st.action]}}</span>
          <span class="path">{{st.path}} <small v-if="st.reason">{{why[st.reason]}}</small></span><small>{{bytes(st)}}</small>
          <button class="inspect" v-if="st.action==='conflict'&&s.review" @click="inspect(st,$event)">
            <Check v-if="s.choices.decisions[st.path]"/>{{s.choices.decisions[st.path]?"已处理":"查看差异"}}</button>
          <label v-if="remove(st)&&!resolving&&s.view.writable"><input type="checkbox" v-model="deletes" :value="st.path"/>确认删除</label>
        </div>
        <p v-if="!full">只可单独执行无依赖的上传、下载和对齐。删除与冲突需整批确认。</p>
        <template v-else-if="s.review">
          <p v-for="(copy,path) in s.review.copies" :key="path" class="path">拟保留副本　{{copy.path}}</p>
          <div v-for="key in pendingLinks" :key="key" class="linkChoice">
            <span class="path">{{key}}　引用哪一版？</span>
            <button :disabled="s.working" @click="pick(key,'local')">本机</button><button :disabled="s.working" @click="pick(key,'remote')">远端</button>
          </div>
          <p v-for="risk in risks" :key="risk" class="path">受阻，请检查引用或依赖　{{risk}}</p>
          <p v-for="link in s.review.broken" :key="link" class="path">失效引用　{{link}}</p>
          <template v-if="Object.keys(s.review.edits).length">
            <p v-for="(edit,key) in s.review.edits" :key="key" class="path">{{edit.note}}　{{edit.old}} → {{edit.new}}</p>
            <label><input type="checkbox" v-model="approved">确认更新以上引用</label>
          </template>
        </template>
        <section v-if="skipped.length"><strong>已跳过 {{skipped.length}} 项</strong>
          <button v-if="s.view.writable&&['WebDAV','S3'].includes(s.info.endpoint)&&skipped.some(x=>x.reason==='confirmation')"
            :disabled="s.working||!!s.review||!!s.view.resume" @click="s.compare(false,true)">纳入笔记引用的同目录图片并重新比较</button>
          <p class="path" v-for="item in skipped" :key="item.side+item.path">{{item.side==="local"?"本机":"远端"}} · {{item.path}} · {{reasons[item.reason]||"已排除"}}</p>
        </section>
      </section>
      <div class="actions foot">
        <span v-if="s.view.writable&&!resolving">已选 {{chosen.length}} / {{steps.length}}</span><span class="spacer"/>
        <button @click="cancel">取消</button><button :disabled="s.working||Object.values(s.choices.decisions).some(d=>typeof d==='object')" @click="s.compare()">重新比较</button>
        <button v-if="s.view.writable" :disabled="!!blocked" class="primary" @click="s.confirm(chosen,resolving?[]:deletes)">{{resolving?"确认处理冲突":steps.length?"确认同步":"完成核对"}}</button>
      </div>
    </template>
    <template v-else>
      <section class="message" role="status">
        <p>{{s.stopping?"正在安全停止…":s.reason||(s.stage==="checking"?"正在核对本机与远端文件…":s.stage==="running"?"正在核验写入结果…":"两端内容一致")}}</p>
        <progress v-if="s.stage==='running'&&s.total" :value="s.count" :max="s.total"/>
        <small v-if="s.total">已核验 {{s.count}} / {{s.total}} 项</small>
        <small v-if="s.stage==='partial'">　待处理 {{s.info.pending}} 项</small>
      </section>
      <div class="actions foot">
        <button v-if="s.editable&&s.working&&!s.stopping" @click="editDuringUpload">继续编辑当前笔记</button>
        <button :disabled="s.stopping" @click="cancel">{{s.working?"取消":"关闭"}}</button>
        <template v-if="s.error==='state'||s.error==='backup'">
          <button v-if="s.canExport" :disabled="s.working" @click="s.exportLocal()">导出本机已保存稿</button>
          <button :disabled="s.working" @click="s.repair('rebuild')">隔离并重建</button>
        </template>
        <button class="primary" v-if="s.error==='pending'||s.error==='unknown-result'" :disabled="s.working" @click="s.repair('recover')">{{s.info.endpoint==='S3'?'复核并清理本次未完成的分段':'复核提交结果'}}</button>
        <button class="primary" v-else-if="s.stage==='failed'||s.stage==='partial'" :disabled="s.working"
          @click="s.error==='rescan'?s.retryScan():s.compare(s.error==='unsaved')">{{s.error==="rescan"?"重新扫描":s.error==="unsaved"?"保存并比较":"重新比较"}}</button>
      </div>
    </template>
  </dialog>
</template>
<style scoped>
#syncDialog{width:min(810px,94vw);max-height:90vh;overflow:hidden}
#syncDialog.docked[open]{position:fixed;inset:auto 18px 38px auto;margin:0;width:auto;max-width:min(420px,90vw);z-index:20}
.docked .foot{padding:8px 12px;gap:10px}
.docked .caption{display:none}
#syncDialog[open]{display:flex;flex-direction:column}
.caption .truncate,.foot>span,small,p{font-size:13px;color:var(--muted);font-weight:400}
.summary,.step,.linkChoice,.direction,label{display:flex;align-items:center;gap:7px}
.summary,.foot,.body,.message{padding:14px 22px}
.summary{color:var(--accent);font-size:13px}
.body{overflow:auto;min-height:0;background:var(--back);line-height:1.6}
.step,.linkChoice{min-height:calc(var(--row) + 12px);padding:5px 4px;border-bottom:1px solid var(--line);font-size:13px}
.step:focus-within{background:var(--selection)}
.direction{width:85px;flex:none;color:var(--muted);gap:4px}
.path{flex:1;overflow-wrap:anywhere;min-width:0}
.step button,.linkChoice button{color:var(--accent);padding:6px 9px}
input,progress{accent-color:var(--accent)}
input{width:16px;height:16px;flex:none}
.versions{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin:12px 0}
.versions>section{min-width:0}
.hash{display:block;font:12px/1.5 Consolas,monospace;overflow-wrap:anywhere;margin:5px 0}
textarea{width:100%;resize:vertical;font:14px/1.65 Consolas,monospace;padding:10px;background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:var(--radius);height:clamp(110px,22vh,240px)}
#mergeBody{margin-top:5px}
:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.foot{flex:none;margin:0;flex-wrap:wrap;border-top:1px solid var(--line)}
.message{text-align:center;padding-block:32px}
.message p{color:var(--fg);font-size:15px}
progress{display:block;width:60%;margin:16px auto}

@media(max-width:650px){.versions{grid-template-columns:1fr}.step{flex-wrap:wrap}.foot{padding:8px}.step .path{min-width:120px}}
</style>
