import { resource } from "@tinkered/core";
import type { TouchEvent } from "react";

// Swipes on a phone. On a mission's screen (drag, page) the screen follows the finger either way and pages: to the
// mission before it (or Home, at the first) and to the one after it, which comes in from the side the finger left.
// On a panel (move, end), from the left the panel goes off; the other way only gives a little. The chat moves by
// its transform only, written straight to the element: no render while the finger moves (skills animate and
// animation-performance: composite-only, ease-out, interruptible). A vertical move is the scroll's, never a swipe.

/** Where a touch began, and what it is so far. */
type Touch = { x: number; y: number; t: number; axis: "x" | "y" | null; dx: number };

/** A swipe counts past this share of the screen's width, or this fast (px a ms). */
const far = 0.3;
const quick = 0.45;

/** The curve and time of the chat's move when the finger lifts. */
const settle = "transform 180ms cubic-bezier(0.23, 1, 0.32, 1)";

/** Parts of a chat that scroll or take text sideways, or lie over it: a swipe never starts there. */
const own =
  "pre, table, input, textarea, select, [data-no-swipe], [role=dialog], [aria-modal=true]";

export const swipe = resource({
  label: "chats.swipe",
  factory: () => {
    let touch: Touch | null = null;
    // the chat came back after a short swipe: the list under it hides once it covers it again
    let settling: ReturnType<typeof setTimeout> | undefined;
    // A phone set to reduce motion: style.css holds [data-swipe] still, and back goes at once.
    const still = matchMedia("(prefers-reduced-motion: reduce)");

    return {
      begin: (event: TouchEvent<HTMLElement>) => {
        const finger = event.touches[0];
        const inner = event.target instanceof Element ? event.target.closest(own) : null;

        // a part between the finger and the surface that scrolls sideways (a carousel of pictures, a wide table) keeps
        // the move, as a pager leaves a child that can scroll that way (Android's ViewPager.canScroll)
        const path = event.nativeEvent.composedPath();
        const slides = path
          .slice(0, path.indexOf(event.currentTarget))
          .some(
            (one) =>
              one instanceof Element &&
              one.scrollWidth > one.clientWidth &&
              /auto|scroll/.test(getComputedStyle(one).overflowX),
          );

        // a part inside the surface that scrolls or takes text is not a swipe; a dialog the surface is itself is
        const mine =
          (!inner || inner === event.currentTarget || !event.currentTarget.contains(inner)) &&
          !slides;
        clearTimeout(settling);
        touch =
          finger && event.touches.length === 1 && mine
            ? { x: finger.clientX, y: finger.clientY, t: event.timeStamp, axis: null, dx: 0 }
            : null;
      },

      move: (event: TouchEvent<HTMLElement>) => {
        const finger = event.touches[0];
        if (!touch || !finger) return;

        const dx = finger.clientX - touch.x;
        const dy = finger.clientY - touch.y;
        // once the finger went 10 px, the move is sideways (a swipe) or up and down (the scroll's)
        const sideways = Math.abs(dx) > Math.abs(dy) * 1.5;
        touch.axis ??= Math.hypot(dx, dy) < 10 ? null : sideways ? "x" : "y";
        if (touch.axis !== "x") return;

        touch.dx = dx;
        // back follows the finger; toward the detail the chat only gives a little, as the panel comes over it
        const shift = dx > 0 ? dx : dx / 4;
        event.currentTarget.style.transition = "none";
        event.currentTarget.style.transform = `translate3d(${shift}px, 0, 0)`;
        // going back, the screen it goes back to shows under it (KeptHome, style.css)
        event.currentTarget.toggleAttribute("data-moved", shift > 0);
      },

      /** As move, but the screen follows the finger either way; Home shows under it only where it is what comes. */
      drag: (event: TouchEvent<HTMLElement>, under: boolean) => {
        const finger = event.touches[0];
        if (!touch || !finger) return;

        const dx = finger.clientX - touch.x;
        const dy = finger.clientY - touch.y;
        const sideways = Math.abs(dx) > Math.abs(dy) * 1.5;
        touch.axis ??= Math.hypot(dx, dy) < 10 ? null : sideways ? "x" : "y";
        if (touch.axis !== "x") return;

        touch.dx = dx;
        event.currentTarget.style.transition = "none";
        event.currentTarget.style.transform = `translate3d(${dx}px, 0, 0)`;
        event.currentTarget.toggleAttribute("data-moved", under && dx > 0);
      },

      /**
       * The finger lifts on a mission's screen: past the line (or quick), the screen goes off that way and `right` or
       * `left` runs (none: it comes back); the next screen comes in from the other side. Short: it comes back.
       */
      page: (
        event: TouchEvent<HTMLElement>,
        right: () => unknown,
        left: (() => unknown) | null,
      ) => {
        const done = touch;
        touch = null;
        const screen = event.currentTarget;
        if (!done || done.axis !== "x") return;

        const width = screen.clientWidth;
        const sign = Math.sign(done.dx);
        const speed = done.dx / Math.max(event.timeStamp - done.t, 1);
        const counts = Math.abs(done.dx) > width * far || Math.abs(speed) > quick;
        const go = counts ? (sign > 0 ? right : left) : null;
        screen.style.transition = settle;
        if (!go) {
          screen.style.transform = "";
          settling = setTimeout(() => screen.toggleAttribute("data-moved", false), 180);
          return;
        }

        screen.style.transform = `translate3d(${sign * width}px, 0, 0)`;
        setTimeout(
          () =>
            void Promise.resolve(go()).then(() => {
              // the next one comes in from the other side; Home (the screen is gone) needs none
              screen.style.transition = "none";
              screen.style.transform = `translate3d(${-sign * width}px, 0, 0)`;
              screen.toggleAttribute("data-moved", false);
              requestAnimationFrame(() => {
                screen.style.transition = settle;
                screen.style.transform = "";
              });
            }),
          still.matches ? 0 : 160,
        );
      },

      end: (event: TouchEvent<HTMLElement>, back: () => void, detail: () => void) => {
        const done = touch;
        touch = null;
        const chat = event.currentTarget;
        if (!done || done.axis !== "x") return;

        const width = chat.clientWidth;
        const speed = done.dx / Math.max(event.timeStamp - done.t, 1);
        const counts = Math.abs(done.dx) > width * far || Math.abs(speed) > quick;
        chat.style.transition = settle;
        if (counts && done.dx > 0) {
          chat.style.transform = `translate3d(${width}px, 0, 0)`;
          setTimeout(back, still.matches ? 0 : 160);
          return;
        }

        chat.style.transform = "";
        settling = setTimeout(() => chat.toggleAttribute("data-moved", false), 180);
        if (counts) detail();
      },
    };
  },
});
