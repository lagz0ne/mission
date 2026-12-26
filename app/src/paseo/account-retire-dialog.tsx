import { useData, useResource, useRun } from "@tinkered/react";
import {
  Archive,
  ArrowRight,
  Check,
  CircleAlert,
  Clock,
  MessageSquare,
  Pause,
  Rocket,
  Trash2,
} from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";

import type { Login, LoginPlace } from "./account-contract";
import { actionPlaces, actLogins } from "./account-logins";
import type { MoveView } from "./account-move";
import {
  checkRetire,
  followRetire,
  openRetire,
  type RetireChange,
  type RetireMode,
  type RetireRow,
  retireDraft,
  retireWords,
  routeRetire,
  runRetire,
  setRetire,
} from "./account-retire";
import { RoomLine } from "./one-read";

// Accounts > Hand-over (docs/research/horrible-account/ux.md 5.5): one screen with what moves and what is archived, each
// with its state, and one button that says what it does; then what was done. On a phone the dialog fills the screen.

const why = "text-xs text-muted-foreground";

const titles: Record<RetireMode, string> = {
  pause: "Pause ",
  remove: "Remove ",
  takeoff: "Take off a server: ",
};

const lineWords: Record<MoveView["state"], string> = {
  queued: "Queued",
  moving: "Moving",
  waits: "Waits for its turn to end",
  moved: "Moved · verified",
  failed: "Failed",
};

const changeWords: Record<RetireChange["state"], string> = {
  waits: "Waits",
  held: "Not changed",
  done: "Done",
  failed: "Failed",
  unknown: "Not sure",
};

/** A management login acts as a whole unless the user chose one place on a joined row. */
export function RetireButtons({
  login,
  at,
}: {
  login: Login;
  at?: { place: LoginPlace; name: string; enabled: boolean };
}) {
  const open = useRun(openRetire);
  const { pick } = useResource(actionPlaces);
  const on = at ? at.enabled : login.places.some((one) => one.enabled);
  const own = at?.place.provider === login.harness;
  const style = at
    ? { pause: "flex-1 max-lg:h-10", remove: "flex-1 text-destructive max-lg:h-10" }
    : {};
  const target = at
    ? {
        server: at.place.server,
        provider: at.place.provider,
        serverName: at.name,
        selected: pick([at.place]),
      }
    : { selected: pick(login.places) };

  const buttons = (
    <span className="flex flex-wrap gap-2 empty:hidden">
      {on ? (
        <Button
          size="sm"
          variant="plain"
          data-retire="pause"
          className={style.pause}
          onClick={() => open.run({ input: { key: login.key, mode: "pause", ...target } })}
        >
          <Pause aria-hidden="true" />
          Pause
        </Button>
      ) : null}
      {own ? null : (
        <Button
          size="sm"
          variant="plain"
          data-retire="remove"
          className={style.remove}
          onClick={() => open.run({ input: { key: login.key, mode: "remove", ...target } })}
        >
          <Trash2 aria-hidden="true" />
          Remove
        </Button>
      )}
    </span>
  );
  if (at) return buttons;

  return (
    <section data-retire-section className="flex flex-col pt-5 px-6 max-sm:px-4">
      <h3 className="pb-1.5 text-xs text-muted-foreground">Retire</h3>
      {buttons}
    </section>
  );
}

/** "Take off this server" on one server row: the account stays on its other servers. */
export function TakeOffButton({
  login,
  place,
  name,
}: {
  login: Login;
  place: LoginPlace;
  name: string;
}) {
  const open = useRun(openRetire);
  const { pick } = useResource(actionPlaces);
  if (place.provider === login.harness) return null;
  const selected = pick([place]);

  return (
    <Button
      size="sm"
      variant="plain"
      data-take-off={place.server}
      className="max-lg:h-10"
      onClick={() =>
        open.run({
          input: {
            key: login.key,
            mode: "takeoff",
            selected,
            server: place.server,
            provider: place.provider,
            serverName: name,
          },
        })
      }
    >
      Take off this server
    </Button>
  );
}

/** While a move waits for its turn: read again every 5 s, the dialog open or not (the change runs when it is done). */
function RetireFollow() {
  const follow = useRun(followRetire);
  const waiting = useData(retireDraft, (draft) =>
    draft.lines.some((line) => line.state === "waits"),
  );
  return waiting ? (
    <span
      hidden
      data-retire-follow
      ref={(node) => {
        if (!node) return;
        const timer = setInterval(() => {
          if (!document.hidden) follow.run({ input: {} });
        }, 5000);
        return () => clearInterval(timer);
      }}
    />
  ) : null;
}

