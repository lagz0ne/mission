import { LeadAdmin } from "@/board/life";

// What to do with a mission, docked at the foot of its brief, one line (the human, 12-14: "some administrative
// functions should be moved to the current footer (actually, only the stop and retire or creating lead stuff)"): no
// lead, start one; a lead, stop its turn; retire either way. They run as a mission's held menu does
// (src/board/life.tsx, LeadAdmin). The worktree and the page are at the end of the brief (./brief-more.tsx).

type Key = { project: string; slug: string };

/** The dock of a brief: the lead's line, what a command said under it. */
export function Admin({ project, slug }: Key) {
  return (
    <section aria-label="Lead" data-admin={`${project}/${slug}`}>
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-2.5 px-6 py-3 max-sm:px-4">
        <LeadAdmin project={project} slug={slug} />
      </div>
    </section>
  );
}
