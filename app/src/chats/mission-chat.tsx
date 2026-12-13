import { Link, useNavigate } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { cn } from "cn";
import { ChevronRight, ChevronUp, PanelRight, SendHorizontal } from "lucide-react";
import type { ReactNode } from "react";

import { board } from "@/board";
import { Answer, AskText } from "@/board/asks-screen";
import { answerMax, type LegState } from "@/board/contract";
import { Age } from "@/board/mission-row";
import { LegIcon } from "@/board/road";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { journalOf } from "@/home/deck";
import { Entry } from "@/home/home-screen";
import { agents } from "@/paseo/chat";
import { ChatActions, ChatBody } from "@/paseo/chat-screen";
import { say } from "@/paseo/feed";
import { chat, panel, setChat, setPanel } from "@/shell/state";
import { TopBar } from "@/shell/top-bar";

import { Bar } from "./bar";
import { pagesOf } from "./pages";
import { ProgressPanel } from "./progress";
import { swipe } from "./swipe";

// A mission (`/m/<project>/<slug>`), as the human picked it (12-13, "Mission screen: H", doop page Mission · needs
// first): its brief first, built to skim. Its lead and how far; what waits on you, Home's card with its box; what
// landed with its proof; the road in one line (all legs in the panel). The box to the lead is docked at the bottom,
// and the chat opens over the brief as a sheet; it loads only then, so a brief costs no feed.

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

/** What waits on you, each ask as a card with its box; with none, the leg that moves now. */
function Waits({ project, slug, lead }: Key & { lead: string }) {
  const mission = useData(board.live.missions.of({ project, slug }));
  const legs = mission?.legs ?? [];
  const asks = legs.filter((leg) => leg.state === "ask");
  const now = legs.filter((leg) => leg.state === "now");

  if (asks.length > 0) {
    return (
      <section aria-label="Waits on you" className="flex flex-col gap-3 px-6 pt-6 max-sm:px-4">
        <h2 className="text-xs text-muted-foreground">Waits on you</h2>
        {asks.map((leg) => (
          <div
            key={leg.leg}
            data-ask={leg.leg}
            className="flex flex-col gap-3 rounded-lg border border-foreground/30 p-4 max-sm:p-3"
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

  return now.length > 0 ? (
    <section aria-label="Now" className="flex flex-col gap-1 px-6 pt-6 max-sm:px-4">
      <h2 className="text-xs text-muted-foreground">Now</h2>
      {now.map((leg) => (
        <p key={leg.leg} className="text-sm break-words">
          <LegIcon state="now" className="mr-1.5 size-3.5 align-[-2px]" />
          <span className="font-mono text-xs">{leg.leg}</span> {leg.text}
        </p>
      ))}
    </section>
  ) : null;
}

/** What landed on this mission, the newest first: what it was for, and how it closed with its check. */
function Landed({ project, slug }: Key) {
  const entries = useData(journalOf({}));
  const mine = entries.filter((entry) => entry.project === project && entry.slug === slug);
  return mine.length > 0 ? (
    <section aria-label="Landed" className="pt-6">
      <h2 className="px-6 pb-1 text-xs text-muted-foreground max-sm:px-4">Landed</h2>
      <ul className="divide-y">
        {mine.map((entry) => (
          <Entry key={`${entry.at} ${entry.leg}`} entry={entry} bare />
        ))}
      </ul>
    </section>
  ) : null;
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
    ...legs.filter((leg) => leg.state === "ask").map((leg) => ({ state: leg.state, text: leg.leg })),
    ...legs.filter((leg) => leg.state === "now").map((leg) => ({ state: leg.state, text: leg.leg })),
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
 * The box to the lead, docked: what it says goes to the lead, and the chat opens to show its answer. Over it, a
 * line opens the chat. With no lead: a new one starts here.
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
        Chat · last turn <Age at={since} />
        <ChevronUp className="ml-auto size-4" />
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
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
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

/** The lead's chat, as a sheet over the brief: its lines and composer load when it opens, and go when it shuts. */
function ChatSheet({ slug, lead }: { slug: string; lead: string }) {
  const open = useData(chat);
  const shut = useRun(setChat);
  return lead ? (
    <Sheet open={open} onOpenChange={(next) => (next ? undefined : shut.run({ input: false }))}>
      <SheetContent
        side="bottom"
        data-chat-sheet
        showCloseButton={false}
        className="gap-0 overflow-hidden rounded-t-xl data-[side=bottom]:h-[calc(100dvh-0.75rem)] sm:mx-auto sm:max-w-3xl sm:data-[side=bottom]:h-[92dvh]"
      >
        <SheetHeader className="flex-row items-center gap-1 border-b py-1.5 pr-2 pl-4">
          <SheetTitle className="min-w-0 flex-1 truncate text-sm font-medium">
            <span className="font-normal text-muted-foreground">Chat · </span>
            {slug}
          </SheetTitle>
          <ChatActions agent={lead} />
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Back to the brief"
            title="Back to the brief"
            onClick={() => shut.run({ input: false })}
          >
            <ChevronUp className="rotate-180" />
          </Button>
        </SheetHeader>
        <ChatBody agent={lead} />
      </SheetContent>
    </Sheet>
  ) : null;
}

/**
 * The screen a finger pages: to the mission before this one (Home, at the first) and to the one after it, in the
 * board's order (src/chats/pages.ts). The screen follows the finger by its transform only (src/chats/swipe.ts).
 */
function Paged({ project, slug, children }: Key & { children: ReactNode }) {
  const pages = useData(pagesOf({}));
  const swiper = useResource(swipe);
  const navigate = useNavigate();

  const at = pages.findIndex((one) => one.project === project && one.slug === slug);
  const before = at > 0 ? pages[at - 1] : undefined;
  const after = at < 0 ? undefined : pages[at + 1];
  return (
    <div
      data-swipe
      className="relative z-10 flex min-h-0 flex-1 touch-pan-y flex-col bg-background"
      onTouchStart={swiper.begin}
      onTouchMove={(event) => swiper.drag(event, !before)}
      onTouchEnd={(event) =>
        swiper.page(
          event,
          before
            ? () => navigate({ to: "/m/$project/$slug", params: before })
            : () => navigate({ to: "/" }),
          after ? () => navigate({ to: "/m/$project/$slug", params: after }) : null,
        )
      }
    >
      {children}
    </div>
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

/** A mission: its brief to skim, the box to its lead docked under it, its chat a sheet away; the panel when open. */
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
      <Paged project={project} slug={slug}>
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
        <div data-brief className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-2xl pb-6">
            <Pager project={project} slug={slug} />
            <Head project={project} slug={slug} lead={lead} />
            <Waits project={project} slug={slug} lead={lead} />
            <Landed project={project} slug={slug} />
            <RoadLine project={project} slug={slug} />
          </div>
        </div>
        <div className="mx-auto w-full max-w-2xl pb-[env(safe-area-inset-bottom)]">
          <Dock project={project} slug={slug} lead={lead} />
        </div>
      </Paged>
      {/* Outside the brief's swipe: a finger on the panel moves the panel only. */}
      {open ? <ProgressPanel project={project} slug={slug} lead={lead} /> : null}
      <ChatSheet slug={slug} lead={lead} />
    </>
  );
}
