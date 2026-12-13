import { resource } from "@tinkered/core";
import type { TouchEvent } from "react";

// Swipes on a phone. On a mission's screen (drag, page, fold) the screen follows the finger either way. Back from the
// chat (fold) it stops at the right edge over the missions menu, as Discord's and Slack's phone apps keep the open
// chat beside their list (the human, 12-13: "the mission list ... more like a menu, an overlay"); a swipe or a tap
// on the chat brings it back (shut). On from the brief it pages to the next mission, which comes in from the side.
// On a panel (move, end), from the left the panel goes off; the other way only gives a little. The chat moves by
// its transform only, written straight to the element: no render while the finger moves (skills animate and
// animation-performance: composite-only, ease-out, interruptible). A vertical move is the scroll's, never a swipe.

/** Where a touch began, and what it is so far; pane: the chat it slides over the brief, if it does. */
type Touch = {
  x: number;
  y: number;
  t: number;
  axis: "x" | "y" | null;
  dx: number;
  pane: HTMLElement | null;
};

/** A swipe counts past this share of the screen's width, or this fast (px a ms). */
const far = 0.3;
const quick = 0.45;

/** The curve and time of the chat's move when the finger lifts. */
const settle = "transform 180ms cubic-bezier(0.23, 1, 0.32, 1)";

