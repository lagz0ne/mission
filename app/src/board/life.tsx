import { useData, useRun } from "@tinkered/react";
import { cn } from "cn";
import { Archive, Check, Circle, Play, Plus, Square, X } from "lucide-react";
import { lazy, Suspense, type ComponentType, type ReactNode } from "react";

import { Tip } from "@/components/tip";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { agents } from "@/paseo/chat";
import { stop } from "@/paseo/feed";
import { fresh } from "@/shell/stale";

import {
  adminFailed,
  askRetire,
  failAdmin,
  retireAsked,
  startFromMenu,
  stopFromMenu,
} from "./admin";
import { goalMax, type Page, type Ran } from "./contract";
import { board } from "./index";
import { order } from "./list";
import {
  making,
  makeSteps,
  newMission,
  newOpen,
  letGo,
  openAnyway,
  setNewOpen,
  slowMs,
  type MakeStep,
  type Making,
} from "./new-mission";
import { projectList, readProjects } from "./project-list";
import { retireMission } from "./retire";

// A mission's lifecycle in the app: a new mission, a new lead, a retire. Each runs the command line on the server
// (`mission new|start|retire`), so the app and the terminal do the same thing and say the same words.

/** What a command said, as the terminal shows it; red when it did not end well. */
export function Said({ ran }: { ran: Ran }) {
  const bad = ran.kind === "failed" || ran.code !== 0;
  const words = ran.kind === "failed" ? ran.why : `${ran.err}${ran.out}`.trim();
  return (
    <pre
      data-said
      className={cn(
        "max-h-48 overflow-auto rounded-md border px-3 py-2 font-mono text-xs break-words whitespace-pre-wrap text-muted-foreground",
        bad && "border-destructive/40 text-destructive",
      )}
    >
      {words || "Done."}
    </pre>
  );
}

