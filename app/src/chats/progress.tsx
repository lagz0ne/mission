import { Link } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { cn } from "cn";
import { Suspense, use, useDeferredValue } from "react";

import { board } from "@/board";
import { Answer, AskText } from "@/board/asks-screen";
import { LeadActions, Worktree } from "@/board/life";
import { missionPageOf, pageShown, showPage } from "@/board/page";
import { LegIcon } from "@/board/road";
import { Markdown } from "@/components/markdown";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { setPanel } from "@/shell/state";

import { Bar } from "./bar";
import { swipe } from "./swipe";

// A mission's progress, on demand: it loads when the panel opens, or when a mission has no lead to chat with. It
// reads the live board, and its page and worktree from the server; a leg's notes and streams are on the Missions
// screen.

type Props = { project: string; slug: string; lead: string };

type Key = { project: string; slug: string; last: string };

/** The worktree row, for a project with worktrees in the config; nothing for the others. */
function WorktreeRow({ project, slug, last }: Key) {
  const got = use(useDeferredValue(useData(missionPageOf({ project, slug, last }))));
  return got.worktree === "off" ? null : (
    <Worktree project={project} slug={slug} state={got.worktree} branch={got.branch} />
  );
}

/** The mission page as the lead wrote it, where the mission works. */
function PageText({ project, slug, last }: Key) {
  const got = use(useDeferredValue(useData(missionPageOf({ project, slug, last }))));
  return got.page === "" ? (
    <p className="mt-2 text-muted-foreground">No {got.path} yet.</p>
  ) : (
    <div data-page className="mt-2 min-w-0 break-words">
      <Markdown>{got.page}</Markdown>
    </div>
  );
}

/** The mission page, folded; it loads when it opens, and stays open from one mission to the next. */
function MissionPage(key: Key) {
  const shown = useData(pageShown);
  const show = useRun(showPage);
  return (
    <details
      open={shown}
      onToggle={(event) => {
        const open = event.currentTarget.open;
        if (open !== shown) show.run({ input: open });
      }}
    >
      <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
        Mission page
      </summary>
      {shown ? (
        <Suspense fallback={<Spinner className="mt-2" />}>
          <PageText {...key} />
        </Suspense>
      ) : null}
    </details>
  );
}

/** How far the road is, what waits on you with a box to answer, the leg that moves now, and the road folded. */
export function Progress({ project, slug, lead }: Props) {
  const mission = useData(board.live.missions.of({ project, slug }));
  if (!mission) {
    return (
      <p className="px-6 py-4 text-sm text-muted-foreground max-sm:px-4">
        No mission {project}/{slug}.
      </p>
    );
  }

  const total = mission.legs.filter((leg) => leg.state !== "cut").length;
  const done = mission.legs.filter((leg) => leg.state === "done").length;
  const asks = mission.legs.filter((leg) => leg.state === "ask");
  const now = mission.legs.filter((leg) => leg.state === "now");

  return (
    <div className="flex flex-col gap-5 px-6 py-4 text-sm max-sm:px-4">
      <section aria-label="How far" className="flex flex-col gap-2">
        <span className="flex items-baseline justify-between text-xs text-muted-foreground">
          <span>Progress</span>
          <span className="font-mono tabular-nums">
            {done} of {total} legs
          </span>
        </span>
        <Bar legs={mission.legs} className="h-1.5" />
      </section>
      {asks.length > 0 ? (
        <section aria-label="Waits on you" className="flex flex-col gap-3">
          <h3 className="text-xs text-muted-foreground">Waits on you</h3>
          {asks.map((leg) => (
            <div key={leg.leg} data-ask={leg.leg} className="flex flex-col gap-2">
              <span className="flex items-center gap-2 font-mono text-xs text-signal">
                <LegIcon state="ask" />
                {leg.leg}
              </span>
              <AskText text={leg.text} />
              <Answer ask={{ project, slug, leg: leg.leg }} agent={lead} />
            </div>
          ))}
        </section>
      ) : null}
      {now.length > 0 ? (
        <section aria-label="Now" className="flex flex-col gap-1">
          <h3 className="text-xs text-muted-foreground">Now</h3>
          {now.map((leg) => (
            <p key={leg.leg} className="break-words">
              <LegIcon state="now" className="mr-1.5 size-3.5 align-[-2px]" />
              <span className="font-mono text-xs">{leg.leg}</span> {leg.text}
            </p>
          ))}
        </section>
      ) : null}
      <LeadActions project={project} slug={slug} />
      <details>
        <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
          Road · {mission.legs.length} legs
        </summary>
        <ol aria-label="Road" className="mt-2 flex flex-col gap-1.5">
          {mission.legs.map((leg) => (
            <li key={leg.leg} className="flex items-center gap-2.5">
              <LegIcon state={leg.state} className="size-4" />
              <span className="shrink-0 font-mono text-xs">{leg.leg}</span>
              <span className="truncate text-muted-foreground">{leg.text}</span>
            </li>
          ))}
        </ol>
      </details>
      <Suspense fallback={null}>
        <WorktreeRow project={project} slug={slug} last={mission.last} />
      </Suspense>
      <MissionPage project={project} slug={slug} last={mission.last} />
      <Link
        to="/missions"
        search={{ m: `${project}/${slug}` }}
        className="text-xs text-muted-foreground hover:underline"
      >
        All missions
      </Link>
    </div>
  );
}

/** The progress as a panel from the right, where a swipe on the chat brings it; the whole width on a phone. */
export function ProgressPanel(props: Props) {
  const shut = useRun(setPanel);
  const swiper = useResource(swipe);
  return (
    <Sheet open onOpenChange={(next) => (next ? undefined : shut.run({ input: false }))}>
      {/* A swipe to the right takes it back off, as it came. */}
      <SheetContent
        data-swipe
        className="touch-pan-y gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-[420px]"
        onTouchStart={swiper.begin}
        onTouchMove={swiper.move}
        onTouchEnd={(event) =>
          swiper.end(
            event,
            () => shut.run({ input: false }),
            () => undefined,
          )
        }
      >
        <SheetHeader className="border-b px-6 max-sm:px-4">
          <SheetTitle>
            <span className="text-muted-foreground">{props.project}/</span>
            {props.slug}
          </SheetTitle>
        </SheetHeader>
        <Progress {...props} />
      </SheetContent>
    </Sheet>
  );
}