/** How much of the chat stays in sight at the right edge while the missions menu is open (px). */
const peek = 56;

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
          (!inner || inner === event.currentTarget || inner.contains(event.currentTarget)) &&
          !slides;
        clearTimeout(settling);
        touch =
          finger && event.touches.length === 1 && mine
            ? { x: finger.clientX, y: finger.clientY, t: event.timeStamp, axis: null, dx: 0, pane: null }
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
        // going back, the screen it goes back to shows under it (style.css)
        event.currentTarget.toggleAttribute("data-moved", shift > 0);
      },

      /**
       * On a phone, the chat over its brief (the human, 12-13: the detail "same style of animation" as the menu): a
       * finger toward `toward` (-1, left, from the chat; 1, right, from the brief; 0, neither) moves only the chat,
       * by its transform, the brief under it (the screen's [data-sliding] shows it). Says if it took the move; if not, drag has it.
       */
      slide: (event: TouchEvent<HTMLElement>, pane: HTMLElement | null, toward: number) => {
        const finger = event.touches[0];
        if (!touch || !finger || !pane) return false;

        const dx = finger.clientX - touch.x;
        const dy = finger.clientY - touch.y;
        const sideways = Math.abs(dx) > Math.abs(dy) * 1.5;
        touch.axis ??= Math.hypot(dx, dy) < 10 ? null : sideways ? "x" : "y";
        // sideways, and toward the side it may go (one key, so one test)
        if (`${touch.axis} ${Math.sign(dx)}` !== `x ${toward}`) return touch.pane !== null;

        touch.dx = dx;
        touch.pane = pane;
        pane.style.transition = "none";
        pane.style.transform = `translate3d(${dx}px, 0, 0)`;
        event.currentTarget.toggleAttribute("data-sliding", true);
        return true;
      },

      /**
       * The finger lifts after a slide: past the line (or quick), `flip` runs and the chat goes on to rest aside (or
       * back), by its class's transition; short, it comes back. Says if it took the lift.
       */
      rest: (event: TouchEvent<HTMLElement>, flip: () => unknown) => {
        const done = touch;
        const pane = done?.pane;
        if (!done || !pane) return false;

        touch = null;
        const speed = done.dx / Math.max(event.timeStamp - done.t, 1);
        if (Math.abs(done.dx) > pane.clientWidth * far || Math.abs(speed) > quick) flip();
        pane.style.transition = "";
        pane.style.transform = "";
        clearTimeout(settling);
        const screen = event.currentTarget;
        settling = setTimeout(() => screen.toggleAttribute("data-sliding", false), 220);
        return true;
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
        // with the menu open, the chat moves from where it rests, at the right edge
        const base =
          Number(event.currentTarget.hasAttribute("data-menu")) *
          (event.currentTarget.clientWidth - peek);
        event.currentTarget.style.transition = "none";
        event.currentTarget.style.transform = `translate3d(${base + dx}px, 0, 0)`;
        event.currentTarget.toggleAttribute("data-moved", under && base + dx > 0);
      },

      /**
       * The finger lifts where back is the missions menu (the chat, or a brief with no chat). Shut, a swipe right past
       * the line opens it, the chat kept at the right edge; open, a swipe left past the line shuts it, any other keeps
       * it. Says if it took the lift; if not, page has it.
       */
      fold: (event: TouchEvent<HTMLElement>, menu: boolean) => {
        const done = touch;
        const screen = event.currentTarget;
        const open = screen.hasAttribute("data-menu");
        if (!done || done.axis !== "x") return false;
        if (!open && !(menu && done.dx > 0)) return false;

        touch = null;
        const speed = done.dx / Math.max(event.timeStamp - done.t, 1);
        const counts = Math.abs(done.dx) > screen.clientWidth * far || Math.abs(speed) > quick;
        const stays = counts ? done.dx > 0 : open;
        screen.style.transition = settle;
        screen.style.transform = `translate3d(${Number(stays) * (screen.clientWidth - peek)}px, 0, 0)`;
        screen.toggleAttribute("data-menu", stays);
        clearTimeout(settling);
        settling = setTimeout(() => screen.toggleAttribute("data-moved", stays), 180);
        return true;
      },

      /** The menu comes from a tap (the bar's menu button): the chat slides to rest at the right edge, the menu under it. */
      open: (screen: Element | null) => {
        if (!(screen instanceof HTMLElement) || screen.hasAttribute("data-menu")) return;

        screen.style.transition = settle;
        screen.style.transform = `translate3d(${screen.clientWidth - peek}px, 0, 0)`;
        screen.toggleAttribute("data-menu", true);
        screen.toggleAttribute("data-moved", true);
      },

      /**
       * On the open menu, a finger to the left takes the chat back with it, from where it rests at the right edge (the
       * human, 12-13: "the mission list menu, should have a swipe to return to the current chat"). To the right it stays.
       */
      pull: (event: TouchEvent<HTMLElement>, screen: HTMLElement) => {
        const finger = event.touches[0];
        if (!touch || !finger || !screen.hasAttribute("data-menu")) return;

        const dx = finger.clientX - touch.x;
        const dy = finger.clientY - touch.y;
        touch.axis ??= Math.hypot(dx, dy) < 10 ? null : Math.abs(dx) > Math.abs(dy) * 1.5 ? "x" : "y";
        if (touch.axis !== "x") return;

        touch.dx = dx;
        screen.style.transition = "none";
        screen.style.transform = `translate3d(${Math.max(0, screen.clientWidth - peek + Math.min(dx, 0))}px, 0, 0)`;
      },

      /** The finger lifts off the menu: past the line (or quick) to the left, the chat comes back; else it rests aside. */
      drop: (event: TouchEvent<HTMLElement>, screen: HTMLElement) => {
        const done = touch;
        touch = null;
        if (!done || done.axis !== "x" || !screen.hasAttribute("data-menu")) return;

        const speed = done.dx / Math.max(event.timeStamp - done.t, 1);
        const back = -done.dx > screen.clientWidth * far || -speed > quick;
        screen.style.transition = settle;
        screen.style.transform = back ? "" : `translate3d(${screen.clientWidth - peek}px, 0, 0)`;
        screen.toggleAttribute("data-menu", !back);
        clearTimeout(settling);
        settling = setTimeout(() => screen.toggleAttribute("data-moved", !back), 180);
      },

      /** The menu goes: the chat slides back over it, and the menu hides once it is covered. */
      shut: (screen: Element | null) => {
        if (!(screen instanceof HTMLElement) || !screen.hasAttribute("data-menu")) return;

        screen.style.transition = settle;
        screen.style.transform = "";
        screen.toggleAttribute("data-menu", false);
        clearTimeout(settling);
        settling = setTimeout(() => screen.toggleAttribute("data-moved", false), 180);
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
