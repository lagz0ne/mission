import { Link, Navigate, useRouterState } from "@tanstack/react-router";
import { data, operation } from "@tinkered/core";
import { useData, useResource, useRun } from "@tinkered/react";
import { cn } from "cn";
import {
  ChevronLeft,
  ChevronRight,
  Menu as MenuIcon,
  MessageSquareWarning,
  PanelRightClose,
  PanelRightOpen,
  ScrollText,
  UserRound,
} from "lucide-react";
import { useCallback, useId, type ReactNode } from "react";
import { z } from "zod/mini";

import { board } from "@/board";
import { retiring, retiringHold } from "@/board/admin";
import { Answer, AnsweredMark, AskLeg, type AskOf } from "@/board/answer-box";
import { answerSays, unsent } from "@/board/answered";
import { AskText } from "@/board/ask-view";
import type { Leg } from "@/board/contract";
import { FirstDoer } from "@/board/first-doer-bar";
import { AdminFailed, NewMission } from "@/board/life";
import { askKey, asksOf, waitsOf } from "@/board/list";
import { Age, Marks, MissionRow } from "@/board/mission-row";
import { making } from "@/board/new-draft";
import { type Group, groupsOf, groupWaits, permissionWaits } from "@/board/order";
import { pinsShown, type PinShown } from "@/board/pins";
import { questionsShown } from "@/board/questions";
import { LegIcon } from "@/board/road";
import { chatChip } from "@/components/chat-chip";
import { numberBox } from "@/components/number-box";
import { Tip } from "@/components/tip";
import { Button } from "@/components/ui/button";
import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import { chatPlace } from "@/paseo/chat-place";
import { ChatBody } from "@/paseo/chat-screen";
import type { Agent } from "@/paseo/contract";
import { doerOf, type DoerCard } from "@/paseo/doer-of";
import { offDay } from "@/paseo/far";
import { chatPlaces } from "@/paseo/far-homes";
import { marks, toggleFind } from "@/paseo/find";
import { homes } from "@/paseo/homes";
import { leadOf } from "@/paseo/lead-of";
import { LinkedText, LinkFrom } from "@/paseo/links";
import { peerCalls } from "@/paseo/peer";
import { Subject } from "@/paseo/permits";
import { MissionSpace } from "@/paseo/spaces-screen";
import { SwitchedOff } from "@/paseo/switched-off";
import { listKit, terminalList } from "@/paseo/terminals";
import { Working, type Work } from "@/paseo/working";
import { keys } from "@/shell/keys";
import {
  activeDays,
  briefOpen,
  chat,
  menu,
  older,
  setBrief,
  setChat,
  setOlder,
} from "@/shell/state";
import { TopBar } from "@/shell/top-bar";
import { OwnedTerms } from "@/terms/owned";

import { Admin } from "./admin";
import { Bar } from "./bar";
import { BriefMore, HowItRuns } from "./brief-more";
import { MenuGroups } from "./menu-groups";
import { doerShown, plainLine, showDoer } from "./pair";
import {
  PinChip,
  PinOpen,
  PinPanel,
  PinUndo,
  panelShown,
  QuestionSheet,
  showPanel,
} from "./pin-bar";
import { PlaceFrame, PlaceMenu } from "./place-panes";
import { openReporter, ProjectChat } from "./project-chat";
import {
  type Asked,
  QuestionChip,
  QuestionDock,
  QuestionPanel,
  QuestionUndo,
} from "./question-bar";
import { Splitter } from "./splitter";
import { swipe } from "./swipe";
import { WaitCount } from "./wait-count";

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
  const placed = useData(making, (now) => now?.placed);
  const fold = useRun(setBrief);
  // its rows are there before the mission is read, so nothing under it moves
  const layout = "h-13 shrink-0 bg-card max-sm:order-1 max-sm:h-7 sm:border-b";
  if (!mission) return <div data-head className={layout} />;

  return (
    <div data-head className={layout}>
      <div className="mx-auto flex h-full w-full max-w-2xl items-center gap-3 px-6 max-sm:px-4">
        <span className="shrink-0 text-xs text-muted-foreground max-sm:sr-only">Progress</span>
        {placed?.lead === lead ? (
          <span role="status" className="max-w-1/2 truncate text-xs">
            Lead on {placed.name}
          </span>
        ) : null}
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

/** A blocker's name: red while it waits on the human; answered, a quiet check mark and a muted name (b-answered). */
function WaitLeg({ project, slug, leg, quiet }: Key & { leg: Leg; quiet: boolean }) {
  const says = useResource(answerSays);
  const open = useData(unsent);
  const done = says.shown(
    { project, slug, leg: leg.leg, since: leg.since, answered: leg.answered },
    open,
  );
  return <AskLeg name={leg.leg} done={done} quiet={quiet} className="gap-2" icon="size-4" />;
}

/**
 * The blockers: what waits on you, each ask with its box, in a flat stack as the road's groups (the human, 12-14: "the
 * ask-area right now is a little bit too big and bordered, rather use a horizontal border to split the area"); none,
 * no group. The rest is on the road.
 */
function Waits({ project, slug, lead }: Key & { lead: string }) {
  const mission = useData(board.live.missions.of({ project, slug }));
  const asksIn = useResource(asksOf);
  const open = useData(unsent);
  const asks = mission ? asksIn(mission, open) : [];
  // retired, or its server switched off for good: its asks wait for its next lead
  const day = useResource(offDay);
  const off = useData(bridge.live.farReach, (hosts) => day(hosts, mission?.host));
  const quiet = !!(mission?.retired || off);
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
              <WaitLeg project={project} slug={slug} leg={leg} quiet={quiet} />
              <span className="ml-auto flex shrink-0 items-baseline gap-1 text-muted-foreground">
                asked <Age at={leg.since} />
              </span>
            </span>
            <AskText text={leg.text} small />
            <Answer
              ask={{ project, slug, leg: leg.leg, since: leg.since, answered: leg.answered }}
              agent={lead}
            />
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
              "min-w-16 flex-1 truncate text-sm [&_a]:underline [&_a]:underline-offset-2 group-open/leg:whitespace-normal group-open/leg:wrap-anywhere",
              leg.state === "next" && "text-muted-foreground",
            )}
          >
            <LinkedText text={leg.text} />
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
 * The controls scroll together. The answer stays the width of the chat, outside that scroll. One panel open at a time, a
 * question's or the pins' (pin-bar.tsx); the lead's chat and the main doer's have ids of their own. A pin about a leg
 * that asks shows in its question, not as a pin of its own.
 */
