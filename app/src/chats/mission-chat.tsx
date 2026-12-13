import { Link, useNavigate } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { cn } from "cn";
import {
  Bot,
  ChevronLeft,
  ChevronRight,
  FolderGit2,
  MessageCircleQuestion,
  PanelRight,
  SendHorizontal,
  SlidersHorizontal,
} from "lucide-react";
import type { ReactNode } from "react";

import { board } from "@/board";
import { Answer, AskText } from "@/board/asks-screen";
import { answerMax, type Leg, type LegState } from "@/board/contract";
import { Age, MissionRow } from "@/board/mission-row";
import { NewMission } from "@/board/life";
import { LegIcon } from "@/board/road";
import { Button } from "@/components/ui/button";
import { agents } from "@/paseo/chat";
import { ChatActions, ChatBody } from "@/paseo/chat-screen";
import { say } from "@/paseo/feed";
import { chat, panel, setChat, setPanel } from "@/shell/state";
import { ThemeToggle } from "@/shell/theme-toggle";
import { TopBar } from "@/shell/top-bar";

import { Bar } from "./bar";
import { pagesOf } from "./pages";
import { ProgressPanel } from "./progress";
import { swipe } from "./swipe";

// A mission (`/m/<project>/<slug>`), as the human picked it (12-13, "Mission screen: H", doop page Mission · needs
// first): its brief, built to skim. Its lead and how far; what waits on you, Home's card with its box; the road, one
// line a leg as `mission road` prints it (what landed is on Home); the box to the lead docked at the bottom.
// With a lead it opens on the lead's chat, the brief beside it (the human, 12-13: "open the session with the lead ...
// swipe ... still go to detail, that gives side by side details to work on"): a swipe on a phone, two columns when
// wide. With no lead, the brief alone; no chat loads.

type Key = { project: string; slug: string };

/** The lead in a line (its state as a dot, its id, since when) and how far the road is, the bar under it. */
function Head({ project, slug, lead }: Key & { lead: string }) {
  const mission = useData(board.live.missions.of({ project, slug }));
  const status = useData(agents, (list) => list.find((one) => one.id === lead)?.status ?? "");
  const since = useData(agents, (list) => list.find((one) => one.id === lead)?.updatedAt ?? "");
  // its rows are there before the mission is read, so nothing under it moves
  if (!mission) return <div className="h-12" />;

  const total = mission.legs.filter((leg) => leg.state !== "cut").length;
  const done = mission.legs.filter((leg) => leg.state === "done").length;
  return (
    <div data-head className="flex flex-col gap-2 px-6 pt-4 max-sm:px-4">
      <span className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
        <span
          aria-hidden="true"
          className={cn(
            "size-2 shrink-0 rounded-full border border-leg-next",
            status === "running" && "border-leg-now bg-leg-now",
          )}
        />
        <span className="min-w-0 truncate">
          {lead ? `lead ${lead.slice(0, 7)} · ${status}` : "no lead"}
        </span>
        {lead ? <Age at={since} /> : null}
        <span className="ml-auto shrink-0 text-foreground tabular-nums">
          {done} of {total}
        </span>
      </span>
      <Bar legs={mission.legs} />
    </div>
  );
}

/** What waits on you, each ask as a card with its box; the leg that moves now is on the road. */
function Waits({ project, slug, lead }: Key & { lead: string }) {
  const mission = useData(board.live.missions.of({ project, slug }));
  const legs = mission?.legs ?? [];
  const asks = legs.filter((leg) => leg.state === "ask");

  if (asks.length > 0) {
    return (
      <section aria-label="Waits on you" className="flex flex-col gap-3 px-6 pt-6 max-sm:px-4">
        <h2 className="text-xs text-muted-foreground">Waits on you</h2>
        {asks.map((leg) => (
          <div
            key={leg.leg}
            data-ask={leg.leg}
            className="flex flex-col gap-3 rounded-lg border border-foreground/20 p-4 max-sm:p-3"
          >
            <span className="flex items-center gap-3 text-xs">
              <span className="flex min-w-0 items-center gap-2 font-mono text-signal">
                <LegIcon state="ask" />
                <span className="truncate">{leg.leg}</span>
              </span>
              <span className="ml-auto flex shrink-0 items-baseline gap-1 text-muted-foreground">
                asked <Age at={leg.since} />
              </span>
            </span>
            <AskText text={leg.text} />
            <Answer ask={{ project, slug, leg: leg.leg }} agent={lead} />
          </div>
        ))}
      </section>
    );
  }

  return null;
}

