import { Maximize2, X } from "lucide-react";
import { useCallback, type ReactNode } from "react";

import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

import { GenuiLinks } from "./genui-links";

const button =
  "flex h-8 min-w-8 items-center justify-center rounded bg-muted px-2 text-xs text-muted-foreground hover:text-foreground";

/** One surface for both axes. Keep the pan relative to the centre, in screen pixels. */
function Stage({
  drawing,
  source,
  full = false,
}: {
  drawing: ReactNode;
  source?: ReactNode;
  full?: boolean;
}) {
  const mount = useCallback(
    (root: HTMLDivElement | null) => {
      if (!root) return;
      const stage = root.querySelector<HTMLElement>("[data-diagram]");
      const canvas = stage?.firstElementChild;
      const reset = root.querySelector<HTMLButtonElement>("[data-reset]");
      if (!stage || !(canvas instanceof HTMLElement) || !reset) return;
      const events = new AbortController();
      const { signal } = events;
      let zoom = 1,
        base = 1,
        x = 0,
        y = 0;
      let w = 0,
        h = 0,
        cw = 0,
        ch = 0;
      const paint = () => {
        const scale = zoom * base;
        const extraX = cw * scale - w,
          extraY = ch * scale - h;

        const maxX = Math.max(0, extraX / 2);
        const maxY = Math.max(0, extraY / 2);
        x = Math.max(-maxX, Math.min(maxX, x));
        y = Math.max(-maxY, Math.min(maxY, y));
        canvas.style.transform = `translate3d(${x - extraX / 2}px,${y - extraY / 2}px,0) scale(${scale})`;
      };
      const fit = () => {
        w = stage.clientWidth;
        cw = canvas.offsetWidth;
        ch = canvas.offsetHeight;
        if (!w || !cw || !ch) return;

        const widthFit = full ? w / cw : Math.min(1, w / cw);
        if (!full) stage.style.height = `clamp(112px, ${Math.ceil(ch * widthFit)}px, 50dvh)`;
        h = stage.clientHeight;
        const next = Math.min(widthFit, h / ch);
        if (!next) return;

        x *= next / base;
        y *= next / base;
        base = next;
        paint();
      };
      const resize = new ResizeObserver(fit);
      resize.observe(stage);
      resize.observe(canvas);
      fit();

      const scaleTo = (value: number, ax = 0, ay = 0, from = { x: x - ax, y: y - ay, zoom }) => {
        const ceiling = Math.max(8, 2 / base);
        const next = Math.max(0.25, Math.min(ceiling, value));
        x = ax + (from.x * next) / from.zoom;
        y = ay + (from.y * next) / from.zoom;

        zoom = next;
        const label = Math.round(zoom * 100) + "%";
        if (reset.textContent !== label) reset.textContent = label;
        paint();
      };
      root
        .querySelector("[data-plus]")
        ?.addEventListener("click", () => scaleTo(zoom + 0.25), { signal });
      root
        .querySelector("[data-minus]")
        ?.addEventListener("click", () => scaleTo(zoom - 0.25), { signal });
      reset.addEventListener(
        "click",
        () => {
          x = y = 0;
          scaleTo(1);
        },
        { signal },
      );
      stage.addEventListener(
        "wheel",
        (e) => {
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            const box = stage.getBoundingClientRect();
            scaleTo(
              zoom * Math.exp(-e.deltaY * 0.01),
              e.clientX - box.left - w / 2,
              e.clientY - box.top - h / 2,
            );
          } else if (full || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
            e.preventDefault();
            x -= e.deltaX;
            y -= e.deltaY;
            paint();
          }
        },
        { passive: false, signal },
      );

      // Rebase when a finger lands or lifts. The surviving finger continues the pan.
      const fingers = new Map<number, PointerEvent>();
      let moved = false;
      const position = (event: PointerEvent) => {
        const [a = event, b = a] = fingers.values();
        const box = stage.getBoundingClientRect();
        return {
          cx: (a.clientX + b.clientX) / 2 - box.left - w / 2,
          cy: (a.clientY + b.clientY) / 2 - box.top - h / 2,
          gap: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
        };
      };
      let start = { cx: 0, cy: 0, gap: 1, x, y, zoom };
      const count = (event: PointerEvent) => {
        if (event.type === "pointerdown") {
          if (event.button !== 0) return;
          fingers.set(event.pointerId, event);
          moved = fingers.size > 1;
        } else fingers.delete(event.pointerId);

        const point = position(event);
        start = { ...point, x: x - point.cx, y: y - point.cy, zoom };
      };
      stage.addEventListener("pointerdown", count, { signal });
      stage.addEventListener("pointerup", count, { signal });
      stage.addEventListener("pointercancel", count, { signal });

      // A vertical start belongs to chat. A pinch or a drag follows both axes.
      const canDrag = (e: PointerEvent, dx: number, dy: number) =>
        Math.hypot(dx, dy) >= 5 &&
        (full || e.pointerType !== "touch" || Math.abs(dx) >= Math.abs(dy));
      stage.addEventListener(
        "pointermove",
        (e) => {
          if (!e.buttons || !fingers.has(e.pointerId)) return;
          fingers.set(e.pointerId, e);
          const { cx, cy, gap } = position(e);
          if (!moved && !canDrag(e, cx - start.cx, cy - start.cy)) return;

          if (!moved) stage.setPointerCapture(e.pointerId);
          moved = true;
          scaleTo((start.zoom * gap) / start.gap, cx, cy, start);
        },
        { signal },
      );
      // A fast pan must not start a browser fling that eats the next tap.
      stage.addEventListener(
        "touchmove",
        (e) => {
          if (moved && e.cancelable) e.preventDefault();
        },
        { passive: false, signal },
      );
      stage.addEventListener(
        "click",
        (e) => {
          if (moved && e.detail) e.stopPropagation();
        },
        { capture: true, signal },
      );
      return () => {
        events.abort();
        resize.disconnect();
      };
    },
    [full],
  );
  return (
    <div
      ref={mount}
      className={full ? "flex min-h-0 flex-1 flex-col gap-2" : "flex min-w-0 flex-col gap-2"}
    >
      <div className="flex items-center justify-end gap-1.5">
        <button type="button" className={button} data-minus aria-label="Zoom out">
          −
        </button>
        <button type="button" className={button} data-reset aria-label="Reset zoom">
          100%
        </button>
        <button type="button" className={button} data-plus aria-label="Zoom in">
          +
        </button>
        {source}
        {full ? (
          <DialogClose className={button} aria-label="Close diagram">
            <X size={16} />
          </DialogClose>
        ) : (
          <DialogTrigger role="button" className={button} aria-label="Expand diagram">
            <Maximize2 size={15} />
          </DialogTrigger>
        )}
      </div>
      <div
        data-diagram
        data-no-swipe
        className={`relative min-h-0 cursor-grab overflow-clip select-none active:cursor-grabbing ${full ? "flex-1 touch-none" : "touch-pan-y"}`}
      >
        <div className="absolute top-0 left-0 w-max origin-top-left">{drawing}</div>
      </div>
    </div>
  );
}

export function Diagram({
  drawing,
  details,
  source,
}: {
  drawing: ReactNode;
  details: ReactNode;
  source: ReactNode;
}) {
  return (
    <Dialog>
      <Stage drawing={drawing} source={source} />
      {details}
      <DialogContent
        showCloseButton={false}
        className="top-0 left-0 flex h-dvh w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-2 overflow-hidden rounded-none p-3 sm:max-w-none"
      >
        <DialogTitle className="sr-only">Diagram</DialogTitle>
        <Stage full drawing={drawing} />
        {details && <GenuiLinks className="max-h-2/5 overflow-auto">{details}</GenuiLinks>}
      </DialogContent>
    </Dialog>
  );
}
