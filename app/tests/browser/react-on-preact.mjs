import { options } from "preact";
import * as compat from "preact/compat";
import { act as preactAct } from "preact/test-utils";

/**
 * What the browser tests import as `react` when the page runs on Preact (vite.config.ts `onPreact`): the page's own
 * preact/compat, plus an `act`. Preact has no `Profiler`. Plain JS: preact/compat's types use `export =`, which a TS
 * re-export cannot pass on.
 */
export * from "preact/compat";

const isThenable = (value) => value != null && typeof value.then === "function";

/** A frame, then a task, as Preact waits before effects: either can fire first, the callback runs once. */
const afterFrame = (callback) => {
  const timer = setTimeout(callback, 35);
  requestAnimationFrame(() => {
    clearTimeout(timer);
    setTimeout(callback);
  });
};

/**
 * React's `act`, on Preact. A sync callback: Preact's own act (its renders and effects done before it returns). An
 * async one: Preact's act holds every render until the callback ends, so a callback that waits for a render (the
 * router's navigate waits for its commit) never ends. Here its sync part runs in Preact's act, its waits let Preact
 * render as the page does, and the effects still due run when it ends, as React's act does.
 */
export function act(callback) {
  let result;
  const sync = preactAct(() => {
    result = callback();
  });
  if (!isThenable(result)) return sync;

  const due = [];
  const before = options.requestAnimationFrame;
  options.requestAnimationFrame = (flush) => {
    let ran = false;
    const once = () => {
      if (ran) return;
      ran = true;
      flush();
    };
    due.push(once);
    (before ?? afterFrame)(once);
  };
  const end = () => {
    options.requestAnimationFrame = before;
    return preactAct(() => {
      while (due.length) due.shift()();
    });
  };
  return result.then(
    () => end(),
    (error) =>
      end().then(() => {
        throw error;
      }),
  );
}

export default { ...compat, act };
