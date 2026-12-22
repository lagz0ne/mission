import { useData, useRun } from "@tinkered/react";
import { Check, CircleAlert, Clock, MessageSquare, Pause, Rocket, Trash2 } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";

import type { Login, LoginPlace } from "./account-contract";
import { loginBook } from "./account-logins";
import type { MoveView } from "./account-move";
import {
  checkRetire,
  followRetire,
  openRetire,
  RETIRE_STEPS,
  type RetireChange,
  type RetireHow,
  type RetireMode,
  type RetireRow,
  retireDraft,
  routeRetire,
  runRetire,
  setRetire,
} from "./account-retire";

// Accounts > Hand-over (docs/research/horrible-account/ux.md 5.5): four steps in a dialog, laid out as Move work here
// is: the steps on the left on a desktop; on a phone the dialog fills the screen, with a bar for the step.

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
  waits: "Waits for its moves",
  held: "Not changed",
  done: "Done",
  failed: "Failed",
  unknown: "Not sure",
};

const hows: { how: RetireHow; title: string; detail: string }[] = [
  {
    how: "roll",
    title: "Rolling picks",
    detail: "Each goes to the account on its server with the most room.",
  },
  { how: "one", title: "One account for all", detail: "You pick one account." },
  { how: "each", title: "Each its own", detail: "You pick for each one." },
];

/** Retire: pause the account on every server, or remove it from every server. */
export function RetireButtons({ login }: { login: Login }) {
  const open = useRun(openRetire);

  const on = login.places.some((one) => one.enabled);
  // the harness's own login can only pause
  const own = login.places.some((one) => one.provider === login.harness);
  return (
    <section data-retire-section className="flex flex-col pt-5">
      <h3 className="px-6 pb-1.5 text-xs text-muted-foreground max-sm:px-4">Retire</h3>
      <p className="px-6 pb-2 text-xs text-muted-foreground max-sm:px-4">
        Its leads and chats move first, each to an account on its own server.
      </p>
      <span className="flex flex-wrap gap-2 px-6 max-sm:px-4">
        {on ? (
          <Button
            size="sm"
            variant="plain"
            data-retire="pause"
            onClick={() => open.run({ input: { key: login.key, mode: "pause" } })}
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
            onClick={() => open.run({ input: { key: login.key, mode: "remove" } })}
          >
            <Trash2 aria-hidden="true" />
            Remove
          </Button>
        )}
      </span>
    </section>
  );
}

