<script setup lang="ts">
import SyncSettings from "./SyncSettings.vue";
import BookManager from "./BookManager.vue";
import { ref, onMounted, provide, shallowRef } from "vue";
import { SlidersHorizontal, Library, RefreshCw, Keyboard, Save, X } from "@lucide/vue";
import { actions, defaults, defaultKeys, keyName, ranges, shortcuts, useWorkspace, type Action } from "./workspace";

const props = defineProps<{ page: string }>();
defineEmits<{ close: [] }>();
const appearance = [
  {key:"compact",label:"界面风格",choices:["现代","紧凑"]},
  {key:"light",label:"界面主题",choices:["深色","浅色"]},
  {key:"wrapTabs",label:"标签页布局",choices:["单行","多行"]}
] as const;
const pages = { 外观与编辑: SlidersHorizontal, 保存与恢复: Save, 工作区: Library, 同步: RefreshCw, 快捷键: Keyboard };
const page = ref(props.page==="新建工作区"?"工作区":props.page);
const dialog = ref<HTMLDialogElement>();
const leaveGuard=shallowRef<(leave:()=>void)=>void>();
provide("settingsLeaveGuard",leaveGuard);
function leave(next:()=>void=()=>dialog.value?.close()){
  if(leaveGuard.value)leaveGuard.value(next);
  else next();
}
const recording = ref<Action>();
const hint = ref("");
const w = useWorkspace();
onMounted(() => dialog.value!.showModal());

function record(e: KeyboardEvent) {
  const action = recording.value;
  if (!action || e.isComposing || e.key === "Tab") return;
  e.preventDefault();
  e.stopPropagation();
  hint.value = "";
  const combo = keyName(e);
  if (e.key === "Escape") recording.value = undefined;
  else if (e.key === "Backspace" || e.key === "Delete") {
    w.keys[action] = "";
    recording.value = undefined;
  } else if (combo) {
    const other = actions.find(id => id !== action && w.keys[id] === combo);
    if (other) hint.value = "已用于“" + shortcuts[other][0] + "”";
    else if (/^Ctrl\+(Z|Y|X|C|V|A|B|I|R|W|T|L|P|F|U|Shift\+Z|Alt\+[1-6])$|^Alt\+F4$|^F(5|12)$/.test(combo)) {
      hint.value = "该组合由编辑器或系统保留";
    } else {
      w.keys[action] = combo;
      recording.value = undefined;
    }
  } else if (!["Control", "Alt", "Shift"].includes(e.key)) hint.value = "请使用 Ctrl、Alt 组合键或功能键";
}
</script>

<template>
  <dialog ref="dialog" class="preferences" aria-label="全局设置" @close="$emit('close')" @keydown.capture="record" @cancel.prevent="leave()">
    <div class="caption">全局设置<span class="spacer"></span><button title="关闭" @click="leave()"><X/></button></div>
    <div id="content">
      <nav id="tabs"><button v-for="(icon, key) in pages" :key="key" :class="{active: page === key}"
        @click="key!==page && leave(()=>{page=key; recording=undefined; hint=''})"><component :is="icon"/>{{ key }}</button></nav>
      <div id="settingsPane"><h2 id="settingsTitle">{{ page }}</h2>
        <div id="options">
          <div v-if="page === '外观与编辑'" id="ranges">
            <div v-for="option in appearance" :key="option.key" class="appearance">
              {{option.label}}
              <div role="group" :aria-label="option.label">
                <button v-for="(item,i) in option.choices" :key="item" :aria-pressed="w.prefs[option.key]===!!i"
                  @click="w.prefs[option.key]=!!i">{{item}}</button>
              </div>
            </div>
            <label v-for="[id, label, min, max] in ranges" :key="id">{{ label }}
              <input type="range" :min="min" :max="max" v-model.number="w.prefs[id]"><span>{{ w.prefs[id] }} px</span>
            </label>
          </div>
          <template v-else-if="page === '保存与恢复'">
            <div class="savePrefs">
              <label>自动保存已打开的文件<input v-model="w.options.auto" type="checkbox"></label>
              <label>停输后保存<select v-model.number="w.options.delay" :disabled="!w.options.auto">
                <option v-for="seconds in [1,2,5,10,30]" :value="seconds" :key="seconds">{{ seconds }} 秒</option>
              </select></label>
              <label>启动时恢复文件标签页<input v-model="w.options.restore" type="checkbox"></label>
              <label>默认编辑模式<select v-model="w.options.mode">
                <option value="ir">即时渲染</option><option value="wysiwyg">所见即所得</option><option value="sv">源码分屏</option>
              </select></label>
              <p>草稿单独保留，停输 1 秒或连续编辑 10 秒后更新。每个文件保留最近 10 个历史版本。</p>
              <p class="hint">在“文件”菜单可管理草稿、历史版本和最近打开的文件。清理历史不会删除草稿。</p>
              <small>{{ w.library?.folder }}</small>
            </div>
          </template>
          <template v-else-if="page === '快捷键'">
            <div id="keyRows"><div v-for="id in actions" :key="id" class="keyRow">{{ shortcuts[id][0] }}
              <button class="keyCap" :class="{recording: recording === id}" :aria-label="shortcuts[id][0]"
                @click="recording = id; hint = ''" @blur="recording = undefined">
                {{ recording === id ? '请按组合键' : w.keys[id] || '未设置' }}</button>
            </div></div>
            <span id="keyHint" role="status" :class="{warning: hint}">{{ hint || '点击按键录制，Esc 取消，退格键清除。' }}</span>
          </template>
          <template v-else-if="page === '工作区'">
            <BookManager :create="props.page==='新建工作区'" @dismiss="dialog?.close()"/>
          </template>
          <SyncSettings v-else @workspace="page='工作区'"/>
          <div class="actions">
            <button v-if="page === '外观与编辑'" @click="Object.assign(w.prefs, defaults)">恢复默认布局</button>
            <button v-if="page === '快捷键'" @click="Object.assign(w.keys, defaultKeys); hint = ''">恢复默认快捷键</button>
            <button class="primary" @click="leave()">{{page==="同步"?"关闭":"完成"}}</button>
          </div>
        </div>
      </div>
    </div>
  </dialog>
</template>
