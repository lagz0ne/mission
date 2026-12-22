import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { cn } from "cn";
import {
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CirclePause,
  ListOrdered,
  Play,
  RotateCw,
} from "lucide-react";
import { useCallback } from "react";

import { Age } from "@/board/mission-row";
import { PlacePanes, placeRow } from "@/chats/place-panes";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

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

// The Hub's queue as a place of the app (the human, 12-22: "make the work queue look modern and attached to mission
// style"): a menu of the requests by state, as the missions menu, beside the page of the one in the address
// (?request=hq-…). Blocked comes first: it waits on the human, as an ask heads a mission's road. Wide, the menu is a
// column beside the page; on a phone the menu is the page, and a request lies over it with the way back.

/** A state's head over its requests: as a project's head in the missions menu, in the state's tone. */
const head =
  "flex h-8 w-full items-center gap-2 border-b px-4 pt-1 font-mono text-xs font-medium shadow-[inset_2px_0_0_currentColor] select-none";

const groups = [
  {
    status: "blocked",
    label: "Blocked",
    one: "Blocked",
    Icon: CirclePause,
    color: "text-signal-text",
    tone: "bg-signal-text/10 text-signal-text",
  },
  {
    status: "in_progress",
    label: "Running",
    one: "Running",
    Icon: Play,
    color: "text-leg-done",
    tone: "bg-leg-done/10 text-leg-done",
  },
  {
    status: "open",
    label: "Waiting",
    one: "Waiting",
    Icon: ListOrdered,
    color: "text-primary",
    tone: "bg-primary/5 text-primary",
  },
  {
    status: "closed",
    label: "Done",
    one: "Done",
    Icon: CircleCheck,
    color: "text-muted-foreground",
    tone: "bg-muted/60 text-muted-foreground",
  },
] as const;

type Group = (typeof groups)[number];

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
        <OpenElsewhere />
      </div>
    );
  }

  return <QueueForm editor={editor} disabled={!!disabled || list.loading} />;
}

/** One note or unblock is open at a time: on another request's page, say where it is (on a phone the menu is hidden). */
function OpenElsewhere() {
  const id = useData(queueEdit, (edit) => edit.editor?.id);
  const { older } = useSearch({ from: "/queue" });
  if (!id) return null;
  return (
    <p className="w-full text-xs text-muted-foreground">
      A note or unblock is open on{" "}
      <Link to="/queue" search={{ request: id, older }} className="font-mono underline">
        {id}
      </Link>
      . Finish or cancel it first.
    </p>
  );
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

/** One request in the menu: its title, its code, who filed it, its priority and age; a blocked one says what it waits on. */
function RequestRow({ row }: { row: QueueRow }) {
  const { older } = useSearch({ from: "/queue" });
  const editStatus = useData(queueEdit, ({ editor, busy, error }) => {
    if (editor?.id !== row.id) return null;
    if (busy) return "Sending…";
    if (error) return error;
    return editor.action === "note" ? "Editing note" : "Awaiting confirmation";
  });

  return (
    <li data-request={row.id} className={placeRow}>
      <Link
        to="/queue"
        search={{ request: row.id, older }}
        activeOptions={{ exact: true, includeSearch: true }}
        className="flex min-w-0 flex-1 flex-col gap-1 px-4 py-2.5 text-sm"
      >
        <span className="line-clamp-2 leading-snug font-medium wrap-anywhere">{row.title}</span>
        <span className="flex min-h-5 min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <span className="shrink-0 font-mono">{row.id}</span>
          <span className="min-w-0 flex-1 truncate">{row.from}</span>
          <span className={cn("shrink-0 font-mono", row.priority <= 1 && "text-signal-text")}>
            P{row.priority}
          </span>
          <Age at={row.created_at} />
        </span>
        {row.status === "blocked" && row.reason ? (
          <span className="line-clamp-1 text-xs text-signal-text">{row.reason}</span>
        ) : null}
        {editStatus ? <span className="text-xs text-signal-text">{editStatus}</span> : null}
      </Link>
    </li>
  );
}

function GroupHead({ group, count }: { group: Group; count: number }) {
  return (
    <>
      <group.Icon aria-hidden className="size-3.5" />
      <span>{group.label}</span>
      <span className="tabular-nums opacity-70">{count}</span>
    </>
  );
}

function RequestGroup({
  group,
  rows,
  request,
}: {
  group: Group;
  rows: QueueRow[];
  request?: string;
}) {
  if (!rows.length) return null;
  const list = (
    <ul>
      {rows.map((row) => (
        <RequestRow key={row.id} row={row} />
      ))}
    </ul>
  );
  // Done is folded (the human, 12-20: "Fold Done by default"); a link to one of its requests opens it
  if (group.status === "closed") {
    return (
      <section aria-label={group.label}>
        <details open={rows.some((row) => row.id === request)} className="group/done">
          <summary
            className={cn(
              head,
              group.tone,
              "cursor-pointer list-none [&::-webkit-details-marker]:hidden",
            )}
          >
            <ChevronRight
              aria-hidden
              className="-ml-1 size-3.5 transition-transform group-open/done:rotate-90 motion-reduce:transition-none"
            />
            <GroupHead group={group} count={rows.length} />
          </summary>
          {list}
        </details>
      </section>
    );
  }
  return (
    <section aria-label={group.label}>
      <h3 className={cn(head, group.tone)}>
        <GroupHead group={group} count={rows.length} />
      </h3>
      {list}
    </section>
  );
}

/** What the queue says now: the Hub out of reach, a change that went or did not. Where the reader looks: on the open
 * request's page, else at the top of the menu (on a phone the menu is hidden under an open page). */
function QueueNotice() {
  return (
    <>
      <HubNotice />
      <EditNotice />
    </>
  );
}

function HubNotice() {
  const list = useData(queue);
  if (!list.failed) return null;
  return (
    <p role="alert" className="border-b px-4 py-2 text-xs text-destructive">
      Could not reach the Hub. {list.updated ? "Showing the last known queue." : "Try refreshing."}
    </p>
  );
}

function EditNotice() {
  const edit = useData(queueEdit);
  const error = edit.editor ? "" : (edit.error ?? "");
  const said = error || edit.message;
  if (!said) return null;
  return (
    <p
      role={error ? "alert" : "status"}
      className={cn(
        "border-b px-4 py-2 text-xs",
        error ? "text-destructive" : "text-muted-foreground",
      )}
    >
      {said}
    </p>
  );
}

/** Show older, and what it means. */
function Older({ hidden }: { hidden: number }) {
  const { request, older } = useSearch({ from: "/queue" });
  const navigate = useNavigate();
  if (!hidden && !older) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 px-2 pt-2 text-xs text-muted-foreground">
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
  );
}

