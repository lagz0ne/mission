import { useData, useRun } from "@tinkered/react";
import { Suspense, use, useDeferredValue } from "react";

import { board } from "@/board";
import { Worktree } from "@/board/life";
import { missionPageOf, pageShown, showPage } from "@/board/page";
import { Markdown } from "@/components/markdown";
import { Spinner } from "@/components/ui/spinner";

// At the end of a brief, small (the human, 12-14: the sheet of all legs removed, its worktree and page moved here): the
// mission's worktree, and its page folded. Both read the page call, so they load with the brief, not at start.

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

/** The worktree and the page, under the road. */
export function BriefMore({ project, slug }: { project: string; slug: string }) {
  const last = useData(board.live.missions.of({ project, slug }))?.last ?? "";
  if (!last) return null;

  return (
    <section
      aria-label="Where it works"
      className="flex flex-col gap-4 px-6 pt-6 text-sm max-sm:px-4"
    >
      <Suspense fallback={null}>
        <WorktreeRow project={project} slug={slug} last={last} />
      </Suspense>
      <MissionPage project={project} slug={slug} last={last} />
    </section>
  );
}