function AskBar({
  project,
  slug,
  lead,
  asked,
  work,
  start,
  children,
}: Key & {
  lead: string;
  asked: Asked;
  work: Work;
  start?: ReactNode;
  children?: ReactNode;
}) {
  const mission = useData(board.live.missions.of({ project, slug }));
  const asksIn = useResource(asksOf);
  const open = useData(unsent);
  const asks = mission ? asksIn(mission, open) : [];
  const prefix = useId();
  const { pins } = useData(pinsShown({ project, slug }));
  const active = useData(panelShown({ lead }));
  const show = useRun(showPanel);
  const panels = asks.map(({ leg, since, answered, text }) => ({
    ask: { project, slug, leg, since, answered },
    id: prefix + encodeURIComponent(JSON.stringify([project, slug, leg])),
    text,
    pins: pins.filter((one) => one.leg === leg),
  }));
  const loose = pins.filter((one) => !asks.some(({ leg }) => leg === one.leg));
  const { pinned, unpinned } = useData(questionsShown({ chat: asked.chat }));
  const mine = { ...asked, lead, panel: `${prefix}questions` };
  const shown =
    panels.some(({ id }) => id === active) ||
    (loose.length && active === `${prefix}pins`) ||
    (pinned.length + unpinned.length && active === mine.panel);

  return (
    <div
      data-over-box
      className="min-w-0 shrink-0 not-has-[:is(button,a,[data-working],[data-work-stale],[data-first-doer])]:hidden"
    >
      <FirstDoer project={project} slug={slug} />
      <QuestionSheet
        active={shown ? active : ""}
        lead={lead}
        rail={
          <Working {...work} start={start}>
            <PinChip
              project={project}
              slug={slug}
              pins={loose}
              panel={`${prefix}pins`}
              lead={lead}
            />
            <PinUndo project={project} slug={slug} />
            <QuestionChip {...mine} />
            <QuestionUndo chat={mine.chat} />
            {panels.length ? (
              <ol data-ask-bar aria-label="Asks" className="flex shrink-0 gap-1">
                {panels.map(({ ask, id }) => (
                  <AskLine
                    key={id}
                    ask={ask}
                    id={id}
                    expanded={id === active}
                    lead={lead}
                    quiet={!!mission?.retired}
                  />
                ))}
              </ol>
            ) : null}
            {children}
          </Working>
        }
      >
        <PinPanel project={project} slug={slug} pins={loose} panel={`${prefix}pins`} lead={lead} />
        <QuestionPanel {...mine} />
        {panels.map(({ ask, id, text, pins }) => (
          <div
            key={id}
            id={id}
            data-ask-panel={ask.leg}
            hidden={id !== active}
            className="flex min-h-0 flex-col"
          >
            <Answer pinned={pins.length > 0} ask={ask} agent={lead} onSent={() => show.run({ input: { id: "", lead } })}>
              <AskPins
                open={id === active}
                panel={id}
                pins={pins}
                text={text}
                project={project}
                slug={slug}
                lead={lead}
              />
            </Answer>
          </div>
        ))}
      </QuestionSheet>
    </div>
  );
}

/** An ask's words; with a pin about its leg that has a card, that card says them. Under it, how to take the pin off. */
function AskPins(
  props: Key & { open: boolean; panel: string; pins: readonly PinShown[]; text: string; lead: string },
) {
  const { open, panel, pins, text, ...at } = props;
  return (
    <>
      {pins.some((one) => one.card !== "") ? null : <AskText text={text} small />}
      {open
        ? pins.map((pin) => (
            <PinOpen key={pin.pin} {...at} askPanel={panel} pin={pin} line={pin.card !== ""} />
          ))
        : null}
    </>
  );
}

/** The leg stays available to answer again after its first answer. quiet: the mission is retired, no ask waits on you. */
function AskLine(props: {
  ask: AskOf;
  id: string;
  expanded: boolean;
  lead: string;
  quiet: boolean;
}) {
  const { ask, id, expanded, lead, quiet } = props;

  const says = useResource(answerSays);
  const keyOf = useResource(askKey);
  const done = says.shown(ask, useData(unsent));
  const show = useRun(showPanel);
  const waits = quiet ? " waits for its next lead · " : " waits on you · ";
  return (
    <li data-ask={ask.leg}>
      <button
        type="button"
        id={id + "-chip"}
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => show.run({ input: { id: expanded ? "" : id, lead, ask: keyOf(ask) } })}
        className={cn(chatChip, "group/ask text-muted-foreground aria-expanded:bg-muted")}
      >
        <AskLeg name={ask.leg} done={done} quiet={quiet} className="gap-1" icon="size-3.5" />
        <span className="sr-only">{done ? " waits on the lead" : waits}</span>
        {done ? <AnsweredMark ask={ask} /> : <span className="text-foreground">Answer</span>}
        <ChevronRight aria-hidden className="size-3.5 shrink-0 group-aria-expanded/ask:rotate-90" />
      </button>
    </li>
  );
}

/**
 * What to do with the mission (Admin), drawn once in the mission's strip, which stays as the width changes: over the top
 * bar's right end when wide, over a phone's header row (the chat's name row, or the brief's top row) when narrow. So a
 * start or retire on its way keeps its state through a turn of the phone. The rows keep its width free (--admin-w).
 */
function AdminSpot({ project, slug }: Key) {
  return (
    <div
      data-admin-spot
      ref={(node) => {
        const strip = node?.parentElement;
        if (!node || !strip) return;

        const watch = new ResizeObserver(() =>
          strip.style.setProperty("--admin-w", `${node.offsetWidth}px`),
        );
        watch.observe(node);
        return () => watch.disconnect();
      }}
      className="absolute top-0 right-6 z-30 flex h-11 items-center max-sm:right-1 max-sm:h-10"
    >
      <Admin project={project} slug={slug} />
    </div>
  );
}

