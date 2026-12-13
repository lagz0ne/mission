import { Link, useRouterState } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";
import { cn } from "cn";
import { Check, Search, X } from "lucide-react";
import { memo } from "react";

import { board } from "@/board";
import { answered } from "@/board/answer";
import { Answer, AskText } from "@/board/asks-screen";
import type { Landed } from "@/board/contract";
import { NewMission } from "@/board/life";
import { Age } from "@/board/mission-row";
import { LegIcon } from "@/board/road";
import { Button } from "@/components/ui/button";
import { agents } from "@/paseo/chat";
import { Permits } from "@/paseo/permits";
import { setPalette } from "@/shell/state";
import { TopBar } from "@/shell/top-bar";

import { asksOf, journalOf, later, putLater } from "./deck";

// The home (Duke, 12-12: "D over E", doop page Home · needs first). He is the one who decides for nine missions:
// what waits on him comes first, as a deck, one decision at a time; when nothing waits, one line says so. Under it,
// the journal of what landed on each mission, with its proof. A tap on a card or an entry opens the mission.

/** A mission's key, to its chat. */
function Key({ project, slug }: { project: string; slug: string }) {
  return (
    <Link
      to="/m/$project/$slug"
      params={{ project, slug }}
      className="min-w-0 truncate text-sm hover:underline"
    >
      <span className="text-muted-foreground">{project}/</span>
      <span className="font-medium">{slug}</span>
    </Link>
  );
}

/** An ask's leg on its road: how long it waits, the question in full. */
function Question({ project, slug, leg }: { project: string; slug: string; leg: string }) {
  const mission = useData(board.live.missions.of({ project, slug }));
  const text = mission?.legs.find((each) => each.leg === leg) ?? { since: "", text: "" };
  return (
    <>
      <span className="flex items-center gap-3">
        <Key project={project} slug={slug} />
        <span className="flex min-w-0 items-center gap-1.5 font-mono text-xs text-signal">
          <LegIcon state="ask" className="size-4" />
          <span className="truncate">{leg}</span>
        </span>
        <span className="ml-auto">
          <Age at={text.since} />
        </span>
      </span>
      <AskText text={text.text} />
    </>
  );
}

/** An ask on a road, "project/slug leg": its mission and leg, the question, the box that answers its lead. */
function AskCard({ ask }: { ask: string }) {
  const [key = "", leg = ""] = ask.split(" ");
  const [project = "", slug = ""] = key.split("/");
  // its lead in Paseo: the newest open agent labelled so; "" for none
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
  return (
    <div data-card={ask} className="flex flex-col gap-3">
      <Question project={project} slug={slug} leg={leg} />
      <Answer ask={{ project, slug, leg }} agent={lead} />
    </div>
  );
}

/** An agent that waits on a permission: its name, to its chat, and the permission with its answers. */
function PermitCard({ agent }: { agent: string }) {
  const title = useData(agents, (list) => list.find((one) => one.id === agent)?.title ?? "");
  return (
    <div data-card={`agent ${agent}`} className="flex flex-col gap-3">
      <Link
        to="/agents/$agent"
        params={{ agent }}
        className="truncate text-sm font-medium hover:underline"
      >
        {title || agent}
      </Link>
      <Permits agent={agent} />
    </div>
  );
}

/**
 * What waits on you: the permissions of agents, then the asks of roads, the longest waiting first; a card put
 * later goes to the back. One card shows, with how many wait; none: all clear.
 */
function Deck() {
  const asks = useData(asksOf({}));
  const permits = useData(agents, (list) =>
    list
      .filter((one) => one.asks?.length)
      .map((one) => `agent ${one.id}`)
      .join("\n"),
  );
  const back = useData(later);
  const done = useData(answered, (list) => list.length);
  const put = useRun(putLater);
  if (asks === "loading") return <div className="h-14" />;

  const all = [...permits.split("\n"), ...asks.split("\n")].filter((one) => one !== "");
  const cards = [
    ...all.filter((one) => !back.includes(one)),
    ...back.filter((one) => all.includes(one)),
  ];
  const [first] = cards;
  if (!first) {
    return (
      <p
        data-clear
        className="flex h-14 items-center gap-2 border-b px-6 text-sm text-muted-foreground max-sm:px-4"
      >
        <Check className="size-4 text-foreground" />
        <span className="text-foreground">All clear.</span>
        {done > 0 ? `${done} answered here, with their leads.` : "Nothing waits on you."}
      </p>
    );
  }

  return (
    <section
      aria-label="To decide"
      className="flex flex-col gap-3 border-b px-6 pt-4 pb-6 max-sm:px-4"
    >
      <span className="flex items-baseline justify-between">
        <h2 className="text-xl font-medium">{cards.length} to decide</h2>
        {cards.length > 1 ? (
          <Button size="sm" variant="ghost" onClick={() => put.run({ input: first })}>
            Later
          </Button>
        ) : null}
      </span>
      <div className="relative">
        {cards.length > 1 ? (
          <div
            aria-hidden="true"
            className="absolute inset-x-3 -bottom-2 h-6 rounded-md border bg-popover"
          />
        ) : null}
        <div className="relative rounded-md border bg-popover p-4 shadow-sm">
          {first.startsWith("agent ") ? (
            <PermitCard key={first} agent={first.slice("agent ".length)} />
          ) : (
            <AskCard key={first} ask={first} />
          )}
        </div>
      </div>
    </section>
  );
}

