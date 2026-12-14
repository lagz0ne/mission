import { useData, useRun } from "@tinkered/react";
import { RefreshCw } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";

import { connection } from "./connection";

/** What the probe found of Mission's server while the link is down (src/shell/connection.ts). */
const server = {
  unknown: "",
  down: "Mission's server does not answer. ",
  trouble: "The app loads, but the live link fails: Mission's server has trouble. ",
} as const;

/**
 * A thin line over the screen while the link to Mission is not well (src/shell/connection.ts): what is wrong, what
 * Mission does about it, and how old the data on screen is (the human, for a wait: "expose the underneath logic ... so
 * user knows what to expect"). "Back" for a moment after. Nothing while all is well, and nothing for a blip. Signed
 * out has its own bar (frame.tsx). It does not move the page: it lies over the screen, under the screen's own bar (so
 * no control of that bar is under it) and over the top of what scrolls, as a snackbar or Google Docs' "Trying to
 * connect" does; it has one height whatever it says (long words scroll inside it), and its icon and button stay put.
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
 * The line itself: over the screen, from under the tallest screen bar (the missions menu's, 3 rem on a phone), one
 * height for every kind: three whole lines of text, four of a phone's smaller text; more scroll inside it. The icon
 * and the button sit at its top, so new words move neither.
 */
function Line({
  kind,
  children,
  action,
}: {
  kind: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      role="status"
      data-connection={kind}
      className="absolute inset-x-2 top-[3.25rem] z-30 mx-auto flex h-[4.75rem] max-w-2xl items-start gap-3 rounded-md border bg-card px-3 py-2 text-sm shadow-md max-sm:h-20 max-sm:text-xs"
    >
      <RefreshCw className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="h-full min-w-0 flex-1 overflow-y-auto">{children}</span>
      {action}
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
