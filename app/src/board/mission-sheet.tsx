import { Link, useNavigate } from "@tanstack/react-router";
import { useData } from "@tinkered/react";
import { cn } from "cn";
import { Suspense, use, useDeferredValue } from "react";

import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { agents } from "@/paseo/chat";
import { Composer } from "@/paseo/chat-screen";

import type { LegDetail } from "./contract";
import { detailOf } from "./detail";
import { board } from "./index";
import { legFill } from "./road";

// A mission in a sheet over the list (`?m=<project>/<slug>`): it loads when one opens.

/** A ledger time, short: month-day hour:minute, UTC as the ledger writes it. */
function When({ at }: { at: string }) {
  return <time dateTime={at}>{at.slice(5, 16).replace("T", " ")}</time>;
}

/** A stream: open or closed, its last line, and its check with the last result. */
function Stream({ stream }: { stream: LegDetail["streams"][number] }) {
  return (
    <li className="flex flex-col gap-0.5 border-l pl-3">
      <span className="flex items-baseline gap-2 font-mono text-xs">
        <span>{stream.stream}</span>
        <span className="text-muted-foreground">
          {stream.open ? "open" : "closed"} <When at={stream.at} />
        </span>
      </span>
      <span className="line-clamp-2 text-muted-foreground">{stream.last}</span>
      {stream.check === "" ? null : (
        <span className="flex gap-2 font-mono text-xs text-muted-foreground">
          <span
            className={cn(
              stream.result === "ok" && "text-foreground",
              stream.result === "fail" && "text-destructive",
            )}
          >
            [
            {stream.result === "" ? `${stream.proof}, not run` : `${stream.result} ${stream.proof}`}
            ]
          </span>
          <span className="truncate">{stream.check}</span>
        </span>
      )}
    </li>
  );
}

/** One leg: its station, name and last word; open, its goal, its notes (newest first) and streams. */
function LegRow({ leg }: { leg: LegDetail }) {
  return (
    <details
      open={leg.state === "now" || leg.state === "ask"}
      className="group border-b px-6 max-sm:px-4"
    >
      <summary className="flex h-10 cursor-default list-none items-center gap-3 text-sm">
        <span
          aria-hidden="true"
          className={cn("size-1.5 shrink-0 rounded-full", legFill[leg.state])}
        />
        <span className={cn("shrink-0 font-mono text-xs", leg.state === "ask" && "text-signal")}>
          {leg.leg}
        </span>
        <span
          className={cn(
            "truncate",
            leg.state !== "now" && leg.state !== "ask" && "text-muted-foreground",
          )}
        >
          {leg.text}
        </span>
      </summary>
      <div className="flex flex-col gap-3 pb-4 pl-4.5 text-sm empty:hidden">
        {leg.goal === leg.text ? null : <p className="text-muted-foreground">Goal: {leg.goal}</p>}
        {leg.notes.length > 0 ? (
          <ul className="flex flex-col gap-1.5">
            {leg.notes.map((note, i) => (
              <li key={i} className="flex gap-3">
                <span className="shrink-0 font-mono text-xs leading-5 text-muted-foreground">
                  <When at={note.at} />
                </span>
                <span className="min-w-0 break-words">{note.text}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {leg.streams.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {leg.streams.map((stream) => (
              <Stream key={stream.stream} stream={stream} />
            ))}
          </ul>
        ) : null}
      </div>
    </details>
  );
}

type Key = { project: string; slug: string };

/** The legs, read again when the live board says the mission changed; the old ones stay meanwhile. */
function Legs({ project, slug }: Key) {
  const last = useData(board.live.missions.of({ project, slug }))?.last ?? "";
  const detail = use(useDeferredValue(useData(detailOf({ project, slug, last }))));

  if (detail.kind === "missing") {
    return (
      <p className="px-6 py-4 text-sm text-muted-foreground">
        No mission {project}/{slug}.
      </p>
    );
  }
  if (detail.legs.length === 0) {
    return <p className="px-6 py-4 text-sm text-muted-foreground">No road yet.</p>;
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {detail.legs.map((leg) => (
        <LegRow key={leg.leg} leg={leg} />
      ))}
    </div>
  );
}

/** A mission over the list: its legs in full, and a message to its lead. Close: the list stays. */
export function MissionSheet({ open }: { open: string }) {
  const navigate = useNavigate();
  const [project = "", slug = ""] = open.split("/");
  // its lead in Paseo: the agent labelled as this mission's lead, the newest open one
  const lead = useData(
    agents,
    (list) =>
      list.find(
        (agent) =>
          agent.labels.role === "lead" &&
          agent.labels.project === project &&
          agent.labels.mission === slug &&
          agent.status !== "closed",
      )?.id ?? "",
  );

  return (
    <Sheet
      open
      onOpenChange={(next) => (next ? undefined : void navigate({ to: "/missions", search: {} }))}
    >
      <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-[560px]">
        <SheetHeader className="border-b px-6 max-sm:px-4">
          <SheetTitle className="flex items-baseline gap-3">
            <span>
              <span className="text-muted-foreground">{project}/</span>
              {slug}
            </span>
            {lead ? (
              <Link
                to="/agents/$agent"
                params={{ agent: lead }}
                className="text-xs font-normal text-muted-foreground hover:underline"
              >
                lead
              </Link>
            ) : null}
          </SheetTitle>
        </SheetHeader>
        <Suspense fallback={<Spinner className="mx-auto my-6" />}>
          <Legs project={project} slug={slug} />
        </Suspense>
        {lead ? <Composer agent={lead} /> : null}
      </SheetContent>
    </Sheet>
  );
}
