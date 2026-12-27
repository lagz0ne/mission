import { resource } from "@tinkered/core";
import { useData, useResource, useRun } from "@tinkered/react";
import { cn } from "cn";
import { Archive, Check, ChevronDown, Circle, Eye, Play, Plus, Square, X } from "lucide-react";
import { lazy, Suspense, useCallback, type ComponentType, type ReactNode } from "react";

import { CopyButton } from "@/components/copy";
import { CreateDialog } from "@/components/create-dialog";
import { Tip } from "@/components/tip";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import { enginesDefaults, readEngines } from "@/paseo/engines";
import { offSaid } from "@/paseo/far";
import { stop } from "@/paseo/feed";
import { hostList, loadHosts } from "@/paseo/hosts";
import { leadOf, type LeadAt } from "@/paseo/lead-of";
import { MoveEntry } from "@/paseo/move-entry";
import { ServerField } from "@/paseo/server-field";
import { takeShown } from "@/paseo/show";
import { ShowDialog } from "@/paseo/show-lead";

import {
  adminFailed,
  askFoot,
  askRetire,
  askStop,
  failAdmin,
  footAsked,
  forgetFoot,
  retireAsked,
  retiring,
  stopAsked,
  startFromMenu,
  stopFromMenu,
} from "./admin";
import { goalMax, type Page, type Ran } from "./contract";
import { DoerAsks, DoerFields, DoerItems, type DoerAsk } from "./doer-admin";
import { board } from "./index";
import { listed } from "./list";
import { MachineNotice, checkMachine, machineWait } from "./machine-ready";
import { making, editDraft, newDraft, freshNew } from "./new-draft";
import {
  makeSteps,
  checkLead,
  doerCommand,
  leastBusy,
  newMission,
  resumeDoer,
  newOpen,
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
 * Puts retire's question away as it mounts: a mark drawn only while the question is asked and its mission has more than
 * one lead (leadOf, many). Hidden alone, the question stayed asked, and came back on its own once one lead was left.
 */
const retireDrop = resource({
  label: "board.retireDrop",
  depends: { ask: askRetire },
  factory:
    ({ ask }) =>
    (node: HTMLElement | null) => {
      if (node) void ask.run({ input: "" });
    },
});

/**
 * Retire's question for a mission's held menu: outside the menu, open while its mission is the one asked (admin.ts),
 * so the menu shuts as it opens. A retire that did not go says why at the menu's foot.
 */
export function RetireAsk({ project, slug }: { project: string; slug: string }) {
  const key = `${project}/${slug}`;
  const shown = useData(retireAsked, (asked) => asked === key);
  const leads = useResource(leadOf);
  const farLeads = useData(bridge.live.farLeads.where({}));
  const reach = useData(bridge.live.reach);
  const pick = useData(
    agents,
    (list) => leads.of({ project, slug, agents: list, far: farLeads, reach }),
    leads.same,
  );
  const working = pick.kind === "one" && pick.lead.agent.status === "running";
  const drop = useResource(retireDrop);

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
    // more than one lead (a second came while it was open): the question shuts and is put away, as the menu offers no
    // retire then
    <AlertDialog
      open={shown && pick.kind !== "many"}
      onOpenChange={(open) => (open ? undefined : ask.run({ input: "" }))}
    >
      {shown && pick.kind === "many" ? <span hidden data-retire-drop ref={drop} /> : null}
      <RetireQuestion
        project={project}
        slug={slug}
        working={working}
        onYes={() => retire.run({ input: { project, slug } })}
      />
    </AlertDialog>
  );
}

/**
 * Stop's question for a mission's held menu, the foot's own (StopQuestion): outside the menu, open while its mission is
 * the one asked (admin.ts), Keep in focus. A stop that did not go says why at the menu's foot (stopFromMenu).
 */