/** The dialog, while it is open; its follow runs while it is closed too. */
export function RetireDialog() {
  const draft = useData(retireDraft);
  const open = useRun(openRetire);
  const name = useData(actLogins, (book) =>
    book.kind === "read" ? (book.logins.find((one) => one.key === draft.key)?.name ?? "") : "",
  );

  const title = titles[draft.mode] + name;
  const body = () => {
    if (draft.own.length) return <OwnSignIn />;
    return draft.began ? <Handed /> : <Plan />;
  };
  return (
    <>
      <RetireFollow />
      <Dialog
        open={draft.open}
        onOpenChange={(next) => (next ? undefined : open.run({ input: { key: null } }))}
      >
        <DialogContent
          data-retire-dialog
          className="flex max-h-[min(720px,calc(100vh-3rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg max-sm:inset-0 max-sm:h-dvh max-sm:max-h-none max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none"
        >
          <div className="px-6 pt-5 max-sm:px-4 max-sm:pt-4">
            <DialogTitle className="truncate pr-8 text-lg">{title}</DialogTitle>
            {draft.serverName ? <p className="wrap-anywhere">{draft.serverName}</p> : null}
            <DialogDescription className="sr-only">
              What moves to another account, and what is archived
            </DialogDescription>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4 max-sm:px-4">{body()}</div>
          <RetireFooter />
        </DialogContent>
      </Dialog>
    </>
  );
}

/** A server's own sign-in cannot be removed by the app: whose it is, and the way out (its Pause is in the footer). */
function OwnSignIn() {
  const own = useData(retireDraft, (draft) => draft.own.join(" and "));
  const said = useResource(retireWords);
  const harness = useData(retireDraft, (draft) => said.vendor(draft.harness));
  const on = useData(actLogins, (book) => said.on(book));
  return (
    <p data-own-login className="text-sm">
      This is {own}’s own {harness} sign-in. {on ? "Pause it here, or sign" : "Sign"} out on {own}.
    </p>
  );
}

/** Its work in two groups, the account the first one goes to, and the tick to delete its folder. */
function Plan() {
  const rows = useData(retireDraft, (draft) => draft.rows);
  const notes = useData(retireDraft, (draft) => draft.notes);
  const changed = useData(retireDraft, (draft) => draft.changed.join(", "));
  if (rows === null) {
    return (
      <p className={why + " flex items-center gap-2"}>
        <Spinner /> Reading the work on it…
      </p>
    );
  }

  const moves = rows.filter((row) => row.pick === "move");
  const rest = rows.filter((row) => row.pick === "archive");
  return (
    <div className="flex flex-col gap-5">
      {changed ? (
        <p role="alert" data-changed className="text-sm text-signal-text">
          Changed just now: {changed}. Look again.
        </p>
      ) : null}
      {moves.length ? (
        <Group name="Move to another account" pick="move" rows={moves}>
          <Target />
        </Group>
      ) : null}
      {rest.length ? (
        <Group name="Archive" pick="archive" rows={rest}>
          <p className={why}>Archived chats can be brought back.</p>
        </Group>
      ) : null}
      {rows.length || notes.length ? null : (
        <p data-retire-empty className="text-sm text-muted-foreground">
          Nothing runs on it.
        </p>
      )}
      {notes.map((note) => (
        <p
          key={note.server}
          role="alert"
          data-work-note={note.server}
          className="text-xs text-signal-text"
        >
          {note.name}: {note.why}
        </p>
      ))}
      <Wipe />
    </div>
  );
}

/** One group: its rows, a tap on one puts it in the other group. */
function Group({
  name,
  pick,
  rows,
  children,
}: {
  name: string;
  pick: "move" | "archive";
  rows: readonly RetireRow[];
  children: ReactNode;
}) {
  return (
    <section data-group={pick} className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{name}</h3>
      <div className="divide-y overflow-hidden rounded-md border bg-card">
        {rows.map((row) => (
          <PlanRow key={row.server + "/" + row.id} row={row} />
        ))}
      </div>
      {children}
    </section>
  );
}