/** Keep selection by agent, independent of the ordering and of the administration picker. */
function ChatDoers({
  project,
  slug,
  children,
}: Key & {
  children: (view: {
    active?: DoerCard;
    cards: DoerCard[];
    known: boolean;
    title: string;
  }) => ReactNode;
}) {
  const roster = useResource(doerOf);
  const reach = useData(bridge.live.reach);
  const far = useData(bridge.live.farDoers.where({}));
  const all = useData(
    agents,
    (agents) => roster.list({ project, slug, agents, far, reach }),
    roster.sameList,
  );
  const routed = useData(homes);
  const places = useResource(chatPlaces);
  const place = useResource(chatPlace);
  const selected = useData(doerShown, (shown) => shown[`${project}/${slug}`]?.id);

  // Number before filtering: a linked chat must wait for its route without renumbering its siblings.
  const goes = ({ agent: { id }, server }: DoerCard) =>
    (routed[id] ?? "") === place({ agent: id, server });
  const cards = all.filter(goes);
  const active = selected
    ? cards.find(({ agent }) => agent.id === selected)
    : (cards.findLast((one) => !one.stale) ?? cards.at(-1));
  const title = active && all.length > 1 ? `Doer ${active.slot}` : "Doer";
  const known = reach === "on" && cards.length === all.length;
  const held = places.of(all.map(({ agent, server }) => ({ agent: agent.id, server })));
  return (
    <>
      {/* its doers here, not another server's agents of the same ids */}
      <span hidden ref={held} />
      {children({ active, cards, known, title })}
    </>
  );
}

/**
 * The lead's chat, the screen a mission with a lead opens on; on a phone, the brief is a swipe away beside it. One
 * screen for every mission (pair-phone, the human, 12-22): over the lead's box, the agents at work (AtWork); a doer
 * opens from its row in the lead's chat place (DoerScreen): beside the brief when wide, full screen on a phone.
 */
function ChatPane({ project, slug, lead }: Key & { lead: string }) {
  return (
    <ChatDoers project={project} slug={slug}>
      {({ active, cards, known, title }) => (
        <Chats
          project={project}
          slug={slug}
          lead={lead}
          doer={active?.agent}
          cards={cards}
          known={known}
          title={title}
        />
      )}
    </ChatDoers>
  );
}

/** The lead's chat, its agents at work over its box, and the doer's chat over it (ChatPane). */
function Chats({
  project,
  slug,
  lead,
  doer,
  cards,
  title,
  known,
}: Key & { lead: string; doer?: Agent; cards: DoerCard[]; title: string; known: boolean }) {
  const shown = useData(chat);
  const brief = useRun(setChat);
  const show = useRun(showDoer);
  const mark = useResource(marks);
  const toggle = useRun(toggleFind);
  const all = useResource(keys);
  const key = `${project}/${slug}`;
  const how = useData(doerShown, (all) => all[key]?.how ?? "");
  // the doer over the lead's chat: full screen (a phone), or in the main place beside the brief (wide)
  const full = doer !== undefined && how !== "";
  // a doer row: in the lead's chat place; on a phone (the chat pane lies over the brief) full screen
  const openDoer = (node: HTMLElement, id: string) => {
    const pane = node.closest("[data-chat-pane]");
    const narrow = pane instanceof HTMLElement && getComputedStyle(pane).position === "relative";
    show.run({ input: { key, id, how: narrow ? "full" : "main" } });
  };
  // ⌘F finds in the doer's chat while it is shown; else in the lead's
  const findIn = (node: HTMLElement) => {
    const within = node.querySelector("[data-doer-full]");
    return doer && within ? { agent: doer.id, within } : { agent: lead, within: node };
  };
  const openBrief = (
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
  );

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

          const { agent, within } = findIn(node);
          const field = within.querySelector<HTMLInputElement>("[data-find] input");
          if (field) return field.select();

          mark.clear(agent);
          toggle.run({ input: { agent } });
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
      {/* a phone's header: the mission's name, and what to do with the mission (the top bar has both wide) */}
      <div
        data-phone-head
        className="flex h-10 shrink-0 items-center gap-2 pr-[calc(var(--admin-w,0px)+0.5rem)] pl-3 sm:hidden"
      >
        <h1 data-mission-name title={key} className="flex min-w-0 flex-1 text-xs font-medium">
          <span className="max-w-2/5 truncate font-normal text-muted-foreground">{project}</span>
          <span className="font-normal text-muted-foreground">/</span>
          <span className="truncate">{slug}</span>
        </h1>
      </div>
      {/* the lead's chat keeps its place in the tree as a doer comes or goes: its scroll, its draft and its open
          lines stay; the doer full screen lies over it */}
      <div
        // the mission crosses 58rem with the doer open: the main place when wide, full screen when narrow
        ref={(node) => {
          if (!node || how === "" || !doer) return;

          const watch = new ResizeObserver(() => {
            const narrow = getComputedStyle(node.parentElement ?? node).position === "relative";
            if (narrow === (how === "full")) return;
            show.run({ input: { key, id: doer.id, how: narrow ? "full" : "main" } });
          });
          watch.observe(node);
          return () => watch.disconnect();
        }}
        className="relative flex min-h-0 flex-1 flex-col"
      >
        {/* covered by the doer full screen: out of reach of the keys and of a screen reader, still drawn */}
        <div data-lead-chat inert={full} className="flex min-h-0 flex-1 flex-col">
          <ChatBody
            agent={lead}
            phoneAction={openBrief}
            dock={(work) => (
              <AskBar
                work={work}
                project={project}
                slug={slug}
                lead={lead}
                asked={{ chat: key, agent: lead }}
              >
                <AtWork cards={cards} project={project} slug={slug} onDoer={openDoer} />
                <OwnedTerms project={project} slug={slug} />
              </AskBar>
            )}
          />
        </div>
        <DoerOver
          project={project}
          slug={slug}
          lead={lead}
          doer={doer}
          how={how}
          title={title}
          known={known}
          cards={cards}
          onDoer={openDoer}
        />
      </div>
    </section>
  );
}

/**
 * The doer over the lead's chat (Chats), in its place: full screen on a phone, with ‹ Lead back; wide, in the main place
 * beside the brief, with the agents at work over its box and the lead first among them, the way back (the human, 12-24:
 * "the way to go back is using the panel where all of workings and doer showing on"). In the main place its box takes
 * the keys, and the lead's asks stay in sight over it. A doer at rest (closed: its daemon let its session go; a message
 * wakes it) stays there; one gone from the list (archived) goes back to Lead. A list not read yet (known false: its
 * daemon out of reach) is not gone.
 */
