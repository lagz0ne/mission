import { Link } from "@tanstack/react-router";
import { useData, useResource } from "@tinkered/react";
import { cn } from "cn";
import { CircleAlert, GitCommitVertical } from "lucide-react";
import { lazy, memo, Suspense, type ComponentType, type ReactNode } from "react";

import { LongRun } from "@/components/long-run";
import { Tip } from "@/components/tip";
import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import { doerOf } from "@/paseo/doer-of";
import { offDay } from "@/paseo/far";
import { leadOf } from "@/paseo/lead-of";
import { menuRowTall } from "@/shell/menu-row";
import { selectedRow } from "@/shell/selected";

import { answerSays, unsent } from "./answered";
import type { Leg, Mission } from "./contract";
import { board } from "./index";
import { permissionWaits } from "./order";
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

// Only a lead waiting in a terminal needs the terminal list and name code.
const TermName = lazy(() => import("@/terms/term-label").then((m) => ({ default: m.TermName })));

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

/** On phones a count leaves space for the mission name and host. */
function RoadCount({ mission }: { mission: Mission }) {
  const done = mission.legs.filter((leg) => leg.state === "done").length;
  const total = mission.legs.filter((leg) => leg.state !== "cut").length;
  return (
    <span
      data-progress
      aria-label={`${done} of ${total} legs done`}
      className="block font-mono text-[11px] text-muted-foreground tabular-nums sm:hidden"
    >
      {done}/{total}
    </span>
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

/** The leg that matters and its line, in one cell. */
function Focus({ mission, quiet }: { mission: Mission; quiet: boolean }) {
  const { leg, text, more } = mission.focus;
  return (
    <>
      {/* a line's height with no line said, so every row is one height */}
      <span
        className={cn(
          "flex min-h-5 min-w-0 items-baseline gap-2",
          quiet && "text-muted-foreground",
        )}
      >
        {/* alone, a line's height, so it sits as its age does; beside its line, on that line's baseline */}
        <span
          className={cn(
            "max-w-[35%] shrink-0 truncate font-mono text-xs text-muted-foreground",
            text === "" && "leading-5",
          )}
        >
          {leg}
        </span>
        <span className="truncate">{text}</span>
        {more > 0 ? (
          <span className="shrink-0 font-mono text-xs text-signal-text">+{more}</span>
        ) : null}
      </span>
    </>
  );
}

/**
 * A mission's state and its lead's, by its slug's colour and weight, not a dot (the human, 12-16: "get loose of dot
 * (for example the leads work) ... it should be implicit using color and typography"): its lead failed, the red as text
 * (--signal-text, AA on every row ground); waiting on you (an ask), that red in medium; its lead at work or starting, the foreground in semibold (a step past medium, so it parts from at rest's normal); done or quiet,
 * muted; else the foreground; no lead at all, in italics. A reader hears it after the slug.
 */
/** What a reader hears of a lead, by its state; at rest, or not known yet, nothing. */
const leadSaid = new Map([
  ["", "no lead"],
  ["unknown", ""],
  ["idle", ""],
  ["running", "lead running"],
  ["initializing", "lead starting"],
  ["error", "lead error"],
]);

/** A lead at work or starting: its slug in semibold. */
const busy = new Set(["running", "initializing"]);

/** A lead with no state to mark (none at all, or not known yet): no data-lead. */
const unmarked = new Set(["", "unknown"]);

/**
 * What a reader hears of a doer (the pair, mission/mediator-2: the human, 12-21 14:40, "make this model first class"):
 * said at rest too, so a pair is heard as one, its lead's state beside it.
 */
const doerSaid = new Map([
  ["idle", "doer at rest"],
  ["running", "doer running"],
  ["initializing", "doer starting"],
  ["error", "doer error"],
]);

/**
 * A mission's doer beside its slug, by the same rules as its lead (no dot: colour and weight): at work or starting, the
 * foreground in semibold; failed, the red as text with its mark; else muted, in normal weight (not the lead's). None:
 * nothing.
 */
function DoerName({ status }: { status: string }) {
  if (status === "") return null;

  const ink =
    status === "error"
      ? "font-normal text-signal-text"
      : busy.has(status)
        ? "font-semibold text-foreground"
        : "font-normal text-muted-foreground";
  return (
    <span
      data-doer={status}
      className={cn("inline-flex shrink-0 items-center gap-1 font-mono text-xs not-italic", ink)}
    >
      <span aria-hidden="true">doer</span>
      {status === "error" ? <CircleAlert aria-hidden className="size-3 shrink-0" /> : null}
      <span className="sr-only">, {doerSaid.get(status) ?? `doer ${status}`}</span>
    </span>
  );
}

/** The mission's slug in its state's tone (its ink, and no lead at all in italics), and what a reader hears of it. */
export function LeadName({
  slug,
  status,
  state,
  doer = "",
}: {
  slug: string;
  status: string;
  state: Mission["state"];
  /** its doer's status ("" for none): a pair shows and says both */
  doer?: string;
}) {
  return (
    <Toned slug={slug} status={status} state={state}>
      {/* the slug alone is cut short: the mark beside it stays whole */}
      <span className="truncate">{slug}</span>
      {/* failed has a mark that is not colour: in dark it is the same red as an ask */}
      {status === "error" ? <CircleAlert aria-hidden className="size-3 shrink-0" /> : null}
      <LeadSaid status={status} state={state} paired={doer !== ""} />
      <DoerName status={doer} />
    </Toned>
  );
}

/**
 * A mission's state and its lead's, by its slug's colour and weight, not a dot (the human, 12-16: "get loose of dot
 * (for example the leads work) ... it should be implicit using color and typography"): its lead failed, the red as text
 * (--signal-text, AA on every row ground); waiting on you (an ask), that red in medium; its lead at work or starting,
 * the foreground in semibold (a step past medium, so it parts from at rest's normal); in progress, the foreground;
 * done or quiet, muted. No lead at all is in italics, so it parts from a lead at rest.
 */
function Toned({
  slug,
  status,
  state,
  children,
}: {
  slug: string;
  status: string;
  state: Mission["state"];
  children: ReactNode;
}) {
  const ink =
    status === "error"
      ? "text-signal-text"
      : state === "ask"
        ? "font-medium text-signal-text"
        : busy.has(status)
          ? "font-semibold text-foreground"
          : state === "now"
            ? "text-foreground"
            : "text-muted-foreground";
  return (
    <span
      data-lead={unmarked.has(status) ? undefined : status}
      data-lead-of={slug}
      className={cn(
        "inline-flex max-w-full min-w-0 items-center gap-1",
        ink,
        status === "" && "italic",
      )}
    >
      {children}
    </span>
  );
}

/** What a reader hears after the slug: an ask, then the lead's state (leadSaid), each when there is one; in a pair, the
 * lead at rest is said too, as its doer is. */
function LeadSaid({
  status,
  state,
  paired = false,
}: {
  status: string;
  state: Mission["state"];
  paired?: boolean;
}) {
  const lead =
    paired && status === "idle" ? "lead at rest" : (leadSaid.get(status) ?? `lead ${status}`);
  const said = [state === "ask" ? "waits on you" : "", lead]
    .filter((one) => one !== "")
    .map((one) => `, ${one}`)
    .join("");
  return <span className="sr-only">{said}</span>;
}

/** A mark's icon: a lucide one, or Mission's own (LongRun). */
type MarkIcon = ComponentType<{
  role: string;
  "aria-label": string;
  "data-mark": string;
  className: string;
}>;

/**
 * How a mission runs, where it is not the default (the human, 12-15, new-new: "an indicator onto the sidebar, onto menu
 * detail and onto the header ... very subtle"): a long run's orbit (LongRun), the main checkout's line through a dot. Icon size,
 * muted, no colour, no motion; nothing for one until done in a worktree. Each says what it is, to a reader and in its
 * tip. quiet: no tip and no pointer, for a line whose link covers it (a tap still takes the line).
 */
function Mark({
  on,
  name,
  label,
  icon: Icon,
  quiet,
}: {
  on: boolean;
  name: string;
  label: string;
  icon: MarkIcon;
  quiet: boolean;
}) {
  if (!on) return null;

  const icon = <Icon role="img" aria-label={label} data-mark={name} className="size-3" />;
  return quiet ? icon : <Tip label={label}>{icon}</Tip>;
}

export function Marks({
  project,
  slug,
  quiet = false,
}: {
  project: string;
  slug: string;
  quiet?: boolean;
}) {
  const one = useData(board.live.missions.of({ project, slug }));
  if (!one?.long && !one?.main) return null;

  return (
    <span
      data-marks
      className={cn(
        "flex shrink-0 items-center gap-1 text-muted-foreground/70",
        quiet && "pointer-events-none",
      )}
    >
      <Mark on={one.long === true} name="long" label="Long run" icon={LongRun} quiet={quiet} />
      <Mark
        on={one.main === true}
        name="main"
        label="Main checkout"
        icon={GitCommitVertical}
        quiet={quiet}
      />
    </span>
  );
}

/** A key's link covers its whole line, so a tap anywhere on the line takes it (the human, 12-13: "the hit from mission item goes to the whole line"). */
const whole = "truncate after:absolute after:inset-0 hover:underline";

/**
 * The mission's key, a link that opens its screen, its slug in its state's tone (LeadName). Its lead is the agent
 * labelled as this mission's lead, the newest first. While Paseo's reach is not known to be on (out of reach, or not
 * told yet), the lead is not known: "unknown", not "" (no lead).
 */
function Key({
  project,
  slug,
  state,
  grouped,
}: {
  project: string;
  slug: string;
  state: Mission["state"];
  grouped: boolean;
}) {
  // leadOf: one lead, here or on a linked host (its host out of reach: not known now); more than one is an error the
  // foot names; none while Paseo's reach is not on is not known, not no lead
  // a lead that waits on the human in a terminal (mission term, its metadata's terminal) waits as an ask does
  const leads = useResource(leadOf);
  const farLeads = useData(bridge.live.farLeads.where({}));
  const reach = useData(bridge.live.reach);
  // where the ledger names its lead (xr-s8): with each host's reach, as the foot reads it (life.tsx), so they agree
  const hosts = useData(bridge.live.farReach);
  const ledgerRow = useData(board.live.missions.of({ project, slug }));
  // its ledger not read yet: null, not known
  const pick = useData(
    agents,
    (list) =>
      leads.of({
        project,
        slug,
        agents: list,
        far: farLeads,
        reach,
        host: ledgerRow ? ledgerRow.host : null,
        hosts,
      }),
    leads.same,
  );
  const { status, host, terminal: inTerminal } = leads.said(pick);
  // its doer (the pair, doerOf): the newest agent labelled as this mission's doer; none or not known, ""
  const doers = useResource(doerOf);
  const farDoers = useData(bridge.live.farDoers.where({}));
  const doer = useData(agents, (list) =>
    doers.said(doers.of({ project, slug, agents: list, far: farDoers, reach })),
  );

  return (
    <span className="flex min-w-0 items-center gap-2">
      <Link
        to="/m/$project/$slug"
        params={{ project, slug }}
        className={cn(whole, "flex min-w-0 items-center")}
      >
        {/* under its project's name in the menu's groups, the project is said, not shown */}
        <span className={cn("shrink-0 text-muted-foreground", grouped && "sr-only")}>
          {project}/
        </span>
        <LeadName slug={slug} status={status} state={inTerminal ? "ask" : state} doer={doer} />
        {inTerminal ? (
          <span data-lead-waits className="ml-1.5 min-w-0 truncate text-xs text-muted-foreground">
            <span className="sr-only">Lead waits on you in a terminal: </span>
            <Suspense fallback={null}>
              <TermName id={inTerminal} />
            </Suspense>
          </span>
        ) : null}
      </Link>
      <Marks project={project} slug={slug} quiet />
      <Where host={host} ledger={ledgerRow?.host ?? ""} />
    </span>
  );
}

/**
 * Where a mission's lead runs, when not here (the human, 12-17: "an indicator of where the server is, very subtle"): the
 * linked host's name, small and muted, as the marks are; a lead here, or none, shows nothing. Under the line's link.
 * A host that was switched off for good says so, by its name in the ledger: no lead there is known any more.
 */
function Where({ host, ledger }: { host: string; ledger: string }) {
  const day = useResource(offDay);
  const off = useData(bridge.live.farReach, (hosts) => day(hosts, ledger) !== "");
  const name = off ? ledger : host;
  if (name === "") return null;

  return (
    <span
      data-lead-host={name}
      className="pointer-events-none max-w-24 shrink-0 truncate font-mono text-[10px] text-muted-foreground/70"
    >
      <span className="sr-only">lead on </span>
      {name}
      {off ? " · off" : null}
    </span>
  );
}

/**
 * The box of a menu line's cells, padding and all: the held menu's trigger (row-menu.tsx), so a right click or a long
 * press anywhere on the line lands in it. Until the menu loads, the same box stands in, so nothing moves as it comes.
 */
const box = cn(
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-2.5",
  menuRowTall,
);

type RowProps = { project: string; slug: string; grouped?: boolean };

/**
 * One mission in the missions menu: its key and its road, then the leg that matters, its line and its age, in two
 * lines. It reads its own mission, so it draws again only when that changes.
 */
export const MissionRow = memo(function MissionRow({ project, slug, grouped = false }: RowProps) {
  const mission = useData(board.live.missions.of({ project, slug }));
  // red means it waits on the human: answered road asks are quiet, but a pending permission still counts
  const says = useResource(answerSays);
  const unsentAsks = useData(unsent);
  const permission = useData(permissionWaits({})).has(`${project}/${slug}`);
  const day = useResource(offDay);
  const off = useData(bridge.live.farReach, (hosts) => day(hosts, mission?.host) !== "");
  if (!mission) return null;

  const state =
    off && !permission ? says.resting(mission) : says.stateOf(mission, unsentAsks, permission);
  const quiet = state !== "ask" && state !== "now";
  const cells = (
    <>
      <Key project={project} slug={slug} state={state} grouped={grouped} />
      {/* over the line's link on a wide screen, so the road keeps its hover; a phone has none */}
      <span className="h-4 min-w-0 justify-self-end overflow-hidden sm:relative sm:z-10 sm:max-w-[45vw] md:max-w-20">
        <RoadCount mission={mission} />
        <span className="hidden h-full sm:block">
          <Road mission={mission} />
        </span>
      </span>
      <Focus mission={mission} quiet={quiet} />
      <Age at={mission.last} />
    </>
  );
  // the held menu comes in inside the line, so the line stays the same node as it loads: as its trigger the line was
  // drawn again, and the menu's auto-animate put each old one back to fade out, one of them over the first row
  // (mission/bugee, b-menu-flip)
  return (
    <li
      data-mission={`${project}/${slug}`}
      data-state={mission.state}
      className={cn(
        // held, the line's own menu opens (row-menu.tsx): not the phone's menu for a link, nor a selection
        "[-webkit-touch-callout:none] select-none",
        // drawn only near the view; until then it holds its content's height: the box of its cells, two lines of
        // 1.25rem, 0.25rem between, and its padding of 0.625rem above and below (4rem); the border comes on top
        "relative border-b text-sm [contain-intrinsic-size:auto_4rem] [content-visibility:auto] hover:bg-muted/60",
        // the open one (its link is the page the router shows: aria-current): the one selected look of every menu (shell/selected.ts), with no edge
        selectedRow,
        // on a server that was switched off, nothing of it is red: its question waits for its next lead
        off && "[--signal-text:var(--muted-foreground)] [--signal:var(--muted-foreground)]",
      )}
    >
      <Suspense fallback={<div className={box}>{cells}</div>}>
        <RowMenu project={project} slug={slug} className={box}>
          {cells}
        </RowMenu>
      </Suspense>
    </li>
  );
});
