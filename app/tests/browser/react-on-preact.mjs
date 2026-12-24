import { options } from "preact";
import * as compat from "preact/compat";
import { useLayoutEffect, useRef } from "preact/hooks";
import { act as preactAct } from "preact/test-utils";

/**
 * What the browser tests import as `react` when the page runs on Preact (vite.config.ts `onPreact`): the page's own
 * preact/compat, plus an `act`. Preact has no `Profiler`: a rough one is below. Plain JS: preact/compat's types use `export =`, which a TS
 * re-export cannot pass on.
 */
export * from "preact/compat";

// Preact's commit hook (options._commit, "__c" in its build): one call a commit, on the whole page.
const watchers = new Set();
const commitBefore = options.__c;

options.__c = (root, queue) => {
  if (commitBefore) commitBefore(root, queue);

  for (const watch of watchers) watch();
};

/**
 * React's Profiler, roughly: onRender once for each commit while it is mounted, any commit on the page, with no
 * duration (0 ms). Only stream-shift's logged numbers read it.
 */
export function Profiler({ id, onRender, children }) {
  const told = useRef(onRender);
  told.current = onRender;
  useLayoutEffect(() => {
    const watch = () => told.current(id, "update", 0);
    watchers.add(watch);
    return () => watchers.delete(watch);
  }, [id]);
  return children;
}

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
  // As React's act: let what the callback started settle (its promises, the renders and effects they bring), a task
  // at a time, until a task brings no more effects.
  const end = async () => {
    for (let round = 0; round < 20; round++) {
      await new Promise((done) => setTimeout(done, 0));
      if (!due.length) break;
      await preactAct(() => {
        while (due.length) due.shift()();
      });
    }
    options.requestAnimationFrame = before;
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