/** One lead or chat with its state; a tap puts it in the other group, unless it can only move. */
function PlanRow({ row }: { row: RetireRow }) {
  const route = useRun(routeRetire);
  const said = useResource(retireWords);
  const many = useData(retireDraft, (draft) => said.many(draft.rows ?? []));

  const id = row.server + "/" + row.id;
  const other = row.pick === "move" ? "Archive" : "Move";
  const text = (
    <>
      <WorkIcon lead={row.lead} />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{row.name}</span>
        <span
          data-row-state
          className={"block truncate " + (row.state === "works" ? "text-xs text-working" : why)}
        >
          {said.word(row)}
          {many ? " · " + row.serverName : ""}
        </span>
      </span>
    </>
  );
  const box = "flex min-h-12 w-full items-center gap-3 px-3 py-1.5 text-left text-sm";
  if (row.only) {
    return (
      <div data-run-row={id} className={box}>
        {text}
      </div>
    );
  }
  return (
    <button
      type="button"
      data-run-row={id}
      aria-label={`${row.name}, ${said.word(row)}. ${other} it instead`}
      className={
        box +
        " outline-none hover:bg-muted/60 active:bg-muted focus-visible:inset-ring-2 focus-visible:inset-ring-primary"
      }
      onClick={() => route.run({ input: { row: id } })}
    >
      {text}
      <span className={why + " flex shrink-0 items-center gap-1"}>
        {row.pick === "move" ? (
          <Archive aria-hidden="true" className="size-3.5" />
        ) : (
          <ArrowRight aria-hidden="true" className="size-3.5" />
        )}
        {other}
      </span>
    </button>
  );
}

/** A lead's or a chat's mark. */
function WorkIcon({ lead }: { lead: boolean }) {
  return lead ? (
    <Rocket aria-label="Lead" className="size-4 shrink-0" />
  ) : (
    <MessageSquare aria-label="Chat" className="size-4 shrink-0" />
  );
}

/** The one account all moves go to, the one with most room first; or that no account there can take one. */
function Target() {
  const said = useResource(retireWords);
  const draft = useData(retireDraft);
  const route = useRun(routeRetire);
  const fit = said.targets(draft);
  const nowhere = said.nowhere(draft);
  const key = said.picked(draft);
  const room = useData(actLogins, (book) =>
    book.kind === "read" ? book.logins.find((one) => one.key === key)?.room : undefined,
  );
  if (nowhere) {
    return (
      <p role="alert" data-nowhere className="text-xs text-destructive">
        No other account on {nowhere} can take it.
      </p>
    );
  }

  return fit.length ? (
    <div>
      <label className="flex items-center gap-3 text-sm">
        To
        <select
          data-one
          aria-label="Account for all moves"
          className="h-11 min-w-0 flex-1 rounded-md border bg-background px-2"
          value={key}
          onChange={(event) => route.run({ input: { one: event.currentTarget.value } })}
        >
          {fit.map((one) => (
            <option key={one.key} value={one.key}>
              {one.name + (one.room === null ? "" : " · " + Math.round(one.room) + "% left")}
            </option>
          ))}
        </select>
      </label>
      {room?.resetsAt ? <RoomLine room={room} className={"mt-1 block pl-8 " + why} /> : null}
    </div>
  ) : (
    <p data-each className={why}>
      Each to the account with most room on its server.
    </p>
  );
}

/** The tick to delete its login folder: a remove, and only on this server. */
function Wipe() {
  const said = useResource(retireWords);
  const draft = useData(retireDraft);
  const here = useData(actLogins, (book) => said.here(draft, book));
  const set = useRun(setRetire);
  return here ? (
    <label className="flex min-h-11 items-center gap-3 rounded-md border px-3 text-sm">
      <input
        type="checkbox"
        data-wipe
        className="size-4 shrink-0"
        checked={draft.wipe}
        onChange={(event) => set.run({ input: { wipe: event.currentTarget.checked } })}
      />
      Also delete its login folder on this server. This cannot be undone.
    </label>
  ) : null;
}

const lineIcons: Record<MoveView["state"], ReactNode> = {
  queued: <Clock aria-hidden="true" className="size-4 text-muted-foreground" />,
  moving: <Spinner />,
  waits: <Clock aria-hidden="true" className="size-4 text-muted-foreground" />,
  moved: <Check aria-hidden="true" className="size-4" />,
  failed: <CircleAlert aria-hidden="true" className="size-4 text-destructive" />,
};

