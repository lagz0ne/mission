import { Link } from "@tanstack/react-router";
import { useData } from "@tinkered/react";
import { cn } from "cn";
import { memo } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { agents } from "@/paseo/chat";

import type { Leg, Mission } from "./contract";
import { board } from "./index";
import { legFill } from "./road";

/** How long ago, short: 12m, 3h, 2d. Read when the row draws; nothing ticks. */
function Age({ at }: { at: string }) {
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

/** One leg as a station: a dot in its state's colour; the now leg ringed, a cut leg a dash. */
function Station({ leg }: { leg: Leg }) {
  return leg.state === "cut" ? (
    <span aria-hidden="true" className="h-px w-1.5 shrink-0 bg-leg-cut" />
  ) : (
    <span
      aria-hidden="true"
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        legFill[leg.state],
        leg.state === "next" && "bg-transparent ring-1 ring-leg-next ring-inset",
        leg.state === "now" && "ring-1 ring-leg-now ring-offset-2 ring-offset-background",
      )}
    />
  );
}

/** A row shows at most this many stations: a window that keeps the now leg in sight. */
const shown = 12;

/** The road: a station per leg, a window of it when it is long; on hover, every leg by name. */
function Road({ mission }: { mission: Mission }) {
  const at = mission.legs.findIndex((leg) => leg.state === "now" || leg.state === "ask");
  const from = Math.max(
    0,
    Math.min((at < 0 ? mission.legs.length : at) - 8, mission.legs.length - shown),
  );
  const window = mission.legs.slice(from, from + shown);

  return (
    <Tooltip>
      <TooltipTrigger
        render={<span />}
        aria-label={`Road: ${mission.legs.map((leg) => `${leg.leg} ${leg.state}`).join(", ")}`}
        className="flex h-full items-center gap-1.5 overflow-hidden"
      >
        {from > 0 ? (
          <span className="shrink-0 font-mono text-[10px] text-muted-foreground">…</span>
        ) : null}
        {window.map((leg) => (
          <Station key={leg.leg} leg={leg} />
        ))}
      </TooltipTrigger>
      <TooltipContent align="start" className="max-h-96 overflow-y-auto p-2">
        <ol className="flex flex-col gap-1">
          {mission.legs.map((leg) => (
            <li key={leg.leg} className="flex items-center gap-2.5 font-mono text-xs">
              <Station leg={leg} />
              <span
                className={cn(
                  leg.state === "next" || leg.state === "cut" ? "text-muted-foreground" : "",
                )}
              >
                {leg.leg}
              </span>
            </li>
          ))}
        </ol>
      </TooltipContent>
    </Tooltip>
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

/** A lead's state as the colour of its dot; idle is a ring. */
const leadTone: Record<string, string> = {
  running: "bg-leg-now",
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

/**
 * The mission's key: its lead's state as a dot, and a link to its lead's chat while one is open in
 * Paseo. Its lead is the agent labelled as this mission's lead, the newest first. Paseo down: no
 * dot, no link.
 */
function Key({ project, slug, quiet }: { project: string; slug: string; quiet: boolean }) {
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
      {id ? (
        <Link to="/agents/$agent" params={{ agent: id }} className="truncate hover:underline">
          {name}
        </Link>
      ) : (
        <span className="truncate">{name}</span>
      )}
    </span>
  );
}

type RowProps = { project: string; slug: string; rule: boolean };

/**
 * One mission in the list: its key, its road, the leg that matters, its line, its age. One line of
 * 40 px; two lines on a phone. It reads its own mission, so it draws again only when that changes.
 */
export const MissionRow = memo(function MissionRow({ project, slug, rule }: RowProps) {
  const mission = useData(board.live.missions.of({ project, slug }));
  if (!mission) return null;

  const quiet = mission.state !== "ask" && mission.state !== "now";
  return (
    <li
      data-mission={`${project}/${slug}`}
      className={cn(
        "grid items-center gap-x-4 border-b px-6 text-sm [contain-intrinsic-size:auto_2.5rem] [content-visibility:auto] hover:bg-muted/60",
        "h-10 grid-cols-[13rem_9rem_7rem_minmax(0,1fr)_3rem]",
        "max-sm:h-auto max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:gap-y-1 max-sm:px-4 max-sm:py-2.5",
        rule && "border-t border-t-foreground",
      )}
    >
      <Key project={project} slug={slug} quiet={quiet} />
      <span className="h-full min-w-0 overflow-hidden max-sm:h-4 max-sm:max-w-[45vw] max-sm:justify-self-end">
        <Road mission={mission} />
      </span>
      <Focus mission={mission} quiet={quiet} />
      <Age at={mission.last} />
    </li>
  );
});
