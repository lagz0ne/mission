import { cn } from "cn";

import { LegIcon } from "@/board/road";

import type { Board, BoardPart, BoardRow } from "./report-text";
import { Bar } from "./road-fence";

// A project's report opens with `mission board <project>` in a code fence (server/core/hooks.ts, compactText; the
// human, 12-25: "looks like we optimized the report output (of mission) but the render for mission hasn't got updated to
// the latest"). Read by report-text.ts and drawn here to skim: a row a mission, what waits on the human, then the other
// lists as they were said.

const small = "font-mono text-[11px] text-muted-foreground";

/** The board: the project and when, a row a mission, the lists under it. */
export function BoardFence({ board }: { board: Board }) {
  return (
    <figure data-board-fence className="@container my-2 overflow-hidden rounded-sm border bg-card">
      <figcaption className="flex flex-wrap items-baseline gap-x-2 px-3 py-2.5 font-mono text-xs">
        <span className="font-medium text-foreground">{board.project}</span>{" "}
        <span className="text-muted-foreground">
          board · {board.when} · {board.live} live leads
        </span>
      </figcaption>
      {board.rows.length > 0 ? (
        <div role="list" className="divide-y border-t">
          {board.rows.map((one, at) => (
            <Row key={at} row={one} />
          ))}
        </div>
      ) : null}
      {board.loose.length > 0 ? <Lines lines={board.loose} className="border-t px-3 py-2" /> : null}
      <div className="flex flex-col gap-2.5 border-t px-3 py-2.5">
        {board.parts.map((one, at) => (
          <Part key={at} part={one} />
        ))}
      </div>
    </figure>
  );
}

/** One mission: its name and its last line, its road, then its lead, its doer and their contexts. */
function Row({ row }: { row: BoardRow }) {
  const { name, road, last } = row;
  return (
    <div
      role="listitem"
      data-board-row={name}
      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 px-3 py-2.5 @md:grid-cols-[11.5rem_minmax(0,1fr)_3.5rem]"
    >
      <span className="truncate font-mono text-xs font-medium">{name}</span>
      <span
        data-last
        title="The last line of its ledger"
        className={cn(small, "text-right @md:order-1")}
      >
        {last}
      </span>
      <div className="col-span-2 flex items-center gap-2.5 @md:col-span-1">
        <RoadCell road={road} />
      </div>
      <Team row={row} />
    </div>
  );
}

/** A mission's road: the bar and its count; the count of the done ones alone when the printer cut the bar. */
function RoadCell({ road }: { road: BoardRow["road"] }) {
  if (!road) return <span className={small}>no road</span>;
  if (road.all === null) return <span className={small}>{road.done} legs done</span>;

  return (
    <>
      <div className="min-w-0 flex-1">
        <Bar done={road.done} all={road.all} />
      </div>
      <span data-count className="shrink-0 font-mono text-xs tabular-nums">
        {road.done} of {road.all}
      </span>
    </>
  );
}

/** What is now, what is proven, and who works on it. A context near its end is red (the board marks it with `!`). */
function Team({ row }: { row: BoardRow }) {
  const { road, proven, lead, leadRoom, doer, doerRoom, gen } = row;
  return (
    <div className={cn(small, "order-2 col-span-full flex flex-wrap gap-x-3 gap-y-0.5")}>
      {road?.now ? (
        <span data-now className="text-leg-now">
          now {road.now.replaceAll(",", ", ")}
        </span>
      ) : null}
      {road ? (
        <span data-proven>
          {proven} of {road.done} proven
        </span>
      ) : null}
      <span data-lead>
        lead {lead} · <Room room={leadRoom} />
        {gen === "1" ? null : ` · gen ${gen}`}
      </span>
      {doer ? (
        <span data-doer>
          doer {doer}
          {doerRoom ? " · " : null}
          <Room room={doerRoom} />
        </span>
      ) : null}
    </div>
  );
}

/** A context, in thousands of tokens. */
function Room({ room }: { room: string }) {
  return room.endsWith("!") ? (
    <span data-near className="text-destructive">
      {room}
    </span>
  ) : (
    <>{room}</>
  );
}

/** A list under the board: what waits on the human as asks, any other as it was said. */
function Part({ part: { title, waits, lines } }: { part: BoardPart }) {
  const listed = waits.length + lines.length > 0;
  return (
    <div data-board-part>
      <div className={cn("text-xs break-words", listed ? "font-medium" : "text-muted-foreground")}>
        {title}
      </div>
      {waits.map(({ at, since, card, text }) => (
        <div key={at} data-waits-row className="mt-1.5 flex gap-2.5">
          <LegIcon state="ask" className="mt-px size-3.5 shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap gap-x-2 font-mono text-xs break-all">
              {at}{" "}
              <span className="text-muted-foreground">
                {since} · {card}
              </span>
            </div>
            <div className="text-sm break-words">{text}</div>
          </div>
        </div>
      ))}
      <Lines lines={lines} />
    </div>
  );
}

/** Lines as they were said. */
function Lines({ lines, className }: { lines: string[]; className?: string }) {
  return (
    <div className={className}>
      {lines.map((one, at) => (
        <div key={at} className="mt-0.5 text-xs break-words text-muted-foreground">
          {one}
        </div>
      ))}
    </div>
  );
}
