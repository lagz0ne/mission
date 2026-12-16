import { Link } from "@tanstack/react-router";
import { useData } from "@tinkered/react";

import { LeadAdmin } from "@/board/life";
import { buttonVariants } from "@/components/ui/button";
import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import type { FarLead } from "@/paseo/far";

// What to do with a mission, docked at the foot of its brief, one line (the human, 12-14: "some administrative
// functions should be moved to the current footer (actually, only the stop and retire or creating lead stuff)"): no
// lead, start one; a lead, stop its turn; retire either way. They run as a mission's held menu does
// (src/board/life.tsx, LeadAdmin). The worktree and the page are at the end of the brief (./brief-more.tsx).
// A lead on a linked host (`mission start --host`, far.ts) is the mission's lead too: the foot says how it is and
// where, and opens its chat on that host; it offers no second lead here.

type Key = { project: string; slug: string };

/** The dock of a brief: the lead's line, what a command said under it. */
export function Admin({ project, slug }: Key) {
  const here = useData(agents, (list) =>
    list.some(
      (agent) =>
        agent.labels.role === "lead" &&
        agent.labels.project === project &&
        agent.labels.mission === slug,
    ),
  );
  const far = [...useData(bridge.live.farLeads.where({}))].find(
    (lead) =>
      lead.agent.labels.role === "lead" &&
      lead.agent.labels.project === project &&
      lead.agent.labels.mission === slug,
  );

  return (
    <section aria-label="Lead" data-admin={`${project}/${slug}`}>
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-2.5 px-6 py-3 max-sm:px-4">
        {!here && far ? <FarFoot lead={far} /> : <LeadAdmin project={project} slug={slug} />}
      </div>
    </section>
  );
}

/** What the far foot says of a lead, by its status there; another status is said as it is. */
const farWords: Readonly<Record<string, string>> = {
  running: "The lead works",
  idle: "The lead waits",
  initializing: "The lead starts",
  error: "The lead has an error",
  closed: "The lead sleeps",
};

/** A lead on a linked host: how it is and on which host (not known while the host is out of reach), and its chat. */
function FarFoot({ lead }: { lead: FarLead }) {
  const status = lead.agent.status;
  const words = lead.stale
    ? `The lead runs on ${lead.host}, out of reach now`
    : `${farWords[status] ?? `The lead is ${status}`} on ${lead.host}`;

  return (
    <div data-admin-lead data-far-lead={lead.server} className="flex min-w-0 items-center gap-3">
      <span
        data-lead-word={lead.stale ? "unknown" : status}
        className="min-w-0 flex-1 truncate text-sm text-foreground"
      >
        {words}
      </span>
      <Link
        to="/hosts/$server/a/$agent"
        params={{ server: lead.server, agent: lead.agent.id }}
        className={buttonVariants({ variant: "plain", className: "shrink-0" })}
      >
        Open its chat
      </Link>
    </div>
  );
}
