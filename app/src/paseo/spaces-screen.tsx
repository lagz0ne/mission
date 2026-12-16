import { Link } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";
import { Check, FolderOpen, SquareTerminal, Tag } from "lucide-react";
import type { ReactNode } from "react";

import { Fact } from "@/components/fact";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { TopBar } from "@/shell/top-bar";

import { bridge } from "./bridge";
import { ChangesList } from "./changes-list";
import { CommitsList } from "./commits-list";
import type { Workspace } from "./contract";
import { Heading } from "./screens";
import { hues, labelSpace, spacesListed } from "./spaces";

// The Workspaces screen, as Paseo's sidebar lists them: by project, each with its state, branch, changes, pull request
// and labels; a lead's workspace opens its mission. A label menu gives and takes labels, and makes new ones.

/** A label's colour as a dot: Paseo's ten, each a Tailwind hue (whole class names, so Tailwind finds them). */
const swatch: Readonly<Record<string, string>> = {
  violet: "bg-violet-500",
  sky: "bg-sky-500",
  emerald: "bg-emerald-500",
  orange: "bg-orange-500",
  pink: "bg-pink-500",
  indigo: "bg-indigo-500",
  teal: "bg-teal-500",
  red: "bg-red-500",
  amber: "bg-amber-500",
  blue: "bg-blue-500",
};

/** A workspace's state, as Paseo sums up its agents: one at work, one that needs you, one that failed. */
const tones: Readonly<Record<string, string>> = {
  running: "bg-leg-now",
  attention: "bg-leg-ask",
  needs_input: "bg-leg-ask",
  failed: "bg-destructive",
};

