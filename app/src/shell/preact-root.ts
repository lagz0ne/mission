import { createElement, options, type VNode } from "preact";
import { Suspense } from "preact/compat";
import { createRoot as preactRoot, hydrateRoot as preactHydrate } from "preact/compat/client";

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

const soon = (run: () => void) => {
  due.push(run);
  if (queued) return;
  queued = true;
  queueMicrotask(flush);
};

options.requestAnimationFrame = soon;

/**
 * An element with `autoFocus` takes the focus each time one mounts, as on React. Preact only sets the attribute, and
 * the browser follows that once a page: Find opened a second time did not get the keys.
 */
const seen = new WeakSet<Element>();
const diffedBefore = options.diffed;

const focusNew = (vnode: VNode) => {
  diffedBefore?.(vnode);
  if (typeof vnode.type !== "string" || !Reflect.get(vnode.props, "autoFocus")) return;

  // the node's element (`_dom`, "__e" in Preact's build); it is in the page once this render is done
  const element: unknown = Reflect.get(vnode, "__e");
  if (!(element instanceof HTMLElement) || seen.has(element)) return;

  seen.add(element);
  queueMicrotask(() => element.focus());
};

options.diffed = focusNew;

/**
 * Preact's root, with two things React's does.
 *
 * A wait with no `<Suspense>` above it (the page's ScopeProvider waits for its scope there) leaves what the container
 * held, the splash, until the first draw is whole. Preact throws that promise instead, and the page stayed blank.
 *
 * Its unmount runs the cleanups of what it took down before it returns: code that closes the scope right after (a
 * test's end, a hot swap) must not see them run later on a closed scope.
 */
export function createRoot(container: Element) {
  const root = preactRoot(container);
  const held = container.innerHTML;
  const fallback = held
    ? createElement("div", {
        style: { display: "contents" },
        dangerouslySetInnerHTML: { __html: held },
      })
    : null;

  return {
    render: (children: Parameters<typeof root.render>[0]) =>
      root.render(createElement(Suspense, { fallback }, children)),
    unmount: () => {
      root.unmount();
      flush();
    },
  };
}

/** The plugins' react-native-web imports it; the page never hydrates. */
export const hydrateRoot = preactHydrate;
