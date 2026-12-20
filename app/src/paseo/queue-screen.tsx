import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { data } from "@tinkered/core";
import { useController, useData, useResource, useRun } from "@tinkered/react";
import { CircleCheck, ChevronRight, CirclePause, ListOrdered, Play, RotateCw } from "lucide-react";
import { useCallback } from "react";

import { Age } from "@/board/mission-row";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { PlaceTitle } from "@/shell/top-bar";

import type { QueueRow } from "./contract";
import {
  type Editor,
  editQueue,
  queue,
  queueEdit,
  queueKit,
  queueLive,
  queueNotes,
  refreshQueue,
  submitQueue,
} from "./queue";
import { QueueDetail, QueueInstruction } from "./queue-detail";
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
  {
    status: "closed",
    label: "Done",
    empty: "Nothing done in the last 3 days.",
    Icon: CircleCheck,
    color: "text-muted-foreground",
  },
] as const;

function QueueActions({ row, version }: { row: QueueRow; version: string }) {
  const { editor, busy } = useData(queueEdit);
  const list = useData(queue);
  const choose = useRun(editQueue);
  const disabled = list.failed || busy;

  if (editor?.id !== row.id) {
    return (
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={disabled || !!editor}
          onClick={() => choose.run({ input: { id: row.id, version, action: "note" } })}
        >
          Add note
        </Button>
        {row.status === "blocked" ? (
          <Button
            size="sm"
            disabled={disabled || !!editor}
            onClick={() => choose.run({ input: { id: row.id, version, action: "unblock" } })}
          >
            Unblock
          </Button>
        ) : null}
      </div>
    );
  }

  return <QueueForm editor={editor} disabled={!!disabled || list.loading} />;
}

function QueueForm({ editor, disabled }: { editor: Editor; disabled: boolean }) {
  const { busy, error } = useData(queueEdit);
  const choose = useRun(editQueue);
  const send = useRun(submitQueue);
  const { drafts } = useResource(queueNotes);
  const note = editor.action === "note";
  const checking = useData(queue, (list) => list.loading);
  const reveal = useCallback((node: HTMLFormElement | null) => {
    node?.scrollIntoView({ block: "nearest" });
  }, []);

  return (
    <form
      ref={reveal}
      className="mt-3 space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        const text = new FormData(event.currentTarget).get("note");
        send.run({ input: { note: typeof text === "string" ? text : "" } });
      }}
    >
      {note ? (
        <Textarea
          name="note"
          defaultValue={drafts.get(editor.id)}
          aria-label={"Note for " + editor.id}
          required
          maxLength={2000}
          placeholder="Add a note for the Hub worker"
          disabled={busy}
          onInput={(event) => {
            drafts.set(editor.id, event.currentTarget.value);
            if (error) choose.run({ input: editor });
          }}
        />
      ) : (
        <p>
          Confirm the requested step is complete. The Hub will resume the worker or return this
          request to the queue.
        </p>
      )}
      {checking ? <p role="status">Checking latest status…</p> : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" variant="primary" disabled={disabled}>
          {busy ? "Sending…" : note ? "Save note" : "Confirm unblock"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => choose.run({ input: null })}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

const expanded = data<ReadonlySet<string>>({ label: "queue.expanded", initial: new Set() });

function RequestRow({ row, target }: { row: QueueRow; target: boolean }) {
  const store = useController(expanded);
  const open = useData(expanded, (ids) => ids.has(row.id));
  const toggle = useCallback(
    (show: boolean) => {
      if (store.get().has(row.id) === show) return;
      const ids = new Set(store.get());
      if (show) ids.add(row.id);
      else ids.delete(row.id);
      store.set(ids);
    },
    [row.id, store],
  );
  const mount = useCallback(
    (node: HTMLDetailsElement | null) => {
      if (!node) return;
      if (target) {
        node.open = true;
        node.scrollIntoView({ block: "center" });
        node.querySelector("summary")?.focus({ preventScroll: true });
      }
      toggle(node.open);
      return () => toggle(false);
    },
    [target, toggle],
  );

  const editStatus = useData(queueEdit, ({ editor, busy, error }) => {
    if (editor?.id !== row.id) return null;
    if (busy) return "Sending…";
    if (error) return error;
    return editor.action === "note" ? "Editing note" : "Awaiting confirmation";
  });

  return (
    <li data-request={row.id}>
      <details
        ref={mount}
        onToggle={(event) => toggle(event.currentTarget.open)}
        className="group/request text-sm wrap-anywhere"
      >
        <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-3 py-2 hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring sm:gap-3 sm:px-4 [&::-webkit-details-marker]:hidden">
          <span className="shrink-0 rounded border px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
            P{row.priority}
          </span>
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 font-medium group-open/request:line-clamp-none">
              {row.title}
            </span>
            <Link
              to="/queue"
              search={{ request: row.id }}
              className="inline-block font-mono text-xs text-muted-foreground underline decoration-dotted underline-offset-2 hover:text-foreground"
              onClick={(event) => {
                if (target) {
                  const details = event.currentTarget.closest("details");
                  if (details) details.open = true;
                }
              }}
            >
              {row.id}
            </Link>
            {editStatus ? (
              <span
                role="status"
                className="block text-xs text-signal-text group-open/request:hidden"
              >
                {editStatus}
              </span>
            ) : null}
          </span>
          <Age at={row.created_at} />
          <ChevronRight
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground transition-transform group-open/request:rotate-90 motion-reduce:transition-none"
          />
        </summary>
        <div className="px-3 pb-3 sm:px-4">
          <p className="text-xs text-muted-foreground">From {row.from}</p>
          {row.status === "blocked" && row.reason ? <QueueInstruction text={row.reason} /> : null}
          {row.version && row.status !== "closed" ? (
            <QueueActions row={row} version={row.version} />
          ) : null}
          {open ? <QueueDetail key={row.version} row={row} /> : null}
        </div>
      </details>
    </li>
  );
}

function Group({
  group,
  rows,
  request,
}: {
  request?: string;
  group: (typeof groups)[number];
  rows: QueueRow[];
}) {
  const list = (
    <ul className="divide-y rounded-lg border bg-card">
      {rows.map((row) => (
        <RequestRow key={row.id} row={row} target={row.id === request} />
      ))}
    </ul>
  );
  // Done is folded (the human, 12-20: "Fold Done by default"); a link to one of its requests opens it
  if (group.status === "closed" && rows.length) {
    return (
      <section aria-label={group.label}>
        <details open={rows.some((row) => row.id === request)} className="group/done">
          <summary className="mb-2 flex cursor-pointer list-none items-center gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
            <ChevronRight
              aria-hidden
              className="size-4 text-muted-foreground transition-transform group-open/done:rotate-90 motion-reduce:transition-none"
            />
            <group.Icon className={`size-4 ${group.color}`} />
            {group.label}
            <span className="text-xs text-muted-foreground tabular-nums">{rows.length}</span>
          </summary>
          {list}
        </details>
      </section>
    );
  }

  return (
    <section aria-label={group.label}>
      <h2 className="mb-2 flex items-center gap-2 text-sm font-medium">
        <group.Icon className={`size-4 ${group.color}`} />
        {group.label}
        <span className="text-xs text-muted-foreground tabular-nums">{rows.length}</span>
      </h2>
      {rows.length ? (
        list
      ) : (
        <p className="pl-6 text-sm text-muted-foreground">{group.empty}</p>
      )}
    </section>
  );
}

/** Age out inactive rows from the default view. Hub still owns the request and any running work. */
function QueueGroups() {
  const list = useData(queue);
  const editing = useData(queueEdit, (value) => value.editor?.id);
  const { request, older } = useSearch({ from: "/queue" });
  const navigate = useNavigate();
  const cutoff = Date.now() - 72 * 3600000;
  const recent = list.rows.filter(
    (row) =>
      row.id === request ||
      row.id === editing ||
      !(Date.parse(row.updated_at || row.created_at) <= cutoff),
  );
  const hidden = list.rows.length - recent.length;
  const rows = older ? list.rows : recent;
  const missing = useData(
    queue,
    ({ rows, loading, failed }) =>
      request && !loading && !failed && !rows.some((row) => row.id === request),
  );

  return (
    <>
      {missing ? (
        <p role="status" className="text-sm text-muted-foreground">
          {request} is no longer in the queue. Done requests stay here for 3 days.
        </p>
      ) : null}
      {groups.map((group) => (
        <Group
          key={group.status}
          group={group}
          request={request}
          rows={rows
            .filter((row) => row.status === group.status)
            // the last one done first
            .toSorted((one, other) =>
              group.status === "closed"
                ? (other.updated_at || other.created_at).localeCompare(one.updated_at || one.created_at)
                : 0,
            )}
        />
      ))}
      {hidden || older ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={older}
            onClick={() =>
              void navigate({
                to: "/queue",
                replace: true,
                search: { request, older: !older || undefined },
              })
            }
          >
            {older ? "Hide older" : "Show older (" + hidden + ")"}
          </Button>
          Inactive for 3 days
        </div>
      ) : null}
    </>
  );
}