/**
 * The road as `mission road` prints it (the human, 12-13: "a better skimmable onto the mission view, learn from the
 * current ascii format"): one line a leg in road order, its state, its name in a column, its text cut to the line, how
 * long ago. The done legs before the first open one fold into one line; the leg that moves now stands out. A tap on a
 * line shows its whole text.
 */
function Road({ project, slug }: Key) {
  const mission = useData(board.live.missions.of({ project, slug }));
  if (!mission) return null;

  const legs = mission.legs.filter((leg) => leg.state !== "cut");
  const open = legs.findIndex((leg) => leg.state !== "done");
  const folded = open < 0 ? legs : legs.slice(0, open);
  const rest = open < 0 ? [] : legs.slice(open);
  return (
    <section aria-label="Road" className="pt-5">
      <ol className="border-y bg-card">
        {folded.length > 0 ? (
          <li>
            <details className="group/fold">
              <summary
                data-folded={folded.length}
                className="flex cursor-pointer list-none items-center gap-2.5 px-6 py-1.5 font-mono text-xs text-muted-foreground hover:bg-muted max-sm:px-4 [&::-webkit-details-marker]:hidden"
              >
                <LegIcon state="done" className="size-3.5" />
                <span className="flex-1">… {folded.length} done</span>
                <ChevronRight className="size-3.5 transition-transform group-open/fold:rotate-90" />
              </summary>
              <ol>
                {folded.map((leg) => (
                  <RoadLeg key={leg.leg} leg={leg} />
                ))}
              </ol>
            </details>
          </li>
        ) : null}
        {rest.map((leg) => (
          <RoadLeg key={leg.leg} leg={leg} />
        ))}
      </ol>
    </section>
  );
}

/** One leg in one line: its state, its name, its text cut to the line (whole at a tap), and how long ago. */
function RoadLeg({ leg }: { leg: Leg }) {
  const now = leg.state === "now";
  return (
    <li data-leg={leg.leg} data-state={leg.state}>
      <details className="group/leg">
        <summary
          className={cn(
            "flex cursor-pointer list-none items-baseline gap-2.5 px-6 py-1.5 hover:bg-muted max-sm:px-4 [&::-webkit-details-marker]:hidden",
            now && "bg-muted/60",
          )}
        >
          <LegIcon state={leg.state} className="size-3.5 self-center" />
          <span
            className={cn(
              "w-24 shrink-0 truncate font-mono text-xs",
              now ? "font-medium text-foreground" : "text-muted-foreground",
            )}
          >
            {leg.leg}
          </span>
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-sm group-open/leg:whitespace-normal",
              leg.state === "next" && "text-muted-foreground",
            )}
          >
            {leg.text}
          </span>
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

/** The road in one line: how many done, what asks, what moves, how many wait; a tap shows every leg. */
function RoadLine({ project, slug }: Key) {
  const mission = useData(board.live.missions.of({ project, slug }));
  const open = useRun(setPanel);

  // no line before the mission is read (or when there is none): "0 done" would say a road is empty
  if (!mission) return null;

  const legs = mission.legs;
  const next = legs.filter((leg) => leg.state === "next").length;
  const parts: { state: LegState; text: string }[] = [
    { state: "done", text: String(legs.filter((leg) => leg.state === "done").length) },
    ...legs
      .filter((leg) => leg.state === "ask")
      .map((leg) => ({ state: leg.state, text: leg.leg })),
    ...legs
      .filter((leg) => leg.state === "now")
      .map((leg) => ({ state: leg.state, text: leg.leg })),
    ...(next > 0 ? [{ state: "next" as const, text: `${next} next` }] : []),
  ];
  return (
    <button
      type="button"
      aria-label="All legs"
      onClick={() => open.run({ input: true })}
      className="mt-6 flex w-full items-center gap-3 border-y px-6 py-3 text-left font-mono text-xs text-muted-foreground hover:bg-muted max-sm:px-4"
    >
      <span className="flex min-w-0 flex-1 items-center gap-3 overflow-hidden">
        <span className="shrink-0">Road</span>
        {parts.map((part) => (
          <span key={`${part.state} ${part.text}`} className="flex shrink-0 items-center gap-1.5">
            <LegIcon state={part.state} className="size-3.5" />
            {part.text}
          </span>
        ))}
      </span>
      <span className="flex shrink-0 items-center gap-0.5">
        All legs
        <ChevronRight className="size-3.5" />
      </span>
    </button>
  );
}

