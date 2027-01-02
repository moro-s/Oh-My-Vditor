<script setup lang="ts">
import {computed,nextTick,onBeforeUnmount,ref} from "vue";
import {invoke} from "./persistence";
import {useWorkspace} from "./workspace";
import {useBooks} from "./books";
import {savedWorkspace} from "./sync";

const {epoch,revision}=defineProps<{epoch:string;revision:string}>();
type Content={bytes:number;kind:"note"|"attachment"};
type Step={path:string;action:string;expected:{local:Content|null;remote:Content|null}};
type Preview={local:string|null;remote:string|null;tree:string|null;staged:string[];unpushed:string[];
  blocked:string|null;plan:{steps:Step[];transfer_bytes:number}|null;local_skipped:Record<string,string>;
  remote_skipped:Record<string,string>;unreferenced:string[];ticket:string|null;verified:boolean};
const messages:Record<string,string>={
  auth:"授权已过期，请重新配置。",denied:"无读取权限，请检查授权。",redirect:"已拒绝跳转，请核对远端地址。",
  tls:"证书校验失败，请检查主机名和证书。",offline:"无法连接远端，请检查网络。",timeout:"检查超时，请稍后重试。",
  credentials:"无法读取凭据，请重新授权。",missing:"找不到远端仓库，请核对地址。",
  stale:"预览过期或仓库已变化，请重新比较。",changed:"比较期间内容发生变化，请重新比较。",
  pending:"请先核验上次推送。",busy:"工作区忙，请稍后重试。",composing:"请先完成选词。",
  unresolved:"请先处理冲突、恢复稿或未完成的导入。",unsaved:"请先保存所有改动。",recovery:"请先处理恢复草稿。",
  vanished:"远端分支已消失。请核对远端和备份，未按删除处理。",rewritten:"已观察的远端提交不再可达，请先在 Git 中核对历史。",
  unrelated:"两端没有共同祖先，请确认分支或另开独立克隆。",unpushed:"存在本机未推送提交，请先在 Git 中处理。",
  detached:"HEAD 已分离，请切回原分支。",locked:"检测到 Git 锁，请先确认其他操作已结束，不要直接删除锁。",
  merge:"合并尚未完成，请先在 Git 中处理。",cherry:"拣选或还原尚未完成，请先在 Git 中处理。",
  rebase:"变基尚未完成，请先在 Git 中处理。",bisect:"请先结束 Git 二分查找。",
  staged:"索引中有暂存改动，请先在 Git 中处理，应用不会替你提交。",unmerged:"索引存在未解决的合并冲突，请先在 Git 中处理。",
  index:"索引缺失、损坏或使用了未支持的标志，请先在 Git 中检查。",objects:"无法验证完整的提交树或对象包，请检查网络和仓库完整性。",
  unsupported:"请使用完整独立的普通克隆，检查浅克隆、稀疏检出和链接。",lfs:"发现 Git LFS 指针，请改用含原始文件的独立仓库。",
  link:"远端含符号链接，已停止。请检查仓库树。",submodule:"发现子模块，请使用不含子模块的独立克隆。",
  collision:"路径存在大小写、规范化或文件与目录冲突，请先消除重名。",path:"发现 Windows 不支持的路径，请在 Git 中处理。",
  unreadable:"文件不可读或存在硬链接，请检查权限和文件身份。",limit:"仓库超出本次预览上限，请缩小范围。",
  runtime:"请检查系统级 Git 版本。",ignore:"无法核实忽略规则，请检查 .gitignore。",
  private:"请检查临时目录的可用空间和权限，并确保它在 Git 仓库之外。",
  reparse:"目录中存在链接或重解析点，请使用独立副本。",oversize:"单个文件超过预览上限，请检查文件大小。",
  encoding:"存在不支持的路径或编码，请检查仓库。",utf8:"正文无法作为 UTF-8 读取，请先检查原件。",
  config:"仓库配置不受支持，请检查仓库或改用普通克隆。",format:"对象格式不匹配，请检查两端仓库。"
};
const actions:Record<string,string>={upload:"待上传",download:"待接收",conflict:"冲突",align:"内容相同",delete_local:"本地删除",delete_remote:"远端删除"};
const reasons:Record<string,string>={excluded:"管理、临时或敏感文件",type:"范围外类型",tracked:"已跟踪的非受管文件",ignored:"Git 忽略规则",confirmation:"未确认纳入",unlinked:"未引用的外部资源"};
const w=useWorkspace(),guard=savedWorkspace(w,useBooks());
const data=ref<Preview>(),busy=ref(false),message=ref(""),panel=ref<HTMLElement>();
const approved=ref<string[]>([]);
let request="",snapshot="";
const call=(command:object)=>invoke<Preview>("git_preview",{epoch,revision,request,command});
const problem=(code:string)=>messages[code]??"检查未完成，请核对库、路径、文件类型和权限后重试。";
const groups=computed(()=>Object.entries(actions).map(([action,title])=>({
  title,steps:data.value?.plan?.steps.filter(s=>s.action===action)??[]
})).filter(g=>g.steps.length));
function cancel(){
  if(request)void call({action:"cancel"}).catch(()=>{});
  request=message.value="";
  approved.value=[];
  data.value=undefined;
  busy.value=false;
}
onBeforeUnmount(cancel);
async function run(ticket?:string, include?:string){
  if(busy.value)return;
  if(!ticket){
    const paths=include?[...approved.value,include]:[];
    cancel();
    approved.value=paths;
    request=crypto.randomUUID();
  }
  const id=request;
  busy.value=true;
  data.value=undefined;
  message.value="";
  try{
    if(w.busy)throw Error("busy");
    await guard.drain(false);
    if(id!==request)return;
    if(!ticket)snapshot=guard.revisions();
    if(w.book!==epoch||snapshot!==guard.revisions())throw Error("stale");
    const view=await call(ticket?{action:"verify",ticket}:{action:"compare",approved:approved.value});
    if(id!==request)return;
    await guard.drain(false);
    if(id!==request)return;
    if(w.book!==epoch||snapshot!==guard.revisions())throw Error("stale");
    data.value=view;
    if(view.blocked)message.value=problem(view.blocked);
    else if(view.verified)message.value="复核一致，未执行写入。";
  }catch(e){
    if(id!==request)return;
    cancel();
    message.value=problem(e instanceof Error?e.message:String(e));
  }finally{
    if(id===request)busy.value=false;
    await nextTick();
    if(data.value||message.value)panel.value?.scrollIntoView({block:"nearest"});
  }
}
</script>
<template>
  <section id="gitPreview" ref="panel" aria-label="Git 只读预览">
    <div class="controls">
      <button v-if="!busy" @click="run()">{{data||message?"重新比较":"只读预览"}}</button>
      <button v-if="data?.ticket" @click="run(data.ticket)">复核预览</button>
      <button v-if="busy||data" @click="cancel">取消预览</button>
    </div>
    <p role="status">{{busy?"正在核对已保存文件和远端提交…":message||"只比较已保存的内容，不提交或推送。未建立基线时不推断删除。"}}</p>
    <template v-if="data">
      <p :title="(data.local??'无')+' → '+(data.remote??'无')">本机 {{data.local?.slice(0,12)??"无提交"}} · 远端 {{data.remote?.slice(0,12)??"无分支"}}</p>
      <div class="results">
        <div v-for="path in data.staged" :key="path">已暂存 · {{path}}</div>
        <div v-for="id in data.unpushed" :key="id">未推送 · {{id}}</div>
        <p v-if="data.plan&&!data.plan.steps.length">没有可比较的文件</p>
        <details v-for="group in groups" :key="group.title" :open="group.title!=='内容相同'">
          <summary>{{group.title}} · {{group.steps.length}}</summary>
          <div v-for="s in group.steps" :key="s.path" class="row">
            <span>{{s.path}}</span>
            <small>{{(s.expected.local??s.expected.remote)?.kind==="note"?"笔记":"附件"}} · 本机 {{s.expected.local?.bytes??"—"}} / 远端 {{s.expected.remote?.bytes??"—"}} B</small>
          </div>
        </details>
        <details v-if="data.unreferenced.length"><summary>未引用的受管资源 · {{data.unreferenced.length}}</summary><div v-for="p in data.unreferenced" :key="p">{{p}}</div></details>
        <template v-for="(items,i) in [data.local_skipped,data.remote_skipped]" :key="i">
          <details v-if="Object.keys(items).length"><summary>{{i?"远端":"本机"}}跳过 · {{Object.keys(items).length}}</summary>
            <div v-for="(why,path) in items" :key="path" class="row">{{path}}<small>{{reasons[why]}}</small>
              <button v-if="i===0&&why==='confirmation'&&data.ticket" @click="run(undefined,String(path))">纳入本次预览</button>
            </div>
          </details>
        </template>
      </div>
    </template>
  </section>
</template>
<style scoped>
#gitPreview{margin:12px 0;padding:12px 0;border-block:1px solid var(--line);overflow-wrap:anywhere}
.controls{display:flex;gap:8px;flex-wrap:wrap}
button{background:var(--soft);color:var(--accent);padding:6px 10px}
button:first-child{background:var(--accent);color:var(--top)}
.results{max-height:28vh;overflow:auto}
summary{cursor:pointer;padding:6px 0;font-weight:600}
.row{padding:5px 8px;border-top:1px solid var(--line)}
small{display:block;color:var(--muted)}
</style>
