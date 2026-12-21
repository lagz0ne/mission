import { useData, useResource } from "@tinkered/react";

import { LeadAdmin } from "@/board/life";
import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import { leadOf, type LeadAt } from "@/paseo/lead-of";

// What to do with a mission, docked at the foot of its brief, one line (the human, 12-14: "some administrative
// functions should be moved to the current footer (actually, only the stop and retire or creating lead stuff)"): no
// lead, start one; a lead, stop its turn; retire either way. They run as a mission's held menu does
// (src/board/life.tsx, LeadAdmin). The worktree and the page are at the end of the brief (./brief-more.tsx).
// A lead on a linked host (`mission start --host`, far.ts) is the mission's lead too: its chat shows in place
// (mission-chat.tsx); the foot says only how it is and where, in one small line, and offers no second lead here.
// More than one lead (leadOf, many): the foot names each and where, and offers nothing; mission doctor mends it.

type Key = { project: string; slug: string };

/** The dock of a brief: the lead's line, what a command said under it. */
export function Admin({ project, slug }: Key) {
  const leads = useResource(leadOf);
  const farLeads = useData(bridge.live.farLeads.where({}));
  const reach = useData(bridge.live.reach);
  const pick = useData(
    agents,
    (list) => leads.of({ project, slug, agents: list, far: farLeads, reach }),
    leads.same,
  );
  const far = pick.kind === "one" && pick.lead.server !== "" ? pick.lead : undefined;

  return (
    <section aria-label="Lead" data-admin={`${project}/${slug}`}>
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-2.5 px-6 py-3 max-sm:px-4">
        {pick.kind === "many" ? (
          <ManyFoot leads={pick.leads} />
        ) : far ? (
          <FarFoot lead={far} />
        ) : (
          <LeadAdmin project={project} slug={slug} />
        )}
      </div>
    </section>
  );
}

/**
 * More than one lead for one mission: a message, a start or a retire could reach the wrong one, so the foot offers none
 * and says where each runs.
 */
function ManyFoot({ leads }: { leads: LeadAt[] }) {
  const where = leads.map((one) => one.host || "here").join(", ");
  return (
    <p
      data-admin-lead
      data-many-leads={leads.length}
      role="alert"
      className="text-xs text-destructive"
    >
      {leads.length} leads run ({where}). Run mission doctor to keep one.
    </p>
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

/** A lead on a linked host: how it is and on which host (not known while the host is out of reach). */
function FarFoot({ lead }: { lead: LeadAt }) {
  const status = lead.agent.status;
  const words = lead.stale
    ? `The lead runs on ${lead.host}, out of reach now`
    : `${farWords[status] ?? `The lead is ${status}`} on ${lead.host}`;

  return (
    <div data-admin-lead data-far-lead={lead.server} className="flex min-w-0 items-center gap-3">
      <span
        data-lead-word={lead.stale ? "unknown" : status}
        className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
      >
        {words}
      </span>
    </div>
  );
}
