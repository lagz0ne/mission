import { Link, useNavigate } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { ChevronRight, PanelRight } from "lucide-react";
import { lazy, Suspense } from "react";

import { board } from "@/board";
import { Button } from "@/components/ui/button";
import { agents } from "@/paseo/chat";
import { ChatActions, ChatBody } from "@/paseo/chat-screen";
import { panel, setPanel } from "@/shell/state";
import { TopBar } from "@/shell/top-bar";

import { Bar } from "./bar";
import { swipe } from "./swipe";

// A mission's chat (`/m/<project>/<slug>`): its lead's chat under one line of progress. The line opens the
// progress panel; with no lead, the progress shows in place of the chat.

const Progress = lazy(() => import("./progress").then((m) => ({ default: m.Progress })));

const ProgressPanel = lazy(() => import("./progress").then((m) => ({ default: m.ProgressPanel })));

type Key = { project: string; slug: string };

/** One line under the bar: how far, the leg that matters and its line, and a mark when it waits on you. */
function Strip({ project, slug }: Key) {
  const mission = useData(board.live.missions.of({ project, slug }));
  const open = useRun(setPanel);
  // its row is there before the mission is read, so the chat under it does not move
  if (!mission) return <div className="h-9 shrink-0 border-b max-sm:h-8" />;

  const total = mission.legs.filter((leg) => leg.state !== "cut").length;
  const done = mission.legs.filter((leg) => leg.state === "done").length;
  return (
    <button
      type="button"
      aria-label="Show progress"
      onClick={() => open.run({ input: true })}
      className="flex h-9 shrink-0 items-center gap-3 border-b px-6 text-left text-xs text-muted-foreground hover:bg-muted max-sm:h-8 max-sm:px-3"
    >
      <Bar legs={mission.legs} className="w-14 shrink-0" />
      <span className="shrink-0 font-mono tabular-nums">
        {done} of {total}
      </span>
      <span className="min-w-0 flex-1 truncate">
        <span className="font-mono">{mission.focus.leg}</span> {mission.focus.text}
      </span>
      {mission.state === "ask" ? (
        <span className="flex shrink-0 items-center gap-1.5 text-foreground">
          <span className="size-2 rounded-full bg-leg-ask" />
          waits on you
        </span>
      ) : null}
    </button>
  );
}

/** A mission's chat: its lead's chat with the progress line; the panel when it is open. */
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
  const swiper = useResource(swipe);
  const navigate = useNavigate();

  return (
    <>
      <div
        data-swipe
        className="relative z-10 flex min-h-0 flex-1 touch-pan-y flex-col bg-background"
        onTouchStart={swiper.begin}
        onTouchMove={swiper.move}
        onTouchEnd={(event) =>
          swiper.end(
            event,
            () => void navigate({ to: "/" }),
            () => show.run({ input: true }),
          )
        }
      >
        <TopBar
          actions={
            <>
              {lead ? <ChatActions agent={lead} /> : null}
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Progress"
                title="Progress"
                onClick={() => show.run({ input: true })}
              >
                <PanelRight />
              </Button>
            </>
          }
        >
          <h1 className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
            <Link to="/" className="font-normal text-muted-foreground hover:text-foreground">
              Chats
            </Link>
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">
              <span className="font-normal text-muted-foreground">{project}/</span>
              {slug}
            </span>
          </h1>
        </TopBar>
        <Strip project={project} slug={slug} />
        {lead ? (
          <ChatBody agent={lead} />
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <p className="mx-auto max-w-3xl px-6 pt-4 text-sm text-muted-foreground max-sm:px-4">
              No lead runs on this mission. An answer here goes on its road, for the next lead.
            </p>
            <div className="mx-auto max-w-3xl">
              <Suspense fallback={null}>
                <Progress project={project} slug={slug} lead="" />
              </Suspense>
            </div>
          </div>
        )}
      </div>
      {/* Outside the chat's swipe: a finger on the panel moves the panel only. */}
      {open ? (
        <Suspense fallback={null}>
          <ProgressPanel project={project} slug={slug} lead={lead} />
        </Suspense>
      ) : null}
    </>
  );
}
