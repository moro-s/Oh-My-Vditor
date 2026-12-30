import test from "node:test";
import assert from "node:assert/strict";
import { unpack, project, encode, attachmentDropOffset } from "../web/markdown.js";

test("file drops preserve adjacent attachment labels and encoded paths", () => {
  const prefix = "笔记📎\n[普通链接](笔记.md)\n";
  const image = "![图 (2).png](_attachments/图%20%282%29.png)";
  const pdf = "[报告 (1).pdf](../../_attachments/报告%20%281%29.pdf)";
  const text = prefix + image + pdf + "\n结束";
  let start = 0;
  for (const part of [prefix, image, pdf, "\n结束"]) {
    for (let i = 0; i <= part.length; i++) {
      const target = i && (part === image || part === pdf) ? part.length : i;
      assert.equal(attachmentDropOffset(text, start + i), start + target);
    }
    start += part.length;
  }
  assert.equal(attachmentDropOffset("", 0), 0);
});

test("unchanged UTF-8, BOM, mixed line endings and missing final newline", () => {
  for (const text of ["", "\uFEFF中文\r\n段落", "a\nb\r\n", "段落\n\n"]) {
    const doc = unpack(text);
    const raw = doc.source.trimEnd() + "\n";
    assert.equal(encode(doc, project(doc.source, raw, raw).source), text);
  }
});

test("edit one sentence without reformatting a table or dropping the BOM", () => {
  const text = "\uFEFF前文\r\n\r\n| 原表 |\r\n\r\n末行";
  const doc = unpack(text);
  const raw = doc.source.replace("| 原表 |", "\n| 原表    |");
  for (const word of ["前文", "末行"]) {
    const copy = project(doc.source, raw, raw.replace(word, "更改"));
    assert.equal(copy.review, false);
    assert.equal(encode(doc, copy.source), text.replace(word, "更改"));
  }
});

test("ambiguous normalization must be disclosed", () => {
  assert.equal(project("|a|\n|a|", "| a |\n| a |\n", "| b |\n| a |\n").review, true);
});

test("M0-002: preserve tabs and original bullets when editing nested list text", () => {
  const source = "- 一级\n\t- 二级\n\t\t- 三级\n\t\t\t* 列表项目\n\n|a|\n|---|\n";
  const baseline = source.replaceAll("\t", "  ").replace("* ", "- ").replace("|a|", "| a |");
  const edit = text => text.replace("列表项目", "列表新项目");
  assert.deepEqual(project(source, baseline, edit(baseline)), { source: edit(source), review: false });
  for (const extra of ["- 列表项目", "列表项目"]) {
    assert.equal(project(source + extra, baseline, edit(baseline)).review, true);
  }
  for (const newLine of ["    - 列表项目", "      * 列表项目", "列表项目"]) {
    assert.equal(project(source, baseline, baseline.replace("      - 列表项目", newLine)).review, true);
  }
});

test("preserve task spacing, footnotes and table padding between separate edits", () => {
  const source = "- [ ]  任务\n\n- 列表项目\n\n[^1]: 注\n\n|a|\n|---|\n\n末段";
  const baseline = "- [ ] 任务\n\n- 列表项目\n\n| a |\n| --- |\n\n末段\n\n[^1]: 注\n";
  for (const edit of [s => s.replace("列表", "列表新"), s => s.replace("列表", "清单").replace("末段", "尾段")]) {
    assert.deepEqual(project(source, baseline, edit(baseline)), { source: edit(source), review: false });
  }
  for (const [raw, before] of [[source + "\n末段", baseline], [source, baseline + "末段"]]) {
    assert.equal(project(raw, before, before.replace("末段", "尾段")).review, true);
  }
});
