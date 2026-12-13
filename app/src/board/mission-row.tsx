import { Link } from "@tanstack/react-router";
import { useData } from "@tinkered/react";
import { cn } from "cn";
import { cloneElement, lazy, memo, Suspense } from "react";

import { agents } from "@/paseo/chat";

import type { Leg, Mission } from "./contract";
import { board } from "./index";
import { LegIcon } from "./road";

/** How long ago, short: 12m, 3h, 2d. Read when the row draws; nothing ticks. */
export function Age({ at }: { at: string }) {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(at)) / 60_000));
  const text =
    at === ""
      ? "-"
      : minutes < 60
        ? `${minutes}m`
        : minutes < 1440
          ? `${Math.round(minutes / 60)}h`
          : `${Math.round(minutes / 1440)}d`;
  return (
    <time className="shrink-0 text-right font-mono text-xs text-muted-foreground tabular-nums">
      {text}
    </time>
  );
}

// A line's own menu, held (row-menu.tsx): Base UI's ContextMenu is not start code; until it loads the line is plain.
const RowMenu = lazy(() => import("./row-menu").then((m) => ({ default: m.RowMenu })));

// Every leg by name on hover: the tooltip's code is not start code; until it loads the road shows without it.
const RoadPeek = lazy(() => import("./road-peek").then((m) => ({ default: m.RoadPeek })));

/** One leg as a station: its state's icon without a glyph, a dot (style.css: done and ask filled, now ringed); a cut leg a dash. */
export function Station({ leg }: { leg: Leg }) {
  return leg.state === "cut" ? (
    <span aria-hidden="true" className="h-px w-1.5 shrink-0 bg-leg-cut" />
  ) : (
    <LegIcon state={leg.state} bare className="size-1.5" />
  );
}

/** A row shows at most this many stations: a window that keeps the now leg in sight. */
const shown = 12;

/** The road's stations: one per leg, a window of them when it is long, that keeps the now leg in sight. */
function Stations({ mission }: { mission: Mission }) {
  const at = mission.legs.findIndex((leg) => leg.state === "now" || leg.state === "ask");
  const from = Math.max(
    0,
    Math.min((at < 0 ? mission.legs.length : at) - 8, mission.legs.length - shown),
  );
  return (
    <>
      {from > 0 ? (
        <span className="shrink-0 font-mono text-[10px] text-muted-foreground">…</span>
      ) : null}
      {mission.legs.slice(from, from + shown).map((leg) => (
        <Station key={leg.leg} leg={leg} />
      ))}
    </>
  );
}

/** The road: its stations; on hover, every leg by name. */
function Road({ mission }: { mission: Mission }) {
  const label = `Road: ${mission.legs.map((leg) => `${leg.leg} ${leg.state}`).join(", ")}`;
  return (
    <Suspense
      fallback={
        <span aria-label={label} className="flex h-full items-center gap-1.5 overflow-hidden">
          <Stations mission={mission} />
        </span>
      }
    >
      <RoadPeek mission={mission} label={label}>
        <Stations mission={mission} />
      </RoadPeek>
    </Suspense>
  );
}

/** The leg that matters and its line, as two cells of the row (one on a phone). */
function Focus({ mission, quiet }: { mission: Mission; quiet: boolean }) {
  const { leg, text, more } = mission.focus;
  return (
    <>
      <span className="truncate font-mono text-xs text-muted-foreground max-sm:hidden">{leg}</span>
      <span className={cn("flex min-w-0 items-baseline gap-2", quiet && "text-muted-foreground")}>
        <span className="max-w-[35%] shrink-0 truncate font-mono text-xs text-muted-foreground sm:hidden">
          {leg}
        </span>
        <span className="truncate">{text}</span>
        {more > 0 ? <span className="shrink-0 font-mono text-xs text-signal">+{more}</span> : null}
      </span>
    </>
  );
}

/** A lead's state as the colour of its dot; idle is a ring; at work it pings (style.css, as the working strip). */
const leadTone: Record<string, string> = {
  running: "working-ping",
  initializing: "bg-leg-now",
  error: "bg-destructive",
};

