import { useRouter } from "@tanstack/react-router";
import { resource } from "@tinkered/core";
import { useData, useResource } from "@tinkered/react";
import { lazy, Suspense, type ReactNode } from "react";

import { board } from "@/board";
import { bridge } from "@/paseo/bridge";
import { MovePanel } from "@/paseo/move-panel";
import { PluginToasts } from "@/paseo/slots";

import { BackSwipe } from "./back-swipe";
import { connection } from "./connection";
import { ConnectionBar } from "./connection-bar";
import { Desk } from "./keys";
import { LeadNoteBar } from "./lead-note-bar";
import { PhonePlaces, Rail } from "./rail";
import { palette, switchType } from "./state";
import { UpdateBanner } from "./update-banner";

// The palette (cmdk and its dialog) is not start code: its file loads on the first ⌘K (skill core/performance).
const Palette = lazy(() => import("./palette").then((m) => ({ default: m.Palette })));

/** The strip under a phone's status bar, and installed, a hairline under it (see Frame). */
export const topStrip =
  "h-[env(safe-area-inset-top)] shrink-0 bg-card [@media(display-mode:standalone)]:border-b";

/** The fields the dock goes for: a chat's box, a terminal (xterm's own hidden field) and its paste box. */
const typing =
  "[data-composer] textarea, [data-terminal-screen] textarea, [data-terminal-paste] textarea";

/** Capture the height before a soft keyboard starts to rise. The dock gives up exactly
 *  the space the keyboard takes, so the composer stays put until the keyboard reaches it.
 *  A hardware keyboard does not change the viewport, so it keeps the dock. */
const dock = resource({
  label: "shell.dock",
  factory: () => (frame: HTMLDivElement | null) => {
    if (!frame) return;
    let width = 0;

    const focus = (event: FocusEvent) => {
      if (!(event.target instanceof Element) || !event.target.matches(typing)) return;
      if (!matchMedia("(width < 40rem)").matches || width) return;
      width = frame.clientWidth;
      frame.style.setProperty("--dock-rest", frame.getBoundingClientRect().height + "px");
    };

    const clear = () => {
      width = 0;
      frame.style.removeProperty("--dock-rest");
    };
    const size = new ResizeObserver(() => {
      if (width && frame.clientWidth !== width) clear();
    });

    // Blur can precede the viewport growing back. Keep tracking it through the closing animation.
    let timer = 0;
    const blur = () => {
      if (!width) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!document.activeElement?.matches(typing)) clear();
      }, 350);
    };

    // A snapshot must yield to a new press or a scroll, including on the persistent bars.
    const interrupt = () => {
      if (!("activeViewTransition" in document)) return;
      const current = document.activeViewTransition;
      if (current instanceof ViewTransition && !current.types.has(switchType)) {
        current.skipTransition();
      }
    };
    const activity = new AbortController();
    for (const name of ["pointerdown", "wheel", "keydown", "touchmove"]) {
      frame.addEventListener(name, interrupt, {
        capture: true,
        passive: true,
        signal: activity.signal,
      });
    }
    document.addEventListener("visibilitychange", interrupt, { signal: activity.signal });

    frame.addEventListener("focusin", focus);
    frame.addEventListener("focusout", blur);
    size.observe(frame);

    return () => {
      window.clearTimeout(timer);
      activity.abort();
      frame.removeEventListener("focusin", focus);
      frame.removeEventListener("focusout", blur);
      size.disconnect();
    };
  },
});

// Snapshot the outgoing page only. Chromium removes a named view from hit testing
// until its transition ends, even when the snapshot itself ignores pointer events.
export function PagePane({ children }: { children: ReactNode }) {
  const router = useRouter();
  return (
    <main
      className="flex min-w-0 flex-1 flex-col overflow-x-clip"
      ref={(pane) => {
        if (!pane) return;
        const leave = router.subscribe("onBeforeNavigate", () =>
          pane.toggleAttribute("data-leaving", true),
        );
        const enter = router.subscribe("onBeforeRouteMount", () =>
          pane.removeAttribute("data-leaving"),
        );
        return () => {
          leave();
          enter();
        };
      }}
    >
      {children}
    </main>
  );
}

/**
 * The app frame: the Rail on desktop, the dock on a phone, the screen and the ⌘K palette. Installed on a phone that lets the page under its status bar, a strip of the bars' colour
 * keeps the screen below it (env(safe-area-inset-top) is 0 elsewhere). Installed, a hairline under that strip: the
 * window's title over the app has no line of its own, so the bars below looked cut off (the human, 12-14). A newer build on the server: a line on top
 * of the whole app, over the Rail and the screen, offers it (the human, 12-17: "docked on top"). A link to Mission that is not well: a small toast over the screen says what is wrong, its tip what Mission
 * does (connection-bar.tsx).
 */
export function Frame({ children }: { children: ReactNode }) {
  const open = useData(palette);
  const watchDock = useResource(dock);
  return (
    <Desk>
      <div
        ref={watchDock}
        data-frame
        // It holds and cuts what it draws: a label for screen readers (sr-only) in a long list is absolute, so without
        // this it stood far under the screen, and the page scrolled with the dock on it (the human, 12-28).
        className="group/frame relative flex h-[var(--app-h,100dvh)] flex-col overflow-clip bg-background text-foreground"
      >
        <div aria-hidden data-top-strip className={topStrip} />
        {/* the update line, docked on top of the whole app: over the Rail and the screen, under the phone's strip */}
        <UpdateBanner />
        <div className="flex min-h-0 flex-1">
          <Rail />
          <PagePane>
            {/* the connection toast's row, of no height, at the screen's top: the toast lies over the screen */}
            <ConnectionBar />
            <LeadNoteBar />
            <BackSwipe>{children}</BackSwipe>
          </PagePane>
        </div>
        <PhonePlaces />
      </div>
      {open ? (
        <Suspense fallback={null}>
          <Palette />
        </Suspense>
      ) : null}
      <PluginToasts />
      <MovePanel />
      <SignedOut />
    </Desk>
  );
}

/**
 * The server refused the socket: the session ran out (src/gate.server.ts). Behind a sign-in proxy the socket only
 * fails, so the worker's probe tells it (src/shell/connection.ts). One link to sign in again.
 */
function SignedOut() {
  const boardOut = useData(board.live.faults, (all) =>
    Object.values(all).some((one) => one?.fault === "refused"),
  );
  const paseoOut = useData(bridge.live.faults, (all) =>
    Object.values(all).some((one) => one?.fault === "refused"),
  );
  const probedOut = useData(connection.status, (now) => now.kind === "signed-out");
  if (!boardOut && !paseoOut && !probedOut) return null;

  return (
    <div
      role="alert"
      className="fixed inset-x-0 top-0 z-50 flex items-center justify-center gap-3 bg-foreground pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 text-sm text-background"
    >
      Signed out.
      <a href="/login" rel="external" className="font-semibold underline">
        Sign in
      </a>
    </div>
  );
}
