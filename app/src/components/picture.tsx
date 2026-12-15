import { X } from "lucide-react";

import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

// A picture, whole over the screen, as a phone's photo viewer (PhotoSwipe, iOS Photos): two fingers pinch it about
// the point between them, one finger moves it while it is bigger than the screen, a double tap zooms in there or back
// out, and a pull down while it fits lets it go (the human, 12-13: "a modal view so can capture pinch"). The stage
// takes every touch (touch-action: none), so the page under it never zooms. The picture moves by its transform only,
// written straight to it: no render while the fingers move (skills animate, animation-performance).

/** What the fingers had when the gesture last changed: the picture's scale and offset, the fingers' gap and centre. */
type Start = { scale: number; x: number; y: number; gap: number; cx: number; cy: number };

/** How far a picture zooms in, and where a double tap takes it. */
const most = 6;
const tapped = 2.5;

/** A pull down this far, while the picture fits, lets it go. */
const away = 100;

/** The curve and time of the picture's settle when the fingers lift (ease-out: it answers the hand). */
const settle = "transform 220ms cubic-bezier(0.23, 1, 0.32, 1)";

/**
 * A picture loads when it comes near the screen, not with the chat. Its place is taken before it loads, at the height
 * the chat shows a picture at (24rem; a smaller one sits in it at its own size): a chat's lines are drawn only near the
 * view, so the picture comes in sight of the reader, and grew its row there by its height (b-chat-scroll-shift, as
 * web.dev's layout shift guidance: give a picture its room before it loads). A tap shows it over the whole screen, on
 * dark, as a phone's photo viewer: a pinch zooms it, a finger moves it, a double tap zooms there, a pull down lets it go
 * (the stage's ref, below); a link opens it at full size (the human, 12-13: "not clickable to zoom and see", then
 * "a modal view so can capture pinch").
 */
