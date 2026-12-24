import { options } from "preact";
import { createRoot as preactRoot } from "preact/compat/client";

/**
 * `react-dom/client` when the page runs on Preact (vite.config.ts `onPreact`): Preact's own, with one change in when
 * effects run. Preact runs a render's effects after the next frame is painted. React runs those of a click or a
 * first draw before the browser paints. A part filled by an effect (a subscription that sees data come) then showed a
 * frame after the rest: the missions menu after the chat. Here they run once the render is done, before the paint.
 * A draw that should paint first waits for its frame itself (usePainted).
 */
const due: (() => void)[] = [];
let queued = false;

const flush = () => {
  queued = false;
  for (const run of due.splice(0)) run();
};

options.requestAnimationFrame = (run) => {
  due.push(run);
  if (queued) return;
  queued = true;
  queueMicrotask(flush);
};

/**
 * Preact's root, whose unmount also runs the cleanups of what it took down before it returns, as React's does: code
 * that closes the scope right after (a test's end, a hot swap) must not see them run later on a closed scope.
 */
export function createRoot(container: Element | DocumentFragment) {
  const root = preactRoot(container);
  return {
    render: (children: Parameters<typeof root.render>[0]) => root.render(children),
    unmount: () => {
      root.unmount();
      flush();
    },
  };
}

export { hydrateRoot } from "preact/compat/client";
