import { useData, useRun, useResource } from "@tinkered/react";
import { GitCommitVertical } from "lucide-react";
import { Suspense, use } from "react";

import { board } from "@/board";
import { Worktree } from "@/board/life";
import { missionPageOf, pageShown, pageTries, readPageAgain, showPage } from "@/board/page";
import { Fact } from "@/components/fact";
import { LongRun } from "@/components/long-run";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useKept } from "@/components/use-kept";
import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import { hostList } from "@/paseo/hosts";
import { leadOf } from "@/paseo/lead-of";
import { linkRounds } from "@/shell/connection";
import { recents } from "@/shell/state";

// At the end of a brief, small (the human, 12-14: the sheet of all legs removed, its worktree and page moved here): the
// mission's worktree, and its page folded. Both read the page call, so they load with the brief, not at start. A read
// that fails (offline, or the server could not read it) says so in its own place, and the brief stays: it reads again
// when the link comes back, and at Read again.

type Key = { project: string; slug: string; last: string; round: number };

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
  const { project, slug } = key;
  const host = useData(board.live.missions.of({ project, slug }))?.host;
  const leads = useResource(leadOf);
  const far = useData(bridge.live.farLeads.where({}));
  // The host step can precede its live row, or arrive after it. This button only acts on Home.
  const away = useData(agents, (list) => {
    if (host) return true;
    const pick = leads.of({ project, slug, agents: list, far, reach: "on" });
    if (pick.kind === "many") return pick.leads.some((lead) => lead.server !== "");
    return Boolean(leads.farOf(pick));
  });

  // the last answer stays while the next one is on its way (reading): a read again shows that it reads
  const now = useData(missionPageOf(key));
  const shown = useKept(now);
  const got = use(shown);
  const reading = shown !== now;
  switch (got.kind) {
    case "unread":
      return <Unread link={got.link} reading={reading} />;
    case "read":
      return got.worktree === "off" || (away && got.worktree === "none") ? null : (
        <Worktree project={key.project} slug={key.slug} state={got.worktree} branch={got.branch} />
      );
  }
}

/** The mission page as the lead wrote it, where the mission works. */
function PageText(key: Key) {
  const now = useData(missionPageOf(key));
  const shown = useKept(now);
  const got = use(shown);
  const reading = shown !== now;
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

/**
 * How it runs, as the first facts of the brief's facts group (the human, 12-16: "the type, workspace mode ... need to go
 * inline with the overall theme"): its type, until done or a long run, and, when it works on the main checkout, that.
 * A worktree's own state (none yet, made, in it) is the Worktree row under the road, read with the page: a bare
 * "Worktree" here would say one is there before it is made. Then the host its lead runs on, by Paseo's name for it
 * (the human, 12-16: "show where the service is, use the name from paseo"): this Paseo's own, or another host's label,
 * else its address, as Settings > Hosts names it. This Paseo's name is read by the route's loader (loadHosts); not read yet, or no lead:
 * no Host.
 */
export function HowItRuns({ project, slug }: { project: string; slug: string }) {
  const one = useData(board.live.missions.of({ project, slug }));
  // not read yet: nothing (the facts' line holds its height), not the defaults that flip as it comes
  if (!one) return null;

  const long = one.long === true,
    main = one.main === true;
  return (
    <>
      <Fact label="Type">
        {long ? <LongRun aria-hidden="true" className="size-3 text-muted-foreground" /> : null}
        {long ? "Long run" : "Until done"}
      </Fact>
      <LeadHost project={project} slug={slug} />
      {main ? (
        <Fact label="Where">
          <GitCommitVertical aria-hidden="true" className="size-3 text-muted-foreground" />
          Main checkout
        </Fact>
      ) : null}
    </>
  );
}

/** The host its lead runs on, by Paseo's name for it (HowItRuns says when it shows). */
function LeadHost({ project, slug }: { project: string; slug: string }) {
  // a lead on a linked host: its host's name, as its live row has it (src/paseo/far.ts); here: this host's
  const leads = useResource(leadOf);
  const farLeads = useData(bridge.live.farLeads.where({}));
  // none and not known show the same: no host; so Paseo's reach is not read
  const pick = useData(
    agents,
    (list) => leads.of({ project, slug, agents: list, far: farLeads, reach: "on" }),
    leads.same,
  );
  const self = useData(hostList).self;
  const where = pick.kind !== "one" ? "" : pick.lead.server === "" ? self : pick.lead.host;

  return where ? <Fact label="Host">{where}</Fact> : null;
}

/**
 * The worktree and the page, under the road, drawn whole once the page is read (how it runs is in the facts at the top): the worktree's row came in
 * over the Mission page fold as the read came, and moved it 72 px down.
 */
export function BriefMore({ project, slug }: { project: string; slug: string }) {
  // its page read: its last ledger time, and the round (the link back, Read again); no last: not read yet
  const last = useData(board.live.missions.of({ project, slug }))?.last ?? "";
  const rounds = useData(linkRounds);
  const tries = useData(pageTries);
  const key = { project, slug, last, round: rounds + tries };
  return (
    <>
      <HeldPages />
      {key.last ? (
        // one per mission: a new mission's section waits for its own page, never showing the last one's worktree (its
        // button would run for the wrong state) while the deferred read keeps the old answer
        <Suspense key={`${project}/${slug}`} fallback={null}>
          <WhereItWorks {...key} />
        </Suspense>
      ) : null}
    </>
  );
}

/**
 * The page reads of the missions the tab showed last (the recents, shell/state.ts), held while a brief shows: back on
 * one, its section draws with the brief at once, as TanStack Query's cache and the chat's kept lines (paseo/feed.ts)
 * do. Unheld, a read went with its brief, and came back after the switch: "Where it works" was drawn, gone on the
 * way back, and came in again as the switch's crossfade ended (the human, 12-16: "switching between mission might
 * show a flash on item"; tests/browser/switch-flash.test.tsx).
 */
function HeldPages() {
  const shown = useData(recents);
  return (
    <>
      {shown.map((one) => (
        <HeldPage key={`${one.project}/${one.slug}`} project={one.project} slug={one.slug} />
      ))}
    </>
  );
}

/** One mission's page read, held: reading it holds it, as its last ledger time and the round move on. */
function HeldPage({ project, slug }: { project: string; slug: string }) {
  const last = useData(board.live.missions.of({ project, slug }))?.last ?? "";
  const rounds = useData(linkRounds);
  const tries = useData(pageTries);
  return last ? <Held project={project} slug={slug} last={last} round={rounds + tries} /> : null;
}

function Held(key: Key) {
  void useData(missionPageOf(key));
  return <></>;
}

/** The section under the road, once its page is read; a read again keeps it as it was until the answer is in. */
function WhereItWorks(key: Key) {
  use(useKept(useData(missionPageOf(key))));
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
