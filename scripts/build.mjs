import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
process.chdir(root);
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist");
cpSync("web", "dist", { recursive: true });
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