function DoerOver({
  project,
  slug,
  lead,
  doer,
  how,
  title,
  known,
  cards,
  onDoer,
}: Key & {
  lead: string;
  doer?: Agent;
  how: string;
  title: string;
  known: boolean;
  cards: DoerCard[];
  onDoer: (node: HTMLElement, id: string) => void;
}) {
  if (!doer) return how && known ? <BackToLead project={project} slug={slug} /> : null;
  if (!how) return null;

  return (
    <DoerScreen
      project={project}
      slug={slug}
      lead={lead}
      doer={doer}
      title={title}
      main={how === "main"}
      cards={cards}
      onDoer={onDoer}
    />
  );
}

/** The doer is gone from the list (archived) while its chat was shown: back to Lead (DoerOver). */
function BackToLead({ project, slug }: Key) {
  const show = useRun(showDoer);

  return (
    <span
      hidden
      ref={(node) =>
        node ? show.run({ input: { key: `${project}/${slug}`, how: "" } }) : undefined
      }
    />
  );
}

/**
 * What takes Esc first, so it does not go back to the lead (DoerScreen): pressed in an open menu, picker or dialog, the
 * find bar, the @ or / list over the box, an open ask, a terminal (escIn); or while a menu or dialog shows on the page
 * (escOpen), or find, the list, an ask or the settings picker shows in the doer's chat (escHere).
 */
const escIn =
  "[role=dialog], [role=alertdialog], [role=menu], [role=listbox], details[open], [data-find], [data-hint], [data-ask-panel], .xterm";

const escOpen = "[role=dialog], [role=alertdialog], [role=menu]";

const escHere = "[data-find], [role=listbox], [data-ask-panel], details[data-controls][open]";

/** The doer's chat over the lead's (DoerOver); main: in the main place, wide. */
function DoerScreen({
  project,
  slug,
  lead,
  doer,
  title,
  main,
  cards,
  onDoer,
}: Key & {
  lead: string;
  doer: Agent;
  title: string;
  main: boolean;
  cards: DoerCard[];
  onDoer: (node: HTMLElement, id: string) => void;
}) {
  const show = useRun(showDoer);
  const swiper = useResource(swipe);
  const key = `${project}/${slug}`;
  // the questions typed to this doer; the lead's stay over the lead's box
  const server = cards.find((one) => one.agent.id === doer.id)?.server ?? "";
  const asked = { chat: `${server} ${doer.id}`, agent: doer.id };
  // back from the main place: the keys go to the lead's box once it is no longer covered (inert)
  const back = (from: Element) => {
    const covered = from.closest("[data-chat-pane]")?.querySelector("[data-lead-chat]");
    if (covered instanceof HTMLElement) {
      const uncovered = new MutationObserver(() => {
        if (covered.inert) return;
        uncovered.disconnect();
        // its box, not the first field in it (an ask's answer box, folded)
        covered.querySelector<HTMLElement>("[data-composer] textarea")?.focus();
      });
      uncovered.observe(covered, { attributes: true, attributeFilter: ["inert"] });
    }
    show.run({ input: { key, how: "" } });
  };

  return (
    <section
      data-doer-full
      data-doer-main={main ? "" : undefined}
      aria-label="Doer's chat"
      className="absolute inset-0 z-20 flex flex-col bg-background"
      ref={(node) => {
        if (!node || !main) return;

        // wide, Esc goes back to the lead too, when nothing else takes it: pressed in or while what takes it first
        // shows (escIn, escOpen, escHere), read before the page's own keys run (capture), as they may shut it on this same key
        let taken = false;
        const before = (event: KeyboardEvent) => {
          const target = event.target instanceof Element ? event.target : null;
          const shown = [...document.querySelectorAll(escOpen), ...node.querySelectorAll(escHere)];
          const open = shown.some((one) => one.checkVisibility());
          taken = Boolean(target?.closest(escIn)) || open;
        };
        // Esc alone: not held, not in a word being composed, not taken by a field, a menu or a dialog, no other key
        const onKey = (event: KeyboardEvent) => {
          const more = [event.repeat, event.isComposing, event.defaultPrevented, event.metaKey];
          const mods = [event.ctrlKey, event.altKey, event.shiftKey, taken];
          if (event.key !== "Escape" || [...more, ...mods].includes(true)) return;

          event.preventDefault();
          back(node);
        };
        window.addEventListener("keydown", before, true);
        window.addEventListener("keydown", onKey);
        return () => {
          window.removeEventListener("keydown", before, true);
          window.removeEventListener("keydown", onKey);
        };
      }}
      // a phone (Strip begins the touch): a swipe right takes only this screen off, back to the lead's chat, as
      // ‹ Lead does; any other move is Strip's. Not with the menu open, nor with the chat aside over the brief.
      onTouchMove={(event) => {
        const free = !event.currentTarget.closest(
          "[data-swipe][data-menu], [data-chat-pane][data-aside]",
        );
        if (free && swiper.slide(event, event.currentTarget, 1)) event.stopPropagation();
      }}
      onTouchEnd={(event) => {
        const back = () => show.run({ input: { key, how: "" } });
        if (swiper.leave(event, back)) event.stopPropagation();
      }}
    >
      {/* who it is and its state; on a phone ‹ Lead goes back, wide the lead on the strip over the box does */}
      <header
        className={cn(
          "flex h-9 shrink-0 items-center gap-2 border-b text-xs",
          main ? "px-4 max-sm:px-3" : "px-2",
        )}
      >
        {main ? null : (
          <button
            type="button"
            data-back-lead
            // the keys go on in the doer: off the row that opened it, now covered
            autoFocus
            onClick={() => show.run({ input: { key, how: "" } })}
            className="rounded-md px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            ‹ Lead
          </button>
        )}
        <span className="min-w-0 truncate">
          {title} · {stateWord.get(doer.status) ?? doer.status}
        </span>
      </header>
      {/* a newer doer that takes over gets a chat of its own: no scroll place or open line of the old one. In
          the main place the lead's asks and the agents at work stay over the doer's box, where they are over the
          lead's, so nothing moves; Lead first on the strip goes back */}
      <ChatBody
        key={doer.id}
        agent={doer.id}
        to="the doer"
        // in the main place the keys go on in the doer's box; full screen on a phone, on ‹ Lead (no keyboard pops up)
        focus={main}
        dock={
          main
            ? (work) => (
                <AskBar
                  work={work}
                  project={project}
                  slug={slug}
                  lead={lead}
                  asked={asked}
                  start={
                    // first on the strip, and in sight at its left edge as it scrolls sideways to the shown doer's card
                    <div className="sticky -left-3 z-10 -mr-1 -ml-3 shrink-0 bg-background pr-1 pl-3 sm:-left-6 sm:-ml-6 sm:pl-6">
                      <button
                        type="button"
                        data-work-row="lead"
                        onClick={(event) => back(event.currentTarget)}
                        className={cn(chatChip, "text-muted-foreground")}
                      >
                        <ChevronLeft aria-hidden className="size-3.5 shrink-0" />
                        Lead
                      </button>
                    </div>
                  }
                >
                  <AtWork
                    cards={cards}
                    project={project}
                    slug={slug}
                    shown={doer.id}
                    onDoer={onDoer}
                  />
                  <OwnedTerms project={project} slug={slug} />
                </AskBar>
              )
            : (work) => <QuestionDock work={work} {...asked} />
        }
      />
    </section>
  );
}