/** The menu's requests by state, once the first read came; until then, that it loads. */
function QueueGroups() {
  const list = useData(queue);
  const editing = useData(queueEdit, (edit) => edit.editor?.id);
  const { request, older } = useSearch({ from: "/queue" });
  // inactive rows age out of the default view, except the one open and the one being edited
  const visible = () => {
    const cutoff = Date.now() - 72 * 3600000;
    const keep = [request, editing];
    const recent = list.rows.filter(
      (row) => keep.includes(row.id) || !(Date.parse(row.updated_at || row.created_at) <= cutoff),
    );
    return { rows: older ? list.rows : recent, hidden: list.rows.length - recent.length };
  };

  if (!list.updated) {
    return list.failed ? null : (
      <p role="status" className="px-4 py-5 text-sm text-muted-foreground">
        Loading queue…
      </p>
    );
  }
  const shown = visible();
  // a state's rows in the menu's order: the Hub's for the open ones; the last one done first
  const rowsOf = (group: Group) => {
    const own = shown.rows.filter((row) => row.status === group.status);
    if (group.status !== "closed") return own;
    return own.toSorted((one, other) =>
      (other.updated_at || other.created_at).localeCompare(one.updated_at || one.created_at),
    );
  };
  return (
    <>
      {shown.rows.length ? null : (
        <p className="px-4 py-6 text-sm text-muted-foreground">The queue is empty.</p>
      )}
      {groups.map((group) => (
        <RequestGroup key={group.status} group={group} request={request} rows={rowsOf(group)} />
      ))}
      <Older hidden={shown.hidden} />
    </>
  );
}

/** The menu: what the queue says now (unless a page is open: it says it there), and the requests. */
function QueueList() {
  const kit = useResource(queueKit);
  const { request } = useSearch({ from: "/queue" });
  return (
    <div ref={kit.watch} className="min-h-0 flex-1 overflow-y-auto pb-6">
      {request ? null : <QueueNotice />}
      <QueueGroups />
    </div>
  );
}

/** When the queue last read: loading until the first read, refreshing while one runs. */
function ReadAt() {
  const list = useData(queue);
  if (!list.updated) return list.failed ? null : <span>Loading…</span>;
  const time = new Date(list.updated).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  return (
    <span className="truncate">{"Updated " + time + (list.loading ? " · Refreshing…" : "")}</span>
  );
}