/** "Take off this server" on one server row: the account stays on its other servers. */
export function TakeOffButton({ login, place }: { login: Login; place: LoginPlace }) {
  const open = useRun(openRetire);
  // as retireTarget does: every profile of this login on that server comes off, and the harness's own cannot
  const own = login.places.some(
    (one) => one.server === place.server && one.provider === login.harness,
  );
  if (own) return null;

  return (
    <Button
      size="sm"
      variant="plain"
      data-take-off={place.server}
      className="max-lg:h-10 max-lg:flex-1"
      onClick={() => open.run({ input: { key: login.key, mode: "takeoff", server: place.server } })}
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
  const name = useData(loginBook, (book) =>
    book.kind === "read" ? (book.logins.find((one) => one.key === draft.key)?.name ?? "") : "",
  );

  const title = titles[draft.mode] + name;
  const steps = [
    <RunsStep key={0} />,
    <WhereStep key={1} />,
    <SureStep key={2} />,
    <HandStep key={3} />,
  ];
  return (
    <>
      <RetireFollow />
      <Dialog
        open={draft.open}
        onOpenChange={(next) => (next ? undefined : open.run({ input: { key: null } }))}
      >
        <DialogContent
          data-retire-dialog
          data-step={draft.step}
          className="grid gap-0 overflow-hidden p-0 sm:max-w-none lg:h-[min(600px,calc(100vh-3rem))] lg:w-[min(860px,calc(100vw-3rem))] lg:grid-cols-[200px_minmax(0,1fr)] max-lg:inset-0 max-lg:h-dvh max-lg:max-w-none max-lg:translate-x-0 max-lg:translate-y-0 max-lg:grid-rows-[auto_minmax(0,1fr)_auto] max-lg:rounded-none"
        >
          <nav aria-label="Steps" className="border-r bg-card px-4 py-5 max-lg:hidden">
            <p className="mb-4 truncate text-sm font-medium">{title}</p>
            <ol className="flex flex-col gap-1">
              {RETIRE_STEPS.map((step, index) => (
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
                {title} · step {draft.step + 1} of {RETIRE_STEPS.length}
              </p>
              <div
                className="h-1 overflow-hidden rounded-full bg-muted lg:hidden"
                aria-hidden="true"
              >
                <span
                  className="block h-full bg-foreground"
                  style={{
                    width: Math.round(((draft.step + 1) / RETIRE_STEPS.length) * 100) + "%",
                  }}
                />
              </div>
              <DialogTitle className="pr-8 text-lg">{RETIRE_STEPS[draft.step]}</DialogTitle>
              <DialogDescription className="sr-only">
                {title}: step {draft.step + 1} of {RETIRE_STEPS.length}
              </DialogDescription>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4 max-lg:px-4">
              {steps[draft.step]}
            </div>
            <RetireFooter step={draft.step} />
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Step 1: the leads and chats on it, on the servers it changes; each says if a turn runs. */
function RunsStep() {
  const rows = useData(retireDraft, (draft) => draft.rows);
  const notes = useData(retireDraft, (draft) => draft.notes);
  if (rows === null) {
    return (
      <p className={why + " flex items-center gap-2"}>
        <Spinner /> Reading the work on it…
      </p>
    );
  }

  const leads = rows.filter((row) => row.lead).length;
  return (
    <div className="flex max-w-xl flex-col gap-3">
      <p data-runs-count className="text-sm text-muted-foreground">
        {leads} lead{leads === 1 ? "" : "s"} and {rows.length - leads} chat
        {rows.length - leads === 1 ? "" : "s"} run on it. They move first.
      </p>
      <div className="divide-y rounded-md border bg-card">
        {rows.map((row) => (
          <div
            key={row.server + "/" + row.id}
            data-run-row={row.server + "/" + row.id}
            className="flex min-h-11 items-center gap-3 px-3 py-2 text-sm"
          >
            <WorkIcon lead={row.lead} />
            <span className="min-w-0 flex-1 truncate">
              {row.name} <span className={why}>on {row.serverName}</span>
            </span>
            <span className={row.running ? "text-xs text-signal-text" : why}>
              {row.running ? "working · moves after this turn" : "idle"}
            </span>
          </div>
        ))}
        {rows.length ? null : (
          <p data-retire-empty className="px-3 py-6 text-center text-sm text-muted-foreground">
            Nothing runs on it. The next step only confirms.
          </p>
        )}
      </div>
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

/** A lead's or a chat's mark. */
function WorkIcon({ lead }: { lead: boolean }) {
  return lead ? (
    <Rocket aria-label="Lead" className="size-4 shrink-0" />
  ) : (
    <MessageSquare aria-label="Chat" className="size-4 shrink-0" />
  );
}

/** Step 2: how the work is placed, little room said first, where each goes, and the accounts not offered. */
function WhereStep() {
  const how = useData(retireDraft, (draft) => draft.how);
  const rows = useData(retireDraft, (draft) => draft.rows ?? []);
  const route = useRun(routeRetire);
  return (
    <div className="flex flex-col gap-4">
      <div role="radiogroup" aria-label="Where it goes" className="grid gap-2 lg:grid-cols-3">
        {hows.map((one) => (
          <button
            key={one.how}
            type="button"
            role="radio"
            aria-checked={how === one.how}
            data-how={one.how}
            onClick={() => route.run({ input: { how: one.how } })}
            className={
              "flex min-h-16 flex-col items-start gap-0.5 rounded-md border px-3 py-2 text-left text-sm " +
              (how === one.how ? "border-foreground bg-accent" : "bg-card")
            }
          >
            <span className="font-medium">{one.title}</span>
            <span className={why}>{one.detail}</span>
          </button>
        ))}
      </div>
      {how === "one" ? <OnePick /> : null}
      <LittleRoom />
      {rows.length ? (
        <div className="divide-y rounded-md border bg-card">
          {rows.map((row) => (
            <GoesRow key={row.server + "/" + row.id} row={row} each={how === "each"} />
          ))}
        </div>
      ) : null}
      <NotOffered />
    </div>
  );
}

/** One account for all: the logins that can take work, to pick from. */
function OnePick() {
  const one = useData(retireDraft, (draft) => draft.one);
  const takers = useData(retireDraft, (draft) => draft.takers);
  const route = useRun(routeRetire);
  const keys = [...new Map(takers.map((taker) => [taker.key, taker.name])).entries()];
  return (
    <label className="flex flex-col gap-1 text-sm">
      Account for all
      <select
        data-one
        className="h-10 rounded-md border bg-background px-2"
        value={one}
        onChange={(event) => route.run({ input: { how: "one", one: event.currentTarget.value } })}
      >
        <option value="">Pick an account</option>
        {keys.map(([key, name]) => (
          <option key={key} value={key}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** A red note before the table when the accounts that can take the work have little room (under 40 % in all). */
function LittleRoom() {
  const takers = useData(retireDraft, (draft) => draft.takers);
  const leads = useData(
    retireDraft,
    (draft) => (draft.rows ?? []).filter((row) => row.lead).length,
  );
  const rooms = [...new Map(takers.map((taker) => [taker.key, taker])).values()];
  const room = rooms.reduce((sum, taker) => sum + (taker.room ?? 0), 0);
  if (!leads || room >= 40) return null;

  const said = rooms
    .map((taker) => taker.name + " has " + Math.round(taker.room ?? 0) + " %")
    .join(", ");
  return (
    <p role="alert" data-little-room className="flex items-start gap-2 text-xs text-signal-text">
      <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      Little room: {said || "no other account has room"}. {leads} lead{leads === 1 ? "" : "s"} may
      run it out. Add an account first, or go on: rolling moves them again when it is out.
    </p>
  );
}

/** One lead or chat, and where it goes: a pick (Each its own), the account, or no account on its server. */
function GoesRow({ row, each }: { row: RetireRow; each: boolean }) {
  const takers = useData(retireDraft, (draft) =>
    draft.takers.filter((one) => one.server === row.server),
  );
  const route = useRun(routeRetire);

  const id = row.server + "/" + row.id;
  const to = takers.find((one) => one.provider === row.to);
  const goes = to ? (
    <span>
      {to.name}{" "}
      <span className={why}>{to.room === null ? "" : Math.round(to.room) + " % room"}</span>
    </span>
  ) : (
    <span data-nowhere className="text-destructive">
      no account on {row.serverName}
    </span>
  );
  return (
    <div
      data-goes={id}
      className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm"
    >
      <WorkIcon lead={row.lead} />
      <span className="min-w-0 flex-1 truncate">{row.name}</span>
      {each && takers.length ? (
        <select
          data-goes-to={id}
          aria-label={"Where " + row.name + " goes"}
          className="h-9 rounded-md border bg-background px-2"
          value={row.to}
          onChange={(event) => route.run({ input: { row: id, to: event.currentTarget.value } })}
        >
          {takers.map((one) => (
            <option key={one.provider} value={one.provider}>
              {one.name}
            </option>
          ))}
        </select>
      ) : (
        goes
      )}
    </div>
  );
}

/** The accounts of the harness on these servers that cannot take work, with their word. */
function NotOffered() {
  const blocked = useData(retireDraft, (draft) => draft.blocked);
  if (!blocked.length) return null;

  return (
    <p data-not-offered className={why}>
      Not offered: {blocked.map((one) => one.name + " (" + one.word + ")").join(", ")}. A lead
      cannot move to another server.
    </p>
  );
}

/** Step 3: each moves after its turn, what changes when all are verified, and the tick to delete its folder. */
function SureStep() {
  const draft = useData(retireDraft);
  const set = useRun(setRetire);
  const here = useData(loginBook, (book) => {
    const login =
      book.kind === "read" ? book.logins.find((one) => one.key === draft.key) : undefined;
    const home = book.kind === "read" ? book.servers.at(0)?.server : undefined;
    const servers =
      draft.mode === "takeoff" ? [draft.server] : (login?.places ?? []).map((one) => one.server);
    return servers.includes(home ?? "");
  });

  const where = useData(retireDraft, (one) =>
    one.mode === "takeoff" ? (one.rows?.[0]?.serverName ?? "that server") : "every server",
  );
  const what: Record<RetireMode, string> = {
    pause: "it is turned off on every server. Its login stays.",
    remove: "it is removed from every server.",
    takeoff: "it is removed from " + where + ". It stays on its other servers.",
  };
  return (
    <div className="flex max-w-xl flex-col gap-3 text-sm">
      <p className="flex items-start gap-2 text-muted-foreground">
        <Clock aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        Each lead moves after its turn ends. The new account starts cold: its first turn reads the
        whole context again.
      </p>
      <p data-retire-what className="flex items-start gap-2">
        <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        When every move from a server is verified, {what[draft.mode]}
      </p>
      {draft.mode !== "pause" && here ? (
        <label className="flex min-h-11 items-center gap-3 rounded-md border px-3">
          <input
            type="checkbox"
            data-wipe
            className="size-4"
            checked={draft.wipe}
            onChange={(event) => set.run({ input: { wipe: event.currentTarget.checked } })}
          />
          Also delete its login folder on this server. This cannot be undone.
        </label>
      ) : null}
    </div>
  );
}

const lineIcons: Record<MoveView["state"], ReactNode> = {
  queued: <Clock aria-hidden="true" className="size-4 text-muted-foreground" />,
  moving: <Spinner />,
  waits: <Clock aria-hidden="true" className="size-4 text-muted-foreground" />,
  moved: <Check aria-hidden="true" className="size-4" />,
  failed: <CircleAlert aria-hidden="true" className="size-4 text-destructive" />,
};

/** Step 4: each move's line, then each server's change; a move that waits is read again every 5 s. */
function HandStep() {
  const lines = useData(retireDraft, (draft) => draft.lines);
  const waiting = lines.some((line) => line.state === "waits");
  return (
    <div className="flex max-w-xl flex-col gap-3">
      {lines.length ? (
        <div className="divide-y rounded-md border bg-card">
          {lines.map((line) => (
            <div
              key={line.server + "/" + line.id}
              data-move-line={line.server + "/" + line.id}
              data-line-state={line.state}
              className="flex min-h-11 flex-col justify-center gap-0.5 px-3 py-2 text-sm"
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
      ) : null}
      <Changes />
      {waiting ? (
        <span className={why}>
          You can close this. The moves go on, and the account changes when they are verified.
        </span>
      ) : null}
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

/** Back and Next; Hand over on the confirm; Close at the end (not while it runs). */
function RetireFooter({ step }: { step: number }) {
  const set = useRun(setRetire);
  const run = useRun(runRetire);
  const open = useRun(openRetire);
  const busy = useData(retireDraft, (draft) => draft.busy);
  const reading = useData(retireDraft, (draft) => draft.rows === null);
  const stuck = useData(retireDraft, (draft) => (draft.rows ?? []).some((row) => !row.to));

  const wide = "max-lg:h-11 max-lg:flex-[2] max-lg:text-base";
  const next: Record<number, ReactNode> = {
    0: (
      <Button
        variant="primary"
        data-next
        className={wide}
        disabled={reading || (step === 1 && stuck)}
        onClick={() => set.run({ input: { step: step + 1 } })}
      >
        Next
      </Button>
    ),
    2: (
      <Button
        variant="primary"
        data-hand-over
        className={wide}
        disabled={busy || reading || stuck}
        onClick={() => run.run({ input: {} })}
      >
        Hand over
      </Button>
    ),
    3: (
      <Button
        variant="primary"
        data-close
        className={wide}
        disabled={busy}
        onClick={() => open.run({ input: { key: null } })}
      >
        Close
      </Button>
    ),
  };
  return (
    <div className="flex items-center gap-2 border-t px-6 py-3 max-lg:px-4 max-lg:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      {step === 1 || step === 2 ? (
        <Button
          variant="ghost"
          data-back
          className="max-lg:h-11 max-lg:flex-1"
          onClick={() => set.run({ input: { step: step - 1 } })}
        >
          Back
        </Button>
      ) : null}
      <span className="flex-1 max-lg:hidden" />
      {next[step] ?? next[0]}
    </div>
  );
}
