import { resource } from "@tinkered/core";
import type { TouchEvent } from "react";

// A deep link has no previous app entry. The back arrow and a swipe take the same
// route, replacing the entry so another Back cannot lead straight back to the detail.
const parents = [
  { prefix: "/settings/", to: "/settings", name: "settings" },
  { prefix: "/hosts/", to: "/settings", name: "settings" },
  { prefix: "/workspaces/", to: "/workspaces", name: "workspaces" },
  { prefix: "/agents/", to: "/agents", name: "agents" },
  { prefix: "/terminals/", to: "/terminals", name: "terminals" },
  { prefix: "/chats/", to: "/chats", name: "chats" },
  { prefix: "/accounts/", to: "/accounts", name: "accounts" },
  { prefix: "/harnesses/", to: "/harnesses", name: "harnesses" },
  { prefix: "/", to: "/", name: "missions" },
] as const;

// Swipes on a phone. On a mission's screen (drag, page, fold) the screen follows the finger either way. Back from the
// chat (fold) it stops at the right edge over the missions menu, as Discord's and Slack's phone apps keep the open
// chat beside their list (the human, 12-13: "the mission list ... more like a menu, an overlay"); a swipe or a tap
// on the chat, or a swipe left on the menu, brings it back (shut, pull, drop). On from the brief nothing comes: a
// mission is left by the menu (spring).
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

/** A finger that may shut the panel over the message box (away): where it began, and how far it went aside (0: not yet). */
type Away = { x: number; y: number; t: number; dx: number };

/** A swipe counts past this share of the screen's width, or this fast (px a ms). */
const far = 0.3;
const quick = 0.45;

/** The curve and time of the chat's move when the finger lifts. */
const settle = "transform 180ms cubic-bezier(0.23, 1, 0.32, 1)";

/** How much of the chat stays in sight at the right edge while the missions menu is open (px). */
const peek = 56;

/** Parts of a chat that scroll or take text sideways, or lie over it: a swipe never starts there. */
const own =
  "pre, table, input, textarea, select, [contenteditable=true], [role=slider], [data-no-swipe], [role=dialog], [role=menu], [aria-modal=true]";

/**
 * A part between the finger and the surface that scrolls sideways (a carousel of pictures, a wide table) keeps the move,
 * as a pager leaves a child that can scroll that way (Android's ViewPager.canScroll).
 */
const scrollsAside = resource({
  label: "chats.scrollsAside",
  factory: () => (path: readonly EventTarget[]) =>
    path.some(
      (one) =>
        one instanceof Element &&
        one.scrollWidth > one.clientWidth &&
        /auto|scroll/.test(getComputedStyle(one).overflowX),
    ),
});

