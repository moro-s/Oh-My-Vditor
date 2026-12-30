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
  const patched = patchCell(raw, old, next, start, end);
  return patched === undefined ? { source: edited, review: true } : { source: patched, review: false };
}

export function encode(doc, source) {
  if (doc.source === source) return doc.text;
  return doc.bom + source.replaceAll("\n", doc.eol);
}
