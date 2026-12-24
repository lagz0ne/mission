import { options } from "preact";

/**
 * `react-dom/client` when the page runs on Preact (vite.config.ts `onPreact`): Preact's own, with one change in when
 * effects run. Preact runs a render's effects after the next frame is painted. React runs those of a click or a
 * first draw before the browser paints. A part filled by an effect (a subscription that sees data come) then showed a
 * frame after the rest: the missions menu after the chat. Here they run once the render is done, before the paint.
 * A draw that should paint first waits for its frame itself (usePainted).
 */
options.requestAnimationFrame = (run) => queueMicrotask(run);

export { createRoot, hydrateRoot } from "preact/compat/client";
