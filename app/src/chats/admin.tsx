import { useData, useRun } from "@tinkered/react";
import { FileText, GitBranch } from "lucide-react";
import { Suspense, use, useDeferredValue } from "react";

import { board } from "@/board";
import { Retire, Said } from "@/board/life";
import { missionPageOf } from "@/board/page";
import { retireMission } from "@/board/retire";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { setPanel } from "@/shell/state";

// A mission with no lead: what to do with it, docked at the foot of its brief, where the box to the lead was (the
// human, 12-13: "When a mission had no lead, make the administrative area to be more visible and skimmable", then
// "Those administrative should be nicely place at the dock for that pane"). One line says there is no lead, with the
// one thing to do, start one; under it the rest, small: the worktree, the page, retire. They run the command line on
// the server (`mission start|worktree|retire`), as the progress panel's do (src/board/life.tsx).

type Key = { project: string; slug: string };

/** The worktree, for a project with worktrees in the config: make one for the next lead, or the branch it is on. */
function WorktreeAction({ project, slug, last }: Key & { last: string }) {
  const got = use(useDeferredValue(useData(missionPageOf({ project, slug, last }))));
  const life = useRun(board.api["mission.run"]);
  if (got.worktree === "off") return null;

  return (
    <>
      {got.worktree === "none" ? (
        <Button
          size="sm"
          variant="plain"
          disabled={life.status === "pending"}
          onClick={() => life.run({ input: { project, slug, goal: "", command: "worktree" } })}
        >
          {life.status === "pending" ? <Spinner /> : <GitBranch />}
          Worktree
        </Button>
      ) : (
        <span className="flex items-center gap-1.5 px-1 font-mono text-xs text-muted-foreground">
          <GitBranch className="size-3.5" />
          {got.branch}
        </span>
      )}
      {life.data ? (
        <div className="basis-full">
          <Said ran={life.data} />
        </div>
      ) : null}
    </>
  );
}

/** The dock of a brief with no lead: no lead and start one; then the worktree, the page, retire; what a command said. */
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
      className="border-t bg-card pb-[env(safe-area-inset-bottom)]"
    >
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-2.5 px-6 py-3 max-sm:px-4">
        <div data-admin-lead className="flex items-center gap-3">
          <span aria-hidden="true" className="size-2 shrink-0 rounded-full border border-leg-next" />
          <span className="min-w-0 flex-1 text-sm">
            No lead
            <span className="text-muted-foreground"> · a new one reads the handoff</span>
          </span>
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => life.run({ input: { project, slug, goal: "", command: "start" } })}
          >
            {life.status === "pending" ? <Spinner /> : null}
            Start a lead
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {last ? (
            <Suspense fallback={null}>
              <WorktreeAction project={project} slug={slug} last={last} />
            </Suspense>
          ) : null}
          <Button size="sm" variant="plain" onClick={() => panel.run({ input: true })}>
            <FileText />
            Page
          </Button>
          <span className="ml-auto">
            <Retire
              project={project}
              slug={slug}
              working={false}
              disabled={busy}
              onYes={() => retire.run({ input: { project, slug } })}
            />
          </span>
        </div>
        {said ? <Said ran={said} /> : null}
      </div>
    </section>
  );
}
