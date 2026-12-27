import { ContextMenu } from "@base-ui/react/context-menu";
import autoAnimate from "@formkit/auto-animate";
import { Link } from "@tanstack/react-router";
import { resource } from "@tinkered/core";
import { useData, useResource, useRun } from "@tinkered/react";
import { cn } from "cn";
import { Plus } from "lucide-react";
import { Fragment, useId, useRef, type DragEvent, type KeyboardEvent, type ReactNode } from "react";

import { freshNew } from "@/board/new-draft";
import {
  atWork,
  type Group,
  groupWaits,
  moveMission,
  moveProject,
  permissionWaits,
} from "@/board/order";
import { numberBox } from "@/components/number-box";
import { Tip } from "@/components/tip";
import { MoveEntry } from "@/paseo/move-entry";
import { menuRowTall } from "@/shell/menu-row";
import { selectedRow } from "@/shell/selected";
import { foldGroup, folded } from "@/shell/state";

import { ChatMark, chatSaid } from "./chat-mark";
import { projectChatState } from "./project-chat";

// The missions menu in groups by project, each mission at a place that stays (the human, 12-14: "Categorized the menu
// mission by project, static position and can change position"). As Slack's sidebar sections: a project's name over
// its missions; a drag moves a mission in its project, or a project among the projects (a line shows where it lands),
// and so does Alt+Shift+↑/↓ on a focused line or name. The server keeps the order (src/board/order.ts), every tab
// follows. A drop of a mission onto another project's line is refused: a mission belongs to its project.
// A project name opens its chat. Its context menu folds the group, keeping counts and the selected mission visible.
//
// A line is the menu's own row (`row`, an li with data-mission="<project>/<slug>"): its list listens for the drag
// and the keys of each line in it, so the row stays as the menu draws it. Its link is what the drag carries.

/**
 * The rows glide to their new place, so the menu does not jump (the human, 12-14: "sidebar should also be animated
 * when the item got update, so those won't be jittering"): a moved row slides, a new one fades in, a gone one fades
 * out, and a row that grows pushes the next ones smoothly. FormKit's auto-animate (FLIP on the Web Animations API,
 * transform and opacity only, so the compositor does it); 180 ms on the strong ease-in-out, as a move on the screen
 * wants; a phone set to reduce motion gets none. Each list once: the WeakSet keeps a list from being watched twice.
 * With it, what a drag or a key needs of a line: which it is, the half the pointer is over, and where it goes.
 */
const moves = resource({
  label: "chats.menu.moves",
  depends: {},
  factory: () => {
    const watched = new WeakSet<HTMLElement>();
    return {
      glide: (element: HTMLElement | null) => {
        if (!element || watched.has(element)) return;

        watched.add(element);
        autoAnimate(element, { duration: 180, easing: "cubic-bezier(0.77, 0, 0.175, 1)" });
      },
      /** The line an event is on, and its slug. */
      lineOf: (event: { target: EventTarget | null }) => {
        const line =
          event.target instanceof Element ? event.target.closest("[data-mission]") : null;
        return {
          line,
          slug: line?.getAttribute("data-mission")?.split("/").slice(1).join("/") ?? "",
        };
      },
      /** Marks the half of the line the pointer is over. */
      mark: (line: Element, event: DragEvent) => {
        const box = line.getBoundingClientRect();
        line.setAttribute(
          "data-drop",
          event.clientY < box.top + box.height / 2 ? "before" : "after",
        );
      },
      /** Where a slug goes, past `target` (after it, or before), in the full list without it. */
      place: (full: readonly string[], moved: string, target: string, after: boolean) =>
        full.filter((one) => one !== moved).indexOf(target) + Number(after),
    };
  },
});

/**
 * A project's head, the start of its area (the human, 12-14: "colored of primary to help separating areas"): its name
 * in primary on a faint primary band. As tall as a mission's line (menuRowTall), its line under it as a mission's is;
 * its name and its + fill it, each to that line too, so a tap anywhere on it, edge pixels and all, takes one of them.
 */
export const projectHead = `box-content flex ${menuRowTall} cursor-grab items-stretch border-b bg-primary/5 font-mono text-xs font-medium text-primary outline-none select-none active:cursor-grabbing`;

/**
 * A head's short red line (the human, 12-25: "more concrete simple line, just not taking the whole line"; of two
 * drafts, the short thick one): it lies on the head's grey bottom line, from the first letter of the name (px-4),
 * inside the head, so no head grows. Its length (w-10) and thickness (h-0.5) are here only. A name the keyboard is
 * on has its ring there instead.
 */
const headEdge =
  "relative after:pointer-events-none after:absolute after:bottom-0 after:left-4 after:h-0.5 after:w-10 after:bg-[color-mix(in_oklab,var(--signal)_70%,var(--border))] has-[a:focus-visible]:after:hidden";

