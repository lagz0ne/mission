import { useData } from "@tinkered/react";
import { cn } from "cn";
import { Camera } from "lucide-react";

import { leadNote } from "@/inspect/lead-note";

import { connection } from "./connection";

/** The server cannot know which lead asked: its socket is open to all that runs as this user. So no name. */
const said = "A lead took a picture of this tab";

/**
 * A small note after a lead took a picture of this tab (src/inspect/lead-note.ts), as the connection's toast: one line
 * over the page, top centre, under that toast when both show. Its row has no height, so it moves nothing; a tap goes
 * through it; it goes away by itself. data-left-out: it is in no picture (src/inspect/copy.ts).
 */
export function LeadNoteBar() {
  const note = useData(leadNote);
  const { kind } = useData(connection.status);
  const alone = kind === "well" || kind === "signed-out";
  return (
    <div data-left-out className="relative h-0 shrink-0">
      <span role="status" className="sr-only">
        {note > 0 ? said : ""}
      </span>
      {note > 0 ? (
        <div
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-x-0 z-[60] flex justify-center px-2",
            alone ? "top-[3.25rem]" : "top-[5.75rem]",
          )}
        >
          <div
            // a new one for each picture: it comes in again
            key={note}
            data-lead-note
            className="flex h-8 max-w-full animate-in items-center gap-2 rounded-md border bg-popover px-3 text-xs font-medium text-popover-foreground shadow-md fade-in"
          >
            <Camera className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{said}</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
