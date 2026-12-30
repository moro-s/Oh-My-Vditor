import { setPreviews } from "./images.js";
import { unpack, project, encode } from "./markdown.js";

const $ = id => document.getElementById(id);
const modes = [...document.querySelectorAll("[data-view]")];
const invoke = window.__TAURI__?.core.invoke;
const sample = await fetch("./demo.md").then(response => response.text());
let doc = unpack(sample);
let source = doc.source;
let baseline, saved = doc.text, review = false, composing = false, busy = false;

// Preloaded locally so Vditor cannot initialize a diagram with loose HTML handling.
const initialize = window.mermaid.initialize.bind(window.mermaid);
window.mermaid.initialize = options => initialize({ ...options, securityLevel: "strict" });

const editor = new Vditor("editor", {
  cdn: new URL("./vendor", location.href).href,
  lang: "zh_CN", mode: "ir", height: "100%", value: source,
  cache: { enable: false }, link: { isOpen: false }, image: { isPreview: false },
  toolbar: ["headings", "bold", "italic", "strike", "|", "list", "ordered-list", "check",
    "|", "quote", "inline-code", "code", "table", "link", "|", "undo", "redo", "edit-mode"],
  preview: { mode: "both", actions: [], delay: 120, math: { engine: "KaTeX" },
    hljs: { renderMenu(_code, menu) {
      // Vditor supplies inline event handlers, which are forbidden in this WebView.
      menu.replaceChildren();
      menu.hidden = true;
    } },
    markdown: { sanitize: true }, render: { media: { enable: false } } },
  undoDelay: 250,
  input: refresh,
  after() {
    editor.clearStack(); // Seed undo before a fast first edit cancels Vditor’s initial debounce.
    baseline = value();
    $("notice").textContent = "示例笔记 · 另存副本不会覆盖原件";
    refresh();
  },
});

// The source textarea preserves intentional trailing newlines that getValue() trims.
function value() {
  const mode = editor.getCurrentMode();
  if (mode === "sv") return $("editor").querySelector(".vditor-sv").value;

  // Vditor 4.0.1 appends reference definitions and footnotes on every input,
  // including IME cancellation. Compare the same layout on both sides without
  // moving live nodes (selection/undo) or changing the raw export in Compare.
  const { element } = editor.vditor[mode];
  const definitions = [":scope > [data-type=link-ref-defs-block]", ":scope > [data-type=footnotes-block]"];
  const blocks = definitions.flatMap(selector => [...element.querySelectorAll(selector)]);
  if (blocks.every((block, i) => block === element.children[element.children.length - blocks.length + i])) {
    return editor.getValue();
  }
  const copy = element.cloneNode(true);
  for (const selector of definitions) copy.append(...copy.querySelectorAll(selector));
  const { lute } = editor.vditor;
  const markdown = mode === "ir" ? lute.VditorIRDOM2Md(copy.innerHTML) : lute.VditorDOM2Md(copy.innerHTML);
  return markdown.replaceAll("\u00a0", " ");
}

function snapshot() {
  const projected = project(source, baseline, value());
  return { ...projected, review: review || projected.review, text: encode(doc, projected.source) };
}

function refresh() {
  if (baseline === undefined || composing) return;
  const current = snapshot();
  $("state").textContent = current.text !== saved ? "未另存" : "无待保存修改";
  $("count").textContent = `${current.source.replace(/\s/g, "").length} 字符`;
  for (const button of modes) button.setAttribute("aria-pressed", String(button.dataset.view === editor.getCurrentMode()));
}

function switchMode(mode) {
  if (composing || busy || baseline === undefined || mode === editor.getCurrentMode()) return;
  const current = snapshot();
  source = current.source;
  review = current.review;
  // Vditor 4 exposes mode switching via toolbar actions only.
  $("editor").querySelector(`.vditor-toolbar button[data-mode="${mode}"]`).click();
  editor.setValue(source, true);
  baseline = value();
  refresh();
}

for (const button of modes) button.onclick = () => switchMode(button.dataset.view);
document.addEventListener("compositionstart", () => { composing = true; });
document.addEventListener("compositionend", () => { composing = false; requestAnimationFrame(refresh); });
document.addEventListener("keydown", event => {
  if (!event.ctrlKey || event.isComposing || composing) return;
  const mode = event.altKey && { 7: "wysiwyg", 8: "ir", 9: "sv" }[event.key];
  if (mode || ["s", "o"].includes(event.key.toLowerCase())) {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (mode) switchMode(mode);
    else $(event.key.toLowerCase() === "s" ? "save" : "open").click();
  }
}, true);
document.addEventListener("click", event => {
  if (event.target.closest("a")) event.preventDefault();
}, true);

$("compare").onclick = () => {
  if (baseline === undefined || composing) return;
  const current = snapshot();
  $("original").value = doc.text;
  $("exported").value = editor.getValue();
  $("output").value = current.text;
  $("summary").textContent = current.review ? "部分格式可能被重排，请逐段核对。" :
    `${doc.bom ? "UTF-8 BOM" : "UTF-8"} · ${doc.eol === "\n" ? "LF" : "CRLF"} · ${current.text === doc.text ? "副本与原文一致" : "副本含修改"}`;
  $("review").showModal();
};

async function fileAction(action) {
  if (busy || composing || baseline === undefined) return;
  if (!invoke) { $("notice").textContent = "请在桌面窗口中操作文件"; return; }
  busy = true;
  $("editor").inert = true;
  try {
    const current = snapshot();
    if (action === "open") {
      if (saved !== current.text && !confirm("有未另存的修改。放弃这些修改并打开其他文件？")) return;
      const file = await invoke("open_document");
      if (!file) return;
      setPreviews($("editor"), file.images);
      doc = unpack(file.text);
      source = doc.source;
      saved = doc.text;
      review = false;
      editor.setValue(source, true);
      baseline = value();
      $("filename").textContent = file.name;
      $("notice").textContent = "原件只读 · Ctrl + S 另存副本";
    } else {
      if (current.review && !confirm("编辑器可能重排了格式。继续另存新文件？取消后可对比源码。")) return;
      const name = await invoke("save_copy", { text: current.text });
      if (!name) return;
      saved = current.text;
      $("notice").textContent = `已另存为 ${name}`;
    }
  } catch (error) {
    $("notice").textContent = String(error);
  } finally {
    busy = false;
    $("editor").inert = false;
    refresh();
  }
}

$("open").onclick = () => fileAction("open");
$("save").onclick = () => fileAction("save");
