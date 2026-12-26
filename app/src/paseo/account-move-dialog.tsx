import { useData, useResource, useRun } from "@tinkered/react";
import { ArrowRight, Check, CircleAlert, Clock, MessageSquare, Rocket } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";

import type { Login, LoginStatus } from "./account-contract";
import { actionPlaces, actLogins } from "./account-logins";
import {
  followMove,
  MOVE_STEPS,
  type MoveRow,
  type MoveView,
  moveDraft,
  openMove,
  runMove,
  setMove,
  tickMove,
} from "./account-move";

// Accounts > Move work here (docs/research/horrible-account/ux.md 5.2): three steps in a dialog. On a desktop the steps
// sit on the left; on a phone the dialog fills the screen, a bar shows the step, and Back and Next are full width.

const why = "text-xs text-muted-foreground";

const words: Record<LoginStatus, string> = {
  ready: "ready",
  low: "low",
  out: "out",
  signedout: "signed out",
  unpaid: "plan ended or unpaid",
  off: "paused",
  notchecked: "not checked",
};

const lineWords: Record<MoveView["state"], string> = {
  queued: "Queued",
  moving: "Moving",
  waits: "Waits for its turn to end",
  moved: "Moved · verified",
  failed: "Failed",
};

/** "Move work here" on a login that has room (ready or low). */
export function MoveWorkButton({ login, wide = false }: { login: Login; wide?: boolean }) {
  const open = useRun(openMove);
  const { pick } = useResource(actionPlaces);
  if (login.status !== "ready" && login.status !== "low") return null;
  const selected = pick(login.places);
  return (
    <Button
      size="sm"
      variant="plain"
      data-move-work={login.key}
      className={wide ? "h-11 w-full text-base" : ""}
      onClick={() => open.run({ input: { key: login.key, selected } })}
    >
      <ArrowRight aria-hidden="true" />
      Move work here
    </Button>
  );
}

