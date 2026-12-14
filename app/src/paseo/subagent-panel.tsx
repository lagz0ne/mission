import { useData, useRun } from "@tinkered/react";

import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

import { closeSubagent, subagentPanel, subagents } from "./subagents";
import { SubagentTimeline } from "./timeline";

// One sub-agent's own timeline beside the chat (design C, the human's pick on 12-14): a sheet on the right, at the
// bottom on a phone. It loads when a sub-agent first opens, and grows while the sub-agent runs.

const words = { running: "running", completed: "done", failed: "failed", canceled: "canceled" };

/** The panel's head: the sub-agent's title; its state, what the provider says of it, and its worktree. */
function Head({ agent, id }: { agent: string; id: string }) {
  const one = useData(subagents.of({ agent, id }));
  const about = one ? [words[one.status], one.subtitle, one.cwd].filter(Boolean).join(" · ") : "";
  return (
    <SheetHeader className="border-b pr-12">
      <SheetTitle className="truncate">{one?.title || one?.description || "Sub-agent"}</SheetTitle>
      <SheetDescription className="truncate font-mono text-xs">{about}</SheetDescription>
    </SheetHeader>
  );
}

/** The side panel on the sub-agent the chat opened: its head, its timeline, and Close. */
export function SubagentPanel({ agent }: { agent: string }) {
  const id = useData(subagentPanel, (shown) => (shown?.agent === agent ? shown.id : ""));
  const open = useData(subagentPanel, (shown) => shown?.agent === agent && shown.open);
  const close = useRun(closeSubagent);
  // read as it opens: a phone has it at the bottom
  const phone = matchMedia("(max-width: 639px)").matches;

  return (
    <Sheet
      open={Boolean(id) && open}
      onOpenChange={(next) => {
        if (!next) close.run();
      }}
    >
      <SheetContent
        side={phone ? "bottom" : "right"}
        data-subagent-panel
        className="gap-0 data-[side=bottom]:h-[80dvh] data-[side=bottom]:pb-[env(safe-area-inset-bottom)] data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
      >
        <Head agent={agent} id={id} />
        {/* reversed: it keeps to the newest as lines come, with no script */}
        <div className="flex min-h-0 flex-1 flex-col-reverse overflow-auto p-4">
          <div className="mb-auto">
            <SubagentTimeline agent={agent} id={id} />
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