/**
 * The box to the lead, docked under the brief on a phone: what it says goes to the lead, and the chat comes back to
 * show its answer. Over it, a line goes back to the chat. With no lead: a new one starts here.
 */
function Dock({ project, slug, lead }: Key & { lead: string }) {
  const since = useData(agents, (list) => list.find((one) => one.id === lead)?.updatedAt ?? "");
  const show = useRun(setChat);
  const send = useRun(say);
  const life = useRun(board.api["mission.run"]);

  if (!lead) {
    return (
      <div className="flex items-center gap-3 border-t px-6 py-3 max-sm:px-4">
        <span className="min-w-0 flex-1 text-xs text-muted-foreground">
          No lead runs. A new one reads the handoff.
        </span>
        <Button
          size="sm"
          variant="primary"
          disabled={life.status === "pending"}
          onClick={() => life.run({ input: { project, slug, goal: "", command: "start" } })}
        >
          Start a lead
        </Button>
      </div>
    );
  }

  return (
    <div data-dock className="flex flex-col gap-2 border-t px-6 pt-2 pb-3 max-sm:px-3">
      <button
        type="button"
        aria-label="Open the chat"
        onClick={() => show.run({ input: true })}
        className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft className="size-4" />
        Chat · last turn <Age at={since} />
      </button>
      <form
        className="flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const value = new FormData(form).get("text");
          const text = typeof value === "string" ? value.trim() : "";
          if (!text) return;

          form.reset();
          send.run({ input: { agent: lead, text } });
          show.run({ input: true });
          // the chat comes back at its newest, where the words just sent show
          document.querySelector("[data-chat-pane] [data-scroller]")?.scrollTo({ top: 0 });
        }}
      >
        <textarea
          name="text"
          rows={1}
          maxLength={answerMax}
          aria-label="Tell the lead"
          placeholder="Tell the lead…"
          className="field-sizing-content max-h-40 min-h-10 flex-1 resize-none rounded-lg border bg-transparent px-3 py-2.5 text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring"
          onKeyDown={(event) => {
            // on a phone, Enter is a new line; the send button sends
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            if (matchMedia("(pointer: coarse)").matches) return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }}
        />
        <Button type="submit" size="icon" aria-label="Send" disabled={send.status === "pending"}>
          <SendHorizontal />
        </Button>
      </form>
    </div>
  );
}

/** The lead's chat, the screen a mission with a lead opens on; on a phone, the brief is a swipe away beside it. */
function ChatPane({ lead }: { lead: string }) {
  const shown = useData(chat);
  const brief = useRun(setChat);
  return (
    <section
      data-chat-pane
      data-aside={shown ? undefined : ""}
      aria-label="Chat"
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col",
        // on a phone the chat lies over its brief, and slides aside to rest at the left edge with the brief beside it,
        // as it slides off the menu to the right (swipe.ts slide): transform only, ease-out, 200 ms
        "max-lg:relative max-lg:z-10 max-lg:bg-background max-lg:transition-transform max-lg:duration-200 max-lg:ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
        !shown && "max-lg:-translate-x-[calc(100%-3.5rem)] max-lg:shadow-[1px_0_0_var(--border)]",
      )}
      onClickCapture={(event) => {
        // aside, a tap on the chat at the edge brings it back, and does nothing else (wide, it is never aside)
        if (shown || getComputedStyle(event.currentTarget).translate === "none") return;
        event.preventDefault();
        event.stopPropagation();
        brief.run({ input: true });
      }}
    >
      <div className="flex h-10 shrink-0 items-center gap-1 border-b pr-2 pl-6 max-sm:pl-4">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          Chat with the lead
        </span>
        <ChatActions agent={lead} />
        <Button
          size="sm"
          variant="ghost"
          aria-label="The brief"
          className="gap-0.5 px-2 text-xs text-muted-foreground lg:hidden"
          onClick={() => brief.run({ input: false })}
        >
          Brief
          <ChevronRight className="size-3.5" />
        </Button>
      </div>
      <ChatBody agent={lead} />
    </section>
  );
}

