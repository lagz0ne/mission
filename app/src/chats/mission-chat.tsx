import { useLocation } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { cn } from "cn";
import {
  ChevronRight,
  Menu as MenuIcon,
  PanelRightClose,
  PanelRightOpen,
  ScrollText,
} from "lucide-react";
import { useCallback, type ReactNode } from "react";

import { board } from "@/board";
import { answered } from "@/board/answer";
import { AskText } from "@/board/ask-view";
import { Answer } from "@/board/asks-screen";
import type { Leg } from "@/board/contract";
import { AdminFailed, NewMission } from "@/board/life";
import { Age, Marks, MissionRow } from "@/board/mission-row";
import { groupsOf } from "@/board/order";
import { LegIcon } from "@/board/road";
import { Tip } from "@/components/tip";
import { Button } from "@/components/ui/button";
import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import { ChatBody } from "@/paseo/chat-screen";
import { marks, toggleFind } from "@/paseo/find";
import { homes } from "@/paseo/homes";
import { MissionSpace } from "@/paseo/spaces-screen";
import { keys } from "@/shell/keys";
import {
  activeDays,
  briefOpen,
  chat,
  menu,
  older,
  panes,
  setBrief,
  setChat,
  setMenu,
  setOlder,
} from "@/shell/state";
import { TopBar } from "@/shell/top-bar";
import { OwnedTerms } from "@/terms/owned";

import { Admin } from "./admin";
import { Bar } from "./bar";
import { BriefMore, HowItRuns } from "./brief-more";
import { MenuGroups } from "./menu-groups";
import { Splitter } from "./splitter";
import { swipe } from "./swipe";

// A mission (`/m/<project>/<slug>`), as the human picked it (12-13, "Mission screen: H", doop page Mission · needs
// first): its brief, built to skim. How far; what waits on you, each ask with its box; the road, one line a leg as `mission road` prints it; what to do with it (start or stop its lead, retire) docked at the foot (Admin). The chat has its own pane, so the brief holds none of
// it (the human, 12-13: "Given the chat had it space, remove everything of that from the mission details screen").
// With a lead it opens on the lead's chat, the brief beside it (the human, 12-13: "open the session with the lead ...
// swipe ... still go to detail, that gives side by side details to work on"): a swipe on a phone, two columns when
// wide. With no lead, the brief alone; no chat loads.

type Key = { project: string; slug: string };

/**
 * How far the road is, in one line: the bar with the legs done of all on it (the human, 12-16: the number on the bar,
 * readable all the time). On a phone the count sits just above the brief controls, leaving the top free for content.
 */