export function StopAsk({ project, slug }: { project: string; slug: string }) {
  const key = `${project}/${slug}`;
  const shown = useData(stopAsked, (asked) => asked === key);
  const leads = useResource(leadOf);
  const farLeads = useData(bridge.live.farLeads.where({}));
  const reach = useData(bridge.live.reach);
  const pick = useData(
    agents,
    (list) => leads.of({ project, slug, agents: list, far: farLeads, reach }),
    leads.same,
  );
  const lead = leads.agentOf(pick)?.id ?? "";
  const server = leads.farOf(pick)?.server ?? "";
  const ask = useRun(askStop);
  const halt = useRun(stopFromMenu);

  return (
    <AlertDialog open={shown} onOpenChange={(open) => (open ? undefined : ask.run({ input: "" }))}>
      <StopQuestion
        project={project}
        slug={slug}
        agent={lead}
        onYes={() => halt.run({ input: { mission: key, agent: lead, server } })}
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
  initializing: "The lead starts",
  error: "The lead has an error",
  closed: "The lead sleeps",
  retiring: "The mission retires",
  // its host is not read, or Paseo out of reach: no Start, which could make a second lead
  unknown: "The lead is not known now",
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

/**
 * How each lead's words look (the human, 12-16: "get loose of dot ... it should be implicit using color and
 * typography"): starting in the foreground, asleep or none muted, errors red.
 */
const leadLooks: Readonly<Record<string, string>> = {
  "": "text-muted-foreground",
  retiring: "text-muted-foreground",
  unknown: "text-muted-foreground",
  closed: "text-muted-foreground",
  error: "text-destructive",
};

/** How the lead is, in its words alone: none, starting, asleep, or in error. */
function LeadWord({ status }: { status: string }) {
  return (
    <span
      data-lead-word={status || "none"}
      className={cn("min-w-0 flex-1 truncate text-sm", leadLooks[status] ?? "text-foreground")}
    >
      {leadWords[status] ?? `The lead is ${status}`}
      {status === "" ? " · a new one reads the handoff" : null}
    </span>
  );
}

/**
 * A lead on a linked host (far.ts), in the words of a lead here and on which host; not known while the host is out of
 * reach (its row is the last seen).
 */
function FarWord({ lead }: { lead: LeadAt }) {
  const status = lead.stale ? "unknown" : lead.agent.status;
  const words = lead.stale
    ? `The lead runs on ${lead.host}, out of reach now`
    : status === "running" || status === "idle"
      ? lead.host
      : `${leadWords[status] ?? `The lead is ${status}`} on ${lead.host}`;

  return (
    <span
      data-lead-word={status}
      className={cn("min-w-0 flex-1 truncate text-sm", leadLooks[status] ?? "text-foreground")}
    >
      {words}
    </span>
  );
}

/** A held menu's separator, as Base UI's ContextMenu.Separator takes it. */
type MenuSeparator = ComponentType<{ className: string }>;

/** A held menu's item, as Base UI's ContextMenu.Item takes it. */
type MenuItem = ComponentType<{
  className: string;
  disabled: boolean;
  onClick?: () => void;
  children?: ReactNode;
}>;

/**
 * Where the lead's admin shows: the brief's foot (its one menu, `Actions`), or a mission's held menu, with its item and
 * the item's class (src/board/row-menu.tsx: the menu loads on first use, so its parts come from it). Both are menus
 * that shut as an item runs: the foot keeps what a command said under its line; a held menu keeps why one failed at
 * the menu's foot (admin.ts).
 */
export type Look =
  | { kind: "foot" }
  | { kind: "menu"; Item: MenuItem; Separator: MenuSeparator; className: string };

/** The class of the foot menu's items: a line of 40 px a finger can take, its icon before its words; off, faded. */
const footItem =
  "flex h-10 cursor-default items-center gap-2.5 rounded-md px-2.5 text-sm outline-hidden select-none data-disabled:opacity-50 data-highlighted:bg-accent [&_svg]:size-4 [&_svg]:text-muted-foreground";

/** A command that cannot be undone (stop, retire): red, its icon too, so it does not read as Start. */
const dangerClass = "text-destructive [&_svg]:text-destructive!";

/** One admin command: an item of the foot's menu, or of the held menu; one that cannot be undone, in red. */
function Control(props: {
  look: Look;
  danger?: boolean;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return props.look.kind === "menu" ? (
    <props.look.Item
      className={cn(props.look.className, props.danger && dangerClass)}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </props.look.Item>
  ) : (
    <DropdownMenuItem
      className={cn(footItem, props.danger && dangerClass)}
      variant={props.danger ? "destructive" : "default"}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </DropdownMenuItem>
  );
}

/** The line between Start and what cannot be undone: the foot's menu's, or the held menu's. */
function Rule({ look }: { look: Look }) {
  return look.kind === "menu" ? (
    <look.Separator className="-mx-1 my-1 h-px bg-border" />
  ) : (
    <DropdownMenuSeparator />
  );
}

/**
 * The commands for a mission's lead, one list for the brief's foot and a mission's held menu (the human, 12-14: "only
 * the stop and retire or creating lead stuff"): no lead, start one; a lead, stop its running turn (off while it is
 * idle). Retire either way; a lead at work stops its turn first (retire.ts).
 */
function Commands(props: {
  look: Look;
  lead: { id: string; status: string } | undefined;
  /** Its lead runs on a linked host (far.ts): no second one starts here. */
  far?: boolean;
  /** More than one lead (leadOf): no start, stop or retire, which could reach the wrong one. */
  many?: boolean;
  busy: boolean;
  starting: boolean;
  stopping: boolean;
  onStart: () => void;
  onStop: () => void;
  onRetire: () => void;
}) {
  const working = props.lead?.status === "running";
  if (props.many) {
    return (
      <Control look={props.look} disabled onClick={() => undefined}>
        <X />
        More than one lead: run mission doctor
      </Control>
    );
  }

  return (
    <>
      {props.lead ? (
        <Control
          look={props.look}
          danger
          disabled={!working || props.stopping}
          onClick={props.onStop}
        >
          <Square className="fill-current" />
          Stop
        </Control>
      ) : props.far ? null : (
        <>
          <Control look={props.look} disabled={props.busy} onClick={props.onStart}>
            {props.starting ? <Spinner /> : <Play />}
            Start a lead
          </Control>
          <Rule look={props.look} />
        </>
      )}
      <Control look={props.look} danger disabled={props.busy} onClick={props.onRetire}>
        <Archive />
        {working ? "Stop and retire" : "Retire"}
      </Control>
    </>
  );
}

/** What a command said, under the foot's line. */
function SaidLine({ ran }: { ran: Ran | undefined }) {
  return ran ? <Said ran={ran} /> : null;
}

/**
 * What to do with a mission's lead, in its held menu ("add administrative command to menu off mission item"). The menu
 * shuts as an item runs: a start or a stop that failed says why at the menu's foot, and the questions of stop and
 * retire stand outside the menu (StopAsk, RetireAsk), as the foot's do.
 */
export function LeadControls({
  project,
  slug,
  look,
}: {
  project: string;
  slug: string;
  look: Extract<Look, { kind: "menu" }>;
}) {
  const leads = useResource(leadOf);
  const farLeads = useData(bridge.live.farLeads.where({}));
  const reach = useData(bridge.live.reach);
  // a mission whose ledger names a host: its lead is not known while that host is not read (bugee xr2 item 8), nor
  // while its ledger is not read (null)
  const hosts = useData(bridge.live.farReach);
  const mission = useData(board.live.missions.of({ project, slug }));
  const host = mission ? mission.host : null;
  const pick = useData(
    agents,
    (list) => leads.of({ project, slug, agents: list, far: farLeads, reach, host, hosts }),
    leads.same,
  );
  const lead = leads.agentOf(pick);
  // its lead on a linked host, or more than one: the held menu starts no second one here; that host out of reach:
  // it cannot be told anything now, so no stop and no retire (as the foot's menu is off then)
  const away = leads.farOf(pick);
  const far = pick.kind === "many" || pick.kind === "unknown" || away !== undefined;
  const stale = away?.stale === true;
  const key = `${project}/${slug}`;
  const ask = useRun(askRetire);
  const askHalt = useRun(askStop);
  const start = useRun(startFromMenu);

  return (
    <>
      <Commands
        look={look}
        lead={lead}
        far={far}
        many={pick.kind === "many"}
        busy={start.status === "pending" || stale}
        starting={start.status === "pending"}
        stopping={stale}
        onStart={() => start.run({ input: { project, slug } })}
        onStop={() => askHalt.run({ input: key })}
        onRetire={() => ask.run({ input: key })}
      />
      <SleepHint lead={lead} look={look} />
    </>
  );
}

/**
 * Stop's question: the lead's turn ends, its chat stays; Keep (in focus) or Stop. A lead gone while it was open (`agent`
 * ""): it says so, and only Keep.
 */
function StopQuestion(props: { project: string; slug: string; agent: string; onYes: () => void }) {
  if (!props.agent) {
    return (
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>No lead to stop</AlertDialogTitle>
          <AlertDialogDescription>
            {props.project}/{props.slug} has no lead now, so nothing stops.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep</AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    );
  }

  return (
    <AlertDialogContent size="sm">
      <AlertDialogHeader>
        <AlertDialogTitle>
          Stop the lead of {props.project}/{props.slug}?
        </AlertDialogTitle>
        <AlertDialogDescription>
          It stops the turn it is on now. Its chat and its work so far stay; a message starts it
          again.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Keep</AlertDialogCancel>
        <AlertDialogCancel variant="danger" onClick={props.onYes}>
          Stop
        </AlertDialogCancel>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}

/**
 * The foot's questions, outside its menu (it shuts as an item runs; Base UI opens a dialog from a menu this way): stop
 * the lead's turn, or retire. Each asks first, with Keep in focus; shut, the question is put away (askFoot).
 */
function FootAsks(props: {
  project: string;
  slug: string;
  agent: string;
  working: boolean;
  onStop: () => void;
  onRetire: () => void;
}) {
  const key = `${props.project}/${props.slug}`;
  const asked = useData(footAsked, (now) => (now.key === key ? now.ask : ""));
  const ask = useRun(askFoot);
  return (
    <>
      <AlertDialog
        open={asked === "stop"}
        onOpenChange={(open) => (open ? undefined : ask.run({ input: { ask: "", key: "" } }))}
      >
        <StopQuestion
          project={props.project}
          slug={props.slug}
          agent={props.agent}
          onYes={props.onStop}
        />
      </AlertDialog>
      <AlertDialog
        open={asked === "retire"}
        onOpenChange={(open) => (open ? undefined : ask.run({ input: { ask: "", key: "" } }))}
      >
        <RetireQuestion
          project={props.project}
          slug={props.slug}
          working={props.working}
          onYes={props.onRetire}
        />
      </AlertDialog>
    </>
  );
}

/**
 * The foot's one menu button (as GitHub's and Vercel's actions menus): the theme's default size, 32 px; on a phone it
 * keeps 32 px drawn, room round it in the 40 px header row, and a 40 px tap area (as the theme's icon size). It opens the commands over the foot; a pick runs only from the open menu, and one that cannot be undone asks first (FootAsks). While a command
 * runs (the menu has shut by then), it spins and says it is busy, so the human does not pick again.
 */
function FootMenu({
  busy,
  children,
  remote,
}: {
  busy: boolean;
  children: ReactNode;
  remote: boolean;
}) {
  const read = useRun(readProjects);
  const state = useData(projectList, (list) => list.state);
  const opened = (open: boolean) => {
    if (open && remote && (state === "idle" || state === "failed")) read.run({ input: {} });
  };
  return (
    <DropdownMenu onOpenChange={opened}>
      <DropdownMenuTrigger
        aria-busy={busy || undefined}
        render={
          <Button
            variant="plain"
            className="shrink-0 max-sm:relative max-sm:h-8 max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:top-1/2 max-sm:after:h-10 max-sm:after:-translate-y-1/2"
          />
        }
      >
        Actions
        {busy ? <Spinner /> : <ChevronDown />}
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="end" className="min-w-48">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * What a command said, under the header's line, over the page: a stop that failed, or what a start or retire said. Its
 * × puts it away, so it covers nothing for long.
 */
function SaidBoxes(props: {
  /** the stops of a turn (the lead's, the doer's): each that failed says so, in its own box */
  stopped: readonly ({ kind: string; error?: string } | undefined)[];
  /** each command's last word (retire, start): one box each, so one put away hides no other */
  ran: readonly (Ran | undefined)[];
  /** what each box's × runs, the stops' first: it clears that word only, so a retry's word shows again */
  onPut: readonly (() => void)[];
}) {
  return (
    <div className="absolute top-full right-0 z-30 mt-1 flex max-h-[calc(100dvh-4rem)] flex-col items-end gap-1 overflow-y-auto empty:hidden">
      {props.stopped.map((one, at) =>
        one?.kind === "failed" ? (
          <SaidBox key={`stop ${at}`} onPut={props.onPut[at]}>
            <FootSaid stopped={one} ran={undefined} />
          </SaidBox>
        ) : null,
      )}
      {props.ran.map((one, at) =>
        one ? (
          <SaidBox key={at} onPut={props.onPut[props.stopped.length + at]}>
            <FootSaid stopped={undefined} ran={one} />
          </SaidBox>
        ) : null,
      )}
    </div>
  );
}

/** One said box, with its × (SaidBoxes). */
function SaidBox({ children, onPut }: { children: ReactNode; onPut?: () => void }) {
  return (
    <div
      data-admin-said
      className="flex w-max max-w-80 items-start gap-2 rounded-md border bg-popover py-1.5 pr-1.5 pl-2.5 shadow-md"
    >
      <div className="flex min-w-0 flex-col gap-1">{children}</div>
      <button
        type="button"
        aria-label="Put away"
        onClick={onPut}
        className="grid size-5 shrink-0 place-items-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}

/** Under the foot's line: a stop that failed, and what a command said. */
function FootSaid(props: {
  stopped: { kind: string; error?: string } | undefined;
  ran: Ran | undefined;
}) {
  return (
    <>
      {props.stopped?.kind === "failed" ? (
        <span className="text-xs text-destructive">Not stopped: {props.stopped.error}</span>
      ) : null}
      <SaidLine ran={props.ran} />
    </>
  );
}

/**
 * The header line's word: it gives way first, for the mission's name; on a phone it is in the menu alone, but a retire
 * that runs has no menu, so its word stays.
 */
function HeadWord(props: {
  menu?: boolean;
  retiring: boolean;
  far: LeadAt | undefined;
  status: string;
  /** its server was switched off for good: said in the menu alone, as the page says it already */
  off: string;
}) {
  if (props.off && !props.menu) return null;
  if (!props.retiring && !props.far && ["running", "idle"].includes(props.status)) return null;
  if (props.menu) {
    return (
      <div data-admin-word className="flex max-w-64 px-2.5 py-1.5 [&_*]:whitespace-normal">
        <FootWord {...props} />
      </div>
    );
  }
  return (
    <span className={cn("flex max-w-56 min-w-0", !props.retiring && "max-sm:hidden")}>
      <FootWord {...props} />
    </span>
  );
}

/** The foot's line: how the lead is, and its one menu of commands, busy while one runs. */
function FootLine(props: {
  move: ReactNode;
  lead: { id: string; status: string } | undefined;
  /** its lead runs on a linked host: said with the host, and no second one starts here */
  far: LeadAt | undefined;
  /** a retire runs and its lead is archived already: said so, and no menu */
  retiring: boolean;
  /** its lead is not known now (leadOf): said so, and no Start */
  unknown: boolean;
  /** its server was switched off for good: the words that say so (far.ts); "" while it is on */
  off: string;
  busy: boolean;
  starting: boolean;
  stopping: boolean;
  onStart: () => void;
  onStop: () => void;
  onRetire: () => void;
  /** an asleep lead's word, at the top of the menu (the header has no room for a second line), and Show the lead */
  asleep?: ReactNode;
  /** the Doer group, under the lead's commands (doer-controls) */
  doer?: ReactNode;
}) {
  const status = props.unknown ? "unknown" : (props.lead?.status ?? "");

  const word = { retiring: props.retiring, far: props.far, status, off: props.off };

  return (
    <div
      data-admin-lead
      data-lead-status={status}
      data-far-lead={props.far?.server}
      className="flex min-w-0 items-center gap-3 max-sm:gap-2"
    >
      <HeadWord {...word} />
      {/* a retire that runs: nothing to do here until it ends */}
      {props.retiring ? null : (
        <FootMenu busy={props.busy || props.stopping} remote={Boolean(props.far)}>
          {/* the lead's word whole: the header's line may cut it (a far host out of reach says why here) */}
          <HeadWord {...word} menu />
          {props.asleep}
          <Commands
            look={{ kind: "foot" }}
            {...props}
            far={props.far !== undefined || props.unknown}
          />
          {props.move}
          {props.doer}
        </FootMenu>
      )}
    </div>
  );
}

/** The foot's word: a retire that runs; a lead on a linked host, with its host; else the lead's state here. */
function FootWord(props: {
  retiring: boolean;
  far: LeadAt | undefined;
  status: string;
  off: string;
}) {
  if (props.retiring) return <LeadWord status="retiring" />;
  if (props.off) return <span className="text-sm text-muted-foreground">{props.off}</span>;

  return props.far ? <FarWord lead={props.far} /> : <LeadWord status={props.status} />;
}

/**
 * The foot's hold on its question, one ref for each mission (so a draw again keeps it, and React lets it go only when
 * the foot leaves the mission): as it goes, the mission's open question is put away (forgetFoot), so it does not open
 * again on the way back. Latent: a Suspense above the foot that hides it again (a fallback over shown content) lets
 * the ref go too, so an open question would be put away then as well.
 */
const footHold = resource({
  label: "board.footHold",
  depends: { forget: forgetFoot },
  factory: ({ forget }) => {
    const refs = new Map<string, (node: HTMLElement | null) => () => void>();
    return {
      of: (key: string) => {
        const known = refs.get(key);
        if (known) return known;

        const hold = () => () => void forget.run({ input: key });
        refs.set(key, hold);
        return hold;
      },
    };
  },
});

type LeadOne = { lead: { id: string } | undefined };

/** Shows the lead what the human sees now (src/paseo/show.ts); no lead: nobody to show it to. */
function ShowItem({ lead, onShow }: LeadOne & { onShow: (agent: string) => void }) {
  return lead ? (
    <Control look={{ kind: "foot" }} disabled={false} onClick={() => onShow(lead.id)}>
      <Eye />
      Show the lead
    </Control>
  ) : null;
}

/** What is about to be shown to the lead: outside the menu, which has shut by then. */
function LeadShown({ lead }: LeadOne) {
  return lead ? <ShowDialog agent={lead.id} /> : null;
}

/**
 * The brief's foot (the human, 12-15: "the footer is very squeezed. Those buttons should be combined to one with
 * selectable options"): how the lead is, in its words, and one menu of what to do with it, on one line. Its
 * commands run here, so what they said shows under the line once the menu has shut.
 */
export function LeadAdmin({ project, slug }: { project: string; slug: string }) {
  const leads = useResource(leadOf);
  const farLeads = useData(bridge.live.farLeads.where({}));
  const reach = useData(bridge.live.reach);
  // a mission whose ledger names a host: its lead is not known while that host is not read (bugee xr2 item 8), nor
  // while its ledger is not read (null)
  const hosts = useData(bridge.live.farReach);
  const mission = useData(board.live.missions.of({ project, slug }));
  const host = mission ? mission.host : null;
  const pick = useData(
    agents,
    (list) => leads.of({ project, slug, agents: list, far: farLeads, reach, host, hosts }),
    leads.same,
  );
  // its one lead, here or on a linked host (bugee xr2 item 5: a far lead stops and retires from here too)
  const lead = leads.agentOf(pick);
  const far = leads.farOf(pick);
  const selected = () =>
    host && (hosts[host] ?? Object.values(hosts).find((one) => one.server === host));
  const available = () => {
    const target = selected();
    return (
      target &&
      target.reach === "on" &&
      far &&
      !far.stale &&
      far.server === target.server &&
      reach === "on"
    );
  };
  const off = useResource(offSaid)(hosts, host);
  const enabled = useData(projectList, (list) => list.farDoer);
  const disabledHost = () => {
    const remote = host || far?.host;
    return remote && !enabled ? remote : undefined;
  };
  const doerHost = () => {
    if (host === null) return "The mission is not read yet.";
    if (off) return off;
    const disabled = disabledHost();
    if (disabled) {
      return "The lead runs on " + disabled + ": mission doer runs a doer at home only for now.";
    }
    if (pick.kind === "many") return "More than one lead is listed.";
    if (!host) return far ? "The lead runs on another server. Waiting for its ledger." : "";

    if (!available()) return "The lead runs on " + host + ". Its server is unavailable.";
    return "";
  };
  const doerTarget = () => ({
    off: doerHost(),
    lead: lead?.id,
    server: far?.server,
  });
  const target = doerTarget();
  const key = `${project}/${slug}`;
  const held = useData(retiring, (now) => now[key]?.lead ?? "");
  const ask = useRun(askFoot);
  const life = useRun(board.api["mission.run"]);
  const retire = useRun(retireMission);
  const halt = useRun(stop);
  const show = useRun(takeShown);
  const hold = useResource(footHold);
  // the doer's commands (doer-controls): mission doer as the human, and a stop of its turn
  const doerRun = useRun(doerCommand);
  const doerHalt = useRun(stop);
  const runDoer = (ask: DoerAsk) =>
    doerRun.run({ input: { request: { project, slug, ...ask }, server: target.server } });
  // the questions' commands (DoerAsks) wait for what it said: Start lets its kept brief go only on code 0; a throw
  // shows in its said box, as with run, and keeps the brief
  const askDoer = (ask: DoerAsk) =>
    doerRun
      .runAsync({
        input: { request: { project, slug, ...ask }, server: target.server, lead: target.lead },
      })
      .catch((error: unknown) => ({ kind: "failed", why: String(error) }) as const);

  const working = lead?.status === "running";
  // a host out of reach: its lead cannot be told anything now
  const busy =
    [life.status, retire.status, doerRun.status].includes("pending") || Boolean(far?.stale);
  // in the mission's header (pair-phone, the human 12-22: "kill that footer ... administrative button to header area"):
  // the lead's word and Actions on the header's line; what a command said drops under it, over the page
  return (
    <div className="relative flex min-w-0 items-center">
      <span hidden ref={hold.of(key)} />
      <LeadShown lead={lead} />
      <FootLine
        move={<MoveEntry project={project} slug={slug} foot />}
        lead={lead}
        far={far}
        unknown={pick.kind === "unknown"}
        off={off}
        retiring={leads.heldOver(pick, held)}
        busy={busy}
        starting={life.status === "pending"}
        stopping={halt.status === "pending"}
        onStart={() => life.run({ input: { project, slug, goal: "", command: "start" } })}
        onStop={() => ask.run({ input: { ask: "stop", key } })}
        onRetire={() => ask.run({ input: { ask: "retire", key } })}
        asleep={
          <>
            <div className="max-w-64 px-2.5 py-1.5 empty:hidden">
              <SleepHint lead={lead} look={{ kind: "foot" }} />
            </div>
            <ShowItem lead={lead} onShow={(agent) => show.run({ input: { agent } })} />
          </>
        }
        doer={
          <DoerItems
            project={project}
            slug={slug}
            {...target}
            busy={busy}
            onRun={runDoer}
            onHalt={(agent) => doerHalt.run({ input: { agent } })}
          />
        }
      />
      {/* each result its own box, keyed by it: one put away stays away, and a new one shows */}
      <SaidBoxes
        stopped={[halt.data, doerHalt.data]}
        ran={[retire.data, life.data, doerRun.data]}
        onPut={[halt.reset, doerHalt.reset, retire.reset, life.reset, doerRun.reset]}
      />
      <DoerAsks
        project={project}
        slug={slug}
        lead={lead}
        off={target.off}
        host={far?.host}
        onRun={askDoer}
      />
      <FootAsks
        project={project}
        slug={slug}
        agent={lead?.id ?? ""}
        working={working}
        onStop={() => halt.run({ input: { agent: lead?.id ?? "", server: far?.server ?? "" } })}
        onRetire={() => retire.run({ input: { project, slug } })}
      />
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
      className="flex flex-col gap-2 text-xs"
    >
      <div className="flex min-h-6 flex-wrap items-center gap-x-1.5 gap-y-1">
        <h3 className="text-muted-foreground">Worktree</h3>
        <span className="text-foreground">
          {/* A function, not a string: replace reads $' $` $& in a string as patterns, and a branch may hold them. */}
          {worktreeHints[state].replace("{branch}", () => branch)}
        </span>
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
        {/* its branch, to check out or push from a terminal */}
        {state === "none" ? null : <CopyButton label="Copy branch" text={() => branch} />}
      </div>
      {life.data ? <Said ran={life.data} /> : null}
    </section>
  );
}

// A new project: its form loads when the dialog opens, not at start.
const NewProject = lazy(() => import("./new-project").then((m) => ({ default: m.NewProject })));

/**
 * The project of a new mission: each one of the mission config file and each one with missions; one just made in
 * the dialog is picked. The draft keeps a selection even before the board lists it.
 */
function ProjectField({ onPick }: { onPick: (name: string) => void }) {
  const lines = useData(listed({}));
  const list = useData(projectList);
  const picked = useData(newDraft, (d) => d.project);
  const open = useData(newOpen);
  const edit = useRun(editDraft);
  const withMissions = (lines.split("\n")[1] ?? "").split(" ");
  // the + of a project picks one the menu lists: it is there before the board reaches this tab
  const projects = [...new Set([...withMissions, ...list.names, picked])]
    .filter((one) => one !== "")
    .sort();

  return (
    <label className="flex flex-col gap-1.5 text-sm">
      Project
      <select
        name="project"
        required
        value={picked}
        ref={(node) => {
          if (node && open && !picked && projects[0]) edit.run({ input: { project: projects[0] } });
        }}
        onChange={(event) => onPick(event.currentTarget.value)}
      >
        {projects.map((one) => (
          <option key={one} value={one}>
            {one}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * The goal; for a scratch chat (src/chats/scratch-move.ts), its name to start from, a line that its lead gets the chat,
 * and the chat's id with the form (hand-over.ts).
 */
function GoalField() {
  const { from, goal } = useData(newDraft);
  const title = useData(agents, (list) => list.find((one) => one.id === from)?.title ?? "");
  const edit = useRun(editDraft);

  return (
    <>
      {from ? (
        <p className="text-xs text-muted-foreground">
          From the scratch chat “{title || from}”: its lead gets the chat, and the scratch chat is
          archived.
        </p>
      ) : null}
      <input type="hidden" name="from" value={from} />
      <label className="flex flex-col gap-1.5 text-sm">
        Goal
        <Textarea
          key={from}
          name="goal"
          required
          rows={3}
          maxLength={goalMax}
          value={goal}
          onChange={(event) => edit.run({ input: { goal: event.currentTarget.value } })}
          placeholder="What it is for, in a line"
        />
      </label>
    </>
  );
}

/** How a new mission runs and where it works (new-new); the first of each is picked: until done, in a worktree. */
const choices = [
  {
    name: "runs",
    label: "Runs",
    options: [
      ["done", "Until done"],
      ["long", "Long run"],
    ],
  },
  {
    name: "where",
    label: "Where",
    options: [
      ["worktree", "Worktree"],
      ["main", "Main checkout"],
    ],
  },
] as const;

/** One choice of a new mission: its options, side by side. */
function Choice({ name, label, options }: (typeof choices)[number]) {
  const automatic = useData(newDraft, (d) => d.host === leastBusy);
  const field = name === "where" ? "main" : "long";
  const second = useData(newDraft, (d) => d[field]);
  const edit = useRun(editDraft);
  return (
    <fieldset className="group/choice flex flex-col gap-1.5 text-sm">
      <legend className="mb-1">{label}</legend>
      <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1 text-sm text-foreground">
        {options.map(([value, words], at) => (
          <label
            key={value}
            className="flex min-h-7 cursor-pointer items-center justify-center rounded-sm px-1 text-center text-xs has-checked:bg-background has-checked:font-medium has-checked:shadow-sm has-focus-visible:inset-ring has-focus-visible:inset-ring-current"
          >
            <input
              type="radio"
              name={name}
              value={value}
              checked={at === (second ? 1 : 0)}
              onChange={() => edit.run({ input: { [field]: at === 1 } })}
              className="sr-only"
            />
            {words}
          </label>
        ))}
      </div>
      {name === "where" && automatic ? (
        <p className="hidden text-xs text-muted-foreground group-has-[[value=main]:checked]/choice:block">
          Main checkout always runs at Home.
        </p>
      ) : null}
    </fieldset>
  );
}

function DoerPart() {
  const enabled = useData(projectList, (list) => list.farDoer);
  const draft = useData(newDraft);
  const { host } = draft;

  const engines = useData(enginesDefaults);
  const read = useRun(readEngines);
  // once as it shows: a ref made each render would read again at each one, and each read renders it again
  const seen = useCallback(
    (node: HTMLElement | null) => {
      if (node) read.run({ input: { automatic: true } });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once a showing
    [],
  );
  return (
    <fieldset data-new-doer ref={seen} className="flex flex-col gap-2 border-t pt-4 text-sm">
      <legend className="float-left mb-1">Doer</legend>
      {host && !enabled ? (
        <p data-doer-off className="clear-left text-xs text-muted-foreground">
          This server cannot start a doer. Choose Home.
        </p>
      ) : (
        <div className="clear-left grid gap-3 sm:grid-cols-3">
          <DoerFields
            key={host}
            mission="new"
            draft={draft}
            provider={host === leastBusy || engines.kind !== "read" ? "" : engines.lead.provider}
            server={host && host !== leastBusy ? host : undefined}
            cwd=""
          />
        </div>
      )}
    </fieldset>
  );
}

/** What each step of a new mission says: waiting on it, and when it is slow. */
const stepWords: Readonly<Record<MakeStep, { name: string; slow: string }>> = {
  new: { name: "mission new makes it and starts its lead", slow: "" },
  lead: {
    name: "Its lead is in Paseo",
    slow: `Paseo has not listed its lead after ${slowMs / 1000} s. It may still be starting.`,
  },
  doer: { name: "mission doer starts its doer, and its lead hears of it", slow: "" },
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
function StepLine(props: {
  step: MakeStep;
  name: string;
  state: StepState;
  since: number;
  took?: number;
}) {
  const { step, name, state, took } = props;
  return (
    <li data-step={step} data-state={state} className="flex items-center gap-2">
      {stepLooks[state].mark}
      <span className={cn("min-w-0 flex-1", stepLooks[state].words)}>{name}</span>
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
function SlowWait({
  project,
  slug,
  words,
  board,
}: {
  board: boolean;
  project: string;
  slug: string;
  words: string;
}) {
  const anyway = useRun(openAnyway);
  return (
    <div data-slow className="flex flex-col gap-2 text-xs text-muted-foreground">
      <p>{words}</p>
      {board ? (
        <Button
          size="sm"
          variant="plain"
          className="self-start"
          onClick={() => anyway.run({ input: { project, slug } })}
        >
          Open anyway
        </Button>
      ) : null}
    </div>
  );
}

/** The steps in order: each before the one it is on done, each after it later. */
function StepList({ now }: { now: Making }) {
  const steps = makeSteps;
  const here = now.step === "ready" ? steps.length : steps.indexOf(now.step);
  const stuck = now.failed ? "failed" : "waiting";
  return (
    <ol aria-label="Making the mission" className="flex flex-col gap-1.5 text-sm">
      {steps.map((step, at) => (
        <StepLine
          key={step}
          step={step}
          // contract v1: the mission's page shows how far that doer is
          name={
            step === "doer" && now.owner === "mission"
              ? "Mission starts its doer, and tells its lead"
              : stepWords[step].name
          }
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
  const away = useRun(freshNew);
  const anyway = useRun(openAnyway);
  return (
    <>
      {now.said ? <Said ran={now.said} /> : null}
      {/* The mission and lead exist even when the doer handoff is incomplete. */}
      {now.step === "doer" && now.finish && !now.finish.check ? (
        <Button
          type="button"
          size="sm"
          className="self-start"
          onClick={() => anyway.run({ input: { project: now.project, slug: now.slug } })}
        >
          Open the mission
        </Button>
      ) : null}
      <Button
        size="sm"
        type="button"
        variant="plain"
        className="self-start"
        onClick={() => away.run({ input: { discard: { project: now.project, slug: now.slug } } })}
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
  const slow = now.step === "new" ? "" : stepWords[now.step].slow;
  return (
    <>
      {now.slow && slow ? (
        <SlowWait board={now.step === "board"} project={now.project} slug={now.slug} words={slow} />
      ) : null}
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
 * shows each step (MakingSteps) and opens its chat when ready. Closing the dialog leaves the draft intact.
 */
export function NewMission() {
  const life = useRun(newMission);
  const refresh = useRun(loadHosts);
  const read = useRun(readProjects);
  const open = useData(newOpen);
  const set = useRun(setNewOpen);
  const draft = useData(newDraft);
  const edit = useRun(editDraft);
  const selected = draft.host;
  const machine = useRun(checkMachine);
  const slow = useData(machineWait, (one) => selected !== "" && one.slow);
  const look = (project: string, host: string, again = false) => {
    if (!project || host === leastBusy) return machine.reset();
    machine.run({ input: { project, host, again } });
  };
  // useRun publishes only the latest check. A fresh draft must match it too.
  const result = () => {
    const current = machine.variables?.input;
    if (current?.host !== selected || current.project !== draft.project) return;
    if (machine.isPending) return slow ? ("slow" as const) : ("checking" as const);
    if (machine.isError) return "unanswered" as const;
    return machine.data;
  };
  const ready = result();
  const blocked = () => selected !== "" && Array.isArray(ready) && ready.length > 0;

  const automatic = useData(projectList, (list) => (list.least ? leastBusy : undefined));
  const farDoer = useData(projectList, (list) => list.farDoer);
  const engines = useData(enginesDefaults);
  const offline = useData(
    hostList,
    ({ hosts }) =>
      selected !== "" &&
      selected !== automatic &&
      !hosts.some(
        (one) => one.serverId === selected && one.status === "online" && one.enabled !== false,
      ),
  );
  const unavailable = () => offline || (selected !== "" && !farDoer);
  // a create on its way: no second Start, and no reset when the dialog opens again
  const going = useData(making, (now) => now !== null && now.step !== "ready" && !now.failed);
  const check = useRun(checkLead);
  const pick = useData(making, (now) =>
    now?.finish || (now?.step === "new" && !now.failed) ? undefined : now?.pick,
  );
  const destination = () =>
    pick?.name
      ? "Lead on " + pick.name
      : (pick?.server ?? (pick?.home ? "Home" : "Least busy server"));
  const uncertain = useData(making, (now) =>
    Boolean(now?.deliveryFailed || (now?.pick && now.step === "new" && now.failed)),
  );
  const retry = useRun(resumeDoer);
  const pending = useData(making, (now) => now?.finish);
  const action = useData(making, (now) => {
    if (now?.pick && !now.finish) return "Check lead";
    if (!now?.finish) return "Start";
    if (now.finish.id) return "Retry notification";
    return now.finish.check ? "Check doer" : "Retry doer";
  });
  const busy =
    going || check.status === "pending" || life.status === "pending" || retry.status === "pending";

  const label = () => (action === "Start" && blocked() ? "Check again" : action);
  const disabled = () =>
    uncertain ||
    (!pick && !pending && (unavailable() || (selected !== "" && ready === "checking")));
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        set.run({ input: next });
        if (!next || busy) return;
        life.reset();
        refresh.run({ input: {} });
        read.run({ input: {} });
      }}
    >
      <Tip label="New mission" keys="create">
        <DialogTrigger
          render={
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="New mission"
              className="max-sm:h-11 max-sm:w-full"
            />
          }
        >
          <Plus />
          <span className="sm:hidden">New mission</span>
        </DialogTrigger>
      </Tip>
      <CreateDialog
        form="new-mission"
        title="New mission"
        description="A lead will draft the mission page and ask you to review it."
        disabled={disabled()}
        action={label()}
        busy={busy}
      >
        {pick ? (
          <form
            id="new-mission"
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy && !uncertain) {
                check.run({ input: { project: pick.project, slug: pick.slug } });
              }
            }}
          >
            <p className="font-medium">
              {pick.project}/{pick.slug}
            </p>
            <p
              data-submitted-goal
              className="max-h-24 overflow-auto whitespace-pre-wrap select-text"
            >
              {pick.goal}
            </p>
            <p role="status">{destination()}</p>
            {uncertain ? (
              <p>
                Close and check the menu before trying again. Choose “Put it away” to start a new
                mission.
              </p>
            ) : null}
            <MakingSteps />
          </form>
        ) : pending ? (
          <form
            id="new-mission"
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy) retry.run({ input: { project: pending.project, slug: pending.slug } });
            }}
          >
            <p className="text-sm font-medium">
              {pending.project}/{pending.slug}
            </p>
            <MakingSteps />
          </form>
        ) : (
          <>
            <Suspense fallback={null}>
              <NewProject />
            </Suspense>
            <form
              id="new-mission"
              noValidate={blocked()}
              className="flex flex-col gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (busy || disabled() || !draft.project) return;
                if (blocked()) return look(draft.project, selected, true);

                const { project, slug, goal, long, main, host, from, model, effort, mode } = draft;
                const picks = () => {
                  if (host === leastBusy || engines.kind !== "read") {
                    return { provider: "", model: "", effort: "", mode };
                  }
                  return { provider: engines.lead.provider, model, effort, mode };
                };
                machine.reset();
                life.run({
                  input: {
                    project,
                    slug: slug.trim(),
                    goal: goal.trim(),
                    long,
                    main,
                    ...(host === leastBusy ? { least: true } : { host: host || undefined }),
                    from: from || undefined,
                    doer: picks(),
                  },
                });
              }}
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <ProjectField
                  onPick={(project) => {
                    edit.run({ input: { project } });
                    look(project, selected);
                  }}
                />
                <ServerField
                  automatic={automatic}
                  initial={selected}
                  onPick={(host) => {
                    edit.run({ input: { host } });
                    look(draft.project, host);
                  }}
                />
              </div>
              <MachineNotice host={selected} ready={ready} />
              <label className="flex flex-col gap-1.5 text-sm">
                Slug
                <Input
                  name="slug"
                  required
                  value={draft.slug}
                  onChange={(event) => edit.run({ input: { slug: event.currentTarget.value } })}
                  pattern="[a-z0-9][a-z0-9._\-]{0,63}"
                  placeholder="short-name"
                  autoComplete="off"
                  autoCapitalize="none"
                />
              </label>
              <GoalField />
              <div className="grid gap-4 border-t pt-4 sm:grid-cols-2">
                {choices.map((one) => (
                  <Choice key={one.name} {...one} />
                ))}
              </div>
              <DoerPart />
              <MakingSteps />
            </form>
          </>
        )}
      </CreateDialog>
    </Dialog>
  );
}
