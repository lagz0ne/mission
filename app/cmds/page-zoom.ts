import { capsule, tag } from "@tinkered/core";

// On a phone the page never zooms (the human, 12-26: "force the ratio on mobile view so pinching will not accidently
// overzoomed the page … and can't recover from that"). No one rule holds in every browser, so three stand together:
// the page's viewport line (index.html), `touch-action` on the root (src/style.css), and this file, for Safari and for a
// page that is zoomed all the same. The picture viewer keeps its own pinch: it reads pointers, not the page's zoom.

/** A tap's click comes first: the page moves under the finger as it comes back. */
const afterTap = 300;

/** The page that is held: `window`. */
const page = tag<Window>({ label: "pageZoom.page" });

/**
 * Holds a page at its own size: `pageZoom({ page: window })`. Safari can ignore the viewport line; its pinch starts with
 * an event of its own, which is refused. A page zoomed all the same (a phone's setting that forces zoom, a field Safari
 * zooms to) comes back at the next tap, and when it shows again. A desktop keeps its zoom: it has no touch, and it does
 * not read the viewport line.
 */
export const pageZoom = capsule({
  label: "pageZoom",
  config: { page: page.required },
  hooks: {
    async start({ next, config: { page }, closing: signal }) {
      const { document, navigator, visualViewport: view } = page;
      const line = document.querySelector('meta[name="viewport"]');
      const own = line?.getAttribute("content") ?? "";

      // no call sets a page's zoom. A new start size in the viewport line does: the browser goes to it
      const back = () => {
        if (!line || !view || view.scale < 1.01) return;

        // its limit moves too: a new start size held at the old limit is no change
        line.setAttribute(
          "content",
          own.replaceAll(/(initial|maximum)-scale=1\b/g, "$1-scale=1.001"),
        );
        page.requestAnimationFrame(() =>
          page.requestAnimationFrame(() => line.setAttribute("content", own)),
        );
      };

      let due = 0;
      const begin = () => page.clearTimeout(due);
      const end = (event: TouchEvent) => {
        begin();
        if (!event.touches.length) due = page.setTimeout(back, afterTap);
      };

      page.addEventListener("touchstart", begin, { capture: true, passive: true, signal });
      page.addEventListener("touchend", end, { capture: true, passive: true, signal });
      page.addEventListener("pageshow", back, { signal });
      document.addEventListener("visibilitychange", () => (document.hidden ? undefined : back()), {
        signal,
      });

      // Safari's own pinch events. A Mac's trackpad sends them too, and keeps its zoom: a Mac has no touch
      const pinches = navigator.maxTouchPoints > 0 ? ["gesturestart", "gesturechange"] : [];
      for (const name of pinches) {
        document.addEventListener(name, (event) => event.preventDefault(), {
          passive: false,
          signal,
        });
      }
      return next();
    },
  },
});
