import { Link } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";
import { cn } from "cn";
import { Plus } from "lucide-react";
import { lazy, Suspense } from "react";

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
import { Tip } from "@/components/tip";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { agents } from "@/paseo/chat";

import { goalMax, type Page, type Ran } from "./contract";
import { board } from "./index";
import { order } from "./list";
import { newMission } from "./new-mission";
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

/** A word on the lead, by its state in Paseo ("" for none). */
const leadHints: Record<string, string> = {
  "": "No lead runs. A new one reads the handoff.",
  running: "Its lead works now: it stops its turn first.",
};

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
  const label = props.working ? "Stop and retire" : "Retire";
  return (
    <AlertDialog>
      <AlertDialogTrigger render={<Button size="sm" variant="plain" disabled={props.disabled} />}>
        {label}
      </AlertDialogTrigger>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {label} {props.project}/{props.slug}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            {props.working ? "Its lead stops its turn first. " : ""}Its lead is archived, its open
            streams are parked and its claims are freed. A new lead can start again any time; it
            reads the handoff.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep</AlertDialogCancel>
          <AlertDialogCancel variant="danger" onClick={props.onYes}>
            {label}
          </AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The mission's lead: start one when none runs; retire the mission any time, its lead stopped first if it works. */
export function LeadActions({ project, slug }: { project: string; slug: string }) {
  const lead = useData(
    agents,
    (list) =>
      list.find(
        (agent) =>
          agent.labels.role === "lead" &&
          agent.labels.project === project &&
          agent.labels.mission === slug &&
          agent.status !== "closed",
      )?.status ?? "",
  );
  const life = useRun(board.api["mission.run"]);
  const retire = useRun(retireMission);

  const busy = life.status === "pending" || retire.status === "pending";
  const said = retire.data ?? life.data;
  return (
    <section aria-label="Lead" data-lead={`${project}/${slug}`} className="flex flex-col gap-2">
      <h3 className="text-xs text-muted-foreground">Lead</h3>
      <div className="flex items-center gap-3">
        {lead === "" ? (
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => life.run({ input: { project, slug, goal: "", command: "start" } })}
          >
            Start a lead
          </Button>
        ) : null}
        <Retire
          project={project}
          slug={slug}
          working={lead === "running"}
          disabled={busy}
          onYes={() => retire.run({ input: { project, slug } })}
        />
        {busy ? <Spinner /> : null}
        <span className="text-xs text-muted-foreground">{leadHints[lead]}</span>
      </div>
      {said ? <Said ran={said} /> : null}
    </section>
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
const NewProject = lazy(() => import("./new-project").then((m) => ({ default: m.NewProject })));

/**
 * The project of a new mission: each one of the mission config file and each one with missions; one just made in
 * the dialog is picked.
 */
function ProjectField() {
  const lines = useData(order({ project: "all" }));
  const list = useData(projectList);
  const withMissions = (lines.split("\n")[1] ?? "").split(" ");
  const projects = [...new Set([...withMissions, ...list.names])].filter((one) => one !== "").sort();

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

/**
 * A new mission: its project (or a new one: New project), a short slug and its goal. A lead starts on it, and its chat
 * is a tap away.
 */
export function NewMission() {
  const life = useRun(newMission);
  const read = useRun(readProjects);
  const made = life.data?.kind === "ran" && life.data.code === 0 ? life.data : null;

  return (
    <Dialog onOpenChange={(open) => open && read.run({ input: {} })}>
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
          {life.data ? <Said ran={life.data} /> : null}
          {made ? (
            <Button
              variant="primary"
              render={
                <Link to="/m/$project/$slug" params={{ project: made.project, slug: made.slug }} />
              }
            >
              Open {made.project}/{made.slug}
            </Button>
          ) : (
            <Button type="submit" variant="primary" disabled={life.status === "pending"}>
              {life.status === "pending" ? <Spinner /> : null}
              Start
            </Button>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
}
