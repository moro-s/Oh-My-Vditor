import { markRaw, computed, reactive, ref, watch } from "vue";
import { defineStore } from "pinia";
import { unpack } from "./markdown.js";
import type { Mode, Snapshot, mountEditor } from "./editor";

export interface FileData {
  name: string;
  text: string;
  images: Record<string, string>;
}
export interface Note extends FileData {
  id: number;
  folder: string;
  tags: string[];
  star: boolean;
  pinned: boolean;
  deleted: boolean;
  mode: Mode;
  opened: string;
  saved: string;
  draft: Snapshot;
  ready: boolean;
}
export interface Heading { level: number; title: string; target: HTMLElement }
export interface Session {
  editor: ReturnType<typeof mountEditor>;
  format: (command: string) => void;
  jump: (index: number) => void;
}

export const desktop = (window as Window & { __TAURI__?: {
  core: { invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> };
  window: { getCurrentWindow(): {
    onCloseRequested(handler: (e: { preventDefault(): void }) => void): Promise<() => void>;
    destroy(): Promise<void>;
  }};
}}).__TAURI__;

export const defaults = { l: 286, r: 228, h: 232, font: 16, width: 900,
  light: false, left: true, right: true, swapped: false };
export const ranges = [
  ["font", "正文字号", 13, 23], ["width", "正文最大宽度", 600, 1200],
  ["l", "笔记列表宽度", 224, 420], ["r", "目录宽度", 180, 360], ["h", "标签区域高度", 80, 400],
] as const;
export const shortcuts = {
  open: ["打开文件", "Ctrl+O"], save: ["另存副本", "Ctrl+S"], search: ["搜索笔记", "Ctrl+K"],
  note: ["新建笔记", "Ctrl+N"], folder: ["新建文件夹", ""], focus: ["专注模式", "F8"],
  settings: ["全局设置", "Ctrl+,"], wysiwyg: ["所见即所得", "Ctrl+Alt+7"],
  ir: ["即时渲染", "Ctrl+Alt+8"], sv: ["源码分屏", "Ctrl+Alt+9"],
};
export type Action = keyof typeof shortcuts;
export const actions = Object.keys(shortcuts) as Action[];
export const defaultKeys = Object.fromEntries(actions.map(k => [k, shortcuts[k][1]])) as Record<Action, string>;
export function keyName(e: KeyboardEvent) {
  const key = e.code.replace(/^(Key|Digit)/, "").replace(/^Comma$/, ",");
  if (e.metaKey || !/^([A-Z0-9,]|F[1-9]|F1[0-2])$/.test(key)) return "";
  if (!e.ctrlKey && !e.altKey && !/^F\d+$/.test(key)) return "";
  return [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", key].filter(Boolean).join("+");
}
export function dirty(n: Note) { return n.draft.text !== n.saved; }
export function tagColor(tag: string) {
  return ["#95afff", "#b7a0ff", "#69c7a5", "#edb55f", "#ee94a6", "#73c8ee"][tag.charCodeAt(0) % 6];
}

export const useWorkspace = defineStore("workspace", () => {
  const prefs = reactive({ ...defaults });
  const keys = reactive({ ...defaultKeys });
  const notice = ref("原件只读 · 另存副本");
  const prefKey = "workspace.preferences.v1";
  try {
    const data = JSON.parse(localStorage.getItem(prefKey) || "{}");
    for (const [id, , min, max] of ranges) {
      if (Number.isInteger(data.prefs?.[id])) prefs[id] = Math.min(max, Math.max(min, data.prefs[id]));
    }
    for (const id of ["light", "left", "right", "swapped"] as const) {
      if (typeof data.prefs?.[id] === "boolean") prefs[id] = data.prefs[id];
    }
    for (const id of actions) if (typeof data.keys?.[id] === "string") keys[id] = data.keys[id];
  } catch { notice.value = "无法读取界面偏好，已恢复默认"; }
  watch([prefs, keys], () => {
    try { localStorage.setItem(prefKey, JSON.stringify({ prefs, keys })); }
    catch { notice.value = "界面偏好仅在本次会话有效"; }
  });
  const focus = ref(false);
  const folders = ref(["本次打开"]);
  const collapsed = reactive(new Set<string>());
  const query = ref("");
  const tag = ref("");
  const notes = ref<Note[]>([]);
  const live = computed(() => notes.value.filter(n => !n.deleted));
  const tabs = ref<number[]>([]);
  const opened = computed(() => tabs.value.map(id => notes.value.find(n => n.id === id)!)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned)));
  const current = ref(0);
  const active = computed(() => notes.value.find(n => n.id === current.value));
  // DOM handles and Vditor stay out of the reactive document graph.
  const sessions = markRaw(new Map<number, Session>());
  const session = (n = active.value) => n && sessions.get(n.id);
  const headings = ref<Heading[]>([]);
  const position = ref(0);
  const progress = ref(0);
  const busy = ref(false);
  function select(n: Note) {
    if (busy.value || session()?.editor.composing || n.deleted) return;
    session()?.editor.refresh();
    if (!tabs.value.includes(n.id)) tabs.value.push(n.id);
    current.value = n.id;
    collapsed.delete(n.folder);
  }
  function add(file: FileData, folder = folders.value[0]) {
    const { text } = file;
    const id = notes.value.length + 1;
    notes.value.push({ ...file, id, folder, tags: [], star: false, pinned: false, deleted: false,
      saved: text, draft: { source: unpack(text).source, text, review: false }, ready: false,
      mode: "ir", opened: new Date().toLocaleString("sv-SE").slice(0, 16) });
    query.value = tag.value = "";
    select(notes.value.at(-1)!);
  }
  function close(n: Note) {
    if (busy.value || n.pinned || session(n)?.editor.composing) return;
    session(n)?.editor.refresh();
    if (dirty(n) && !confirm("“" + n.name + "”尚未另存。关闭标签后仍可从本次会话的笔记列表重新打开。继续关闭？")) return;
    detach(n);
  }
  function detach(n: Note) {
    const index = opened.value.indexOf(n);
    if (index < 0) return;
    tabs.value = tabs.value.filter(id => id !== n.id);
    n.ready = n.pinned = false;
    if (current.value === n.id) current.value = (opened.value[index] || opened.value.at(-1))?.id || 0;
    if (!current.value) { headings.value = []; position.value = progress.value = 0; }
  }
  function mode(next: Mode) {
    const n = active.value;
    const editor = session()?.editor;
    if (!n || !editor?.ready || busy.value) return;
    editor.switchMode(next);
    n.mode = next;
  }
  return { prefs, keys, focus, folders, collapsed, query, tag, notes, live, tabs, opened, current, active,
    sessions, session, headings, position, progress, notice, busy, select, add, close, detach, mode };
});