export function Picture({ src, alt }: { src?: string; alt?: string }) {
  return (
    <Dialog>
      <DialogTrigger
        aria-label={alt ? `Open ${alt}` : "Open the picture"}
        className="block cursor-zoom-in"
      >
        <img
          src={src}
          alt={alt ?? ""}
          loading="lazy"
          decoding="async"
          className="h-96 w-auto object-scale-down object-left"
        />
      </DialogTrigger>
      <DialogContent
        data-picture
        showCloseButton={false}
        className="top-0 left-0 block h-dvh w-screen max-w-none translate-x-0 translate-y-0 overflow-hidden rounded-none bg-transparent p-0 text-white ring-0 sm:max-w-none data-open:zoom-in-100 data-closed:zoom-out-100"
      >
        <DialogTitle className="sr-only">{alt || "Picture"}</DialogTitle>
        <div
          data-stage
          className="grid size-full touch-none place-items-center bg-black/95 select-none"
          ref={(stage) => {
            const picture = stage?.firstElementChild;
            if (!stage || !(picture instanceof HTMLElement)) return;

            const fingers = new Map<number, { x: number; y: number }>();
            const now = { scale: 1, x: 0, y: 0 };
            // the picture, and the fingers' gap and centre, when the gesture last changed (a finger came or went)
            let start: Start = { scale: 1, x: 0, y: 0, gap: 0, cx: 0, cy: 0 };
            // the tap before, for a double tap; how far the fingers went in this gesture (a tap barely moves)
            let last = { t: 0, x: 0, y: 0 };
            let travel = 0;
            let twice = false;
            // the stage's centre on the screen, where a fitted picture's centre is
            const mid = { x: 0, y: 0 };
            const place = () => {
              const box = stage.getBoundingClientRect();
              mid.x = box.left + box.width / 2;
              mid.y = box.top + box.height / 2;
            };
            place();

            // one frame: where the fingers hold it, or, once they lift, settled inside its bounds with a curve; a pull
            // down fades the dark, so the chat shows through as it goes
            const draw = () => {
              const held = fingers.size > 0;
              if (!held) {
                now.scale = Math.min(most, Math.max(1, now.scale));
                const spare = {
                  x: (picture.offsetWidth * (now.scale - 1)) / 2,
                  y: (picture.offsetHeight * (now.scale - 1)) / 2,
                };
                now.x = Math.max(-spare.x, Math.min(spare.x, now.x));
                now.y = Math.max(-spare.y, Math.min(spare.y, now.y));
              }

              picture.style.transition = held ? "none" : settle;
              picture.style.transform = `translate3d(${now.x}px, ${now.y}px, 0) scale(${now.scale})`;
              const pulled = now.scale === 1 ? Math.min(1, Math.abs(now.y) / (away * 3)) : 0;
              stage.style.backgroundColor = `rgb(0 0 0 / ${0.95 * (1 - pulled)})`;
            };

            // a finger comes or goes: the gesture starts again from here
            const count = (event: PointerEvent) => {
              if (event.type === "pointerdown") {
                // a touch keeps to the stage it began on by itself, and the stage fills the screen: no capture
                if (!fingers.size) travel = 0;
                fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
              } else fingers.delete(event.pointerId);

              const [one = { x: event.clientX, y: event.clientY }, two = one] = fingers.values();
              start = {
                ...now,
                gap: Math.hypot(two.x - one.x, two.y - one.y),
                cx: (one.x + two.x) / 2 - mid.x,
                cy: (one.y + two.y) / 2 - mid.y,
              };
            };

            // two fingers: the point of the picture under their first centre stays under their centre, scaled by
            // their gap (a little past the ends while held); one finger moves it, sideways only while it is bigger
            const move = (event: PointerEvent) => {
              if (!fingers.has(event.pointerId)) return;

              fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
              const [one = { x: event.clientX, y: event.clientY }, two = one] = fingers.values();
              const cx = (one.x + two.x) / 2 - mid.x;
              const cy = (one.y + two.y) / 2 - mid.y;
              const both = fingers.size > 1;
              // two fingers are never a tap
              travel = Math.max(
                travel,
                Math.hypot(cx - start.cx, cy - start.cy) + Number(both) * 99,
              );
              const gap = Math.hypot(two.x - one.x, two.y - one.y);
              const scale = both
                ? Math.max(0.6, Math.min(most * 1.3, (start.scale * gap) / Math.max(start.gap, 1)))
                : now.scale;

              now.x =
                both || scale > 1 ? cx - ((start.cx - start.x) * scale) / start.scale : start.x;
              now.y = cy - ((start.cy - start.y) * scale) / start.scale;
              now.scale = scale;
              requestAnimationFrame(draw);
            };

            // the last finger lifts: a second tap near the first and soon after it is a double tap
            const tap = (event: PointerEvent) => {
              if (fingers.size) return;

              const near =
                event.timeStamp - last.t < 300 &&
                Math.hypot(event.clientX - last.x, event.clientY - last.y) < 30;
              twice = travel < 10 && near;
              last =
                travel < 10 && !twice
                  ? { t: event.timeStamp, x: event.clientX, y: event.clientY }
                  : { t: 0, x: 0, y: 0 };
            };

            // then: a pull down while it fits lets it go; a double tap zooms in there, or back out; it settles
            const lift = () => {
              if (fingers.size) return;
              if (now.scale <= 1 && now.y > away) {
                stage.parentElement
                  ?.querySelector<HTMLElement>("[data-slot=dialog-close]")
                  ?.click();
                return;
              }

              const scale = twice ? (now.scale > 1 ? 1 : tapped) : now.scale;
              now.x = start.cx - ((start.cx - start.x) * scale) / start.scale;
              now.y = start.cy - ((start.cy - start.y) * scale) / start.scale;
              now.scale = scale;
              requestAnimationFrame(draw);
            };

            // a trackpad's pinch (a wheel with ctrl) and a mouse wheel zoom about the pointer
            const wheel = (event: WheelEvent) => {
              event.preventDefault();

              const cx = event.clientX - mid.x;
              const cy = event.clientY - mid.y;
              const scale = Math.min(
                most,
                Math.max(1, now.scale * Math.exp(-event.deltaY / (event.ctrlKey ? 100 : 400))),
              );
              now.x = cx - ((cx - now.x) * scale) / now.scale;
              now.y = cy - ((cy - now.y) * scale) / now.scale;
              now.scale = scale;
              requestAnimationFrame(draw);
            };

            // in this order: a lift counts the fingers first, then reads the tap, then lands
            stage.addEventListener("pointerdown", count);
            stage.addEventListener("pointermove", move);
            stage.addEventListener("pointerup", count);
            stage.addEventListener("pointerup", tap);
            stage.addEventListener("pointerup", lift);
            stage.addEventListener("pointercancel", count);
            stage.addEventListener("pointercancel", lift);
            stage.addEventListener("wheel", wheel, { passive: false });
            addEventListener("resize", place);
            return () => {
              stage.removeEventListener("pointerdown", count);
              stage.removeEventListener("pointermove", move);
              stage.removeEventListener("pointerup", count);
              stage.removeEventListener("pointerup", tap);
              stage.removeEventListener("pointerup", lift);
              stage.removeEventListener("pointercancel", count);
              stage.removeEventListener("pointercancel", lift);

              stage.removeEventListener("wheel", wheel);
              removeEventListener("resize", place);
            };
          }}
        >
          <img
            src={src}
            alt={alt ?? ""}
            draggable={false}
            className="max-h-dvh max-w-full object-contain will-change-transform"
          />
        </div>
        <div className="absolute inset-x-0 top-0 flex items-center justify-between gap-2 p-3 pt-[max(0.75rem,env(safe-area-inset-top))] text-sm">
          <a
            href={src}
            target="_blank"
            rel="noreferrer"
            className="rounded-full bg-black/50 px-3 py-1.5 underline-offset-2 hover:underline"
          >
            Full size
          </a>
          <DialogClose
            data-slot="dialog-close"
            aria-label="Close"
            className="grid size-9 cursor-pointer place-items-center rounded-full bg-black/50 hover:bg-black/70"
          >
            <X className="size-5" />
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