/** When it landed, on one mission's brief: its time today, else its day. */
function Day({ entry }: { entry: { day: string; clock: string } }) {
  return (
    <span className="ml-auto shrink-0 font-mono tabular-nums">
      {entry.day === "Today" ? entry.clock : entry.day}
    </span>
  );
}

/**
 * One thing that landed: its mission and time; what it was for; how it closed, with its check. Bare, on one mission's
 * brief: no mission, and its day when it is not today.
 */
export const Entry = memo(function Entry({
  entry,
  bare = false,
}: {
  entry: Landed & { project: string; slug: string; clock: string; day: string };
  bare?: boolean;
}) {
  const failed = entry.result === "fail";
  // its line, then how it closed: a ship what it was for, then its close; a leg its text; a retire what it parked
  const [head, foot] = {
    ship: [entry.title || entry.text, entry.title ? entry.text : entry.leg],
    leg: [entry.text, `${entry.leg} done`],
    retire: [entry.title, entry.text],
  }[entry.kind];
  return (
    <li
      data-landed={`${entry.project}/${entry.slug}`}
      className="flex flex-col gap-0.5 px-6 py-2.5 [contain-intrinsic-size:auto_4.5rem] [content-visibility:auto] max-sm:px-4"
    >
      {bare ? null : (
        <span className="flex items-baseline gap-3">
          <Key project={entry.project} slug={entry.slug} />
          <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
            {entry.clock}
          </span>
        </span>
      )}
      <p className="text-sm break-words">{head}</p>
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        {failed ? (
          <X className="size-3.5 shrink-0 text-destructive" />
        ) : (
          <Check className={cn("size-3.5 shrink-0", entry.result === "ok" && "text-foreground")} />
        )}
        <span className="truncate font-mono">{foot}</span>
        {bare ? <Day entry={entry} /> : null}
      </span>
    </li>
  );
});

/** What landed on the missions, the newest first, by day. */
function Journal() {
  const entries = useData(journalOf({}));
  const days = [...new Set(entries.map((entry) => entry.day))];
  return (
    <section aria-label="Landed">
      {days.map((day) => (
        <div key={day}>
          <h3 className="px-6 pt-4 pb-1 text-xs text-muted-foreground max-sm:px-4">{day}</h3>
          <ul className="divide-y">
            {entries
              .filter((entry) => entry.day === day)
              .map((entry) => (
                <Entry
                  key={`${entry.project}/${entry.slug} ${entry.at} ${entry.leg}`}
                  entry={entry}
                />
              ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

/** The home: the deck of what waits on you, then the journal of what landed; every mission and agent a tap away. */
export function HomeScreen() {
  const find = useRun(setPalette);
  return (
    <>
      <TopBar
        actions={
          <>
            <NewMission />
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Find"
              title="Find (⌘K)"
              onClick={() => find.run({ input: true })}
            >
              <Search />
            </Button>
          </>
        }
      >
        <h1 className="flex items-center text-sm font-medium">Home</h1>
      </TopBar>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Deck />
        <Journal />
        <nav aria-label="More" className="flex gap-4 border-t px-6 py-4 text-xs max-sm:px-4">
          <Link to="/missions" className="text-muted-foreground hover:text-foreground">
            All missions
          </Link>
          <Link to="/agents" className="text-muted-foreground hover:text-foreground">
            Agents
          </Link>
          <Link to="/workspaces" className="text-muted-foreground hover:text-foreground">
            Workspaces
          </Link>
        </nav>
      </div>
    </>
  );
}

/**
 * The home, kept: on "/", and under a mission's chat as the screen a swipe goes back to. While the chat moves off
 * (src/chats/swipe.ts marks it), style.css shows the home under it: as it was, not a blank that fills in after.
 * Back home it is the same screen, so its scroll stays.
 */
export function KeptHome() {
  const place = useRouterState({
    select: (state) =>
      state.location.pathname === "/"
        ? "home"
        : state.location.pathname.startsWith("/m/")
          ? "under"
          : "",
  });
  if (place === "") return null;

  return (
    <div
      data-under={place === "under" ? "" : undefined}
      className={cn(
        "flex min-h-0 flex-col",
        place === "home" ? "flex-1" : "invisible fixed inset-0 sm:left-12",
      )}
    >
      <HomeScreen />
    </div>
  );
}
