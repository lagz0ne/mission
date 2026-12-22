import { useData, useResource } from "@tinkered/react";

import { LeadAdmin } from "@/board/life";
import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import { leadOf, type LeadAt } from "@/paseo/lead-of";

// What to do with a mission, in its header (pair-phone, the human 12-22: "making the administrative button to header
// area. Those buttons are not commonly needed"; before, docked at the foot of its brief), one line (the human, 12-14: "some administrative
// functions should be moved to the current footer (actually, only the stop and retire or creating lead stuff)"): no
// lead, start one; a lead, stop its turn; retire either way. They run as a mission's held menu does
// (src/board/life.tsx, LeadAdmin). The worktree and the page are at the end of the brief (./brief-more.tsx).
// A lead on a linked host (`mission start --host`, far.ts) is the mission's lead too: its chat shows in place
// (mission-chat.tsx); the foot says only how it is and where, in one small line, and offers no second lead here.
// More than one lead (leadOf, many): the foot names each and where, and offers nothing; mission doctor mends it.

type Key = { project: string; slug: string };

/** The header's lead line: its word and Actions; what a command said drops under it. */
export function Admin({ project, slug }: Key) {
  const leads = useResource(leadOf);
  const farLeads = useData(bridge.live.farLeads.where({}));
  const reach = useData(bridge.live.reach);
  const pick = useData(
    agents,
    (list) => leads.of({ project, slug, agents: list, far: farLeads, reach }),
    leads.same,
  );

  return (
    <section
      aria-label="Lead"
      data-admin={`${project}/${slug}`}
      className="flex min-w-0 items-center"
    >
      <div className="flex min-w-0 items-center">
        {pick.kind === "many" ? (
          <ManyFoot leads={pick.leads} />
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
      title={`${leads.length} leads run. Run mission doctor to keep one (${where}).`}
      // up to three short lines in the header's height; the step first, so a cut takes only hosts
      className="line-clamp-3 max-w-72 text-xs leading-[14px] text-destructive"
    >
      {/* the step first: the line may be cut, and only the hosts go then */}
      {leads.length} leads run. Run mission doctor to keep one ({where}).
    </p>
  );
}
