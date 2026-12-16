import { useData, useRun } from "@tinkered/react";
import { cn } from "cn";
import { Check, Loader2, Unplug, WifiOff, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { connection, type Status } from "./connection";

/** What the probe found of Mission's server while the link is down (src/shell/connection.ts). */
const server = {
  unknown: "",
  down: "Mission's server does not answer. ",
  trouble: "The app loads, but the live link fails: Mission's server has trouble. ",
} as const;

/** What a screen reader hears of each kind; nothing while all is well, or signed out (its own bar). */
const spoken = {
  well: "",
  "signed-out": "",
  back: "Back online",
  offline: "Offline",
  reconnecting: "Reconnecting",
  paseo: "Paseo out of reach",
} as const;

/**
 * A small toast while the link to Mission is not well (src/shell/connection.ts), as Sonner's or Linear's: one line, what
 * is wrong in a word, with a quiet icon; Retry now as a small text button while it reconnects (it asks the worker's
 * probe at once, connection.retry). Its long words (what Mission does, how old the data on screen is: the human, for a
 * wait, "expose the underneath logic ... so user knows what to expect") are its tip. "Back online" for 2 s after, and it
 * fades on its way. Nothing while all is well, and nothing for a blip. Signed out has its own bar (frame.tsx). The
 * human, 12-16: "the reconnecting panel block is quite funny ... shoudn't be a select ... should be a very refined toast".
 * It lies over the page, fixed: bottom right on a wide screen, under the screen's bar on a phone (the composer is at the
 * bottom there); it moves nothing, and takes clicks only on itself.
 */
export function ConnectionBar() {
  const now = useData(connection.status);
  return (
    <>
      {/* what a screen reader hears: from a region there all the time, so a change is read */}
      <span role="status" className="sr-only">
        {spoken[now.kind]}
      </span>
      <Toast now={now} />
    </>
  );
}

/** The toast for what the bar says now; nothing while all is well or signed out. */
function Toast({ now }: { now: Status }) {
  switch (now.kind) {
    case "well":
    case "signed-out":
      return null;
    case "back":
      return (
        <Line kind="back" icon={Check} title="Back online" detail="Back. The data is live again." />
      );
    case "offline":
      return (
        <Line
          kind="offline"
          icon={WifiOff}
          title="Offline"
          detail={`Offline. Mission reconnects when the network is back.${now.since === null ? "" : asOf(now.since)}`}
        />
      );
    case "reconnecting":
      return <Reconnecting now={now} />;
    case "paseo":
      return (
        <Line
          kind="paseo"
          icon={Unplug}
          title="Paseo out of reach"
          detail="Mission is up, but Paseo is out of reach; it keeps trying."
        />
      );
  }
}

/** Reconnecting: a quiet spinner, its words, and Retry now. */
function Reconnecting({ now }: { now: Extract<Status, { kind: "reconnecting" }> }) {
  const retry = useRun(connection.retry);
  const detail =
    `Reconnecting to Mission since ${clock(now.since)}. ${server[now.server]}It tries again at least every 5 s.` +
    `${nextCheck(now.next)}${asOf(now.since)}`;
  return (
    <Line kind="reconnecting" icon={Loader2} title="Reconnecting…" detail={detail}>
      <button
        type="button"
        disabled={retry.status === "pending"}
        onClick={() => retry.run()}
        className="h-6 cursor-pointer rounded px-2 font-medium text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        Retry now
      </button>
    </Line>
  );
}

/** How each kind's icon looks: muted; the reconnecting one turns (none for a phone set to reduce motion). */
const icons = {
  back: "",
  offline: "",
  reconnecting: "animate-spin motion-reduce:animate-none",
  paseo: "",
} as const;

/**
 * The toast itself: one line of one height, its words in the theme's small type, the long ones as its tip. Back fades
 * out over its last half second (tw-animate-css), so it does not blink away.
 */
function Line({
  kind,
  icon: Icon,
  title,
  detail,
  children,
}: {
  kind: keyof typeof icons;
  icon: LucideIcon;
  title: string;
  detail: string;
  children?: ReactNode;
}) {
  return (
    <div
      data-connection-wrap
      className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+3.25rem)] z-40 flex justify-center px-2 sm:inset-x-auto sm:top-auto sm:right-[max(1rem,env(safe-area-inset-right))] sm:bottom-[max(1rem,env(safe-area-inset-bottom))] sm:px-0"
    >
      <div
        data-connection={kind}
        title={detail}
        className={cn(
          "pointer-events-auto flex h-8 max-w-full items-center gap-2 rounded-md border bg-popover pl-3 text-xs text-popover-foreground shadow-md",
          children ? "pr-1" : "pr-3",
          kind === "back" && "animate-out fade-out fill-mode-forwards delay-1500 duration-500",
        )}
      >
        <Icon className={cn("size-3.5 shrink-0 text-muted-foreground", icons[kind])} aria-hidden />
        <span data-connection-title className="truncate font-medium">
          {title}
        </span>
        {children}
      </div>
    </div>
  );
}

/** A time of day, as the tab's locale writes it: 10:42, or 10:42:30 with its seconds. */
const clock = (at: number, seconds = false) =>
  new Date(at).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
    second: seconds ? "2-digit" : undefined,
  });

/** When the worker checks the server next; none before its first check (it runs at once). */
const nextCheck = (at: number) =>
  Number.isFinite(at) ? ` Next server check at ${clock(at, true)}.` : "";

/** How old the data on screen is: the time the link last held. */
const asOf = (at: number) => ` The data on screen is as of ${clock(at)}.`;