export const swipe = resource({
  label: "chats.swipe",
  depends: { scrollsAside },
  factory: ({ scrollsAside }) => {
    let touch: Touch | null = null;
    // it lives here: the panel draws again while a finger is on it, as its chat streams
    let away: Away | null = null;
    // the chat came back after a short swipe: the list under it hides once it covers it again
    let settling: ReturnType<typeof setTimeout> | undefined;
    // A phone set to reduce motion: style.css holds [data-swipe] still, and back goes at once.
    const still = matchMedia("(prefers-reduced-motion: reduce)");

    // one pane for each touch: a move another pane took stays with it
    const free = (pane: HTMLElement | null): pane is HTMLElement =>
      pane !== null && (touch?.pane ?? pane) === pane;

    const afterBackSlide = (back: () => void) => setTimeout(back, still.matches ? 0 : 160);

    // A chat can stay mounted offscreen. Release its message or find field on a committed
    // move, letting the dock follow the keyboard through the viewport resize.
    const chatField = "[data-composer] textarea:focus, [data-find] input:focus";

    const settleMenu = (screen: HTMLElement, open: boolean) => {
      clearTimeout(settling);
      screen.removeAttribute("data-sliding");
      if (open) screen.querySelector<HTMLElement>(chatField)?.blur();

      screen.style.transition = settle;
      screen.style.transform = `translate3d(${Number(open) * (screen.clientWidth - peek)}px, 0, 0)`;
      screen.toggleAttribute("data-menu", open);
    };

    // The OS can take a gesture (including the native edge swipe). Leave the
    // page at its origin, or at the existing menu position, without navigating.
    const cancel = (node: HTMLElement) => {
      const done = touch;
      touch = null;
      if (done?.axis !== "x") return;

      const screen = node.hasAttribute("data-under") ? node.nextElementSibling : node;
      if (!(screen instanceof HTMLElement)) return;

      if (done.pane) {
        done.pane.style.transition = "";
        done.pane.style.transform = "";
        done.pane.removeAttribute("data-sliding");
      }

      const open = screen.hasAttribute("data-menu");
      screen.style.transition = settle;
      screen.style.transform = open ? `translate3d(${screen.clientWidth - peek}px, 0, 0)` : "";

      screen.toggleAttribute("data-moved", open);
      screen.removeAttribute("data-sliding");
    };

    // A working chip or archived doer can disappear mid-drag. The last event goes
    // to the original target, but no longer bubbles to the strip.
    const watchTarget = ({ target, currentTarget }: TouchEvent<HTMLElement>) => {
      const started = touch;
      if (!started || !(target instanceof Element)) return;

      const finish = () => {
        target.removeEventListener("touchend", finish);
        target.removeEventListener("touchcancel", finish);
        if (touch === started && !target.isConnected) cancel(currentTarget);
      };
      target.addEventListener("touchend", finish);
      target.addEventListener("touchcancel", finish);
    };

    // A reversal stays with the same pane, but cannot count the old distance.
    const distance = (dx: number, toward: number) => {
      if (touch?.axis !== "x") return null;
      if (Math.sign(dx) === toward && toward !== 0) return dx;
      return touch.pane ? 0 : null;
    };

    return {
      /**
       * While a panel shows over the message box, a swipe right anywhere on the screen shuts it, and moves nothing else:
       * the screen under it hears nothing of the move. Not with the missions menu open, and not from a part that scrolls
       * or takes text sideways. Gives what ends it.
       */
      away: (screen: HTMLElement, shut: () => void) => {
        const left = new AbortController();
        const how = { capture: true, passive: true, signal: left.signal } as const;

        const begin = (event: globalThis.TouchEvent) => {
          const [finger] = event.touches;
          const path = event.composedPath();
          const inner = event.target instanceof Element ? event.target.closest(own) : null;
          const free =
            event.touches.length === 1 &&
            !screen.hasAttribute("data-menu") &&
            !(inner && screen.contains(inner)) &&
            !scrollsAside(path.slice(0, path.indexOf(screen)));

          away =
            finger && free
              ? { x: finger.clientX, y: finger.clientY, t: event.timeStamp, dx: 0 }
              : null;
        };

        const move = (event: globalThis.TouchEvent) => {
          const [finger] = event.touches;
          if (!away || !finger) return;

          const dx = finger.clientX - away.x;
          const dy = finger.clientY - away.y;
          if (away.dx === 0) {
            if (Math.hypot(dx, dy) < 10) return;
            if (dx <= Math.abs(dy) * 1.5) {
              away = null;
              return;
            }
          }

          event.stopPropagation();
          // dragged back past where it began, it counts for nothing
          away.dx = Math.max(dx, 1);
        };

        const end = (event: globalThis.TouchEvent) => {
          const done = away;
          away = null;
          if (!done || event.type === "touchcancel") return;

          const speed = done.dx / Math.max(event.timeStamp - done.t, 1);
          if (done.dx > screen.clientWidth * far || speed > quick) shut();
        };

        screen.addEventListener("touchstart", begin, how);
        screen.addEventListener("touchmove", move, how);
        screen.addEventListener("touchend", end, how);
        screen.addEventListener("touchcancel", end, how);
        return () => left.abort();
      },
      target(path: string, server?: string, home: "missions" | "chats" = "missions") {
        if (server && path.startsWith("/hosts/") && path.includes("/a/")) {
          return { to: "/hosts/$server", params: { server }, name: "host" } as const;
        }

        const parent = parents.find((item) => path.startsWith(item.prefix));
        if (home === "chats") return { to: "/chats", name: "chats" } as const;
        return parent ?? ({ to: "/", name: "missions" } as const);
      },
      cancel: (event: TouchEvent<HTMLElement>) => cancel(event.currentTarget),
      begin: (event: TouchEvent<HTMLElement>) => {
        const finger = event.touches[0];
        if (event.touches.length !== 1) return cancel(event.currentTarget);
        const inner = event.target instanceof Element ? event.target.closest(own) : null;

        const path = event.nativeEvent.composedPath();
        const slides = scrollsAside(path.slice(0, path.indexOf(event.currentTarget)));

        // a part inside the surface that scrolls or takes text is not a swipe; a dialog the surface is itself is
        const mine =
          (!inner || inner === event.currentTarget || inner.contains(event.currentTarget)) &&
          !slides;
        clearTimeout(settling);
        touch =
          finger && mine
            ? {
                x: finger.clientX,
                y: finger.clientY,
                t: event.timeStamp,
                axis: null,
                dx: 0,
                pane: null,
              }
            : null;
        watchTarget(event);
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
        if (!touch || !finger || !free(pane)) return false;

        const dx = finger.clientX - touch.x;
        const dy = finger.clientY - touch.y;
        const sideways = Math.abs(dx) > Math.abs(dy) * 1.5;
        touch.axis ??= Math.hypot(dx, dy) < 10 ? null : sideways ? "x" : "y";
        const shift = distance(dx, toward);
        if (shift === null) return false;

        touch.dx = shift;
        touch.pane = pane;
        pane.style.transition = "none";
        pane.style.transform = `translate3d(${shift}px, 0, 0)`;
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
        if (Math.abs(done.dx) > pane.clientWidth * far || Math.abs(speed) > quick) {
          if (done.dx < 0) pane.querySelector<HTMLElement>(chatField)?.blur();
          flip();
        }
        pane.style.transition = "";
        pane.style.transform = "";
        clearTimeout(settling);
        const screen = event.currentTarget;
        settling = setTimeout(() => screen.toggleAttribute("data-sliding", false), 220);
        return true;
      },

      /**
       * The finger lifts after a slide of the pane it is on (a doer full screen over the lead's chat): past the line (or
       * quick) to the right, the pane goes off and `back` runs once it is out of sight; short, it comes back. Says if it
       * took the lift.
       */
      leave: (event: TouchEvent<HTMLElement>, back: () => unknown) => {
        const done = touch;
        const pane = event.currentTarget;
        if (!done || done.pane !== pane) return false;

        touch = null;
        const width = pane.clientWidth;
        const speed = done.dx / Math.max(event.timeStamp - done.t, 1);
        pane.style.transition = settle;
        if (done.dx <= width * far && speed <= quick) {
          pane.style.transform = "";
          setTimeout(() => pane.removeAttribute("data-sliding"), 180);
          return true;
        }

        pane.querySelector<HTMLElement>(chatField)?.blur();
        pane.style.transform = `translate3d(${width}px, 0, 0)`;
        afterBackSlide(() => {
          if (!pane.isConnected) return;
          // it goes once back is drawn; if it is still there then, it comes back in place
          void Promise.resolve(back()).finally(() =>
            requestAnimationFrame(() => {
              pane.style.transition = "none";
              pane.style.transform = "";
              pane.removeAttribute("data-sliding");
            }),
          );
        });
        return true;
      },

      /**
       * On a mission's screen: back, toward the menu (or with it open), the screen follows the finger, the menu under it
       * where `under`; the other way nothing comes (the human, 12-13: "The swiping from mission detail to next mission
       * should be removed"), so it gives only a little.
       */
      drag: (event: TouchEvent<HTMLElement>, under: boolean) => {
        const finger = event.touches[0];
        if (!touch || !finger) return;

        const dx = finger.clientX - touch.x;
        const dy = finger.clientY - touch.y;
        const sideways = Math.abs(dx) > Math.abs(dy) * 1.5;
        touch.axis ??= Math.hypot(dx, dy) < 10 ? null : sideways ? "x" : "y";
        if (touch.axis !== "x") return;

        touch.dx = dx;
        // with the menu open, the chat moves from where it rests, at the right edge, and follows the finger back; shut,
        // to the left it gives a quarter of the move (base is 0 then, so the larger of the two)
        const base =
          Number(event.currentTarget.hasAttribute("data-menu")) *
          (event.currentTarget.clientWidth - peek);
        const shift = Math.max(dx, dx / 4 - base);
        event.currentTarget.style.transition = "none";
        event.currentTarget.style.transform = `translate3d(${base + shift}px, 0, 0)`;
        event.currentTarget.toggleAttribute("data-moved", under && base + shift > 0);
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
        settleMenu(screen, stays);
        settling = setTimeout(() => screen.toggleAttribute("data-moved", stays), 180);
        return true;
      },

      /** The menu comes from a tap (the bar's menu button): the chat slides to rest at the right edge, the menu under it. */
      open: (screen: Element | null) => {
        if (!(screen instanceof HTMLElement) || screen.hasAttribute("data-menu")) return;

        settleMenu(screen, true);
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
        touch.axis ??=
          Math.hypot(dx, dy) < 10 ? null : Math.abs(dx) > Math.abs(dy) * 1.5 ? "x" : "y";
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
      shut: (screen: Element | null, slide = true) => {
        if (!(screen instanceof HTMLElement) || !screen.hasAttribute("data-menu")) return;

        screen.style.transition = slide ? settle : "none";
        screen.style.transform = "";
        screen.toggleAttribute("data-menu", false);
        clearTimeout(settling);
        if (slide) settling = setTimeout(() => screen.toggleAttribute("data-moved", false), 180);
        else screen.removeAttribute("data-moved");
      },

      /** The finger lifts after a move on a mission's screen that nothing else took: the screen comes back. */
      spring: (event: TouchEvent<HTMLElement>) => {
        const done = touch;
        touch = null;
        const screen = event.currentTarget;
        if (!done || done.axis !== "x") return;

        screen.style.transition = settle;
        screen.style.transform = "";
        clearTimeout(settling);
        settling = setTimeout(() => screen.toggleAttribute("data-moved", false), 180);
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
          chat.querySelector<HTMLElement>(chatField)?.blur();
          chat.style.transform = `translate3d(${width}px, 0, 0)`;
          afterBackSlide(() => {
            if (!chat.isConnected) return;
            back();
            // A search-only navigation can leave this very page mounted.
            chat.style.transform = "";
            chat.removeAttribute("data-moved");
          });
          return;
        }

        chat.style.transform = "";
        settling = setTimeout(() => chat.toggleAttribute("data-moved", false), 180);
        if (counts) detail();
      },
    };
  },
});
