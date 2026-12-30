// A file dropped inside a generated attachment must not split its label or URL.
export function attachmentDropOffset(source, offset) {
  const links = /!?\[[^\[\]\r\n]*\]\((?:\.\.\/)*_attachments\/[^\s()]+\)/g;
  for (const link of source.matchAll(links)) {
    if (offset <= link.index) break;
    const end = link.index + link[0].length;
    if (offset < end) return end;
  }
  return offset;
}

// Compare the editor with its own initial serialization, not the disk bytes.
export function unpack(text) {
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const body = text.slice(bom.length);
  return { text, bom, source: body.replaceAll("\r\n", "\n"), eol: body.includes("\r\n") ? "\r\n" : "\n" };
}

// GFM serializers also realign header and divider columns on a cell edit.
// Only map one unambiguous row, keeping the original padding and delimiter lines.
function patchCell(raw, old, next, start, end) {
  if (old.length !== next.length) return;
  let patch;
  for (let i = start; i < end; i++) {
    if (old[i] === next[i]) continue;
    if (![old[i], next[i]].every(line => /^\|.*\|$/.test(line) && !line.includes("\\|"))) return;
    const before = old[i].split("|").map(s => s.trim());
    const after = next[i].split("|").map(s => s.trim());
    if (before.length !== after.length) return;
    for (let j = 1; j < before.length - 1; j++) {
      if (before[j] === after[j]) continue;
      if (/^:?-{3,}:?$/.test(before[j]) && before[j].replace(/-+/g, "-") === after[j].replace(/-+/g, "-")) continue;
      if (patch || !before[j]) return;
      const matches = raw.flatMap((line, index) => {
        const cells = line.split("|");
        return cells.length === before.length && cells.every((s, k) => s.trim() === before[k]) ? [index] : [];
      });
      if (matches.length !== 1) return;
      const index = matches[0];
      const cells = raw[index].split("|");
      cells[j] = cells[j].replace(before[j], () => after[j]);
      patch = { index, line: cells.join("|") };
    }
  }
  if (!patch) return;
  raw[patch.index] = patch.line;
  return raw.join("\n");
}

// Formatting before an edit and relocated definitions after it can defeat
// both anchors. Map only unique, unchanged source lines in the same order.
// Lute expands tabs and can normalize bullet markers. Match the item text
// only when it identifies exactly one list item in both documents.
function listItem(line) {
  return /^([ \t]*[-*+][ \t]+)(\S.*)$/.exec(line);
}

function uniquePositions(lines) {
  const positions = new Map();
  lines.forEach((line, i) => {
    const key = listItem(line)?.[2] ?? line;
    positions.set(key, positions.has(key) ? -1 : i);
  });
  return positions;
}

function patchLines(raw, old, next, start, end) {
  if (old.length !== next.length) return;
  const positions = uniquePositions(raw);
  const original = uniquePositions(old);
  let previous = -1;
  const result = raw.slice();
  for (let i = start; i < end; i++) {
    if (old[i] === next[i]) continue;
    const item = listItem(old[i]);
    const key = item?.[2] ?? old[i];
    if (!key.trim() || key.includes("|") || original.get(key) !== i) return;
    const index = positions.get(key) ?? -1;
    if (index <= previous) return;
    if (raw[index] === old[i]) {
      result[index] = next[i];
    } else {
      const sourceItem = listItem(raw[index]);
      const editedItem = listItem(next[i]);
      if (!item || !sourceItem || !editedItem || item[1] !== editedItem[1]) return;
      result[index] = sourceItem[1] + editedItem[2];
    }
    previous = index;
  }
  return result.join("\n");
}

export function project(source, baseline, edited) {
  if (edited === baseline) return { source, review: false };
  if (source === baseline) return { source: edited, review: false };
  // Preserve untouched lines even when Lute aligns a GFM table or trims blanks.
  const old = baseline.split("\n");
  const next = edited.split("\n");
  let start = 0;
  while (start < old.length && old[start] === next[start]) start++;
  let tail = 0;
  while (tail < Math.min(old.length, next.length) - start &&
    old.at(-tail - 1) === next.at(-tail - 1)) tail++;
  const raw = source.split("\n");
  const end = old.length - tail;
  // Only patch a span anchored by an identical prefix or suffix. The editor may
  // insert unrelated blank lines elsewhere during its initial parse.
  const prefixMatches = old.slice(0, end).every((line, i) => raw[i] === line);
  const offset = raw.length - old.length;
  const suffixMatches = old.slice(start).every((line, i) => raw[start + offset + i] === line);
  if ((prefixMatches || suffixMatches) && !(prefixMatches && suffixMatches && offset !== 0)) {
    raw.splice(prefixMatches ? start : start + offset, end - start, ...next.slice(start, next.length - tail));
    return { source: raw.join("\n"), review: false };
  }
  const patched = patchLines(raw, old, next, start, end) ?? patchCell(raw, old, next, start, end);
  return patched === undefined ? { source: edited, review: true } : { source: patched, review: false };
}

export function encode(doc, source) {
  if (doc.source === source) return doc.text;
  if (mixed(doc)) {
    const ends = doc.text.match(/\r?\n/g) ?? [];
    const lines = source.split("\n");
    if (ends.length === lines.length - 1)
      return doc.bom + lines.map((line, i) => line + (ends[i] ?? "")).join("");
  }
  return doc.bom + source.replaceAll("\n", doc.eol);
}

export function mixed(doc) {
  return doc.eol === "\r\n" && /(?<!\r)\n/.test(doc.text);
}
