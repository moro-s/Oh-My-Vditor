// Keep src (and therefore Markdown) unchanged. Vditor recreates images during
// editing and asynchronously replaces the split preview after each render.
const cleanup = new WeakMap();

// Lute escapes non-ASCII bytes in rendered URLs. Keep existing escapes
// intact, especially encoded '#' and percent signs in filenames.
export function renderedLink(link) {
  return link.replace(/[^\x21-\x7e]+/gu, encodeURIComponent);
}

export function setPreviews(editor, images) {
  cleanup.get(editor)?.();
  cleanup.delete(editor);
  if (!Object.keys(images).length) return;
  const previews = new Map();
  function previewImage(img) {
    const url = previews.get(renderedLink(img.getAttribute("src") || ""));
    if (url && img.srcset!==url) img.srcset = url;
    else if (!url && img.srcset.startsWith("blob:")) img.removeAttribute("srcset");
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
  for (const [link, data] of Object.entries(images)) {
    const encoded = data.slice(data.indexOf(",") + 1);
    const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(encoded) : Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    const blob = new Blob([bytes], { type: data.slice(5, data.indexOf(";")) });
    previews.set(renderedLink(link), URL.createObjectURL(blob));
  }
  previewObserver.observe(editor, { childList: true, subtree: true, attributeFilter: ["src"] });
  editor.querySelectorAll("img").forEach(previewImage);
  cleanup.set(editor, () => {
    previewObserver.disconnect();
    for (const img of editor.querySelectorAll("img[srcset]")) {
      if (img.srcset === previews.get(renderedLink(img.getAttribute("src") || ""))) img.removeAttribute("srcset");
    }
    for (const url of previews.values()) URL.revokeObjectURL(url);
  });
}