/** The menu's bar: live or not, when it last read, and a refresh. */
function QueueBar() {
  const live = useData(queueLive);
  const list = useData(queue);
  const busy = useData(queueEdit, (edit) => edit.busy);
  const refresh = useRun(refreshQueue);
  return (
    <span className="flex items-center gap-2 text-xs text-muted-foreground max-sm:h-11 max-sm:px-4">
      <span role="status" className="flex min-w-0 flex-1 items-center gap-1.5 sm:justify-end">
        {live ? (
          <span data-queue-live="" className="flex items-center gap-1 text-leg-done">
            <span aria-hidden className="size-1.5 rounded-full bg-current" />
            Live
          </span>
        ) : null}
        <ReadAt />
      </span>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Refresh queue"
        disabled={list.loading || busy}
        onClick={() => refresh.run({ input: {} })}
      >
        <RotateCw className={list.loading ? "animate-spin" : ""} />
      </Button>
    </span>
  );
}

/** A page's bar: the way back on a phone, the request's state, its code, its age. */
function PaneHead({ id, row }: { id: string; row: QueueRow | undefined }) {
  const { older } = useSearch({ from: "/queue" });
  const group = groups.find((one) => one.status === row?.status);
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b bg-card px-4 text-sm md:h-11">
      <Link
        to="/queue"
        search={{ older }}
        aria-label="Back to the queue"
        className="-ml-1 rounded p-1 text-muted-foreground hover:text-foreground sm:hidden"
      >
        <ChevronLeft className="size-4" />
      </Link>
      {group ? <group.Icon aria-hidden className={cn("size-4", group.color)} /> : null}
      <span className="font-medium">{group?.one ?? "Request"}</span>
      <span className="font-mono text-xs text-muted-foreground">{id}</span>
      <span className="ml-auto">{row ? <Age at={row.created_at} /> : null}</span>
    </header>
  );
}

/** What a request asks of the human now: a blocked one, what it waits on and the way to answer; else a note. */
function Asks({ row }: { row: QueueRow }) {
  if (!row.version || row.status === "closed") return null;
  if (row.status !== "blocked") return <QueueActions row={row} version={row.version} />;
  return (
    <div
      role="note"
      className="rounded-lg border border-signal-text/30 bg-signal-text/5 p-4 text-sm"
    >
      <p className="text-xs font-medium text-signal-text">Waits on you</p>
      {row.reason ? <QueueInstruction text={row.reason} /> : null}
      <QueueActions row={row} version={row.version} />
    </div>
  );
}

/** A request on its page: its state, priority and filer, its title, what it asks, and its own page. */
function RequestArticle({ row }: { row: QueueRow }) {
  const group = groups.find((one) => one.status === row.status);
  return (
    <article className="mx-auto w-full max-w-3xl space-y-5 px-6 py-6 wrap-anywhere max-sm:px-4">
      <div className="space-y-2">
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className={cn("rounded-sm px-1.5 py-0.5 font-medium", group?.tone)}>
            {group?.one}
          </span>
          <span className={cn("font-mono", row.priority <= 1 && "text-signal-text")}>
            P{row.priority}
          </span>
          <span>from {row.from}</span>
        </p>
        <h1 className="line-clamp-4 text-lg leading-snug font-semibold">{row.title}</h1>
      </div>
      <Asks row={row} />
      <QueueDetail key={row.id + " " + row.version} row={row} />
    </article>
  );
}

/** The page of one request; a code no longer in the queue says so once the queue has read. */
function RequestPane({ id }: { id: string }) {
  const row = useData(queue, (list) => list.rows.find((one) => one.id === id));
  const settled = useData(queue, (list) => Boolean(list.updated) && !list.loading && !list.failed);
  const gone = settled
    ? id + " is no longer in the queue. Done requests stay here for 3 days."
    : "Loading request…";
  return (
    <div data-request-page={id} className="flex min-h-0 flex-1 flex-col">
      <PaneHead id={id} row={row} />
      <QueueNotice />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {row ? (
          <RequestArticle row={row} />
        ) : (
          <p role="status" className="px-6 py-6 text-sm text-muted-foreground max-sm:px-4">
            {gone}
          </p>
        )}
      </div>
    </div>
  );
}

/** What the empty side says wide: the queue in one line. */
function Summary() {
  const counts = useData(queue, (list) =>
    groups
      .filter((one) => one.status !== "closed")
      .map(
        (one) => [one.label, list.rows.filter((row) => row.status === one.status).length] as const,
      )
      .map(([label, n]) => n + " " + label.toLowerCase())
      .join(" · "),
  );
  return <>{counts}. Pick a request to see its page.</>;
}

/** Keep the last good snapshot while refreshing. */
export function QueueScreen() {
  const { request } = useSearch({ from: "/queue" });
  return (
    <PlacePanes title="Queue" action={<QueueBar />} list={<QueueList />} hint={<Summary />}>
      {request ? <RequestPane id={request} /> : null}
    </PlacePanes>
  );
}
