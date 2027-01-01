<script setup lang="ts">
import { ref, nextTick, onMounted, onUnmounted, type Component } from "vue";
import { ChevronRight } from "@lucide/vue";

export type Item = { label: string; path?: string; icon?: Component; run?: () => void; children?: Item[]; key?: string; danger?: boolean };
const items = ref<Item[]>([]);
const children = ref<Item[]>([]);
const popup = ref<HTMLElement>();
const formats = ref<HTMLElement>();
let trigger: HTMLElement | null;
function place(el: HTMLElement, x: number, y: number) {
  el.style.left = Math.max(5, Math.min(x, innerWidth - el.offsetWidth - 6)) + "px";
  el.style.top = Math.max(5, Math.min(y, innerHeight - el.offsetHeight - 6)) + "px";
}
function close() { items.value = children.value = []; }
async function show(e: MouseEvent, list: Item[]) {
  const target = e.currentTarget as HTMLElement;
  if (items.value.length && trigger === target && e.type !== "contextmenu") return close();
  trigger = target;
  const box = target.getBoundingClientRect();
  children.value = [];
  items.value = list;
  await nextTick();
  if (!popup.value) return;
  if (e.type === "contextmenu" && e.clientX) place(popup.value, e.clientX, e.clientY);
  else place(popup.value, box.left, box.bottom + 5);
  if (!e.detail && e.type === "click") popup.value.querySelector("button")?.focus();
}
async function submenu(item: Item, e: MouseEvent | KeyboardEvent) {
  const target = e.currentTarget as HTMLElement;
  children.value = item.children || [];
  await nextTick();
  if (!formats.value || !popup.value) return;
  const rect = popup.value.getBoundingClientRect();
  place(formats.value, rect.right + formats.value.offsetWidth > innerWidth - 6 ?
    rect.left - formats.value.offsetWidth : rect.right, target.getBoundingClientRect().top - 6);
  if (e instanceof KeyboardEvent || e.type === "click") formats.value.querySelector("button")?.focus();
}
function choose(item: Item, e: MouseEvent) {
  if (item.children) return submenu(item, e);
  close();
  item.run?.();
}
function dismiss(e: Event) {
  if (!(e.target instanceof Element) || !e.target.closest(".popup") && !trigger?.contains(e.target)) close();
}
function keyboard(e: KeyboardEvent) {
  if (!items.value.length) return;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopImmediatePropagation();
    close();
    trigger?.focus();
  } else if (["ArrowUp","ArrowDown"].includes(e.key)) {
    e.preventDefault();
    const buttons = Array.from((formats.value || popup.value)!.querySelectorAll<HTMLButtonElement>("button:enabled"));
    const index = buttons.findIndex(b => b === document.activeElement);
    buttons[(index + buttons.length + (e.key === "ArrowDown" ? 1 : -1)) % buttons.length]?.focus();
  }
}
onMounted(() => {
  document.addEventListener("pointerdown", dismiss);
  document.addEventListener("keydown", keyboard, true);
  window.addEventListener("resize", close);
});
onUnmounted(() => {
  document.removeEventListener("pointerdown", dismiss);
  document.removeEventListener("keydown", keyboard, true);
  window.removeEventListener("resize", close);
});
defineExpose({ show, close });
</script>

<template>
  <div id="popup" class="popup" ref="popup" v-if="items.length">
    <template v-for="item in items" :key="item.label">
      <hr v-if="item.danger">
      <button :disabled="!item.run && !item.children" :class="{danger:item.danger}" @click="choose(item, $event)"
        @pointerenter="submenu(item, $event)" @keydown.right.prevent="submenu(item, $event)">
        <component v-if="item.icon" :is="item.icon"/><span>{{ item.label }}</span>
        <kbd v-if="item.key">{{ item.key }}</kbd><ChevronRight v-if="item.children"/>
      </button>
    </template>
  </div>
  <div id="formats" class="popup" :class="{recentSpaces:children.some(item=>item.path)}" ref="formats" v-if="children.length">
    <button v-for="item in children" :key="item.path??item.label" :title="item.path" :disabled="!item.run" @click="choose(item, $event)">
      <span>{{ item.label }}</span>
      <small v-if="item.path" class="workspacePath"><bdi dir="ltr">{{ item.path }}</bdi></small>
      <span v-else-if="item.key" class="extension">{{ item.key }}</span>
    </button>
  </div>
</template>