/** Paseo's workspaces, by project, the newest change first as the screen opens; that order held while it stays open. */
export function WorkspacesScreen() {
  // nothing until the answer is in: an answer not read yet is no empty list; a fault keeps the rows it had
  const shown = useData(spacesListed({}));
  const projects = shown.kind === "loading" ? [] : shown.projects;
  const out = useData(bridge.live.reach, (state) => state === "out");
  return (
    <>
      <TopBar>
        <Heading>Workspaces</Heading>
      </TopBar>
      <div data-spaces={shown.kind} className="min-h-0 flex-1 overflow-auto pb-6">
        {out ? (
          <Alert className="mx-6 mt-4 w-auto max-sm:mx-4">
            <AlertDescription>Paseo is out of reach.</AlertDescription>
          </Alert>
        ) : null}
        {shown.kind === "ready" && !projects.length ? (
          <p className="px-6 py-8 text-sm text-muted-foreground max-sm:px-4">No workspaces yet.</p>
        ) : null}
        {shown.kind === "fault" && !projects.length ? (
          <p className="px-6 py-8 text-sm text-destructive max-sm:px-4">
            The workspaces did not load.
          </p>
        ) : null}
        {projects.map(({ name: project, rows }) => (
          <section key={project} aria-label={project}>
            <h2 className="px-6 pt-5 pb-1.5 text-xs font-medium text-muted-foreground max-sm:px-4">
              {project}
            </h2>
            <ul className="divide-y border-y bg-card">
              {rows.map((one) => (
                // drawn only near the view; until then it holds its content's height (a name and a line of facts,
                // 2.25rem), not the row's: its padding comes on top
                <li
                  key={one.id}
                  data-space={one.id}
                  className="flex items-center gap-3 px-6 py-2.5 [contain-intrinsic-size:auto_2.25rem] [content-visibility:auto] max-sm:px-4"
                >
                  <span
                    aria-label={one.status}
                    className={`size-2 shrink-0 rounded-full ${tones[one.status] ?? "bg-muted-foreground/40"}`}
                  />
                  <div className="min-w-0 flex-1">
                    <SpaceName space={one} />
                    <SpaceFacts space={one} line />
                  </div>
                  <FilesLink space={one} />
                  <TerminalsLink space={one} />
                  <LabelMenu space={one} />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}

/** The way to a workspace's files (files-screen.tsx). */
function FilesLink({ space }: { space: Workspace }) {
  return (
    <Link
      to="/workspaces/$space/files"
      params={{ space: space.id }}
      search={{ path: "", host: "" }}
      aria-label={`Files of ${space.name}`}
      data-tip="Files"
      className="grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      <FolderOpen className="size-4" />
    </Link>
  );
}

/** The way to a workspace's terminals (terminal-screen.tsx). */
function TerminalsLink({ space }: { space: Workspace }) {
  return (
    <Link
      to="/workspaces/$space/terminals"
      params={{ space: space.id }}
      aria-label={`Terminals of ${space.name}`}
      data-tip="Terminals"
      className="grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      <SquareTerminal className="size-4" />
    </Link>
  );
}

/**
 * The brief's facts (the human, 12-16: "compact the content ... inline with the overall theme"): one quiet inline group,
 * no card. First what the brief gives (how it runs), then the workspace a mission's lead works in (P2, the human 12-13:
 * "workspaces with their labels"): its branch, its lines, its pull request and its labels, its files, terminals and
 * label menu at the end of the line, its changes and commits folded under it. The newest, when there are several;
 * none and nothing given: nothing.
 */
export function MissionSpace({ project, slug, children }: { project: string; slug: string; children?: ReactNode }) {
  const key = `${project}/${slug}`;
  const space = [...useData(bridge.live.workspaces.where({}))]
    .filter((one) => one.mission === key)
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))[0];
  if (!space && !children) return null;

  return (
    <section
      aria-label="Facts"
      data-facts
      data-mission-space={space ? key : undefined}
      className="flex items-start gap-2 px-6 pt-4 max-sm:px-4"
    >
      <div className="min-w-0 flex-1">
        <dl className="flex min-h-6 flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          {children}
          {space ? <SpaceFactList space={space} /> : null}
        </dl>
        {space ? (
          <div className="flex flex-wrap gap-x-4 [&>*]:min-w-0 [&>[open]]:basis-full">
            <ChangesList dir={space.dir} />
            <CommitsList dir={space.dir} />
          </div>
        ) : null}
      </div>
      {space ? (
        <div className="-my-1 -mr-2 flex shrink-0">
          <FilesLink space={space} />
          <TerminalsLink space={space} />
          <LabelMenu space={space} />
        </div>
      ) : null}
    </section>
  );
}

/** A workspace's facts in the brief's group: its branch, its lines (or that it has changes), its pull request, labels. */
function SpaceFactList({ space }: { space: Workspace }) {
  const changed = space.additions + space.deletions > 0;
  return (
    <>
      {space.branch ? (
        <Fact label="Branch">
          <Branch name={space.branch} />
        </Fact>
      ) : null}
      {changed || space.dirty ? (
        <Fact label="Diff">
          <Lines space={space} />
        </Fact>
      ) : null}
      {space.pr ? (
        <Fact label="PR">
          <a href={space.pr.url} target="_blank" rel="noreferrer" title={space.pr.title} className="hover:underline">
            {space.pr.number === null ? "Open" : `#${space.pr.number}`}
          </a>
        </Fact>
      ) : null}
      {space.labels.length ? <Fact label="Labels">{space.labels.join(", ")}</Fact> : null}
    </>
  );
}

/** Its lines added and removed, in the leg colours; none counted yet: that it has changes. */
function Lines({ space }: { space: Workspace }) {
  if (space.additions + space.deletions === 0) return <>uncommitted</>;
  return (
    <span className="tabular-nums">
      <span className="text-leg-done">+{space.additions}</span>{" "}
      <span className="text-signal-text">−{space.deletions}</span>
    </span>
  );
}

/** Its name, a link to its mission when a lead works there; its pull request. */
function SpaceName({ space }: { space: Workspace }) {
  const [project = "", slug = ""] = (space.mission ?? "").split("/");
  return (
    <p className="flex items-baseline gap-2 text-sm">
      {project && slug ? (
        <Link
          to="/m/$project/$slug"
          params={{ project, slug }}
          className="truncate hover:underline"
        >
          {space.name}
        </Link>
      ) : (
        <span className="truncate">{space.name}</span>
      )}
      {space.pr ? (
        <a
          href={space.pr.url}
          target="_blank"
          rel="noreferrer"
          className="shrink-0 text-xs text-muted-foreground hover:text-foreground"
        >
          {space.pr.number === null ? "PR" : `#${space.pr.number}`}
        </a>
      ) : null}
    </p>
  );
}

/**
 * Its branch, its lines added and removed, whether it has changes, its labels. `line`: on one line of one height,
 * empty or full (a list's row holds that height before it draws): the branch shortens, what does not fit is cut.
 */
function SpaceFacts({ space, line = false }: { space: Workspace; line?: boolean }) {
  const changed = space.additions + space.deletions > 0;
  const flow = line ? "min-h-4 overflow-hidden" : "flex-wrap gap-y-1";
  // on one line the labels that do not fit are cut: its tip names them all
  const tip = line && space.labels.length ? `Labels: ${space.labels.join(", ")}` : undefined;
  return (
    <p title={tip} className={`flex items-center gap-x-2.5 text-xs text-muted-foreground ${flow}`}>
      <Branch name={space.branch} />
      {changed ? (
        <span className="shrink-0 tabular-nums">
          <span className="text-leg-done">+{space.additions}</span>{" "}
          <span className="text-signal-text">−{space.deletions}</span>
        </span>
      ) : null}
      {space.dirty && !changed ? <span className="shrink-0">changes</span> : null}
      {space.labels.map((name) => (
        <Chip key={name} name={name} />
      ))}
    </p>
  );
}

/**
 * Its branch, shortened on one line but never under six characters (a shorter name, its own width); its whole name in its
 * tip. None: nothing.
 */
function Branch({ name }: { name: string | null }) {
  if (!name) return null;

  return (
    <span
      title={name}
      style={{ minWidth: `${Math.min(6, name.length)}ch` }}
      className="truncate font-mono"
    >
      {name}
    </span>
  );
}

/** A label on a workspace: its colour and name. */
function Chip({ name }: { name: string }) {
  const color = useData(bridge.live.labels.where({ name }))[0]?.color ?? "";
  return (
    <span data-label={name} className="inline-flex shrink-0 items-center gap-1 text-foreground">
      <span className={`size-1.5 rounded-full ${swatch[color] ?? "bg-muted-foreground"}`} />
      {name}
    </span>
  );
}

/** Gives or takes a label at a tap; a new name, with a colour, makes a label and gives it. */
function LabelMenu({ space }: { space: Workspace }) {
  const all = [...useData(bridge.live.labels.where({}))].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const label = useRun(labelSpace);
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`Labels of ${space.name}`}
        className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground data-popup-open:bg-muted"
      >
        <Tag className="size-4" />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-60 gap-0.5 p-2 text-xs">
        {all.map((one) => (
          <button
            key={one.name}
            type="button"
            aria-pressed={space.labels.includes(one.name)}
            className="flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-left hover:bg-muted"
            onClick={() =>
              label.run({
                input: {
                  workspace: space.id,
                  name: one.name,
                  color: one.color,
                  assigned: !space.labels.includes(one.name),
                },
              })
            }
          >
            <span className={`size-2 rounded-full ${swatch[one.color] ?? "bg-muted-foreground"}`} />
            <span className="flex-1 truncate">{one.name}</span>
            {space.labels.includes(one.name) ? <Check className="size-3.5" /> : null}
          </button>
        ))}
        <form
          className="mt-1 flex flex-col gap-2 border-t pt-2"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            const typed = data.get("name");
            const name = typeof typed === "string" ? typed.trim() : "";
            if (!name) return;

            const color = hues.find((hue) => hue === data.get("color")) ?? "violet";
            form.reset();
            label.run({ input: { workspace: space.id, name, color, assigned: true } });
          }}
        >
          <input
            name="name"
            aria-label="New label"
            placeholder="New label"
            autoComplete="off"
            className="h-8 rounded-md border bg-transparent px-2 text-sm outline-none focus:border-ring sm:text-xs"
          />
          <div role="radiogroup" aria-label="Colour" className="flex flex-wrap gap-1.5 px-0.5">
            {hues.map((hue, at) => (
              <label key={hue} className="cursor-pointer">
                <input
                  type="radio"
                  name="color"
                  value={hue}
                  aria-label={hue}
                  defaultChecked={at === 0}
                  className="peer sr-only"
                />
                <span
                  className={`block size-5 rounded-full ${swatch[hue]} ring-offset-2 ring-offset-popover peer-checked:ring-2 peer-checked:ring-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-ring`}
                />
              </label>
            ))}
          </div>
          <button
            type="submit"
            className="h-8 cursor-pointer rounded-md bg-primary text-primary-foreground"
          >
            Add label
          </button>
        </form>
        {label.data?.kind === "failed" ? (
          <p className="px-2 pt-1 text-destructive">Not labelled: {label.data.error}</p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