/** An agent's state in words, as a mission's row says its lead's; closed is at rest too (a message wakes it). */
const stateWord = new Map([
  ["running", "at work"],
  ["initializing", "starting"],
  ["idle", "at rest"],
  ["error", "error"],
  ["closed", "at rest"],
]);

/** Each card opens its own agent, even while another doer is shown; the shown doer's is current, and a tap on it does nothing. */
function AtWork({
  project,
  slug,
  cards,
  shown,
  onDoer,
}: Key & {
  cards: DoerCard[];
  shown?: string;
  onDoer: (node: HTMLElement, id: string) => void;
}) {
  if (!cards.length) return null;

  return (
    <ol data-at-work aria-label="At work" className="flex shrink-0 gap-1">
      {cards.map(({ agent, server, slot }) => (
        <DoerRow
          key={agent.id}
          project={project}
          slug={slug}
          doer={agent}
          slot={slot}
          server={server || undefined}
          current={agent.id === shown}
          onDoer={(node) => onDoer(node, agent.id)}
        />
      ))}
    </ol>
  );
}

/** A doer's state dot: green at work, red in error, grey at rest. */
function StateDot({ status }: { status: string }) {
  return (
    <span
      data-state-dot={status}
      aria-hidden
      className={cn(
        "size-2 shrink-0 rounded-full",
        status === "running"
          ? "bg-leg-done"
          : status === "error"
            ? "bg-signal"
            : "bg-muted-foreground/40",
      )}
    />
  );
}

/** Replace the doer's icon with a warning while it needs an answer. */
function DoerRow({
  project,
  slug,
  doer,
  server,
  slot,
  current,
  onDoer,
}: Key & {
  doer: Agent;
  slot: number;
  server?: string;
  current?: boolean;
  onDoer: (node: HTMLElement) => void;
}) {
  // the shown doer's card comes into sight on the strip, which scrolls sideways when the cards do not fit; once, so a
  // scroll of the strip stays
  const reveal = useCallback(
    (node: HTMLElement | null) => node?.scrollIntoView({ block: "nearest", inline: "nearest" }),
    [],
  );

  return (
    <li>
      <button
        type="button"
        data-work-row="doer"
        ref={current ? reveal : undefined}
        aria-current={current ? "true" : undefined}
        onMouseDown={current ? (event) => event.preventDefault() : undefined}
        onClick={(event) => (current ? undefined : onDoer(event.currentTarget))}
        className={cn(
          chatChip,
          "max-w-80 text-left text-muted-foreground aria-current:bg-muted aria-current:text-foreground max-sm:max-w-64",
        )}
      >
        <span className="sr-only">Doer </span>
        <span className="relative flex h-4 w-4.5 shrink-0 items-start">
          <span
            data-doer-slot={slot}
            className={cn(
              numberBox,
              "absolute -right-0.5 -bottom-0.5 z-10 h-2.5 min-w-2.5 bg-card px-[1.5px] text-[8px]/none text-muted-foreground",
            )}
          >
            {slot}
          </span>
          {doer.asks.length > 0 ? (
            <DoerWait />
          ) : doer.terminal ? (
            <TermWait term={doer.terminal} server={server} dir={server ? doer.cwd : undefined} />
          ) : (
            <UserRound aria-hidden className="size-3.5 shrink-0" />
          )}
        </span>
        <span className="sr-only"> · </span>
        <DoerWords card project={project} slug={slug} doer={doer} server={server} />
        <span className="shrink-0"> · </span>
        <Age at={doer.updatedAt} />
        <ChevronRight aria-hidden className="ml-auto size-3.5 shrink-0" />
      </button>
    </li>
  );
}

function DoerWait() {
  return (
    <MessageSquareWarning
      data-waits
      aria-label="Waits on you"
      role="img"
      className="size-3.5 shrink-0 text-signal-text"
    />
  );
}

/** Only show the wait while the doer's own daemon still has its terminal. */
function TermWait({
  term,
  server,
  dir: far,
}: {
  term: { id: string; workspace: string };
  server?: string;
  dir?: string;
}) {
  const kit = useResource(listKit);
  const spaces = useData(bridge.live.workspaces.where({}));
  const dir = far ?? [...spaces].find((one) => one.id === term.workspace)?.dir ?? "";
  const key = `${server === undefined ? "" : `${server} `}${term.workspace} ${term.id}`;
  const gone = useData(terminalList, (list) => list.heard[key] === "gone");

  return (
    <span ref={kit.list(term.workspace, dir, term.id, server)} className="contents">
      {gone ? <UserRound aria-hidden className="size-3.5 shrink-0" /> : <DoerWait />}
    </span>
  );
}

/** In the work card the first visible word is the current leg, or the state if no leg is held. */
function DoerWords({
  project,
  slug,
  doer,
  server,
  card,
}: Key & { doer: Agent; server?: string; card?: boolean }) {
  // how its daemon is reached: a line read while it was out is read again as it comes back
  const far = useData(bridge.live.farReach);
  const here = useData(bridge.live.reach);
  const up = server
    ? JSON.stringify(Object.values(far).find((one) => one.server === server)?.reach)
    : here;

  return (
    <>
      <DoerLeg
        project={project}
        slug={slug}
        doer={doer}
        first={card}
        className="max-w-32 min-w-0 truncate text-foreground"
      />
      <span className={cn("shrink-0", card && doer.status === "error" && "text-signal-text")}>
        {card ? null : " · "}
        {stateWord.get(doer.status) ?? doer.status}
      </span>
      {/* a newer doer that takes over gets a line of its own: none of the old one's kept */}
      <DoerLine key={`${server} ${doer.id}`} doer={doer} server={server} up={up} />
    </>
  );
}

