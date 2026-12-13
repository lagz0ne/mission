import { useRouterState } from "@tanstack/react-router";
import { useData } from "@tinkered/react";
import { lazy, Suspense, type ReactNode } from "react";

import { board } from "@/board";
import { bridge } from "@/paseo/bridge";
import { PluginToasts } from "@/paseo/slots";

import { Rail } from "./rail";
import { palette } from "./state";

// The palette (cmdk and its dialog) is not start code: its file loads on the first ⌘K (skill core/performance).
const Palette = lazy(() => import("./palette").then((m) => ({ default: m.Palette })));

/** A chat's path: a mission's, or one agent's (not the agents' list or the archived ones). */
const chatPath = /^\/(m\/|agents\/(?!archived\/?$)[^/]+)/;

/**
 * The app frame: the Rail (the bottom bar on a phone), the screen, and the ⌘K palette while it is open. On a phone a
 * chat takes the whole screen, as chat apps do: no bottom bar; a swipe or the bar's menu button opens the missions.
 */
export function Frame({ children }: { children: ReactNode }) {
  const open = useData(palette);
  const chat = useRouterState({ select: (state) => chatPath.test(state.location.pathname) });
  return (
    <>
      <div className="flex h-[var(--app-h,100dvh)] bg-background text-foreground">
        <Rail chat={chat} />
        <main
          className={`flex min-w-0 flex-1 flex-col overflow-x-clip ${chat ? "" : "max-sm:pb-[45px]"}`}
        >
          {children}
        </main>
      </div>
      {open ? (
        <Suspense fallback={null}>
          <Palette />
        </Suspense>
      ) : null}
      <PluginToasts />
      <SignedOut />
    </>
  );
}

/** The server refused the socket: the session ran out (src/gate.server.ts). One link to sign in again. */
function SignedOut() {
  const boardOut = useData(board.live.faults, (all) =>
    Object.values(all).some((one) => one?.fault === "refused"),
  );
  const paseoOut = useData(bridge.live.faults, (all) =>
    Object.values(all).some((one) => one?.fault === "refused"),
  );
  if (!boardOut && !paseoOut) return null;

  return (
    <div
      role="alert"
      className="fixed inset-x-0 top-0 z-50 flex items-center justify-center gap-3 bg-foreground py-2 text-sm text-background"
    >
      Signed out.
      <a href="/login" rel="external" className="font-semibold underline">
        Sign in
      </a>
    </div>
  );
}
