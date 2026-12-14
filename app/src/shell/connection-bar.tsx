import { useData, useRun } from "@tinkered/react";
import { ChevronDown, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";

import { connection } from "./connection";

/** What the probe found of Mission's server while the link is down (src/shell/connection.ts). */
const server = {
  unknown: "",
  down: "Mission's server does not answer. ",
  trouble: "The app loads, but the live link fails: Mission's server has trouble. ",
} as const;

/** The bar's title for each kind. */
const titles = {
  back: "Back",
  offline: "Offline",
  reconnecting: "Reconnecting",
  paseo: "Paseo out of reach",
} as const;

/**
 * A small pill over the screen while the link to Mission is not well (src/shell/connection.ts): what is wrong in a
 * word, and Retry now; a tap on it opens what Mission does about it and how old the data on screen is (the human, for
 * a wait: "expose the underneath logic ... so user knows what to expect"). "Back" for a moment after. Nothing while
 * all is well, and nothing for a blip. Signed out has its own bar (frame.tsx). It does not move the page: it lies over
 * the screen, under the screen's own bar (and under the update line, frame.tsx), as a snackbar or Google Docs' "Trying
 * to connect" does; one line, one height whatever it says, and it takes clicks only on itself.
 */
export function ConnectionBar() {
  const now = useData(connection.status);
  const retry = useRun(connection.retry);

  switch (now.kind) {
    case "well":
    case "signed-out":
      return null;
    case "back":
      return <Line kind="back">Back. The data is live again.</Line>;
    case "offline":
      return (
        <Line kind="offline">
          Offline. Mission reconnects when the network is back.
          {now.since === null ? null : <AsOf at={now.since} />}
        </Line>
      );
    case "reconnecting":
      return (
        <Line
          kind="reconnecting"
          action={
            <Button size="sm" disabled={retry.status === "pending"} onClick={() => retry.run()}>
              Retry now
            </Button>
          }
        >
          Reconnecting to Mission since <Clock at={now.since} />. {server[now.server]}
          {"It tries again at least every 5 s."}
          <NextCheck at={now.next} />
          <AsOf at={now.since} />
        </Line>
      );
    case "paseo":
      return <Line kind="paseo">Mission is up, but Paseo is out of reach; it keeps trying.</Line>;
  }
}

/**
 * The pill itself: centred over the screen, under its bar (the tallest, the missions menu's, is 3 rem on a phone),
 * clear of the notch's sides; one line, of one width and one height, so a new title moves nothing. Its long words
 * open under it (a native details: no state), over the screen. Only the pill takes clicks: the row around it lets
 * them through.
 */
function Line({
  kind,
  children,
  action,
}: {
  kind: keyof typeof titles;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      data-connection-wrap
      className="pointer-events-none absolute top-[3.25rem] right-[max(0.5rem,env(safe-area-inset-right))] left-[max(0.5rem,env(safe-area-inset-left))] z-30 flex justify-center"
    >
      <div
        role="status"
        data-connection={kind}
        className="pointer-events-auto flex w-72 max-w-full items-start rounded-md border bg-card text-sm shadow-md"
      >
        <details className="group min-w-0 flex-1">
          <summary className="flex h-8 cursor-pointer list-none items-center gap-2 pr-2 pl-3 [&::-webkit-details-marker]:hidden">
            <RefreshCw className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1 truncate font-medium">{titles[kind]}</span>
            <ChevronDown
              className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
              aria-hidden
            />
          </summary>
          <p data-connection-text className="px-3 pb-2 text-xs text-muted-foreground">
            {children}
          </p>
        </details>
        {/* the slot for Retry now, there for every kind: a button that comes moves nothing */}
        <div className="flex h-8 w-24 shrink-0 items-center justify-end pr-1">{action}</div>
      </div>
    </div>
  );
}

/** A time of day, as the tab's locale writes it: 10:42, or 10:42:30 with its seconds. */
function Clock({ at, seconds }: { at: number; seconds?: boolean }) {
  return (
    <time dateTime={new Date(at).toISOString()}>
      {new Date(at).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
        second: seconds ? "2-digit" : undefined,
      })}
    </time>
  );
}

/** When the worker checks the server next; none before its first check (it runs at once). */
function NextCheck({ at }: { at: number }) {
  if (!Number.isFinite(at)) return null;
  return (
    <>
      {" "}
      Next server check at <Clock at={at} seconds />.
    </>
  );
}

/** How old the data on screen is: the time the link last held. */
function AsOf({ at }: { at: number }) {
  return (
    <>
      {" "}
      The data on screen is as of <Clock at={at} />.
    </>
  );
}
