import { useData, useRun } from "@tinkered/react";
import { Suspense, use, useDeferredValue, type ReactNode } from "react";

import { board } from "@/board";
import { Retire, Said } from "@/board/life";
import { missionPageOf } from "@/board/page";
import { retireMission } from "@/board/retire";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { setPanel } from "@/shell/state";

// A mission with no lead: what to do with it, at the top of its brief, one line each to skim (the human, 12-13: "When
// a mission had no lead, make the administrative area to be more visible and skimmable"). Each line is a name, where
// it stands, and its one action: start a lead, make a worktree, read the page, retire. They run the command line on
// the server (`mission start|worktree|retire`), as the progress panel's do (src/board/life.tsx).

type Key = { project: string; slug: string };

/** One line: its name in a column, where it stands, its action at the end. */
function Line({ name, children, action }: { name: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div data-admin-line={name} className="flex min-h-11 items-center gap-3 px-4 py-2">
      <dt className="w-16 shrink-0 font-mono text-xs text-muted-foreground">{name}</dt>
      <dd className="min-w-0 flex-1 text-sm">{children}</dd>
      {action}
    </div>
  );
}

/** Where the mission works, for a project with worktrees in the config: make one for its next lead, or where it is. */
function WorktreeLine({ project, slug, last }: Key & { last: string }) {
  const got = use(useDeferredValue(useData(missionPageOf({ project, slug, last }))));
  const life = useRun(board.api["mission.run"]);
  if (got.worktree === "off") return null;

  const where = {
    none: "None: the next lead works in the project's folder.",
    made: `Made, on ${got.branch}: the next lead starts there.`,
    in: `On ${got.branch}.`,
  }[got.worktree];
  return (
    <>
      <Line
        name="Worktree"
        action={
          got.worktree === "none" ? (
            <Button
              size="sm"
              variant="plain"
              disabled={life.status === "pending"}
              onClick={() => life.run({ input: { project, slug, goal: "", command: "worktree" } })}
            >
              {life.status === "pending" ? <Spinner /> : null}
              Make one
            </Button>
          ) : undefined
        }
      >
        {where}
      </Line>
      {life.data ? (
        <div className="px-4 pb-3">
          <Said ran={life.data} />
        </div>
      ) : null}
    </>
  );
}

/** The mission with no lead: start one, where it works, its page and legs, retire; what a command said under it. */
export function Admin({ project, slug }: Key) {
  const mission = useData(board.live.missions.of({ project, slug }));
  const last = mission?.last ?? "";
  const life = useRun(board.api["mission.run"]);
  const retire = useRun(retireMission);
  const panel = useRun(setPanel);

  const busy = life.status === "pending" || retire.status === "pending";
  const said = retire.data ?? life.data;
  return (
    <section
      aria-label="No lead"
      data-admin={`${project}/${slug}`}
      className="mx-6 mt-5 rounded-lg border bg-card max-sm:mx-4"
    >
      <dl className="divide-y">
        <Line
          name="Lead"
          action={
            <Button
              size="sm"
              variant="primary"
              disabled={busy}
              onClick={() => life.run({ input: { project, slug, goal: "", command: "start" } })}
            >
              {life.status === "pending" ? <Spinner /> : null}
              Start a lead
            </Button>
          }
        >
          <span className="text-muted-foreground">None runs. A new one reads the handoff.</span>
        </Line>
        {last ? (
          <Suspense fallback={null}>
            <WorktreeLine project={project} slug={slug} last={last} />
          </Suspense>
        ) : null}
        <Line
          name="Page"
          action={
            <Button size="sm" variant="plain" onClick={() => panel.run({ input: true })}>
              Open
            </Button>
          }
        >
          <span className="font-mono text-xs">docs/missions/{slug}.md</span>
        </Line>
        <Line
          name="Retire"
          action={
            <Retire
              project={project}
              slug={slug}
              working={false}
              disabled={busy}
              onYes={() => retire.run({ input: { project, slug } })}
            />
          }
        >
          <span className="text-muted-foreground">Park its streams, free its claims.</span>
        </Line>
      </dl>
      {said ? (
        <div className="border-t px-4 py-3">
          <Said ran={said} />
        </div>
      ) : null}
    </section>
  );
}
