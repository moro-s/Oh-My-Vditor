// A channel belongs to one document. Serializing both the recovery and file
// writes prevents an old acknowledgement from removing a newer checkpoint.
export type Operation = "auto" | "save" | "checkpoint" | "discard" | "saveAs" | "export";
export function saveChannel(execute: (kind: Operation) => Promise<boolean>, delay: () => number) {
  let save: ReturnType<typeof setTimeout> | undefined;
  let idle: typeof save;
  let deadline: typeof save;
  let pending = Promise.resolve(true);

  function cancel() {
    clearTimeout(save);
    clearTimeout(idle);
    clearTimeout(deadline);
    deadline = undefined;
  }
  function enqueue(kind: Operation) {
    // Read the current snapshot when the operation begins, not when queued.
    // The caller checks the acknowledged snapshot against the *live* text.
    pending = pending.then(() => execute(kind), () => execute(kind));
    return pending;
  }
  function checkpoint() {
    clearTimeout(idle);
    clearTimeout(deadline);
    deadline = undefined;
    return enqueue("checkpoint");
  }
  function flush(kind: Operation = "auto") {
    if (kind !== "export") cancel();
    return enqueue(kind);
  }
  function changed() {
    clearTimeout(save);
    clearTimeout(idle);
    idle = setTimeout(checkpoint, 1000);
    deadline ??= setTimeout(checkpoint, 10000);
    const wait = delay();
    if (wait > 0) save = setTimeout(() => flush(), wait);
  }
  return { changed, flush, cancel, settled: () => pending };
}
