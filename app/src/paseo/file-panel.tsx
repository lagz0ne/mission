import { Link, useLocation } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";
import { Maximize2 } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";

import { bridge } from "./bridge";
import { closeFile, filePanel, type FileView } from "./files";
import { FileBody, WorkspaceFile } from "./files-screen";

// A file an agent names, beside its chat, as Paseo's app opens it in a pane (p-file-link): a sheet on the right, at the
// bottom on a phone, as the sub-agent's panel (subagent-panel.tsx). Its path is its title; Open full is its own page, at
// the same line, whose Back comes here with the panel open again.

/** The side panel on the file a link in this chat opened: its path, Open full, Close, and its text at the line. */
export function FilePanel({ agent }: { agent: string }) {
  const shown = useData(filePanel);
  const view = shown?.agent === agent ? shown : null;
  const close = useRun(closeFile);
  // read as it opens: a phone has it at the bottom
  const phone = matchMedia("(max-width: 639px)").matches;

  return (
    <Sheet
      open={view?.open ?? false}
      onOpenChange={(next) => {
        if (!next) close.run({ input: { agent } });
      }}
    >
      <SheetContent
        side={phone ? "bottom" : "right"}
        data-file-panel
        className="gap-0 data-[side=bottom]:h-[80dvh] data-[side=bottom]:pb-[env(safe-area-inset-bottom)] data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
      >
        {view ? <Shown view={view} /> : null}
      </SheetContent>
    </Sheet>
  );
}

/** The file the panel shows: its path and Open full (which shuts the panel), then its text, at its line. */
function Shown({ view }: { view: FileView }) {
  const close = useRun(closeFile);
  // the chat's own place, for the full page's Back to come to with the panel open again
  const back = useLocation({ select: (location) => location.href });
  // Opening a mission directly never visits the host's workspace list. File links
  // in the lead's chat (or the doer's) are relative to the checkout it runs in.
  const farLead = useData(bridge.live.farLeads.of({ id: view.agent }));
  const farDoer = useData(bridge.live.farDoers.of({ id: view.agent }));
  const lead = farLead ?? farDoer;

  const dir =
    lead?.server === view.host && lead.agent.workspaceId === view.space ? lead.agent.cwd : "";
  return (
    <>
      <SheetHeader className="flex-row items-center gap-2 border-b pr-12">
        <SheetTitle className="min-w-0 flex-1 truncate font-mono text-sm">{view.path}</SheetTitle>
        <Link
          to="/workspaces/$space/file"
          params={{ space: view.space }}
          search={{
            path: view.path,
            host: view.host,
            ...(view.line ? { line: view.line } : {}),
            back,
            agent: view.agent,
          }}
          onClick={() => close.run({ input: { agent: view.agent } })}
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          <Maximize2 />
          Open full
        </Link>
      </SheetHeader>
      <div data-file-scroll className="min-h-0 flex-1 overflow-auto">
        {dir ? (
          <FileBody host={view.host} dir={dir} path={view.path} line={view.line} />
        ) : (
          <WorkspaceFile space={view.space} host={view.host} path={view.path} line={view.line} />
        )}
      </div>
    </>
  );
}