function QueueStatus() {
  const live = useData(queueLive);
  const list = useData(queue);
  const edit = useData(queueEdit);

  return (
    <>
      <p role="status" className="text-xs text-muted-foreground">
        Hub requests {live ? <span data-queue-live="">· Live </span> : null}
        {list.updated ? "· Updated " + new Date(list.updated).toLocaleString() : ""}
        {list.loading ? (list.updated ? " · Refreshing…" : " · Loading queue…") : ""}
        {edit.message ? " · " + edit.message : ""}
      </p>
      {!edit.editor && edit.error ? (
        <p role="alert" className="text-sm text-destructive">
          {edit.error}
        </p>
      ) : null}
    </>
  );
}

/** Keep the last good snapshot while refreshing. */
export function QueueScreen() {
  const list = useData(queue);
  const edit = useData(queueEdit);
  const kit = useResource(queueKit);
  const refresh = useRun(refreshQueue);
  return (
    <>
      <PlaceTitle
        actions={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Refresh queue"
            disabled={list.loading || edit.busy}
            onClick={() => refresh.run({ input: {} })}
          >
            <RotateCw className={list.loading ? "animate-spin" : ""} />
          </Button>
        }
      >
        <Heading>Queue</Heading>
      </PlaceTitle>
      <div ref={kit.watch} className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-3xl space-y-6 px-4 py-2 sm:px-6 sm:py-5">
          <QueueStatus />
          {list.failed ? (
            <p role="alert" className="text-sm text-destructive">
              Could not reach the Hub.{" "}
              {list.updated ? "Showing the last known queue." : "Try refreshing."}
            </p>
          ) : null}
          {list.updated ? <QueueGroups /> : null}
        </div>
      </div>
    </>
  );
}
