import test from "node:test";
import assert from "node:assert/strict";
import { unpack, project, encode } from "../web/markdown.js";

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