/** Where a drop lands on a line, by the pointer's half: a line over it, or under it; the one carried, faded. */
const drops =
  "[&_[data-drop=before]]:shadow-[inset_0_2px_0_var(--color-primary)] [&_[data-drop=after]]:shadow-[inset_0_-2px_0_var(--color-primary)] [&_[data-dragging]]:opacity-40";

/**
 * One project's lines: a drag of a line onto another of its project, or Alt+Shift+↑/↓ on one, moves it. `shown`
 * are the lines in this list, `full` the project's whole order (older ones too), which a move counts in.
 */
function ProjectLines({
  id,
  shut,
  project,
  shown,
  full,
  row,
}: {
  id: string;
  shut: boolean;
  project: string;
  shown: readonly string[];
  full: readonly string[];
  row: (project: string, slug: string) => ReactNode;
}) {
  const move = useRun(moveMission);
  const kit = useResource(moves);
  const kind = `application/x-mission.${project}`;

  return (
    <ul
      id={id}
      ref={kit.glide}
      data-folded={shut ? "" : undefined}
      // the group's line closes it: its last row draws none, and folded (one row shows) none does, so no two lines meet
      className={`${drops} [&>li:last-child]:border-b-0 data-folded:[&>li]:border-b-0`}
      onDragStart={(event) => {
        const { line: on, slug } = kit.lineOf(event);
        if (!on) return;

        event.stopPropagation();
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(kind, slug);
        on.setAttribute("data-dragging", "");
      }}
      onDragEnd={(event) => kit.lineOf(event).line?.removeAttribute("data-dragging")}
      onDragOver={(event) => {
        const { line: on } = kit.lineOf(event);
        if (!on || !event.dataTransfer.types.includes(kind)) return;

        event.preventDefault();
        event.stopPropagation();
        kit.mark(on, event);
      }}
      onDragLeave={(event) => kit.lineOf(event).line?.removeAttribute("data-drop")}
      onDrop={(event) => {
        const { line: on, slug } = kit.lineOf(event);
        const moved = event.dataTransfer.getData(kind);
        const after = on?.getAttribute("data-drop") === "after";
        on?.removeAttribute("data-drop");
        if (!moved || !slug || moved === slug) return;

        event.preventDefault();
        event.stopPropagation();
        move.run({ input: { project, slug: moved, to: kit.place(full, moved, slug, after) } });
      }}
      onKeyDown={(event: KeyboardEvent) => {
        // A folded group has at most one visible mission.
        if (shut) return;
        const by = { ArrowUp: -1, ArrowDown: 1 }[event.key] ?? 0;
        if (!by || !event.altKey || !event.shiftKey) return;

        const { slug } = kit.lineOf(event);
        const at = shown.indexOf(slug);
        const next = at < 0 ? undefined : shown[at + by];
        if (!next) return;

        event.preventDefault();
        move.run({ input: { project, slug, to: kit.place(full, slug, next, by > 0) } });
      }}
    >
      {shown.map((slug) => (
        <Fragment key={slug}>{row(project, slug)}</Fragment>
      ))}
    </ul>
  );
}

/**
 * A new mission in this project (the human, 12-15, new-new: "instead of the mission count onto the project ... a +
 * button"): it picks the project, then opens the one New mission dialog as its own button does (as the key c does).
 * Quiet, as the count was: primary at 60%, full on hover. Neither a drag nor a key on it moves the project.
 */
function NewIn({ project }: { project: string }) {
  const pick = useRun(freshNew);
  const label = `New mission in ${project}`;
  return (
    <Tip label={label}>
      <button
        type="button"
        aria-label={label}
        draggable={false}
        // the head's height and its line, 40 px wide (a finger's), flush to the name: its mark is the small square inside
        className="group -mb-px grid w-10 shrink-0 cursor-pointer place-items-center text-primary/60 outline-none hover:text-primary"
        onDragStart={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onKeyDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          pick.run({ input: { project } });
          document.querySelector<HTMLElement>("button[aria-label='New mission']")?.click();
        }}
      >
        <span className="grid size-6 place-items-center rounded group-hover:bg-primary/10 group-focus-visible:ring-1 group-focus-visible:ring-primary">
          <Plus className="size-3.5" />
        </span>
      </button>
    </Tip>
  );
}

/** One count of the line under a project's name: its number in a small box, then its word. */
function Count({
  n,
  word,
  kind,
  quiet,
}: {
  n: number;
  word: string;
  kind: string;
  quiet: boolean;
}) {
  return (
    <span
      data-count={kind}
      data-zero={n === 0 ? "" : undefined}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 @max-[15rem]/project:gap-0.5",
        quiet && "opacity-50",
      )}
    >
      <span className={cn(numberBox, "h-3.5 min-w-3.5 px-[3px] text-[10px]")}>{n}</span>
      {word}
    </span>
  );
}

