import { useData, useRun } from "@tinkered/react";
import { Suspense, use, useDeferredValue } from "react";

import { board } from "@/board";
import { Worktree } from "@/board/life";
import { missionPageOf, pageShown, pageTries, readPageAgain, showPage } from "@/board/page";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { linkRounds } from "@/shell/connection";

// At the end of a brief, small (the human, 12-14: the sheet of all legs removed, its worktree and page moved here): the
// mission's worktree, and its page folded. Both read the page call, so they load with the brief, not at start. A read
// that fails (offline, or the server could not read it) says so in its own place, and the brief stays: it reads again
// when the link comes back, and at Read again.

type Key = { project: string; slug: string; last: string; round: number };

/**
 * The read for a key, as React shows it: the last answer while the next one is on its way (`reading`), so a read
 * again shows that it reads, not a spinner in place of the answer.
 */
function usePage(key: Key) {
  const now = useData(missionPageOf(key));
  const shown = useDeferredValue(now);
  return { got: use(shown), reading: shown !== now };
}

/** A read that failed, where its answer goes: why, and Read again (off, saying it reads, while it does). */
function Unread({ link, reading }: { link: boolean; reading: boolean }) {
  const again = useRun(readPageAgain);
  return (
    <p data-unread className="flex items-center gap-2 text-xs text-muted-foreground">
      <span className="min-w-0 flex-1">
        {link
          ? "Not read: Mission is out of reach. It reads again when the link is back."
          : "Not read: Mission's server could not read it."}
      </span>
      <Button size="sm" variant="ghost" disabled={reading} onClick={() => again.run()}>
        {reading ? "Reading…" : "Read again"}
      </Button>
    </p>
  );
}

/** The worktree row, for a project with worktrees in the config; nothing for the others. */
function WorktreeRow(key: Key) {
  const { got, reading } = usePage(key);
  switch (got.kind) {
    case "unread":
      return <Unread link={got.link} reading={reading} />;
    case "read":
      return got.worktree === "off" ? null : (
        <Worktree project={key.project} slug={key.slug} state={got.worktree} branch={got.branch} />
      );
  }
}

/** The mission page as the lead wrote it, where the mission works. */
function PageText(key: Key) {
  const { got, reading } = usePage(key);
  switch (got.kind) {
    case "unread":
      return (
        <div className="mt-2">
          <Unread link={got.link} reading={reading} />
        </div>
      );
    case "read":
      return got.page === "" ? (
        <p className="mt-2 text-muted-foreground">No {got.path} yet.</p>
      ) : (
        <div data-page className="mt-2 min-w-0 break-words">
          <Markdown>{got.page}</Markdown>
        </div>
      );
  }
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
  const rounds = useData(linkRounds);
  const tries = useData(pageTries);
  if (!last) return null;

  const key = { project, slug, last, round: rounds + tries };
  return (
    <section
      aria-label="Where it works"
      className="flex flex-col gap-4 px-6 pt-6 text-sm max-sm:px-4"
    >
      <Suspense fallback={null}>
        <WorktreeRow {...key} />
      </Suspense>
      <MissionPage {...key} />
    </section>
  );
}