/** The brief to skim and the box to the lead under it; with a lead, beside its chat (a column of its own when wide). */
function BriefPane({ project, slug, lead }: Key & { lead: string }) {
  const shown = useData(chat);
  return (
    <section
      data-brief-pane
      aria-label="Brief"
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col",
        lead && "lg:w-md lg:flex-none lg:border-l lg:bg-card",
        // on a phone, under the chat, beside the edge it rests at; hidden while the chat covers it, after it has
        lead && "max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:left-14 max-lg:transition-[visibility] max-lg:duration-200",
        lead && shown && "max-lg:invisible",
      )}
    >
      <div data-brief className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-2xl pb-6">
          <Pager project={project} slug={slug} />
          <Head project={project} slug={slug} lead={lead} />
          <Waits project={project} slug={slug} lead={lead} />
          <Road project={project} slug={slug} />
          <RoadLine project={project} slug={slug} />
        </div>
      </div>
      <div
        className={cn(
          "mx-auto w-full max-w-2xl pb-[env(safe-area-inset-bottom)]",
          lead && "lg:hidden",
        )}
      >
        <Dock project={project} slug={slug} lead={lead} />
      </div>
    </section>
  );
}

/**
 * What a finger moves: with a lead, its chat and its brief lie side by side, so a swipe goes between them first. Back
 * from the chat (or a brief with no chat) opens the missions menu under it, the chat kept at the right edge (Menu);
 * on from the brief, the next mission. The screen follows the finger (src/chats/swipe.ts).
 */