/**
 * The line under a project's name: its missions, how many are at work, how many wait on you. Small and muted, each
 * number in its box (numberBox); a zero of running or waiting stays in its place at half strength, so nothing moves as a
 * number changes. Waiting stays muted, as the approved picture has it: the mission's own name is red.
 */
function Counts({ missions, running, asks }: { missions: number; running: number; asks: number }) {
  return (
    <span
      aria-hidden="true"
      data-project-counts
      className="flex min-w-0 items-center gap-3 overflow-hidden font-sans text-xs font-normal whitespace-nowrap text-muted-foreground @max-[15rem]/project:-mr-3 @max-[15rem]/project:gap-1 @max-[15rem]/project:text-[11px]"
    >
      <Count
        n={missions}
        kind="missions"
        word={missions === 1 ? "mission" : "missions"}
        quiet={false}
      />
      <Count n={running} kind="running" word="running" quiet={running === 0} />
      <Count n={asks} kind="waiting" word="waiting" quiet={asks === 0} />
    </span>
  );
}

/** A project's name on its head: in the red, as a mission's, while its Project chat waits on a permission. */
function ProjectLabel({ project, waits }: { project: string; waits: boolean }) {
  return (
    <span
      data-chat-waits={waits ? "" : undefined}
      className={cn("min-w-0 truncate", waits && "text-signal-text")}
    >
      {project}
    </span>
  );
}

/** Only a fresh pointer press or Enter may activate the link after a hold or drag. */
function ProjectName({
  project,
  projects,
  lines,
  shut,
  count,
  running,
  asks,
  chatWaits,
  open,
}: {
  project: string;
  projects: readonly string[];
  lines: string;
  shut: boolean;
  count: number;
  running: number;
  asks: number;
  /** its Project chat waits on a permission (counted in asks) */
  chatWaits: boolean;
  open: (project: string) => void;
}) {
  const fold = useRun(foldGroup);
  // the Project chat's state from what the tab holds: drawing it never opens a chat, sends or asks the server
  const chat = useData(projectChatState({ project }));
  const link = useRef<HTMLAnchorElement>(null);
  const head = () => link.current?.closest("h3");
  const arm = () => head()?.removeAttribute("data-block-chat");
  const flip = () => fold.run({ input: { project, folded: !shut, projects: [...projects] } });
  // its name first, then its chat's state and its counts; a zero of running or waiting is not said, as it is faded
  const said = [
    `Project chat for ${project}`,
    chatWaits ? "Project chat waits on you" : chatSaid[chat],
    `${count} ${count === 1 ? "mission" : "missions"}`,
    running > 0 ? `${running} running` : "",
    asks > 0 ? `${asks} ${asks === 1 ? "waits" : "wait"} on you` : "",
  ]
    .filter((one) => one !== "")
    .join(", ");

  return (
    <ContextMenu.Root
      onOpenChange={(shown) => {
        if (shown) head()?.setAttribute("data-block-chat", "");
      }}
    >
      <ContextMenu.Trigger render={<span />} className="-mb-px flex min-w-0 flex-1">
        <Link
          ref={link}
          to="/m/$project/$slug"
          params={{ project, slug: "reporter" }}
          preload={false}
          draggable={false}
          data-project-chat={project}
          aria-expanded={!shut}
          aria-controls={lines}
          aria-label={said}
          aria-keyshortcuts="Shift+F10"
          className="@container/project flex min-w-0 flex-1 cursor-pointer flex-col justify-center gap-1.5 rounded-sm px-4 text-left no-underline outline-none [-webkit-touch-callout:none] focus-visible:inset-ring-1 focus-visible:inset-ring-primary active:cursor-grabbing"
          onPointerDown={arm}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              if (event.repeat) event.preventDefault();
              else arm();
            }
            if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
            event.preventDefault();
            const box = event.currentTarget.getBoundingClientRect();
            event.currentTarget.dispatchEvent(
              new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                clientX: box.left,
                clientY: box.bottom,
              }),
            );
          }}
          onClickCapture={(event) => {
            if (!head()?.hasAttribute("data-block-chat")) return;
            event.preventDefault();
            event.stopPropagation();
          }}
          onClick={(event) => {
            if (event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
              return;
            }
            open(project);
          }}
        >
          {/* its name and its chat's dot; under them its counts, open or folded (so a folded head says them once) */}
          <span className="flex min-w-0 items-center gap-[7px]">
            <ProjectLabel project={project} waits={chatWaits} />
            <ChatMark project={project} state={chat} />
          </span>
          <Counts missions={count} running={running} asks={asks} />
        </Link>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="z-50 outline-none">
          <ContextMenu.Popup
            aria-label={project}
            className="min-w-40 rounded-lg bg-popover p-1 text-popover-foreground shadow-overlay ring-1 ring-foreground/10 outline-none"
          >
            <ContextMenu.Item
              aria-controls={lines}
              className="flex h-10 cursor-default items-center rounded-md px-2.5 text-sm outline-hidden select-none data-highlighted:bg-accent"
              onClick={flip}
            >
              {shut ? "Expand" : "Collapse"}
            </ContextMenu.Item>
            <MoveEntry project={project} />
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

