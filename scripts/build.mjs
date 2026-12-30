import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
process.chdir(root);
await build({
  configFile: false, root: "web", plugins: [vue()],
  build: {
    outDir: "../dist", emptyOutDir: true,
    rollupOptions: {
      // Keep the preview module independently addressable for WebView regression tests.
      input: { app: "web/index.html", images: "web/images.js" },
      preserveEntrySignatures: "strict",
      output: { entryFileNames: "[name].js" },
    },
  },
});
cpSync("samples/demo.md", "dist/demo.md");

// Vditor appends /dist/... to its cdn option, even for local assets.
for (const asset of [
  "index.min.js", "index.css", "css/content-theme/light.css",
  "js/lute", "js/icons/ant.js", "js/i18n/zh_CN.js",
  "js/katex", "js/mermaid", "js/highlight.js/highlight.min.js",
  "js/highlight.js/third-languages.js", "js/highlight.js/styles/github.min.css",
]) {
  cpSync(`node_modules/vditor/dist/${asset}`, `dist/vendor/dist/${asset}`, { recursive: true });
}

// Vditor 4.0.1 creates inline handlers before renderMenu runs. Keep CSP strict
// and neutralize only quoted HTML attributes in the generated distribution.
const bundle = "dist/vendor/dist/index.min.js";
const code = readFileSync(bundle, "utf8");
writeFileSync(bundle, code.replace(/(onmouseover|onclick)=(?=\\?")/g, "data-$1="));
cpSync("node_modules/vditor/LICENSE", "dist/vendor/LICENSE");
