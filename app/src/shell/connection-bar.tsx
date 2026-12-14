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
 * out has its own bar (frame.tsx). It does not move: nothing moves by itself (src/style.css).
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
          <AsOf at={now.since} />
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
          <AsOf at={now.since} />
        </Line>
      );
    case "paseo":
      return <Line kind="paseo">Mission is up, but Paseo is out of reach; it keeps trying.</Line>;
  }
}

/** The line itself, as the update line's (update-banner.tsx). */
function Line({ kind, children, action }: { kind: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div
      role="status"
      data-connection={kind}
      className="flex shrink-0 items-center gap-3 border-b bg-card px-4 py-1 text-sm max-sm:px-3"
    >
      <RefreshCw className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1">{children}</span>
      {action}
    </div>
  );
}

/** A time of day, as the tab's locale writes it: 10:42. */
function Clock({ at }: { at: number }) {
  return (
    <time dateTime={new Date(at).toISOString()}>
      {new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
    </time>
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