/** Retire's question: what it does, Keep or the label again; the label says a working lead stops first. */
function RetireQuestion(props: {
  project: string;
  slug: string;
  working: boolean;
  onYes: () => void;
}) {
  const label = props.working ? "Stop and retire" : "Retire";
  return (
    <AlertDialogContent size="sm">
      <AlertDialogHeader>
        <AlertDialogTitle>
          {label} {props.project}/{props.slug}?
        </AlertDialogTitle>
        <AlertDialogDescription>
          {props.working ? "Its lead stops its turn first. " : ""}Its lead is archived, its open
          streams are parked and its claims are freed. A new lead can start again any time; it reads
          the handoff.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Keep</AlertDialogCancel>
        <AlertDialogCancel variant="danger" onClick={props.onYes}>
          {label}
        </AlertDialogCancel>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}

/**
 * Retire, after a yes: its leads archived, its streams parked, its claims freed. With a lead at work it says so, and
 * the lead stops its turn first (retire.ts).
 */
export function Retire(props: {
  project: string;
  slug: string;
  working: boolean;
  disabled: boolean;
  onYes: () => void;
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger render={<Button size="sm" variant="plain" disabled={props.disabled} />}>
        <Archive />
        {props.working ? "Stop and retire" : "Retire"}
      </AlertDialogTrigger>
      <RetireQuestion {...props} />
    </AlertDialog>
  );
}

/**
 * Retire's question for a mission's held menu: outside the menu, open while its mission is the one asked (admin.ts),
 * so the menu shuts as it opens. A retire that did not go says why at the menu's foot.
 */
export function RetireAsk({ project, slug }: { project: string; slug: string }) {
  const key = `${project}/${slug}`;
  const shown = useData(retireAsked, (asked) => asked === key);
  const working = useData(agents, (list) =>
    list.some(
      (agent) =>
        agent.labels.role === "lead" &&
        agent.labels.project === project &&
        agent.labels.mission === slug &&
        agent.status === "running",
    ),
  );

  const ask = useRun(askRetire);
  const fail = useRun(failAdmin);
  const retire = useRun(retireMission, {
    onSuccess: (ran) => {
      const why =
        ran.kind === "failed" ? ran.why : ran.code === 0 ? "" : `${ran.err}${ran.out}`.trim();
      if (why) fail.run({ input: `${key}: ${why}` });
    },
  });

  return (
    <AlertDialog open={shown} onOpenChange={(open) => (open ? undefined : ask.run({ input: "" }))}>
      <RetireQuestion
        project={project}
        slug={slug}
        working={working}
        onYes={() => retire.run({ input: { project, slug } })}
      />
    </AlertDialog>
  );
}

/** Why an admin command from a held menu failed, at the menu's foot, until it is put away; none, nothing. */
export function AdminFailed() {
  const failed = useData(adminFailed);
  const away = useRun(failAdmin);
  if (!failed) return null;

  return (
    <p
      role="alert"
      data-admin-failed
      className="flex shrink-0 items-start gap-2 border-t px-4 py-2 text-xs break-words text-destructive"
    >
      <span className="min-w-0 flex-1">{failed}</span>
      <button
        type="button"
        aria-label="Put it away"
        className="shrink-0 text-muted-foreground hover:text-foreground"
        onClick={() => away.run({ input: "" })}
      >
        <X className="size-3.5" />
      </button>
    </p>
  );
}

/** What the foot says of a lead, by its status in Paseo; another status is said as it is. */
const leadWords: Readonly<Record<string, string>> = {
  "": "No lead",
  running: "The lead works",
  idle: "The lead waits",
  initializing: "The lead starts",
  error: "The lead has an error",
  closed: "The lead sleeps",
};

/**
 * A lead Paseo let go after an hour idle (closed, not archived): still the mission's lead, so no second one starts,
 * and a message wakes it. Said under the foot's line, and as a line of the held menu.
 */
function SleepHint({ lead, look }: { lead: { status: string } | undefined; look: Look }) {
  return lead?.status === "closed" ? (
    <p
      data-lead-sleeps
      className={cn(
        "text-xs text-muted-foreground",
        look.kind === "menu" ? "max-w-64 px-2.5 py-1.5" : "basis-full",
      )}
    >
      Its lead sleeps: Paseo let it go after an hour idle. A message wakes it.
    </p>
  ) : null;
}

/** How the lead is, in a dot and a word: none, at work, waiting, starting, asleep, or in error. */
function LeadWord({ status }: { status: string }) {
  return (
    <>
      <span
        aria-hidden="true"
        className={cn(
          "size-2 shrink-0 rounded-full border",
          status ? "border-leg-now" : "border-leg-next",
          status === "running" && "bg-leg-now",
        )}
      />
      <span className="min-w-0 flex-1 truncate text-sm">
        {leadWords[status] ?? `The lead is ${status}`}
        {status === "" ? (
          <span className="text-muted-foreground"> · a new one reads the handoff</span>
        ) : null}
      </span>
    </>
  );
}

/** A held menu's item, as Base UI's ContextMenu.Item takes it. */
type MenuItem = ComponentType<{
  className: string;
  disabled: boolean;
  onClick?: () => void;
  children?: ReactNode;
}>;

/**
 * Where the lead's admin shows: the brief's foot (buttons), or a mission's held menu, with its item and the item's
 * class (src/board/row-menu.tsx: the menu loads on first use, so its parts come from it). The menu shuts as an item
 * runs, so there its commands keep why they failed (admin.ts).
 */
export type Look = { kind: "foot" } | { kind: "menu"; Item: MenuItem; className: string };

/** One admin control: a small button at the foot, an item in the held menu. */
function Control(props: {
  look: Look;
  primary?: boolean;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return props.look.kind === "menu" ? (
    <props.look.Item
      className={props.look.className}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </props.look.Item>
  ) : (
    <Button
      size="sm"
      variant={props.primary ? "primary" : "plain"}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </Button>
  );
}

/** Stops the lead's running turn, as the composer's stop does; off while it is idle. */
function StopLead(props: { mission: string; agent: string; working: boolean; look: Look }) {
  const { agent, working, look } = props;
  const halt = useRun(stop);
  // in the menu, which shuts as it runs, a stop that failed says why at the menu's foot (admin.ts)
  const fromMenu = useRun(stopFromMenu);
  return (
    <>
      <Control
        look={look}
        disabled={!working || halt.status === "pending"}
        onClick={() =>
          look.kind === "menu"
            ? fromMenu.run({ input: { mission: props.mission, agent } })
            : halt.run({ input: { agent } })
        }
      >
        <Square className="fill-current" />
        Stop
      </Control>
      {halt.data?.kind === "failed" ? (
        <span className="text-xs text-destructive">Not stopped: {halt.data.error}</span>
      ) : null}
    </>
  );
}

/** What a command said, under the foot's line; the held menu has shut by then. */
function SaidLine({ ran, look }: { ran: Ran | undefined; look: Look }) {
  return ran && look.kind === "foot" ? (
    <div className="basis-full">
      <Said ran={ran} />
    </div>
  ) : null;
}

/**
 * What to do with a mission's lead, one place for the brief's foot and a mission's held menu (the human, 12-14: "only
 * the stop and retire or creating lead stuff"; "add administrative command to menu off mission item"): no lead, start
 * one; a lead, stop its running turn. Retire either way, after a yes; a lead at work stops its turn first (retire.ts).
 */
export function LeadControls({
  project,
  slug,
  look,
}: {
  project: string;
  slug: string;
  look: Look;
}) {
  const lead = useData(agents, (list) =>
    list.find(
      (agent) =>
        agent.labels.role === "lead" &&
        agent.labels.project === project &&
        agent.labels.mission === slug,
    ),
  );
  const key = `${project}/${slug}`;
  const ask = useRun(askRetire);
  const life = useRun(board.api["mission.run"]);
  // in the menu, which shuts as it runs, a start that failed says why at the menu's foot (admin.ts)
  const fromMenu = useRun(startFromMenu);
  const retire = useRun(retireMission);

  const working = lead?.status === "running";
  const busy = life.status === "pending" || retire.status === "pending";
  return (
    <>
      {lead ? (
        <StopLead mission={key} agent={lead.id} working={working} look={look} />
      ) : (
        <Control
          look={look}
          primary
          disabled={busy}
          onClick={() =>
            look.kind === "menu"
              ? fromMenu.run({ input: { project, slug } })
              : life.run({ input: { project, slug, goal: "", command: "start" } })
          }
        >
          {life.status === "pending" ? <Spinner /> : <Play />}
          Start a lead
        </Control>
      )}
      {look.kind === "menu" ? (
        // the question stands outside the menu (RetireAsk), so the menu shuts as it opens
        <Control look={look} disabled={busy} onClick={() => ask.run({ input: key })}>
          <Archive />
          {working ? "Stop and retire" : "Retire"}
        </Control>
      ) : (
        <Retire
          project={project}
          slug={slug}
          working={working}
          disabled={busy}
          onYes={() => retire.run({ input: { project, slug } })}
        />
      )}
      <SleepHint lead={lead} look={look} />
      <SaidLine ran={retire.data ?? life.data} look={look} />
    </>
  );
}

/** The brief's foot: how the lead is, in a word, and what to do with it (LeadControls). */
export function LeadAdmin({ project, slug }: { project: string; slug: string }) {
  const status = useData(
    agents,
    (list) =>
      list.find(
        (agent) =>
          agent.labels.role === "lead" &&
          agent.labels.project === project &&
          agent.labels.mission === slug,
      )?.status ?? "",
  );
  return (
    <div data-admin-lead className="flex flex-wrap items-center gap-3">
      <LeadWord status={status} />
      <LeadControls project={project} slug={slug} look={{ kind: "foot" }} />
    </div>
  );
}

/** A word on the worktree, by where the mission works. */
const worktreeHints = {
  none: "Make one, and the next lead works there, on a branch of its own.",
  made: "Made, on {branch}: the next lead starts there.",
  in: "It works in its worktree, on {branch}.",
};

/**
 * The mission's worktree, when its project has worktrees in the config: make one for its next lead (`mission
 * worktree`), or where it works.
 */
export function Worktree({
  project,
  slug,
  state,
  branch,
}: {
  project: string;
  slug: string;
  state: Exclude<Page["worktree"], "off">;
  branch: string;
}) {
  const life = useRun(board.api["mission.run"]);
  const busy = life.status === "pending";
  return (
    <section
      aria-label="Worktree"
      data-worktree={`${project}/${slug}`}
      className="flex flex-col gap-2"
    >
      <h3 className="text-xs text-muted-foreground">Worktree</h3>
      <div className="flex items-center gap-3">
        {state === "none" ? (
          <Button
            size="sm"
            variant="plain"
            disabled={busy}
            onClick={() => life.run({ input: { project, slug, goal: "", command: "worktree" } })}
          >
            Make a worktree
          </Button>
        ) : null}
        {busy ? <Spinner /> : null}
        <span className="text-xs text-muted-foreground">
          {worktreeHints[state].replace("{branch}", branch)}
        </span>
      </div>
      {life.data ? <Said ran={life.data} /> : null}
    </section>
  );
}

// A new project: its form loads when the dialog opens, not at start.
const NewProject = lazy(() =>
  fresh(() => import("./new-project")).then((m) => ({ default: m.NewProject })),
);

/**
 * The project of a new mission: each one of the mission config file and each one with missions; one just made in
 * the dialog is picked.
 */
function ProjectField() {
  const lines = useData(order({ project: "all" }));
  const list = useData(projectList);
  const withMissions = (lines.split("\n")[1] ?? "").split(" ");
  const projects = [...new Set([...withMissions, ...list.names])]
    .filter((one) => one !== "")
    .sort();

  return (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      Project
      <select
        key={list.made}
        name="project"
        required
        defaultValue={list.made || undefined}
        className="h-9 rounded-md border bg-transparent px-2 text-sm text-foreground"
      >
        {projects.map((one) => (
          <option key={one}>{one}</option>
        ))}
      </select>
    </label>
  );
}

/** What each step of a new mission says: waiting on it, and when it is slow. */
const stepWords: Readonly<Record<MakeStep, { name: string; slow: string }>> = {
  new: { name: "mission new makes it and starts its lead", slow: "" },
  lead: {
    name: "Its lead is in Paseo",
    slow: `Paseo has not listed its lead after ${slowMs / 1000} s. It may still be starting.`,
  },
  // in a project with no worktrees, `mission new` writes no ledger line: the lead's first one puts it on the board
  board: {
    name: "The lead writes its first line (the menu lists a mission from its ledger)",
    slow: `No line in its ledger after ${slowMs / 1000} s. The lead writes its first one as it starts its work; until then the menu does not list the mission. Open it anyway, or wait here.`,
  },
};

/** The time on the step it waits on, in seconds, written straight to the text each second: no render. */
function Elapsed({ since }: { since: number }) {
  return (
    <span
      data-elapsed
      className="shrink-0 text-xs text-muted-foreground tabular-nums"
      ref={(node) => {
        if (!node) return;
        const tick = () => {
          node.textContent = `${Math.max(0, Math.round((Date.now() - since) / 1000))} s`;
        };
        tick();
        const timer = setInterval(tick, 1000);
        return () => clearInterval(timer);
      }}
    />
  );
}

/** How a step stands: done, waited on, failed, or not reached yet. */
type StepState = "done" | "waiting" | "failed" | "later";

/** Each state's mark, and the colour of its words. */
const stepLooks: Readonly<Record<StepState, { mark: ReactNode; words: string }>> = {
  done: { mark: <Check className="size-4 shrink-0 text-leg-done" />, words: "" },
  waiting: { mark: <Spinner className="shrink-0" />, words: "" },
  failed: { mark: <X className="size-4 shrink-0 text-destructive" />, words: "text-destructive" },
  later: {
    mark: <Circle className="size-4 shrink-0 text-muted-foreground" />,
    words: "text-muted-foreground",
  },
};

/** One step of a new mission: its mark, its words, and its time (so far, while it is waited on). */
function StepLine(props: { step: MakeStep; state: StepState; since: number; took?: number }) {
  const { step, state, took } = props;
  return (
    <li data-step={step} data-state={state} className="flex items-center gap-2">
      {stepLooks[state].mark}
      <span className={cn("min-w-0 flex-1", stepLooks[state].words)}>{stepWords[step].name}</span>
      {state === "waiting" ? <Elapsed since={props.since} /> : null}
      {state === "done" && took !== undefined ? (
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {Math.round(took / 1000)} s
        </span>
      ) : null}
    </li>
  );
}

/** A step that waits longer than slowMs: what may hold it, and Open anyway (the create goes on). */
function SlowWait({ project, slug, words }: { project: string; slug: string; words: string }) {
  const anyway = useRun(openAnyway);
  return (
    <div data-slow className="flex flex-col gap-2 text-xs text-muted-foreground">
      <p>{words}</p>
      <Button
        size="sm"
        variant="plain"
        className="self-start"
        onClick={() => anyway.run({ input: { project, slug } })}
      >
        Open anyway
      </Button>
    </div>
  );
}

/** The steps in order: each before the one it is on done, each after it later. */
function StepList({ now }: { now: Making }) {
  const here = now.step === "ready" ? makeSteps.length : makeSteps.indexOf(now.step);
  const stuck = now.failed ? "failed" : "waiting";
  return (
    <ol aria-label="Making the mission" className="flex flex-col gap-1.5 text-sm">
      {makeSteps.map((step, at) => (
        <StepLine
          key={step}
          step={step}
          state={at < here ? "done" : at > here ? "later" : stuck}
          since={now.since}
          took={now.took[at]}
        />
      ))}
    </ol>
  );
}

/** A failed step: what the command said, kept until the next Start or it is put away. */
function MakingFailed({ now }: { now: Making }) {
  const away = useRun(letGo);
  return (
    <>
      {now.said ? <Said ran={now.said} /> : null}
      <Button
        size="sm"
        variant="plain"
        className="self-start"
        onClick={() => away.run({ input: { project: now.project, slug: now.slug } })}
      >
        Put it away
      </Button>
    </>
  );
}

/**
 * Under the steps: while it goes on, a slow step's words with Open anyway, and that shutting does not stop it; failed,
 * what it said.
 */
function MakingFoot({ now }: { now: Making }) {
  if (now.failed) return <MakingFailed now={now} />;
  if (now.step === "ready") return null;
  // only a step that waits on Paseo or the board can be slow
  const slow = now.step === "new" ? "" : stepWords[now.step].slow;
  return (
    <>
      {now.slow && slow ? <SlowWait project={now.project} slug={now.slug} words={slow} /> : null}
      <p className="text-xs text-muted-foreground">
        Shutting this does not stop it: the mission goes on, and opens from the menu once it is on
        the board.
      </p>
    </>
  );
}

/**
 * A new mission's steps, as the app sees them (newMission): each done (with its time), waited on (with the time so
 * far), failed, or later. A slow step says so, and the mission can open anyway.
 */
function MakingSteps() {
  const now = useData(making);
  if (!now) return null;
  return (
    <div className="flex flex-col gap-2" role="status" aria-live="polite">
      <StepList now={now} />
      <MakingFoot now={now} />
    </div>
  );
}

/**
 * A new mission: its project (or a new one: New project), a short slug and its goal. A lead starts on it; the dialog
 * shows each step (MakingSteps), and when the board has it, shuts and opens its chat (newMission). It opens again
 * blank, unless a new mission is still on its way, or failed: then it shows the failed step and what was said, until
 * the next Start or Put it away.
 */
export function NewMission() {
  const life = useRun(newMission);
  const read = useRun(readProjects);
  const open = useData(newOpen);
  const set = useRun(setNewOpen);
  // a create on its way: no second Start, and no reset when the dialog opens again
  const going = useData(making, (now) => now !== null && now.step !== "ready" && !now.failed);
  const busy = going || life.status === "pending";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        set.run({ input: next });
        if (!next || busy) return;
        life.reset();
        read.run({ input: {} });
      }}
    >
      <Tip label="New mission" keys="create">
        <DialogTrigger render={<Button size="icon-sm" variant="ghost" aria-label="New mission" />}>
          <Plus />
        </DialogTrigger>
      </Tip>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New mission</DialogTitle>
          <DialogDescription>
            A lead starts on it, writes the mission page and asks you to agree.
          </DialogDescription>
        </DialogHeader>
        <Suspense fallback={null}>
          <NewProject />
        </Suspense>
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            const form = new FormData(event.currentTarget);
            const [project = "", slug = "", goal = ""] = ["project", "slug", "goal"].map((name) =>
              String(form.get(name) ?? "").trim(),
            );
            life.run({ input: { project, slug, goal } });
          }}
        >
          <ProjectField />
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Slug
            <Input
              name="slug"
              required
              pattern="[a-z0-9][a-z0-9._\-]{0,63}"
              placeholder="short-name"
              autoComplete="off"
              autoCapitalize="none"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Goal
            <Textarea
              name="goal"
              required
              rows={3}
              maxLength={goalMax}
              placeholder="What it is for, in a line"
            />
          </label>
          <MakingSteps />
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? <Spinner /> : null}
            Start
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