/** The dialog, while it is open. */
export function MoveWorkDialog() {
  const draft = useData(moveDraft);
  const open = useRun(openMove);
  const name = useData(actLogins, (book) =>
    book.kind === "read" ? (book.logins.find((one) => one.key === draft.key)?.name ?? "") : "",
  );
  const title = "Move work to " + name;
  return (
    <Dialog
      open={draft.open}
      onOpenChange={(next) => (next ? undefined : open.run({ input: { key: null } }))}
    >
      <DialogContent
        data-move-dialog
        data-step={draft.step}
        className="grid gap-0 overflow-hidden p-0 sm:max-w-none lg:h-[min(560px,calc(100vh-3rem))] lg:w-[min(820px,calc(100vw-3rem))] lg:grid-cols-[200px_minmax(0,1fr)] max-lg:inset-0 max-lg:h-dvh max-lg:max-w-none max-lg:translate-x-0 max-lg:translate-y-0 max-lg:grid-rows-[auto_minmax(0,1fr)_auto] max-lg:rounded-none"
      >
        <nav aria-label="Steps" className="border-r bg-card px-4 py-5 max-lg:hidden">
          <p className="mb-4 truncate text-sm font-medium">{title}</p>
          <ol className="flex flex-col gap-1">
            {MOVE_STEPS.map((step, index) => (
              <li
                key={step}
                data-step-of={index}
                aria-current={index === draft.step ? "step" : undefined}
                className={
                  "flex min-h-9 items-center gap-2 rounded-md px-2 text-sm " +
                  (index === draft.step
                    ? "bg-accent font-medium"
                    : index < draft.step
                      ? "text-foreground"
                      : "text-muted-foreground")
                }
              >
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full border text-[11px]">
                  {index < draft.step ? <Check className="size-3" /> : index + 1}
                </span>
                {step}
              </li>
            ))}
          </ol>
        </nav>
        <div className="flex min-h-0 min-w-0 flex-col max-lg:contents">
          <div className="flex flex-col gap-2 px-6 pt-5 max-lg:px-4 max-lg:pt-4">
            <p data-step-bar className={why + " lg:hidden"}>
              {title} · step {draft.step + 1} of {MOVE_STEPS.length}
            </p>
            <div className="h-1 overflow-hidden rounded-full bg-muted lg:hidden" aria-hidden="true">
              <span
                className="block h-full bg-foreground"
                style={{ width: Math.round(((draft.step + 1) / MOVE_STEPS.length) * 100) + "%" }}
              />
            </div>
            <DialogTitle className="pr-8 text-lg">{MOVE_STEPS[draft.step]}</DialogTitle>
            {draft.servers ? <p>{draft.servers}</p> : null}
            <DialogDescription className="sr-only">
              {title}: step {draft.step + 1} of {MOVE_STEPS.length}
            </DialogDescription>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4 max-lg:px-4">
            {draft.step === 0 ? <PickStep /> : draft.step === 1 ? <ConfirmStep /> : <MovesStep />}
          </div>
          <MoveFooter step={draft.step} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Step 1: the leads and chats on other accounts of the same harness, on this account's servers; some ticked. */
function PickStep() {
  const rows = useData(moveDraft, (draft) => draft.rows);
  const notes = useData(moveDraft, (draft) => draft.notes);
  const tick = useRun(tickMove);
  if (rows === null) {
    return (
      <p className={why + " flex items-center gap-2"}>
        <Spinner /> Reading the work on its servers…
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        Work on other accounts of the same harness, on the servers of this account. Ticked at first:
        work on accounts that are out, low or signed out. A lead cannot change server.
      </p>
      {rows.length ? (
        <>
          <span className="flex gap-2">
            <Button
              size="sm"
              variant="plain"
              data-tick-all
              onClick={() => tick.run({ input: { pick: "all" } })}
            >
              All
            </Button>
            <Button
              size="sm"
              variant="plain"
              data-tick-none
              onClick={() => tick.run({ input: { pick: "none" } })}
            >
              None
            </Button>
          </span>
          <div className="divide-y rounded-md border bg-card">
            {rows.map((row) => (
              <PickRow key={row.server + "/" + row.id} row={row} />
            ))}
          </div>
        </>
      ) : (
        <p
          data-move-empty
          className="rounded-md border bg-card px-3 py-6 text-center text-sm text-muted-foreground"
        >
          No other account of this harness has work on its servers. Nothing to move.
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
    </div>
  );
}

/** One lead or chat: its tick, its name (working: a turn runs), the account it is on and its word, its server. */
function PickRow({ row }: { row: MoveRow }) {
  const tick = useRun(tickMove);
  const id = row.server + "/" + row.id;
  return (
    <label
      data-pick={id}
      className="flex min-h-12 cursor-pointer items-center gap-3 px-3 py-2 text-sm"
    >
      <input
        type="checkbox"
        className="size-4"
        checked={row.ticked}
        onChange={(event) =>
          tick.run({ input: { pick: "one", row: id, on: event.currentTarget.checked } })
        }
      />
      {row.lead ? (
        <Rocket aria-label="Lead" className="size-4 shrink-0" />
      ) : (
        <MessageSquare aria-label="Chat" className="size-4 shrink-0" />
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium">
          {row.name}
          {row.running ? <span className="ml-2 text-xs text-signal-text">working</span> : null}
        </span>
        <span className={why}>
          on {row.onName}
          {row.word ? " · " + words[row.word] : ""} · {row.serverName}
        </span>
      </span>
    </label>
  );
}

/** Step 2: how many move where, that each waits for its turn, and the rolling choice. */
function ConfirmStep() {
  const draft = useData(moveDraft);
  const set = useRun(setMove);
  const home = useData(
    actLogins,
    (book) => book.kind === "read" && draft.selected.some((at) => at.server === book.home),
  );
  const name = useData(actLogins, (book) =>
    book.kind === "read" ? (book.logins.find((one) => one.key === draft.key)?.name ?? "it") : "it",
  );

  return (
    <div className="flex max-w-xl flex-col gap-3 text-sm">
      <MoveCount />
      <p className="flex items-start gap-2 text-muted-foreground">
        <Clock aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        Each moves after its turn ends. Its first turn on the new account reads the whole context
        again.
      </p>
      <label className="flex min-h-11 items-center gap-3 has-disabled:text-muted-foreground">
        <input
          type="checkbox"
          data-move-first
          className="size-4"
          disabled={!home}
          checked={draft.first && home}
          onChange={(event) => set.run({ input: { first: event.currentTarget.checked } })}
        />
        Also put {name} first in rolling
      </label>
      {home ? null : (
        <p className={why}>Rolling holds the accounts of this server; {name} is not on it.</p>
      )}
    </div>
  );
}

/** Step 3: each move's line; a line that waits is read again every 5 s while the dialog is open. */
function MovesStep() {
  const lines = useData(moveDraft, (draft) => draft.lines);
  const follow = useRun(followMove);
  const waiting = lines.some((line) => line.state === "waits");
  return (
    <div className="flex max-w-xl flex-col gap-3">
      <div className="divide-y rounded-md border bg-card">
        {lines.map((line) => (
          <div
            key={line.server + "/" + line.id}
            data-move-line={line.server + "/" + line.id}
            data-line-state={line.state}
            className="flex min-h-12 flex-col justify-center gap-0.5 px-3 py-2 text-sm"
          >
            <span className="flex items-center gap-2">
              {lineIcons[line.state]}
              <span className="min-w-0 flex-1 truncate">{line.name}</span>
              <span className={why}>{lineWords[line.state]}</span>
            </span>
            {line.state === "failed" && line.why ? (
              <span className="text-xs text-destructive">{line.why}</span>
            ) : null}
          </div>
        ))}
      </div>
      {waiting ? (
        <span
          className={why}
          ref={(node) => {
            if (!node) return;
            const timer = setInterval(() => {
              if (!document.hidden) follow.run({ input: {} });
            }, 5000);
            return () => clearInterval(timer);
          }}
        >
          A lead in a turn moves when its turn ends. You can close this: the move goes on.
        </span>
      ) : null}
      <RolledWhy />
    </div>
  );
}

/** Why "first in rolling" did not take, after the moves. */
function RolledWhy() {
  const rolled = useData(moveDraft, (draft) => draft.rolled);
  return rolled ? (
    <p role="alert" data-rolled-why className="text-xs text-signal-text">
      Not put first in rolling: {rolled}
    </p>
  ) : null;
}

/** "2 leads and 1 chat move to Max (64 % room)." */
function MoveCount() {
  const key = useData(moveDraft, (draft) => draft.key);
  const leads = useData(
    moveDraft,
    (draft) => (draft.rows ?? []).filter((row) => row.ticked && row.lead).length,
  );
  const chats = useData(
    moveDraft,
    (draft) => (draft.rows ?? []).filter((row) => row.ticked && !row.lead).length,
  );
  const target = useData(actLogins, (book) => {
    const login = book.kind === "read" ? book.logins.find((one) => one.key === key) : undefined;
    if (!login) return "this account";
    return (
      login.name + (login.room.left === null ? "" : " (" + Math.round(login.room.left) + " % room)")
    );
  });

  return (
    <p data-move-count className="flex items-start gap-2">
      <ArrowRight aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      {leads} lead{leads === 1 ? "" : "s"} and {chats} chat{chats === 1 ? "" : "s"} move to {target}
      .
    </p>
  );
}

const lineIcons: Record<MoveView["state"], ReactNode> = {
  queued: <Clock aria-hidden="true" className="size-4 text-muted-foreground" />,
  moving: <Spinner />,
  waits: <Clock aria-hidden="true" className="size-4 text-muted-foreground" />,
  moved: <Check aria-hidden="true" className="size-4" />,
  failed: <CircleAlert aria-hidden="true" className="size-4 text-destructive" />,
};

/** Back and Next: Next on the pick (something ticked), "Move them" on the confirm, Close at the end. */
function MoveFooter({ step }: { step: number }) {
  const set = useRun(setMove);
  const run = useRun(runMove);
  const open = useRun(openMove);
  const busy = useData(moveDraft, (draft) => draft.busy);
  const none = useData(moveDraft, (draft) => !(draft.rows ?? []).some((row) => row.ticked));

  const wide = "max-lg:h-11 max-lg:flex-[2] max-lg:text-base";
  return (
    <div className="flex items-center gap-2 border-t px-6 py-3 max-lg:px-4 max-lg:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      {step === 1 ? (
        <Button
          variant="ghost"
          data-back
          className="max-lg:h-11 max-lg:flex-1"
          onClick={() => set.run({ input: { step: 0 } })}
        >
          Back
        </Button>
      ) : null}
      <span className="flex-1 max-lg:hidden" />
      {step === 0 ? (
        <Button
          variant="primary"
          data-next
          className={wide}
          disabled={none}
          onClick={() => set.run({ input: { step: 1 } })}
        >
          Next
        </Button>
      ) : step === 1 ? (
        <Button
          variant="primary"
          data-move-them
          className={wide}
          disabled={none || busy}
          onClick={() => run.run({ input: {} })}
        >
          Move them
        </Button>
      ) : (
        <Button
          variant="primary"
          data-close
          className={wide}
          disabled={busy}
          onClick={() => open.run({ input: { key: null } })}
        >
          {busy ? <Spinner /> : null}
          Close
        </Button>
      )}
    </div>
  );
}