/**
 * The leg a doer holds now: the now leg its newest open stream is on (the ledger's `by`: `paseo-` and the first 7 of
 * its id, and its host's name after an @ for one on a linked host). A stream on a leg that is not now, another agent's, or none: no leg (not its label, which says only what it
 * was made for).
 */
function DoerLeg({
  project,
  slug,
  doer,
  className,
  first,
}: Key & { doer: Agent; className?: string; first?: boolean }) {
  const mission = useData(board.live.missions.of({ project, slug }));
  const by = `paseo-${doer.id.slice(0, 7)}`;
  const now = new Set(
    (mission?.legs ?? []).filter((one) => one.state === "now").map((one) => one.leg),
  );
  const held = (mission?.open ?? [])
    // a doer on a linked host signs as `paseo-<7>@<host>` (src/mission/ctx.ts, actor)
    .filter((one) => one.by.split("@")[0] === by && now.has(one.leg))
    .toSorted((a, b) => b.at.localeCompare(a.at))[0];

  if (!held) return null;
  if (!first) return <span className={className}>{` · ${held.leg}`}</span>;

  return (
    <>
      <span className={className}>{held.leg}</span>
      <span className="shrink-0"> · </span>
    </>
  );
}

/**
 * Each doer's newest line, shared by the brief's Doer block and the Doer row over the lead's box (P2 #2): one timeline
 * read for each move of the doer, however many places show it. By `<server> <id>`: the move it read (`read`) and the
 * line it found. Reads come only from a shown line (DoerLine): none shows, none is read.
 */
const doerLines = data<Readonly<Record<string, { read: string; ticket: number; line?: Said }>>>({
  label: "chats.doerLines",
  initial: {},
});

/**
 * Reads a doer's newest line, once a move (`at`: its change time and its daemon's reach): a second place that shows the
 * same move reads nothing more. A read on its way keeps the last line; one that ended says what it found, also nothing.
 */
/** A tool call as the card says it: a shell command (that one ran), a file step (the file's name), or another tool. */
const toolLine = operation({
  label: "chats.doerLine.tool",
  run: (_, { input: { name, detail } }: { input: { name: string; detail: object } }): Said => {
    // a shell command, by its detail whatever the tool's name (Bash, Codex's shell): only that one ran, never its
    // text nor the tool's name (the human, 12-24: "Thẻ doer: ẩn lệnh, chỉ ghi là đang chạy lệnh")
    const shell = [Reflect.get(detail, "type") === "shell", Reflect.has(detail, "command")];
    if (shell.includes(true)) return { command: true };

    // a file step: what it does and the file's name only, never its path (the human, 12-24: quiet, "editing
    // parity.ts"); by its detail, else the tool's name
    const path: unknown = Reflect.get(detail, "filePath");
    const kind = String(Reflect.get(detail, "type") ?? "");
    const step = fileSteps.get(kind) ?? fileSteps.get(name.toLowerCase());
    if (step && typeof path === "string" && path) {
      return { step, file: path.split(/[\\/]/).filter(Boolean).at(-1) ?? path };
    }

    // only the field the line draws (Subject's: permits.tsx), not a tool's whole output: the line stays small while
    // the tab keeps it
    const field = ["filePath", "url", "query", "pattern"]
      .filter((one) => typeof Reflect.get(detail, one) === "string")
      .slice(0, 1);

    return {
      tool: name,
      detail: Object.fromEntries(field.map((one) => [one, Reflect.get(detail, one)])),
    };
  },
});

const readDoerLine = operation({
  label: "chats.doerLine.read",
  input: z.object({ agent: z.string(), server: z.optional(z.string()), at: z.string() }),
  depends: {
    timeline: bridge.api["agent.timeline"],
    lines: doerLines.controller,
    plain: plainLine,
    toolLine,
  },
  run: async ({ timeline, lines, plain, toolLine }, { input: { agent, server, at } }) => {
    const of = `${server ?? ""} ${agent}`;
    const was = lines.get()[of] ?? { read: "", ticket: 0 };
    if (was.read === at) return;

    // each read its own ticket: a move can come back (a daemon out, then on again), so `at` alone does not say which
    // read is the newest
    const ticket = was.ticket + 1;
    lines.set({ ...lines.get(), [of]: { ...was, read: at, ticket } });
    // enough items that a run of ones with no words still leaves a line
    const page = await timeline.run({ input: { agent, limit: 20, server } }).catch(() => undefined);
    // a newer read took over
    if (lines.get()[of]?.ticket !== ticket) return;

    // a read that failed keeps no mark: the next place that shows the line reads again
    const { read, entries } = page
      ? { read: at, entries: page.entries }
      : { read: "", entries: [] };
    // the newest item a person reads: the doer's own words, an error's message, a tool as the chat draws it, a
    // finished job; an item with no words (or a message to the doer) is skipped, and the line before it stays
    const line = entries
      .map((entry): Said | undefined => {
        const item: { type: string; name?: unknown; detail?: unknown } = entry.item;
        if (item.type !== "tool_call") {
          const value: unknown = Reflect.get(item, wordField[item.type] ?? "");
          // its first line as plain words: a reply's markdown marks (stars, backticks) do not show in a one-line row; an
          // error is plain text already, as the chat draws it (chat-screen.tsx, Failure)
          const words =
            typeof value === "string" ? plain(value, item.type === "assistant_message") : "";
          return words ? { words } : undefined;
        }
        // a peer's words (a message to the doer, an agent that finished): Paseo's calls the chat draws as lines, no tool
        if (peerCalls.has(String(item.name))) return undefined;
        // Paseo's own call for a background job's end (its provider's task notification): no tool the doer ran
        if (item.name === "task_notification") return { words: "a job finished" };

        return toolLine.run({ input: { name: String(item.name), detail: Object(item.detail) } });
      })
      .findLast((one) => one !== undefined);
    lines.set({ ...lines.get(), [of]: { read, ticket, line } });
  },
});

