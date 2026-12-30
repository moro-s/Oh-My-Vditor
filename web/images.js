// Keep src (and therefore Markdown) unchanged. Vditor recreates images during
// editing and asynchronously replaces the split preview after each render.
const previews = new Map();
function previewImage(img) {
  const url = previews.get(img.getAttribute("src"));
  if (url) img.srcset = url;
  else if (img.srcset.startsWith("blob:")) img.removeAttribute("srcset");
}

const previewObserver = new MutationObserver(records => {
  for (const record of records) {
    if (record.type === "attributes" && record.target instanceof HTMLImageElement) previewImage(record.target);
    for (const node of record.addedNodes) {
      if (node instanceof HTMLImageElement) previewImage(node);
      else if (node instanceof Element) node.querySelectorAll("img").forEach(previewImage);
    }
  }
});

export function setPreviews(editor, images) {
  previewObserver.disconnect();
  for (const img of editor.querySelectorAll("img[srcset]")) {
    if (img.srcset === previews.get(img.getAttribute("src"))) img.removeAttribute("srcset");
  }
  for (const url of previews.values()) URL.revokeObjectURL(url);
  previews.clear();
  for (const [link, data] of Object.entries(images)) {
    const encoded = data.slice(data.indexOf(",") + 1);
    const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(encoded) : Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    const blob = new Blob([bytes], { type: data.slice(5, data.indexOf(";")) });
    previews.set(link, URL.createObjectURL(blob));
  }
  if (previews.size) {
    previewObserver.observe(editor, { childList: true, subtree: true, attributeFilter: ["src"] });
  }
}