/** What was done: each move's line, the archives with each one that failed, then each server's change. */
function Handed() {
  const lines = useData(retireDraft, (draft) => draft.lines);
  const archives = useData(retireDraft, (draft) => draft.archives);
  const done = archives.filter((one) => one.state === "archived").length;
  const failed = archives.filter((one) => one.state === "failed");
  return (
    <div className="flex flex-col gap-3">
      {lines.length ? (
        <div className="divide-y rounded-md border bg-card">
          {lines.map((line) => (
            <DoneLine
              key={line.server + "/" + line.id}
              id={line.server + "/" + line.id}
              state={line.state}
              name={line.name}
              word={lineWords[line.state]}
              why={line.state === "failed" ? line.why : ""}
            />
          ))}
        </div>
      ) : null}
      {archives.length ? (
        <div className="divide-y rounded-md border bg-card">
          <p data-archived className="flex min-h-11 items-center gap-2 px-3 text-sm">
            <Archive aria-hidden="true" className="size-4 text-muted-foreground" />
            Archived {done} of {archives.length}
          </p>
          {failed.map((one) => (
            <DoneLine
              key={one.server + "/" + one.id}
              id={one.server + "/" + one.id}
              state="failed"
              name={one.name}
              word="Not archived"
              why={one.why}
            />
          ))}
        </div>
      ) : null}
      <Changes />
      {lines.some((line) => line.state === "waits") ? (
        <span className={why}>You can close this. It goes on by itself.</span>
      ) : null}
    </div>
  );
}

/** One line of what was done: its mark, its word, and why it failed. */
function DoneLine(line: {
  id: string;
  state: MoveView["state"];
  name: string;
  word: string;
  why: string;
}) {
  return (
    <div
      data-move-line={line.id}
      data-line-state={line.state}
      className="flex min-h-11 flex-col justify-center gap-0.5 px-3 py-2 text-sm"
    >
      <span className="flex items-center gap-2">
        {lineIcons[line.state]}
        <span className="min-w-0 flex-1 truncate">{line.name}</span>
        <span className={why}>{line.word}</span>
      </span>
      {line.why ? <span className="text-xs text-destructive">{line.why}</span> : null}
    </div>
  );
}

/** Each server's change: its word, what it said; Check again for one that failed or is not known. */
function Changes() {
  const changes = useData(retireDraft, (draft) => draft.changes);
  const rolled = useData(retireDraft, (draft) => draft.rolled);
  const busy = useData(retireDraft, (draft) => draft.busy);
  const check = useRun(checkRetire);

  const again = changes.some((one) => one.state === "failed" || one.state === "unknown");
  return (
    <div className="flex flex-col gap-2">
      <div className="divide-y rounded-md border bg-card">
        {changes.map((one) => (
          <div
            key={one.server + "/" + one.provider}
            data-change={one.server + "/" + one.provider}
            data-change-state={one.state}
            className="flex min-h-11 flex-col justify-center gap-0.5 px-3 py-2 text-sm"
          >
            <span className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{one.serverName}</span>
              <span className={why}>{changeWords[one.state]}</span>
            </span>
            {one.said ? (
              <span className={one.state === "done" ? why : "text-xs text-destructive"}>
                {one.said}
              </span>
            ) : null}
          </div>
        ))}
      </div>
      {again ? (
        <Button
          size="sm"
          variant="plain"
          data-check-again
          disabled={busy}
          className="self-start"
          onClick={() => check.run({ input: {} })}
        >
          Check again
        </Button>
      ) : null}
      {rolled ? (
        <p role="alert" data-rolled-why className="text-xs text-signal-text">
          Not taken out of rolling: {rolled}
        </p>
      ) : null}
    </div>
  );
}

/** The one button, that says what it does; Pause for a server's own sign-in; Close at the end (not while it runs). */
function RetireFooter() {
  const draft = useData(retireDraft);
  const said = useResource(retireWords);
  const run = useRun(runRetire);
  const open = useRun(openRetire);
  const on = useData(actLogins, (book) => said.on(book));

  const wide = "max-sm:h-11 max-sm:w-full max-sm:text-base";
  const button = () => {
    if (draft.own.length && on) {
      return (
        <Button
          variant="primary"
          data-pause-own
          className={wide}
          onClick={() =>
            open.run({
              input: {
                key: draft.key,
                selected: draft.selected,
                mode: "pause",
                server: draft.server,
                provider: draft.provider,
                serverName: draft.serverName,
              },
            })
          }
        >
          Pause
        </Button>
      );
    }
    if (draft.own.length || draft.began) {
      return (
        <Button
          variant="primary"
          data-close
          className={wide}
          disabled={draft.busy}
          onClick={() => open.run({ input: { key: null } })}
        >
          Close
        </Button>
      );
    }
    return (
      <Button
        variant="primary"
        data-hand-over
        className={wide}
        disabled={!said.may(draft)}
        onClick={() => run.run({ input: {} })}
      >
        {said.button(draft)}
      </Button>
    );
  };
  return (
    <div className="flex justify-end border-t px-6 py-3 max-sm:px-4 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      {button()}
    </div>
  );
}