/**
 * A doer's newest chat line, its last activity (doerLines): read again each time the agent moves (its updatedAt), and
 * as its daemon comes back (up); one read for the block and the row together.
 */
function DoerLine({ doer, server, up }: { doer: Agent; server?: string; up?: string }) {
  const read = useRun(readDoerLine);
  const line = useData(doerLines, (all) => all[`${server ?? ""} ${doer.id}`]?.line);
  const shown = useCallback(
    (node: HTMLElement | null) => {
      if (node) {
        read.run({ input: { agent: doer.id, server, at: `${doer.updatedAt} ${up ?? ""}` } });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once a move: the agent, its host, its time
    [doer.id, server, doer.updatedAt, up],
  );

  return (
    <span ref={shown} data-doer-line className="min-w-0 flex-1 truncate">
      {line === undefined ? null : "words" in line ? (
        ` · ${line.words}`
      ) : "command" in line ? (
        // at work it runs one; at rest it ran one, so the card never says that something runs when nothing does
        doer.status === "running" ? (
          " · running a command"
        ) : (
          " · ran a command"
        )
      ) : "step" in line ? (
        ` · ${stepWords[line.step][doer.status === "running" ? 0 : 1]} ${line.file}`
      ) : (
        <>
          {` · ${line.tool} `}
          <Subject detail={line.detail} />
        </>
      )}
    </span>
  );
}

/**
 * A doer's line: words a person reads, a shell command (that one ran: no text kept), or another tool call to draw as
 * the chat's step line draws it (its name, Subject).
 */
type Said =
  | { words: string }
  | { command: true }
  | { step: FileStep; file: string }
  | { tool: string; detail: object };

type FileStep = "edit" | "read" | "write";

/** A file step by its detail's type or its tool's name (Claude's, Codex's), and how the card says it at work and at rest. */
const fileSteps = new Map<string, FileStep>([
  ["edit", "edit"],
  ["multiedit", "edit"],
  ["apply_patch", "edit"],
  ["read", "read"],
  ["write", "write"],
]);

const stepWords: Record<FileStep, [string, string]> = {
  edit: ["editing", "edited"],
  read: ["reading", "read"],
  write: ["writing", "wrote"],
};

/** Where an item keeps the doer's words: its reply's text, an error's message; other items have none to show. */
const wordField: Record<string, string> = { assistant_message: "text", error: "message" };

/**
 * The doer in the brief, under the blockers (doer-controls B): its state, its now leg, its newest line and its time.
 * Its chat opens from its row over the lead's box (AtWork). None: no block.
 */
function DoerBlock({ project, slug }: Key) {
  return (
    <ChatDoers project={project} slug={slug}>
      {({ active, title }) =>
        active ? (
          <DoerState
            title={title}
            project={project}
            slug={slug}
            doer={active.agent}
            server={active.server || undefined}
          />
        ) : null
      }
    </ChatDoers>
  );
}

/** The doer's block (DoerBlock): its words. */
function DoerState({
  project,
  slug,
  doer,
  server,
  title,
}: Key & { doer: Agent; server?: string; title: string }) {
  return (
    <section aria-label="Doer" data-doer-block className="pt-5">
      <h2 className="px-6 pb-1.5 text-xs text-muted-foreground max-sm:px-4">{title}</h2>
      <div className="flex items-center gap-1 border-y bg-card px-6 py-2 text-xs text-muted-foreground max-sm:px-4">
        <StateDot status={doer.status} />
        <DoerWords project={project} slug={slug} doer={doer} server={server} />
        <span className="shrink-0"> · </span>
        <Age at={doer.updatedAt} />
      </div>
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
  const waitsIn = useResource(waitsOf);
  const unsentAsks = useData(unsent);
  if (open || !lead || !mission) return null;

  const total = mission.legs.filter((leg) => leg.state !== "cut").length;
  const done = mission.legs.filter((leg) => leg.state === "done").length;
  // an answered ask leaves the red count (it stays in the bar, b-answered)
  const asks = waitsIn(mission, unsentAsks).length;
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
          <span
            data-strip-asks
            className="grid size-5 shrink-0 place-items-center rounded-full bg-signal font-mono text-[10px] text-signal-foreground"
          >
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
      {/* a phone: the brief's top row is its header, where what to do with the mission lies (AdminSpot) */}
      <div data-brief-top aria-hidden="true" className="h-10 shrink-0 border-b sm:hidden" />
      <Head project={project} slug={slug} lead={lead} />
      <div data-brief className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-2xl pb-6">
          <MergedInto project={project} slug={slug} />
          <ServerOff project={project} slug={slug} lead={lead} />
          <MissionSpace project={project} slug={slug}>
            <HowItRuns project={project} slug={slug} />
          </MissionSpace>
          {/* with a lead it is over its chat's box */}
          {lead ? null : <FirstDoer project={project} slug={slug} />}
          <Waits project={project} slug={slug} lead={lead} />
          <DoerBlock project={project} slug={slug} />
          <Road project={project} slug={slug} />
          <BriefMore project={project} slug={slug} />
        </div>
      </div>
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

  // The pending URL can already have lost #missions while the old chat is still on
  // screen. Reveal the replacement on commit without another wait for the drawer slide.
  const place = useRouterState({ select: (state) => state.resolvedLocation });
  const reveal = useCallback(
    (strip: HTMLDivElement | null) => {
      if (!strip || !place) return;
      if (place.hash === "missions" && matchMedia("(width < 40rem)").matches) swiper.open(strip);
      else swiper.shut(strip, false);
    },
    [swiper, place],
  );
  const onChat = lead !== "" && shown;
  const onBrief = lead !== "" && !shown;
  return (
    <div
      data-swipe
      data-mission-pane
      ref={reveal}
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
  const shape = fold === "auto" ? (lead ? "split" : "narrow") : fold;
  const groups = useData(groupsOf({}));
  const launch = useRun(openReporter);
  const open = (project: string) => launch.run({ input: project });
  const row = (project: string, slug: string) => (
    <MissionRow project={project} slug={slug} grouped />
  );

  return (
    <PlaceMenu
      title="Missions"
      shape={shape}
      action={<NewMission />}
      back={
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
      }
    >
      {/* in groups by project, each mission at its place (menu-groups.tsx); the older ones, when shown, under their row */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <MenuGroups groups={groups.active} all={groups.all} row={row} open={open} />
        <ul>
          <OlderRow hidden={groups.hidden} quiet={groups.quiet} />
        </ul>
        <MenuGroups groups={groups.older} all={groups.all} row={row} open={open} />
      </div>
      {/* why a command from a mission's held menu failed, after the menu shut (src/board/row-menu.tsx) */}
      <AdminFailed />
    </PlaceMenu>
  );
}

/**
 * At the end of the active missions: how many older ones there are; a tap shows them under it, another folds them
 * again (the human, 12-13: "the more mission (only show active by default) to be expandable by the end of the mission
 * list"). None older: no row. Folded, it counts what waits on the human under it, so nothing waits unseen.
 */
function OlderRow({ hidden, quiet }: { hidden: number; quiet: readonly Group[] }) {
  const waiting = useData(permissionWaits({}));
  const waits = useResource(groupWaits);
  const days = useData(activeDays);
  const shown = useData(older);
  const flip = useRun(setOlder);
  if (hidden === 0) return null;

  const chats = quiet.filter((one) => waits.chat(one, waiting));
  const under = quiet.reduce((sum, one) => sum + waits.missions(one, waiting), chats.length);
  // shown, the heads under it count their own
  const asks = shown ? 0 : under;
  const said = shown ? "Hide older missions" : "Older missions";

  return (
    <li className="border-b">
      <button
        type="button"
        aria-expanded={shown}
        aria-label={asks ? `${said}, ${asks} ${asks === 1 ? "waits" : "wait"} on you` : said}
        onClick={() => flip.run({ input: !shown })}
        className="flex h-10 w-full items-center gap-2 px-4 text-left text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <ChevronRight className={cn("size-3.5 transition-transform", shown && "rotate-90")} />
        <span className="flex-1">
          {hidden} older mission{hidden === 1 ? "" : "s"}
        </span>
        <WaitCount n={asks} />
        <span className="font-mono">quiet {days}d+</span>
      </button>
    </li>
  );
}

/** A mission's screen, the missions menu beside it (under it on a phone). */
function Paged({ lead, children }: { lead: string; children: ReactNode }) {
  return (
    <PlaceFrame>
      <Menu lead={lead} />
      <Strip lead={lead}>{children}</Strip>
    </PlaceFrame>
  );
}

/**
 * A mission: with a lead, its chat first and its brief beside it; with none, its brief. A lead on a linked host (far.ts)
 * is its lead as one here is: its chat shows in place, read and sent through that host once `homes` names it
 * (far-homes.ts), so the chat never reads here first (the human, 12-17: "i just want to always talk to the chat lead").
 */
export function MissionChat({ project, slug }: Key) {
  const former = useData(board.live.formerNames.of({ project, slug }));
  if (slug === "reporter") return <ProjectPage key={project} project={project} />;

  // an old name with no ledger of its own: a link, a tab left open or a kept chat goes on to the mission it leads to
  if (former && !former.own) {
    return <Navigate to="/m/$project/$slug" params={former.to} hash={true} replace />;
  }
  return <MissionPage project={project} slug={slug} />;
}

/** A mission merged into another keeps its old road here; this line leads to the mission it is now. */
function MergedInto({ project, slug }: Key) {
  const former = useData(board.live.formerNames.of({ project, slug }));
  if (!former) return null;

  return (
    <p data-merged className="px-6 pt-5 text-sm text-muted-foreground max-sm:px-4">
      Merged into{" "}
      <Link
        to="/m/$project/$slug"
        params={former.to}
        className="text-foreground underline underline-offset-4"
      >
        {former.to.project}/{former.to.slug}
      </Link>
    </p>
  );
}

/** A mission whose server was switched off for good says so over its brief; with a lead, its chat's place says it. */
function ServerOff({ project, slug, lead }: Key & { lead: string }) {
  const host = useData(board.live.missions.of({ project, slug }))?.host;
  return lead ? null : <SwitchedOff host={host} className="px-6 pt-5 max-sm:px-4" />;
}

function ProjectPage({ project }: { project: string }) {
  const swiper = useResource(swipe);
  return (
    <Paged lead="reporter">
      <ProjectChat
        project={project}
        menu={
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Open the missions"
            className="-ml-1.5 text-muted-foreground md:hidden"
            onClick={(event) => swiper.open(event.currentTarget.closest("[data-swipe]"))}
          >
            <MenuIcon />
          </Button>
        }
      />
    </Paged>
  );
}

function MissionPage({ project, slug }: Key) {
  const routed = useData(homes);
  // one lead (leadOf): here, or on a host once homes routes to it; many, none: no chat, the foot says why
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
  const one = pick.kind === "one" ? pick.lead : undefined;
  // a retire that runs keeps its lead's chat: `mission retire` archives the lead first (retiring, board/admin.ts)
  const held = useData(retiring, (now) => now[`${project}/${slug}`]?.lead ?? "");
  const retireHold = useResource(retiringHold);
  const places = useResource(chatPlaces);
  const place = useResource(chatPlace);
  const own = () => (one ? [{ agent: one.agent.id, server: one.server }] : []);
  // shown once its id goes to its server (chatPlaces)
  const ready = () => own().find((it) => (routed[it.agent] ?? "") === place(it))?.agent;
  const lead = leads.heldOver(pick, held) ? held : (ready() ?? "");
  const swiper = useResource(swipe);
  const shown = useData(chat);
  const brief = useRun(setChat);

  return (
    <>
      <Paged lead={lead}>
        {/* a retire's lead, held while the page shows: put away as the page goes */}
        <span hidden ref={retireHold.of(`${project}/${slug}`)} />
        {/* its lead, not another server's agent of the same id */}
        <span hidden ref={places.of(own())} />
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
              {/* room for what to do with the mission, which lies over this line (AdminSpot) */}
              <span aria-hidden="true" className="w-(--admin-w,0px) shrink-0" />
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
        {/* keyed by the mission: what a command said there stays there */}
        <AdminSpot key={`${project}/${slug}`} project={project} slug={slug} />
        <div className="relative flex min-h-0 flex-1">
          <LinkFrom value={lead}>
            {lead ? <ChatPane project={project} slug={slug} lead={lead} /> : null}
            <BriefPane project={project} slug={slug} lead={lead} />
          </LinkFrom>
        </div>
      </Paged>
    </>
  );
}
