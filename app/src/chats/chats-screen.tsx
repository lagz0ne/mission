import { Link, useRouterState } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";
import { cn } from "cn";
import { Search } from "lucide-react";
import { memo } from "react";

import { board } from "@/board";
import { NewMission } from "@/board/life";
import { order } from "@/board/list";
import { Age } from "@/board/mission-row";
import { Button } from "@/components/ui/button";
import { agents } from "@/paseo/chat";
import { setPalette } from "@/shell/state";
import { TopBar } from "@/shell/top-bar";

import { Bar } from "./bar";

// Chats, the app's home. Duke, 2026-12-12: the chat drives the work; progress is one line, and the legs only when
// he unblocks. One row per mission (its lead's chat), what waits on him first; the quiet ones folded; then the
// agents on no mission.

/** A mission's chat in the list: its key, how far its road is, its age, and the line that matters now. */
const MissionChat = memo(function MissionChat({
  project,
  slug,
}: {
  project: string;
  slug: string;
}) {
  const mission = useData(board.live.missions.of({ project, slug }));
  const status = useData(
    agents,
    (list) =>
      list.find(
        (agent) =>
          agent.labels.role === "lead" &&
          agent.labels.project === project &&
          agent.labels.mission === slug &&
          agent.status !== "closed",
      )?.status ?? "",
  );
  if (!mission) return null;

  const asks = mission.state === "ask";
  return (
    <li
      data-chat={`${project}/${slug}`}
      className="[contain-intrinsic-size:auto_3.5rem] [content-visibility:auto]"
    >
      <Link
        to="/m/$project/$slug"
        params={{ project, slug }}
        className="flex flex-col gap-1 px-6 py-2.5 hover:bg-muted max-sm:px-4"
      >
        <span className="flex items-center gap-2 text-sm">
          <span
            aria-label={asks ? "Waits on you" : status === "running" ? "Lead running" : undefined}
            className={cn(
              "size-2 shrink-0 rounded-full",
              asks ? "bg-leg-ask" : status === "running" ? "bg-leg-now" : "bg-transparent",
            )}
          />
          <span className="min-w-0 flex-1 truncate">
            <span className="text-muted-foreground">{project}/</span>
            <span className="font-medium">{slug}</span>
          </span>
          <Bar legs={mission.legs} className="w-14 shrink-0" />
          <Age at={mission.last} />
        </span>
        <span
          className={cn("truncate pl-4 text-sm text-muted-foreground", asks && "text-foreground")}
        >
          {mission.focus.text}
        </span>
      </Link>
    </li>
  );
});

/** An agent on no mission: its state, its name and project, to its chat. */
const AgentChat = memo(function AgentChat({ agent }: { agent: string }) {
  const line = useData(agents, (list) => {
    const one = list.find((each) => each.id === agent);
    return one ? [one.attention ? "attention" : one.status, one.project, one.title].join("\n") : "";
  });
  const [status = "", project = "", title = ""] = line.split("\n");
  return (
    <li
      data-agent-chat={agent}
      className="[contain-intrinsic-size:auto_2.75rem] [content-visibility:auto]"
    >
      <Link
        to="/agents/$agent"
        params={{ agent }}
        className="flex h-11 items-center gap-2 px-6 text-sm hover:bg-muted max-sm:px-4"
      >
        <span
          aria-label={status}
          className={cn(
            "size-2 shrink-0 rounded-full",
            status === "attention"
              ? "bg-leg-ask"
              : status === "running"
                ? "bg-leg-now"
                : "bg-muted-foreground/40",
          )}
        />
        <span className="min-w-0 flex-1 truncate">{title || "Untitled"}</span>
        <span className="shrink-0 text-xs text-muted-foreground">{project}</span>
      </Link>
    </li>
  );
});

/** Chats: every mission's chat, what waits on you first, the quiet ones folded, then the agents on no mission. */
export function ChatsScreen() {
  const lines = useData(order({ project: "all" }));
  const others = useData(agents, (list) =>
    list
      .filter((one) => one.labels.role !== "lead" && one.status !== "closed")
      .map((one) => one.id)
      .join(" "),
  );
  const find = useRun(setPalette);

  const [state = "loading", , ...rows] = lines.split("\n");
  const all = rows.map((line) => {
    const [band = "", project = "", slug = ""] = line.split(" ");
    return { band, project, slug };
  });
  const quiet = all.filter((one) => one.band === "quiet");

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
        <h1 className="flex items-center text-sm font-medium">Chats</h1>
      </TopBar>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {state === "fault" ? (
          <p className="px-6 py-3 text-sm text-destructive max-sm:px-4">
            The ledgers did not load.
          </p>
        ) : state === "loading" ? (
          <p aria-busy="true" className="px-6 py-3 text-sm text-muted-foreground max-sm:px-4">
            Loading…
          </p>
        ) : null}
        <ul aria-label="Missions" className="divide-y">
          {all
            .filter((one) => one.band !== "quiet")
            .map((one) => (
              <MissionChat
                key={`${one.project}/${one.slug}`}
                project={one.project}
                slug={one.slug}
              />
            ))}
        </ul>
        {quiet.length > 0 ? (
          <details className="border-t">
            <summary className="flex h-9 cursor-pointer list-none items-center px-6 text-xs text-muted-foreground hover:text-foreground max-sm:px-4 [&::-webkit-details-marker]:hidden">
              Quiet · {quiet.length}
            </summary>
            <ul aria-label="Quiet missions" className="divide-y">
              {quiet.map((one) => (
                <MissionChat
                  key={`${one.project}/${one.slug}`}
                  project={one.project}
                  slug={one.slug}
                />
              ))}
            </ul>
          </details>
        ) : null}
        {others ? (
          <section aria-label="Agents" className="border-t">
            <h2 className="px-6 pt-3 pb-1 text-xs text-muted-foreground max-sm:px-4">Agents</h2>
            <ul className="divide-y">
              {others.split(" ").map((agent) => (
                <AgentChat key={agent} agent={agent} />
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </>
  );
}

/**
 * Chats, kept: the home on "/", and under a mission's chat as the screen a swipe goes back to. While the chat moves off
 * (src/chats/swipe.ts marks it), style.css shows this list under it: the list as it was, not a blank that fills in
 * after. Back home it is the same list, so its scroll and its folds stay.
 */
export function KeptChats() {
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
      <ChatsScreen />
    </div>
  );
}
