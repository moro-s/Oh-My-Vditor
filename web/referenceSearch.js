// A trigger is part of the note until an insertion has been confirmed.
export function triggerAt(source,offset) {
  const prefix=source.slice(0,offset);
  const match=/(?:^|[^!\\\[])(?:\\\\)*\[\[([^\[\]\r\n]{0,120})$/.exec(prefix);
  return match?.[1];
}
export function filterNotes(rows,filter) {
  const q=filter.toLowerCase().trim();
  return rows.filter(item=>item.path.toLowerCase().includes(q)||item.title?.toLowerCase().includes(q));
}
