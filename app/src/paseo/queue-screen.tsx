import { useData, useResource, useRun } from "@tinkered/react";
import { CirclePause, ListOrdered, Play, RotateCw } from "lucide-react";

import { Age } from "@/board/mission-row";
import { Button } from "@/components/ui/button";
import { TopBar } from "@/shell/top-bar";

import type { QueueRow } from "./contract";
import { queue, queueKit, refreshQueue } from "./queue";
import { Heading } from "./screens";

const groups = [
  {
    status: "in_progress",
    label: "Running",
    empty: "Nothing running.",
    Icon: Play,
    color: "text-leg-done",
  },
  {
    status: "open",
    label: "Waiting",
    empty: "Nothing waiting.",
    Icon: ListOrdered,
    color: "text-muted-foreground",
  },
  {
    status: "blocked",
    label: "Blocked",
    empty: "Nothing blocked.",
    Icon: CirclePause,
    color: "text-signal-text",
  },
] as const;

function RequestRow({ row }: { row: QueueRow }) {
  return (
    <li data-request={row.id} className="flex items-start gap-3 px-4 py-3">
      <span className="rounded border px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
        P{row.priority}
      </span>
      <div className="min-w-0 flex-1 text-sm wrap-anywhere">
        <p className="font-medium">{row.title}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          From {row.from} <span className="px-1">·</span>{" "}
          <span className="font-mono">{row.id}</span>
        </p>
      </div>
      <Age at={row.created_at} />
    </li>
  );
}

function Group({ group, rows }: { group: (typeof groups)[number]; rows: QueueRow[] }) {
  return (
    <section aria-label={group.label}>
      <h2 className="mb-2 flex items-center gap-2 text-sm font-medium">
        <group.Icon className={`size-4 ${group.color}`} />
        {group.label}
        <span className="text-xs text-muted-foreground tabular-nums">{rows.length}</span>
      </h2>
      {rows.length ? (
        <ul className="divide-y rounded-lg border bg-card">
          {rows.map((row) => (
            <RequestRow key={row.id} row={row} />
          ))}
        </ul>
      ) : (
        <p className="pl-6 text-sm text-muted-foreground">{group.empty}</p>
      )}
    </section>
  );
}

/** The Hub queue is read-only. Keep the last good snapshot while refreshing. */
export function QueueScreen() {
  const list = useData(queue);
  const kit = useResource(queueKit);
  const refresh = useRun(refreshQueue);
  return (
    <>
      <TopBar
        actions={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Refresh queue"
            disabled={list.loading}
            onClick={() => refresh.run({ input: {} })}
          >
            <RotateCw className={list.loading ? "animate-spin" : ""} />
          </Button>
        }
      >
        <Heading>Queue</Heading>
      </TopBar>
      <div ref={kit.watch} className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-3xl space-y-6 px-4 py-5 sm:px-6">
          <p role="status" className="text-xs text-muted-foreground">
            Hub requests{" "}
            {list.updated ? "· Updated " + new Date(list.updated).toLocaleTimeString() : ""}
            {list.loading ? (list.updated ? " · Refreshing…" : " · Loading queue…") : ""}
          </p>
          {list.failed ? (
            <p role="alert" className="text-sm text-destructive">
              Could not reach the Hub.{" "}
              {list.updated ? "Showing the last known queue." : "Try refreshing."}
            </p>
          ) : null}
          {list.updated
            ? groups.map((group) => (
                <Group
                  key={group.status}
                  group={group}
                  rows={list.rows.filter((row) => row.status === group.status)}
                />
              ))
            : null}
        </div>
      </div>
    </>
  );
}