function Strip({
  lead,
  after,
  ahead,
  children,
}: {
  lead: string;
  after: (() => unknown) | null;
  ahead: (Key | undefined)[];
  children: ReactNode;
}) {
  const swiper = useResource(swipe);
  const shown = useData(chat);
  const flip = useRun(setChat);

  const onChat = lead !== "" && shown;
  const onBrief = lead !== "" && !shown;
  return (
    <div
      data-swipe
      className="relative z-10 flex min-h-0 flex-1 touch-pan-y flex-col bg-background"
      onTouchStart={swiper.begin}
      onTouchMove={(event) => {
        // the chat slides over its brief (left from the chat, right from the brief); the rest moves the screen
        const pane = event.currentTarget.querySelector("[data-chat-pane]");
        const toward = event.currentTarget.hasAttribute("data-menu") ? 0 : onChat ? -1 : Number(onBrief);
        if (pane instanceof HTMLElement && swiper.slide(event, pane, toward)) return;
        swiper.drag(event, !onBrief);
      }}
      onTouchEnd={(event) =>
        swiper.rest(event, () => flip.run({ input: !shown })) ||
        swiper.fold(event, !onBrief) ||
        swiper.page(event, () => null, after)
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
      {/* The missions a swipe goes to, loaded ahead (their screen, data and chat), so the next comes in drawn. */}
      {ahead.map((one) =>
        one ? (
          <Link
            key={`${one.project}/${one.slug}`}
            to="/m/$project/$slug"
            params={one}
            preload="render"
            tabIndex={-1}
            aria-hidden
            className="hidden"
          />
        ) : null,
      )}
    </div>
  );
}

/**
 * The missions as a menu under the chat, on a phone (the human, 12-13: "If there was an already opened mission, then
 * go back to that ... the mission list to be more like a menu, an overlay"). A swipe back from the chat shows it with
 * the open chat at the right edge, as Discord's and Slack's phone apps do; a tap on that edge goes back to it, a tap
 * on a mission's line goes to that one; the open one is marked. Hidden until the chat moves (style.css, data-under).
 */
function Menu({ pages }: { pages: Key[] }) {
  const swiper = useResource(swipe);
  return (
    <nav
      data-under
      aria-label="Missions menu"
      className="invisible fixed inset-y-0 left-0 right-14 flex flex-col border-r bg-background sm:hidden"
      onClickCapture={(event) => {
        // a link goes somewhere: the chat slides back over the menu as it goes; a button (new mission) keeps it
        if (event.target instanceof Element && event.target.closest("a")) {
          // the chat is the menu's next sibling (Paged)
          swiper.shut(event.currentTarget.nextElementSibling);
        }
      }}
    >
      <div className="flex h-12 shrink-0 items-center gap-5 border-b pr-2 pl-4 text-sm">
        <Link to="/" className="font-medium">
          Home
        </Link>
        <Link to="/missions" className="text-muted-foreground">
          All missions
        </Link>
        <span className="ml-auto">
          <NewMission />
        </span>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {pages.map((one) => (
          <MissionRow
            key={`${one.project}/${one.slug}`}
            project={one.project}
            slug={one.slug}
            rule={false}
            chat
          />
        ))}
      </ul>
      {/* the foot: the other places and the settings, as a chat app's list keeps them under it */}
      <footer
        aria-label="Places"
        className="box-content flex h-12 shrink-0 items-center gap-1 border-t bg-card px-2 pb-[env(safe-area-inset-bottom)]"
      >
        {places.map(({ to, label, icon: Icon }) => (
          <Link
            key={to}
            to={to}
            aria-label={label}
            title={label}
            className="grid size-10 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <Icon className="size-4" />
          </Link>
        ))}
        <span className="ml-auto">
          <ThemeToggle />
        </span>
        <Link
          to="/settings"
          aria-label="Settings"
          title="Settings"
          className="grid size-10 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <SlidersHorizontal className="size-4" />
        </Link>
      </footer>
    </nav>
  );
}

/** The places at the menu's foot, beside the settings. */
const places = [
  { to: "/asks", label: "Asks", icon: MessageCircleQuestion },
  { to: "/agents", label: "Agents", icon: Bot },
  { to: "/workspaces", label: "Workspaces", icon: FolderGit2 },
] as const;

/** The missions a finger pages through, in the board's order (src/chats/pages.ts): on to the next; back, the menu. */
function Paged({ project, slug, lead, children }: Key & { lead: string; children: ReactNode }) {
  const pages = useData(pagesOf({}));
  const navigate = useNavigate();

  const at = pages.findIndex((one) => one.project === project && one.slug === slug);
  const after = at < 0 ? undefined : pages[at + 1];
  return (
    <>
      <Menu pages={pages} />
      <Strip
        lead={lead}
        ahead={[after]}
        after={after ? () => navigate({ to: "/m/$project/$slug", params: after }) : null}
      >
        {children}
      </Strip>
    </>
  );
}

/** Where this mission is among the ones a swipe goes through: a dot each, this one filled; a tap goes there. */
function Pager({ project, slug }: Key) {
  const pages = useData(pagesOf({}));
  const at = pages.findIndex((one) => one.project === project && one.slug === slug);
  if (at < 0 || pages.length < 2) return null;

  // a dot is 14 px with its tap room: 24 fit a phone; past that, words (not "n of N" alone, which the road's line says)
  return pages.length > 24 ? (
    <p className="pt-2 text-center font-mono text-xs text-muted-foreground tabular-nums">
      mission {at + 1} of {pages.length}
    </p>
  ) : (
    <nav aria-label="Missions" className="flex justify-center pt-1.5">
      {pages.map((one, i) => (
        <Link
          key={`${one.project}/${one.slug}`}
          to="/m/$project/$slug"
          params={one}
          aria-label={`${one.project}/${one.slug}`}
          aria-current={i === at ? "page" : undefined}
          className="group p-1"
        >
          <span
            className={cn(
              "block size-1.5 rounded-full bg-border group-hover:bg-muted-foreground",
              i === at && "bg-foreground group-hover:bg-foreground",
            )}
          />
        </Link>
      ))}
    </nav>
  );
}

/** A mission: with a lead, its chat first and its brief beside it; with none, its brief; the panel when open. */
export function MissionChat({ project, slug }: Key) {
  const lead = useData(
    agents,
    (list) =>
      list.find(
        (agent) =>
          agent.labels.role === "lead" &&
          agent.labels.project === project &&
          agent.labels.mission === slug &&
          agent.status !== "closed",
      )?.id ?? "",
  );
  const open = useData(panel);
  const show = useRun(setPanel);

  return (
    <>
      <Paged project={project} slug={slug} lead={lead}>
        <TopBar
          actions={
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Progress"
              title="All legs"
              onClick={() => show.run({ input: true })}
            >
              <PanelRight />
            </Button>
          }
        >
          <h1 className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
            <Link to="/" className="font-normal text-muted-foreground hover:text-foreground">
              Home
            </Link>
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">
              <span className="font-normal text-muted-foreground">{project}/</span>
              {slug}
            </span>
          </h1>
        </TopBar>
        <div className="relative flex min-h-0 flex-1">
          {lead ? <ChatPane lead={lead} /> : null}
          <BriefPane project={project} slug={slug} lead={lead} />
        </div>
      </Paged>
      {/* Outside the brief's swipe: a finger on the panel moves the panel only. */}
      {open ? <ProgressPanel project={project} slug={slug} lead={lead} /> : null}
    </>
  );
}