/** The lead's dot; with no lead, the room it takes, so the keys line up. */
function LeadDot({ status }: { status: string }) {
  if (status === "") return <span className="size-1.5 shrink-0" />;

  return (
    <span
      aria-label={`Lead ${status}`}
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        leadTone[status] ?? "ring-1 ring-muted-foreground ring-inset",
      )}
    />
  );
}

/** A key's link covers its whole line, so a tap anywhere on the line takes it (the human, 12-13: "the hit from mission item goes to the whole line"). */
const whole = "truncate after:absolute after:inset-0 hover:underline";

/**
 * The mission's key, a link that opens its sheet (in the menu, its screen), after its lead's state as a dot. Its
 * lead is the agent labelled as this mission's lead, the newest first. Paseo down: no dot.
 */
function Key({
  project,
  slug,
  quiet,
  chat,
}: {
  project: string;
  slug: string;
  quiet: boolean;
  chat: boolean;
}) {
  const lead = useData(agents, (list) => {
    const one = list.find(
      (agent) =>
        agent.labels.role === "lead" &&
        agent.labels.project === project &&
        agent.labels.mission === slug &&
        agent.status !== "closed",
    );
    return one ? `${one.id} ${one.status}` : "";
  });
  const [id = "", status = ""] = lead.split(" ");
  const name = (
    <>
      <span className="text-muted-foreground">{project}/</span>
      <span className={cn("font-medium", quiet && "font-normal")}>{slug}</span>
    </>
  );

  return (
    <span className={cn("flex min-w-0 items-center gap-2", quiet && "text-muted-foreground")}>
      <LeadDot status={status} />
      {chat ? (
        <Link to="/m/$project/$slug" params={{ project, slug }} className={whole}>
          {name}
        </Link>
      ) : (
        <Link to="/missions" search={{ m: `${project}/${slug}` }} className={whole}>
          {name}
        </Link>
      )}
    </span>
  );
}

/** rule: a hairline of ink above it; chat: its line opens the mission's screen, not its sheet (the missions menu). */
type RowProps = { project: string; slug: string; rule: boolean; chat?: boolean };

/**
 * One mission in the list: its key, its road, the leg that matters, its line, its age. One line of
 * 40 px; two lines on a phone. It reads its own mission, so it draws again only when that changes.
 */
export const MissionRow = memo(function MissionRow({
  project,
  slug,
  rule,
  chat = false,
}: RowProps) {
  const mission = useData(board.live.missions.of({ project, slug }));
  if (!mission) return null;

  const quiet = mission.state !== "ask" && mission.state !== "now";
  const row = (
    <li
      data-mission={`${project}/${slug}`}
      className={cn(
        // held, the line's own menu opens (row-menu.tsx): not the phone's menu for a link, nor a selection
        "[-webkit-touch-callout:none] max-sm:select-none",
        "relative grid items-center gap-x-4 border-b px-6 text-sm [contain-intrinsic-size:auto_2.5rem] [content-visibility:auto] hover:bg-muted/60",
        "h-10 grid-cols-[13rem_9rem_7rem_minmax(0,1fr)_3rem]",
        "max-sm:h-auto max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:gap-y-1 max-sm:px-4 max-sm:py-2.5",
        rule && "border-t border-t-foreground",
        // the open one (its link is the page the router shows: aria-current): in the menu, where the chat's edge goes back to
        "has-[a[aria-current=page]]:bg-muted has-[a[aria-current=page]]:shadow-[inset_2px_0_0_var(--foreground)]",
      )}
    />
  );
  const cells = (
    <>
      <Key project={project} slug={slug} quiet={quiet} chat={chat} />
      {/* over the line's link on a wide screen, so the road keeps its hover; a phone has none */}
      <span className="h-full min-w-0 overflow-hidden sm:relative sm:z-10 max-sm:h-4 max-sm:max-w-[45vw] max-sm:justify-self-end">
        <Road mission={mission} />
      </span>
      <Focus mission={mission} quiet={quiet} />
      <Age at={mission.last} />
    </>
  );
  return (
    <Suspense fallback={cloneElement(row, undefined, cells)}>
      <RowMenu project={project} slug={slug} row={row}>
        {cells}
      </RowMenu>
    </Suspense>
  );
});