/** One project: its name (a drag or Alt+Shift+↑/↓ on it moves the project) over its lines, and its + (NewIn). */
function ProjectGroup({
  group,
  full,
  projects,
  allProjects,
  open,
  row,
}: {
  group: Group;
  full: readonly string[];
  projects: readonly string[];
  allProjects: readonly string[];
  open: (project: string) => void;
  row: (project: string, slug: string) => ReactNode;
}) {
  const lift = useRun(moveProject);
  const kit = useResource(moves);
  const kind = "application/x-mission-project";
  const at = projects.indexOf(group.project);
  const shut = useData(folded, (all) => all.includes(group.project));
  // its missions that wait on you, from the group the menu already has: no read of every mission here, which drew
  // every group again on each change (rows left and came back as a tab reloaded offline turned ready, menu-back test)
  const waiting = useData(permissionWaits({}));
  const waits = useResource(groupWaits);
  const chatWaits = waits.chat(group, waiting);
  const asks = waits.missions(group, waiting) + (chatWaits ? 1 : 0);
  // its missions whose lead or a doer is at work, each once (atWork), from the live lists the tab holds
  const busy = useData(atWork({}));
  const running = group.missions.filter((slug) => busy.has(`${group.project}/${slug}`)).length;
  const id = useId();

  return (
    <li
      data-group-of={group.project}
      className="border-b data-[drop=before]:shadow-[inset_0_2px_0_var(--color-primary)] data-[drop=after]:shadow-[inset_0_-2px_0_var(--color-primary)]"
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(kind)) return;

        event.preventDefault();
        kit.mark(event.currentTarget, event);
      }}
      onDragLeave={(event) => event.currentTarget.removeAttribute("data-drop")}
      onDrop={(event) => {
        const moved = event.dataTransfer.getData(kind);
        const after = event.currentTarget.getAttribute("data-drop") === "after";
        event.currentTarget.removeAttribute("data-drop");
        if (!moved || moved === group.project) return;

        event.preventDefault();
        lift.run({
          input: { project: moved, to: kit.place(allProjects, moved, group.project, after) },
        });
      }}
    >
      <h3
        data-project-head
        draggable
        className={`${projectHead} ${headEdge} ${selectedRow}`}
        onDragStart={(event) => {
          event.currentTarget.setAttribute("data-block-chat", "");
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData(kind, group.project);
        }}
        onKeyDown={(event) => {
          const by = { ArrowUp: -1, ArrowDown: 1 }[event.key] ?? 0;
          const next = projects[at + by];
          if (!by || !event.altKey || !event.shiftKey || !next) return;

          event.preventDefault();
          lift.run({
            input: {
              project: group.project,
              to: kit.place(allProjects, group.project, next, by > 0),
            },
          });
        }}
      >
        <ProjectName
          open={open}
          projects={allProjects}
          project={group.project}
          lines={id}
          shut={shut}
          count={group.missions.length}
          running={running}
          asks={asks}
          chatWaits={chatWaits}
        />
        <NewIn project={group.project} />
      </h3>
      <ProjectLines
        id={id}
        shut={shut}
        project={group.project}
        shown={group.missions}
        full={full}
        row={row}
      />
    </li>
  );
}

/**
 * The menu's missions in their groups; `row` draws one mission's line, as the menu has it (an li with
 * data-mission). `all` is every group with every mission not retired: a move counts places in it.
 */
export function MenuGroups({
  groups,
  all,
  open,
  row,
}: {
  groups: readonly Group[];
  all: readonly Group[];
  open: (project: string) => void;

  row: (project: string, slug: string) => ReactNode;
}) {
  const kit = useResource(moves);
  const projects = groups.map((one) => one.project);
  const allProjects = all.map((one) => one.project);

  return (
    <ol data-groups ref={kit.glide}>
      {groups.map((group) => (
        <ProjectGroup
          key={group.project}
          open={open}
          group={group}
          full={all.find((one) => one.project === group.project)?.missions ?? group.missions}
          projects={projects}
          allProjects={allProjects}
          row={row}
        />
      ))}
    </ol>
  );
}