function Head({ project, slug, lead }: Key & { lead: string }) {
  const mission = useData(board.live.missions.of({ project, slug }));
  const fold = useRun(setBrief);
  // its rows are there before the mission is read, so nothing under it moves
  const layout = "h-13 shrink-0 bg-card max-sm:order-1 max-sm:h-7 sm:border-b";
  if (!mission) return <div data-head className={layout} />;

  return (
    <div data-head className={layout}>
      <div className="mx-auto flex h-full w-full max-w-2xl items-center gap-3 px-6 max-sm:px-4">
        <span className="shrink-0 text-xs text-muted-foreground max-sm:sr-only">Progress</span>
        <Bar legs={mission.legs} count className="min-w-0 flex-1" />
        {/* wide, beside a lead's chat, the brief folds to the right (BriefStrip) */}
        {lead ? (
          <Tip label="Fold the brief" keys="brief" side="left">
            <button
              type="button"
              aria-label="Fold the brief"
              onClick={() => fold.run({ input: false })}
              className="-mr-1.5 hidden size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground @min-[58rem]/mission:grid"
            >
              <PanelRightClose className="size-3.5" />
            </button>
          </Tip>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The blockers: what waits on you, each ask with its box, in a flat stack as the road's groups (the human, 12-14: "the
 * ask-area right now is a little bit too big and bordered, rather use a horizontal border to split the area"); none,
 * no group. The rest is on the road.
 */
function Waits({ project, slug, lead }: Key & { lead: string }) {
  const mission = useData(board.live.missions.of({ project, slug }));
  const asks = (mission?.legs ?? []).filter((leg) => leg.state === "ask");
  if (asks.length === 0) return null;

  return (
    <section aria-label="Blockers" className="pt-5">
      <h2 className="px-6 pb-1.5 text-xs text-muted-foreground max-sm:px-4">Blockers</h2>
      <ol className="divide-y border-y bg-card">
        {asks.map((leg) => (
          <li
            key={leg.leg}
            data-ask={leg.leg}
            className="flex flex-col gap-2.5 px-6 py-3 max-sm:px-4"
          >
            <span className="flex items-center gap-3 text-xs">
              <span className="flex min-w-0 items-center gap-2 font-mono text-signal-text">
                <LegIcon state="ask" />
                <span className="truncate">{leg.leg}</span>
              </span>
              <span className="ml-auto flex shrink-0 items-baseline gap-1 text-muted-foreground">
                asked <Age at={leg.since} />
              </span>
            </span>
            <AskText text={leg.text} small />
            <Answer ask={{ project, slug, leg: leg.leg, since: leg.since }} agent={lead} />
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * The road as `mission road` prints it (the human, 12-13: "a better skimmable onto the mission view, learn from the
 * current ascii format"), in groups (the human, 12-14: "blockers (hide if none) - in progress (hide if none) - and
 * finished"; "the in progress show first, and not yet show next, in the same category"). The asks are the blockers,
 * over it (Waits). In progress: the legs that move now, then those not yet started. Finished: the last three done,
 * the earlier ones folded into one line. A tap on a line shows its whole text.
 * A long run's road is long (the human, 12-17: "only show what's working on and what's about to be next"): In
 * progress keeps the legs that move now and the first three next, the other next legs folded; Finished is folded whole.
 * The counts stay whole, and a fold opens on a tap.
 */
function Road({ project, slug }: Key) {
  const mission = useData(board.live.missions.of({ project, slug }));
  if (!mission) return null;

  const legs = mission.legs;
  const moving = [
    ...legs.filter((leg) => leg.state === "now"),
    ...legs.filter((leg) => leg.state === "next"),
  ];
  const long = mission.long === true;
  const done = legs.filter((leg) => leg.state === "done");
  return (
    <section aria-label="Road" className="flex flex-col gap-5 pt-5">
      {mission.accountWait && <p role="status">{mission.accountWait}</p>}
      <RoadGroup
        name="progress"
        title="In progress"
        legs={moving}
        all={legs}
        keep={moving.length}
        next={long ? 3 : moving.length}
      />
      <RoadGroup name="finished" title="Finished" legs={done} all={legs} keep={long ? 0 : 3} />
    </section>
  );
}

/**
 * One group of the road, its name and count over its lines; all but the last `keep` fold into one line ("earlier", or
 * "done" when all of them fold). None: no group. In progress, the branches past the first `next` with no leg that moves
 * now fold into one line at the foot, each whole. The legs under a leg (mission/depth, 12-14:
 * `--under`) follow it on a branch, when it is in the same group.
 */
function RoadGroup({
  name,
  title,
  legs: group,
  all,
  keep,
  next = Infinity,
}: {
  name: string;
  title: string;
  legs: Leg[];
  all: Leg[];
  keep: number;
  next?: number;
}) {
  if (group.length === 0) return null;

  const here = new Set(group.map((one) => one.leg));
  // each top leg with the legs on its branch: they stay together, drawn or folded
  const branches = group
    .filter((one) => !one.under || !here.has(one.under))
    .map((one) => [one, ...group.filter((under) => under.under === one.leg)]);
  const legs = branches.flat();
  const cut = Math.max(0, legs.length - keep);
  // a branch that moves now stays; of the others, the first `next` stay and the rest fold
  const waiting = branches.filter((branch) => !branch.some((leg) => leg.state === "now"));
  const later = new Set(waiting.slice(next).flatMap((branch) => branch.map((leg) => leg.leg)));
  const drawn = legs.slice(cut).filter((leg) => !later.has(leg.leg));
  const moved = legs.filter((leg) => later.has(leg.leg));
  return (
    <div data-group={name}>
      <h3 className="flex items-baseline gap-2 px-6 pb-1.5 text-xs text-muted-foreground max-sm:px-4">
        {title}
        <span className="font-mono tabular-nums">{legs.length}</span>
      </h3>
      <ol className="border-y bg-card">
        {cut > 0 ? (
          <li>
            <details data-fold className="group/fold">
              <summary
                data-folded={cut}
                className="flex cursor-pointer list-none items-center gap-2.5 px-6 py-1.5 font-mono text-xs text-muted-foreground hover:bg-muted max-sm:px-4 [&::-webkit-details-marker]:hidden"
              >
                <LegIcon state="done" className="size-3.5" />
                <span className="flex-1">
                  … {cut} {cut === legs.length ? "done" : "earlier"}
                </span>
                <ChevronRight className="size-3.5 transition-transform group-open/fold:rotate-90" />
              </summary>
              <ol>
                {legs.slice(0, cut).map((leg) => (
                  <RoadLeg key={leg.leg} leg={leg} all={all} branch={here.has(leg.under ?? "")} />
                ))}
              </ol>
            </details>
          </li>
        ) : null}
        {drawn.map((leg) => (
          <RoadLeg key={leg.leg} leg={leg} all={all} branch={here.has(leg.under ?? "")} />
        ))}
        {moved.length > 0 ? (
          <li>
            <details data-fold className="group/fold">
              <summary
                data-folded={moved.length}
                className="flex cursor-pointer list-none items-center gap-2.5 px-6 py-1.5 font-mono text-xs text-muted-foreground hover:bg-muted max-sm:px-4 [&::-webkit-details-marker]:hidden"
              >
                <LegIcon state="next" className="size-3.5" />
                <span className="flex-1">… {moved.length} more next</span>
                <ChevronRight className="size-3.5 transition-transform group-open/fold:rotate-90" />
              </summary>
              <ol>
                {moved.map((leg) => (
                  <RoadLeg key={leg.leg} leg={leg} all={all} branch={here.has(leg.under ?? "")} />
                ))}
              </ol>
            </details>
          </li>
        ) : null}
      </ol>
    </div>
  );
}

/**
 * What a leg's line adds after its text (mission/depth, 12-14, as `mission road` prints it): a parent's tally of its legs
 * done, what a leg waits on while it is not done, and the parent of a leg drawn away from it (in another group). Cut
 * to the line; whole when the leg is open (a phone has no hover for their title).
 */
function LegMarks({ leg, all, branch }: { leg: Leg; all: Leg[]; branch: boolean }) {
  const under = all.filter((one) => one.under === leg.leg);
  const done = under.filter((one) => one.state === "done").length;
  const waits = leg.state === "done" ? [] : (leg.waits ?? []);
  return (
    <>
      {leg.under && !branch ? (
        <span
          data-under={leg.under}
          title={leg.under}
          className="max-w-24 min-w-8 shrink truncate font-mono text-xs text-muted-foreground group-open/leg:max-w-none group-open/leg:whitespace-normal group-open/leg:wrap-anywhere"
        >
          ↳ {leg.under}
        </span>
      ) : null}
      {under.length ? (
        <span data-tally className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
          {done} of {under.length}
        </span>
      ) : null}
      {waits.length ? (
        <span
          data-waits
          title={waits.join(", ")}
          className="max-w-32 min-w-8 shrink truncate font-mono text-xs text-muted-foreground group-open/leg:max-w-none group-open/leg:whitespace-normal group-open/leg:wrap-anywhere"
        >
          ⊘ {waits.join(", ")}
        </span>
      ) : null}
    </>
  );
}

/**
 * One leg in one line: its state, its name, its text cut to the line (whole at a tap), and how long ago. A leg under the
 * leg above draws on a branch: a rail down from its parent's icon, its own icon a step in, its text on the same column.
 */
function RoadLeg({ leg, all, branch }: { leg: Leg; all: Leg[]; branch: boolean }) {
  const now = leg.state === "now";
  return (
    <li
      data-leg={leg.leg}
      data-state={leg.state}
      data-branch={branch ? "" : undefined}
      className="relative data-branch:before:absolute data-branch:before:inset-y-0 data-branch:before:left-[1.9375rem] data-branch:before:w-px data-branch:before:bg-border max-sm:data-branch:before:left-[1.4375rem]"
    >
      <details className="group/leg">
        <summary
          className={cn(
            "flex cursor-pointer list-none items-baseline gap-2.5 px-6 py-1.5 hover:bg-muted max-sm:px-4 in-data-branch:pl-11 max-sm:in-data-branch:pl-9 [&::-webkit-details-marker]:hidden",
            now && "bg-muted/60",
          )}
        >
          <LegIcon state={leg.state} className="size-3.5 self-center" />
          <span
            title={leg.leg}
            className={cn(
              "w-24 shrink-0 truncate font-mono text-xs in-data-branch:w-19 group-open/leg:whitespace-normal group-open/leg:wrap-anywhere",
              now ? "font-medium text-foreground" : "text-muted-foreground",
            )}
          >
            {leg.leg}
          </span>
          <span
            data-leg-text
            className={cn(
              "min-w-16 flex-1 truncate text-sm group-open/leg:whitespace-normal group-open/leg:wrap-anywhere",
              leg.state === "next" && "text-muted-foreground",
            )}
          >
            {leg.text}
          </span>
          <LegMarks leg={leg} all={all} branch={branch} />
          {now ? (
            <span className="shrink-0 font-mono text-xs text-leg-now">now</span>
          ) : (
            <Age at={leg.since} />
          )}
        </summary>
      </details>
    </li>
  );
}

/**
 * What waits on you, over the lead's chat (the human could not find an ask from the chat: on a phone the brief lies
 * under it, folded wide it is a red count): one line a leg, "<leg> waits on you · Answer"; a tap opens the question
 * and its box, one at a time. Answered, it says so until the lead moves the leg on; the same leg asked again (a new
 * since) has its box again. Flat, as the brief's asks: a rule over it.
 */
function AskBar({ project, slug, lead }: Key & { lead: string }) {
  const mission = useData(board.live.missions.of({ project, slug }));
  const done = useData(answered);
  const asks = (mission?.legs ?? []).filter((leg) => leg.state === "ask");
  if (asks.length === 0) return null;

  return (
    <ol
      data-ask-bar
      aria-label="Asks"
      // the working line (paseo/working.tsx) floats from the composer over the room just above it, which is the chat's
      // foot when no ask is there; with an ask, the bar keeps the line's room under its lines, so the ask stays in
      // sight and to the tap, over the working line (b-foot-line: the two were drawn on top of each other). The room is
      // kept whether the line is drawn or not: the line comes and goes with a turn and with the lead's jobs, and a bar
      // that grew and shrank with it moved the chat above it (b-jobs-shift: 25 px for a reader scrolled up)
      className="shrink-0 divide-y border-t pb-6"
    >
      {asks.map((leg) => (
        <AskLine
          key={leg.leg}
          ask={{ project, slug, leg: leg.leg, since: leg.since }}
          text={leg.text}
          lead={lead}
          answered={done.includes(`${project}/${slug} ${leg.leg} ${leg.since}`)}
        />
      ))}
    </ol>
  );
}

/** One ask over the chat: its line, and opened, the question with its box, or that the lead has the answer. */
function AskLine(props: {
  ask: Key & { leg: string; since: string };
  text: string;
  lead: string;
  answered: boolean;
}) {
  return (
    <li data-ask={props.ask.leg}>
      {/* one name for all: the browser opens one at a time, so the bar stays short over the chat */}
      <details name="ask" className="group/ask mx-auto max-w-[30rem] md:max-w-3xl">
        <summary className="flex cursor-pointer list-none items-center gap-2 px-6 py-2 text-xs text-muted-foreground hover:bg-muted max-sm:px-3 [&::-webkit-details-marker]:hidden">
          <LegIcon state="ask" className="size-3.5" />
          <span className="min-w-0 truncate font-mono text-signal-text">{props.ask.leg}</span>
          {props.answered ? (
            <span className="shrink-0"> answered · waits on the lead</span>
          ) : (
            <>
              <span className="shrink-0"> waits on you · </span>
              <span className="shrink-0 text-foreground">Answer</span>
            </>
          )}
          <ChevronRight className="ml-auto size-3.5 shrink-0 transition-transform group-open/ask:rotate-90 motion-reduce:transition-none" />
        </summary>
        <div className="flex max-h-[50dvh] flex-col gap-2.5 overflow-y-auto px-6 pb-3 max-sm:px-3">
          <AskText text={props.text} small />
          {/* one Answer, answered or not: the answer it sent stays in sight under the question */}
          <Answer ask={props.ask} agent={props.lead} answered={props.answered} />
        </div>
      </details>
    </li>
  );
}

/** The lead's chat, the screen a mission with a lead opens on; on a phone, the brief is a swipe away beside it. */
function ChatPane({ project, slug, lead }: Key & { lead: string }) {
  const shown = useData(chat);
  const brief = useRun(setChat);
  const mark = useResource(marks);
  const toggle = useRun(toggleFind);
  const all = useResource(keys);

  return (
    <section
      // ⌘F (Ctrl+F): the chat's find, out of sight until asked for (the human, 12-13: "Bring find-in-chat back
      // somewhere less visible"), as Slack's and Discord's; open, its field takes the cursor back
      ref={(node) => {
        if (!node) return;

        // the keys' one rule (src/shell/keys.tsx): ⌘ on a Mac, Ctrl elsewhere; none in a terminal
        const onKey = (event: KeyboardEvent) => {
          if (!all.pressed(event, ["find"])) return;

          event.preventDefault();
          if (event.repeat) return;

          const field = node.querySelector<HTMLInputElement>("[data-find] input");
          if (field) return field.select();

          mark.clear();
          toggle.run({ input: { agent: lead } });
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
      }}
      data-chat-pane
      data-aside={shown ? undefined : ""}
      aria-label="Chat"
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col",
        // on a phone the chat lies over its brief, and slides aside to rest at the left edge with the brief beside it,
        // as it slides off the menu to the right (swipe.ts slide): transform only, ease-out, 200 ms
        // (below 58rem of the mission's width: 30rem of chat and the brief's 28rem do not fit side by side)
        "@max-[58rem]/mission:relative @max-[58rem]/mission:z-10 @max-[58rem]/mission:bg-background @max-[58rem]/mission:transition-transform @max-[58rem]/mission:duration-200 @max-[58rem]/mission:ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
        !shown &&
          "@max-[58rem]/mission:-translate-x-[calc(100%-3.5rem)] @max-[58rem]/mission:shadow-[1px_0_0_var(--border)]",
      )}
      onClickCapture={(event) => {
        // aside, a tap on the chat at the edge brings it back, and does nothing else (wide, it is never aside)
        if (shown || getComputedStyle(event.currentTarget).translate === "none") return;
        event.preventDefault();
        event.stopPropagation();
        brief.run({ input: true });
      }}
    >
      <h1
        data-mission-name
        title={`${project}/${slug}`}
        className="flex shrink-0 justify-center px-3 py-1 text-xs font-medium sm:hidden"
      >
        <span className="max-w-2/5 truncate font-normal text-muted-foreground">{project}</span>
        <span className="font-normal text-muted-foreground">/</span>
        <span className="truncate">{slug}</span>
      </h1>
      <ChatBody
        agent={lead}
        phoneAction={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="sm:hidden"
            aria-label="Open the brief"
            onClick={() => brief.run({ input: false })}
          >
            <ScrollText />
          </Button>
        }
        dock={
          <>
            <OwnedTerms project={project} slug={slug} />
            <AskBar project={project} slug={slug} lead={lead} />
          </>
        }
      />
    </section>
  );
}

/**
 * A lead's brief folded, wide (the human, 12-14: "the mission detail should also be collapsable to the right, when
 * collapsed to the right, it'll vertical and showing the progress, highlight in faded primary color to the side
 * panel"): a strip at the right edge, faintly in the primary; how far, upright, and as a bar that fills down; the asks
 * as a red count. A tap opens the brief again. Open, or no lead: nothing.
 */
function BriefStrip({ project, slug, lead }: Key & { lead: string }) {
  const open = useData(briefOpen);
  const unfold = useRun(setBrief);
  const mission = useData(board.live.missions.of({ project, slug }));
  if (open || !lead || !mission) return null;

  const total = mission.legs.filter((leg) => leg.state !== "cut").length;
  const done = mission.legs.filter((leg) => leg.state === "done").length;
  const asks = mission.legs.filter((leg) => leg.state === "ask").length;
  return (
    <Tip label="Open the brief" keys="brief" side="left">
      <button
        type="button"
        data-brief-strip
        aria-label="Open the brief"
        onClick={() => unfold.run({ input: true })}
        className="hidden min-h-0 flex-1 flex-col items-center gap-3 bg-primary/8 py-3 text-muted-foreground hover:bg-primary/12 hover:text-foreground @min-[58rem]/mission:flex"
      >
        <PanelRightOpen className="size-4 shrink-0" />
        <span
          data-strip-done
          className="font-mono text-xs text-foreground tabular-nums [writing-mode:vertical-rl]"
        >
          {done} of {total}
        </span>
        <span
          aria-hidden="true"
          className="relative min-h-8 w-1 flex-1 overflow-hidden rounded-full bg-muted"
        >
          <span
            className="absolute inset-x-0 top-0 rounded-full bg-foreground"
            style={{ height: `${(done / total) * 100 || 0}%` }}
          />
        </span>
        {asks ? (
          <span className="grid size-5 shrink-0 place-items-center rounded-full bg-signal font-mono text-[10px] text-signal-foreground">
            {asks}
          </span>
        ) : null}
      </button>
    </Tip>
  );
}

/** The brief's left edge, a handle, while it lies beside a lead's chat (none on its own, or under the chat). */
function BriefEdge({ lead }: { lead: string }) {
  return lead ? (
    <Splitter
      pane="brief"
      label="Resize the brief"
      className="-left-1 hidden @min-[58rem]/mission:block"
    />
  ) : null;
}

/**
 * The brief to skim; with a lead, beside its chat (a column of its own when wide). Docked, so it is no long page (the
 * human, 12-13: "The mission detail panel should also have header and footer ... Those should be docked"): progress at
 * the top on desktop and beside the controls on a phone; at its foot what to do with the mission, one line (src/chats/admin.tsx). Only the middle scrolls: the
 * workspace, what waits on you, the road, then where it works (its worktree and its page).
 */
function BriefPane({ project, slug, lead }: Key & { lead: string }) {
  const shown = useData(chat);
  const open = useData(briefOpen);
  return (
    <section
      data-brief-pane
      aria-label="Brief"
      // folded, wide: only its strip shows (style.css), 2.5rem at the right edge
      data-folded={Boolean(lead) && !open ? "" : undefined}
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col",
        lead &&
          "@min-[58rem]/mission:relative @min-[58rem]/mission:w-(--brief-w,28rem) @min-[58rem]/mission:max-w-[calc(100cqi-30rem)] @min-[58rem]/mission:flex-none @min-[58rem]/mission:border-l @min-[58rem]/mission:bg-card @min-[58rem]/mission:data-folded:w-10",
        // on a phone, under the chat, beside the edge it rests at; hidden while the chat covers it, after it has
        lead &&
          "@max-[58rem]/mission:absolute @max-[58rem]/mission:inset-y-0 @max-[58rem]/mission:right-0 @max-[58rem]/mission:left-14 @max-[58rem]/mission:transition-[visibility] @max-[58rem]/mission:duration-200",
        lead && shown && "@max-[58rem]/mission:invisible",
      )}
    >
      <BriefStrip project={project} slug={slug} lead={lead} />
      <BriefEdge lead={lead} />
      <Head project={project} slug={slug} lead={lead} />
      <div data-brief className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-2xl pb-6">
          <MissionSpace project={project} slug={slug}>
            <HowItRuns project={project} slug={slug} />
          </MissionSpace>
          <Waits project={project} slug={slug} lead={lead} />
          <Road project={project} slug={slug} />
          <BriefMore project={project} slug={slug} />
        </div>
      </div>
      <footer
        data-brief-foot
        className="shrink-0 border-t bg-card max-sm:order-2 sm:pb-[env(safe-area-inset-bottom)]"
      >
        {/* what to do with the mission: start or stop its lead, retire it */}
        <Admin project={project} slug={slug} />
      </footer>
    </section>
  );
}

/**
 * What a finger moves: with a lead, its chat and its brief lie side by side, so a swipe goes between them first. Back
 * from the chat (or a brief with no chat) opens the missions menu under it, the chat kept at the right edge (Menu);
 * on from the brief nothing comes (the human, 12-13: "The swiping from mission detail to next mission should be
 * removed"): another mission is a tap in the menu. The screen follows the finger (src/chats/swipe.ts).
 */
function Strip({ lead, children }: { lead: string; children: ReactNode }) {
  const swiper = useResource(swipe);
  const shown = useData(chat);
  const flip = useRun(setChat);

  const fromDock = useLocation({ select: (location) => location.hash === "missions" });
  const reveal = useCallback(
    (strip: HTMLDivElement | null) => {
      if (strip && matchMedia("(width < 40rem)").matches) swiper.open(strip);
    },
    [swiper],
  );
  const onChat = lead !== "" && shown;
  const onBrief = lead !== "" && !shown;
  return (
    <div
      data-swipe
      ref={fromDock ? reveal : undefined}
      // the mission's width, not the window's, says whether the chat and its brief fit side by side (@container)
      className="@container/mission relative z-10 flex min-h-0 min-w-0 flex-1 touch-pan-y flex-col bg-background"
      onTouchStart={(event) => {
        // wide, the menu is a column beside the chat: a finger moves nothing aside
        if (!matchMedia("(min-width: 48rem)").matches) swiper.begin(event);
      }}
      onTouchCancel={swiper.cancel}
      onTouchMove={(event) => {
        // the chat slides over its brief (left from the chat, right from the brief); the rest moves the screen
        const pane = event.currentTarget.querySelector("[data-chat-pane]");
        const toward = event.currentTarget.hasAttribute("data-menu")
          ? 0
          : onChat
            ? -1
            : Number(onBrief);
        if (pane instanceof HTMLElement && swiper.slide(event, pane, toward)) return;
        swiper.drag(event, !onBrief);
      }}
      onTouchEnd={(event) =>
        swiper.rest(event, () => flip.run({ input: !shown })) ||
        swiper.fold(event, !onBrief) ||
        swiper.spring(event)
      }
      onClickCapture={(event) => {
        // with the menu open, a tap on the chat at the edge brings it back, and does nothing else
        if (!event.currentTarget.hasAttribute("data-menu")) return;
        event.preventDefault();
        event.stopPropagation();
        swiper.shut(event.currentTarget);
      }}
    >
      {children}
    </div>
  );
}

/**
 * How the menu sits wide, so no pane is squeezed (the human, 12-14: "some min width so even on destkop, the app cannot
 * be over squeezed"). Shut: folded. Split, a lead's: folded, so its chat and brief fit side by side. Narrow, no lead:
 * folded below lg, where it would leave the brief less than 30rem. Open by hand: a column from lg, folded below (so a
 * kept open never covers the chat). Over, opened just now: a column from lg; below, it lies over the screen beside the
 * Rail. The Rail reads `data-fold` to show the mission folded (src/shell/rail.tsx).
 */
const folds = {
  shut: "md:hidden",
  split: "md:hidden",
  narrow: "md:max-lg:hidden",
  open: "md:max-lg:hidden",
  over: "md:max-lg:fixed md:max-lg:inset-y-0 md:max-lg:left-12 md:max-lg:z-30 md:max-lg:shadow-lg",
} as const;

/**
 * The missions as a menu under the chat, on a phone (the human, 12-13: "If there was an already opened mission, then
 * go back to that ... the mission list to be more like a menu, an overlay"). A swipe back from the chat (or the
 * Missions dock icon) shows it with the open chat at the right edge, as Discord's and Slack's phone apps do; a tap on that
 * edge goes back to it, a tap on a mission's line goes to that one; the open one is marked. Hidden until the chat
 * moves (style.css, data-under). Wide, it is a column beside the chat. It is the app's one list of missions (the human,
 * 12-13: "I also don't need the home screen, the current menu is fine"): the active ones, then the older ones a tap
 * away at its end. The phone dock sits outside this menu, under the whole screen.
 */
function Menu({ lead }: { lead: string }) {
  const swiper = useResource(swipe);
  const fold = useData(menu);
  const pick = useRun(setMenu);
  const shape = fold === "auto" ? (lead ? "split" : "narrow") : fold;
  const groups = useData(groupsOf({}));
  const row = (project: string, slug: string) => (
    <MissionRow project={project} slug={slug} grouped />
  );

  return (
    <nav
      data-under
      aria-label="Missions menu"
      // wide, folded when shut, or by itself while a lead's chat and its brief share the width (xl); the Rail reads it
      data-fold={shape}
      className={cn(
        "invisible fixed inset-y-0 left-0 right-14 flex flex-col border-r bg-background pt-[env(safe-area-inset-top)] md:visible md:pt-0 md:relative md:w-(--menu-w,20rem) md:shrink-0 md:bg-card",
        folds[shape],
      )}
      // a finger to the left on the open menu takes the chat back with it (the human, 12-13: "the mission list menu,
      // should have a swipe to return to the current chat"); the chat is the menu's next sibling (Paged). It begins
      // as the touch comes down, before a mission's line: the line's held menu (Base UI) keeps its touch from the menu
      onTouchStartCapture={swiper.begin}
      onTouchCancel={swiper.cancel}
      onTouchMove={(event) => {
        const strip = event.currentTarget.nextElementSibling;
        if (strip instanceof HTMLElement) swiper.pull(event, strip);
      }}
      onTouchEnd={(event) => {
        const strip = event.currentTarget.nextElementSibling;
        if (strip instanceof HTMLElement) swiper.drop(event, strip);
      }}
      onClickCapture={(event) => {
        // a link goes somewhere: the chat slides back over the menu as it goes; a button (new mission) keeps it
        if (event.target instanceof Element && event.target.closest("a")) {
          // the chat is the menu's next sibling (Paged)
          swiper.shut(event.currentTarget.nextElementSibling);
          // opened by hand, the menu stays open as a mission is picked (the human, 12-15: "when the sidebar is
          // opened, selecting the entry on the mission list should not collapse it"): from lg it is a column. Between
          // md and lg it lies over the chat (folds.over), so it shuts as a drawer does: over goes to open, kept open
          if (fold === "over") pick.run({ input: "open" });
        }
      }}
    >
      <div className="flex shrink-0 items-center text-sm max-sm:order-last max-sm:border-t sm:h-12 sm:border-b sm:pr-2 sm:pl-4 md:h-11">
        <button
          type="button"
          aria-label="Back to the mission"
          className="-ml-2 mr-1 hidden size-10 place-items-center rounded-md text-muted-foreground hover:text-foreground sm:max-md:grid"
          onClick={(event) =>
            swiper.shut(event.currentTarget.closest("nav")?.nextElementSibling ?? null)
          }
        >
          <ChevronRight className="size-5" />
        </button>
        <h2 className="hidden font-medium sm:block">Missions</h2>
        <span className="max-sm:w-full sm:ml-auto">
          <NewMission />
        </span>
      </div>
      {/* in groups by project, each mission at its place (menu-groups.tsx); the older ones, when shown, under their row */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <MenuGroups groups={groups.active} all={groups.all} row={row} />
        <ul>
          <OlderRow hidden={groups.hidden} />
        </ul>
        <MenuGroups groups={groups.older} all={groups.all} row={row} />
      </div>
      {/* why a command from a mission's held menu failed, after the menu shut (src/board/row-menu.tsx) */}
      <AdminFailed />
      <Splitter pane="menu" label="Resize the missions" className="-right-1 hidden lg:block" />
    </nav>
  );
}

/**
 * At the end of the active missions: how many older ones there are; a tap shows them under it, another folds them
 * again (the human, 12-13: "the more mission (only show active by default) to be expandable by the end of the mission
 * list"). None older: no row.
 */
function OlderRow({ hidden }: { hidden: number }) {
  const days = useData(activeDays);
  const shown = useData(older);
  const flip = useRun(setOlder);
  if (hidden === 0) return null;

  return (
    <li className="border-b">
      <button
        type="button"
        aria-expanded={shown}
        aria-label={shown ? "Hide older missions" : "Older missions"}
        onClick={() => flip.run({ input: !shown })}
        className="flex h-10 w-full items-center gap-2 px-4 text-left text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <ChevronRight className={cn("size-3.5 transition-transform", shown && "rotate-90")} />
        <span className="flex-1">
          {hidden} older mission{hidden === 1 ? "" : "s"}
        </span>
        <span className="font-mono">quiet {days}d+</span>
      </button>
    </li>
  );
}

/** A mission's screen, the missions menu beside it (under it on a phone). */
function Paged({ lead, children }: { lead: string; children: ReactNode }) {
  const widths = useData(panes);

  return (
    <div
      data-panes
      // the panes' widths as the tab kept them (Splitter): the menu's here, the brief's in its pane
      ref={(node) => {
        node?.style.setProperty("--menu-w", `${widths.menu}px`);
        node?.style.setProperty("--brief-w", `${widths.brief}px`);
      }}
      className="flex min-h-0 flex-1"
    >
      <Menu lead={lead} />
      <Strip lead={lead}>{children}</Strip>
    </div>
  );
}

/**
 * A mission: with a lead, its chat first and its brief beside it; with none, its brief. A lead on a linked host (far.ts)
 * is its lead as one here is: its chat shows in place, read and sent through that host once `homes` names it
 * (far-homes.ts), so the chat never reads here first (the human, 12-17: "i just want to always talk to the chat lead").
 */
export function MissionChat({ project, slug }: Key) {
  const far = useData(bridge.live.farLeads.where({}));
  const routed = useData(homes);
  const lead = useData(agents, (list) => {
    const here = list.find(
      (agent) =>
        agent.labels.role === "lead" &&
        agent.labels.project === project &&
        agent.labels.mission === slug,
    );
    if (here) return here.id;

    const there = [...far].find(
      (one) =>
        one.agent.labels.role === "lead" &&
        one.agent.labels.project === project &&
        one.agent.labels.mission === slug,
    );
    return there && routed[there.agent.id] === there.server ? there.agent.id : "";
  });
  const swiper = useResource(swipe);
  const shown = useData(chat);
  const brief = useRun(setChat);

  return (
    <>
      <Paged lead={lead}>
        <TopBar
          desktopOnly
          back={false}
          actions={
            <>
              {/* with a lead, below xl the brief lies under the chat: this shows it, and the chat again */}
              {lead ? (
                <Tip label="The brief" keys="brief">
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label="The brief"
                    aria-pressed={!shown}
                    className="@min-[58rem]/mission:hidden"
                    onClick={() => brief.run({ input: !shown })}
                  >
                    <ScrollText />
                  </Button>
                </Tip>
              ) : null}
            </>
          }
        >
          <h1 className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Open the missions"
              className="-ml-1.5 text-muted-foreground md:hidden"
              onClick={(event) => swiper.open(event.currentTarget.closest("[data-swipe]"))}
            >
              <MenuIcon />
            </Button>
            <span className="truncate">
              <span className="font-normal text-muted-foreground">{project}/</span>
              {slug}
            </span>
            {/* a long run, the main checkout: quiet marks beside the name (new-new) */}
            <Marks project={project} slug={slug} />
          </h1>
        </TopBar>
        <div className="relative flex min-h-0 flex-1">
          {lead ? <ChatPane project={project} slug={slug} lead={lead} /> : null}
          <BriefPane project={project} slug={slug} lead={lead} />
        </div>
      </Paged>
    </>
  );
}
