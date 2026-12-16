import autoAnimate from "@formkit/auto-animate";
import { resource } from "@tinkered/core";
import { useData, useResource, useRun } from "@tinkered/react";
import { cn } from "cn";
import { ChevronRight, Plus } from "lucide-react";
import { Fragment, useId, type DragEvent, type KeyboardEvent, type ReactNode } from "react";

import { pickNewFor } from "@/board/new-for";
import { type Group, moveMission, moveProject } from "@/board/order";
import { Tip } from "@/components/tip";
import { foldGroup, folded } from "@/shell/state";

// The missions menu in groups by project, each mission at a place that stays (the human, 12-14: "Categorized the menu
// mission by project, static position and can change position"). As Slack's sidebar sections: a project's name over
// its missions; a drag moves a mission in its project, or a project among the projects (a line shows where it lands),
// and so does Alt+Shift+↑/↓ on a focused line or name. The server keeps the order (src/board/order.ts), every tab
// follows. A drop of a mission onto another project's line is refused: a mission belongs to its project. A head folds
// its group (the human, 12-16: "the category group of mission on side panel should be collapsable"), as a Linear or
// Slack sidebar section: its chevron and name are a button (a click, Enter or Space; aria-expanded), its count shows
// while folded, the tab keeps it (shell.folded); the open mission's line still shows in a folded group (style.css).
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
      /**
       * Whether a line shows: checkVisibility where the browser has it (Safari from 17.4), else the display a folded
       * group's hidden line gets (style.css sets it to none).
       */
      seen: (line: Element) =>
        typeof line.checkVisibility === "function"
          ? line.checkVisibility()
          : getComputedStyle(line).display !== "none",
      /** Where a slug goes, past `target` (after it, or before), in the full list without it. */
      place: (full: readonly string[], moved: string, target: string, after: boolean) =>
        full.filter((one) => one !== moved).indexOf(target) + Number(after),
    };
  },
});

/**
 * A project's head, the start of its area (the human, 12-14: "colored of primary to help separating areas"): its name
 * in primary on a faint primary band, with a primary edge on the left.
 */
export const projectHead =
  "flex h-8 cursor-grab items-center gap-2 border-b bg-primary/5 pr-4 pl-2.5 pt-1 font-mono text-xs font-medium text-primary shadow-[inset_2px_0_0_var(--color-primary)] outline-none select-none active:cursor-grabbing";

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
      className={drops}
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
        const by = { ArrowUp: -1, ArrowDown: 1 }[event.key] ?? 0;
        if (!by || !event.altKey || !event.shiftKey) return;

        const { slug } = kit.lineOf(event);
        // folded, it steps over the lines style.css hides: a move past one changes nothing seen. Only the lines the
        // menu shows count: a row auto-animate still fades out (a retired mission) is not one
        const lines = Array.from(event.currentTarget.querySelectorAll("[data-mission]"));
        const visible = new Set(
          lines.filter(kit.seen).map((one) => kit.lineOf({ target: one }).slug),
        );
        const seen = shut ? shown.filter((one) => visible.has(one)) : shown;
        const at = seen.indexOf(slug);
        const next = at < 0 ? undefined : seen[at + by];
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
  const pick = useRun(pickNewFor);
  const label = `New mission in ${project}`;
  return (
    <Tip label={label}>
      <button
        type="button"
        aria-label={label}
        draggable={false}
        className="-mr-2 grid size-6 shrink-0 cursor-pointer place-items-center rounded text-primary/60 outline-none hover:bg-primary/10 hover:text-primary focus-visible:ring-1 focus-visible:ring-primary"
        onDragStart={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onKeyDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          pick.run({ input: project });
          document.querySelector<HTMLElement>("button[aria-label='New mission']")?.click();
        }}
      >
        <Plus className="size-3.5" />
      </button>
    </Tip>
  );
}

/**
 * A head's fold: its chevron, its name and, folded, its count of lines, in one button (WAI-ARIA's disclosure). The keys
 * of the head (Alt+Shift+↑/↓) reach it from here; a drag of the head starts on it too.
 */
function FoldToggle({
  project,
  projects,
  lines,
  shut,
  count,
  asks,
}: {
  project: string;
  projects: readonly string[];
  lines: string;
  shut: boolean;
  count: number;
  asks: number;
}) {
  const fold = useRun(foldGroup);
  const flip = () => fold.run({ input: { project, folded: !shut, projects: [...projects] } });
  /** A folded head's name for a reader: the project, how many missions, how many wait on you. */
  const foldedName = () =>
    `${project}, ${count} ${count === 1 ? "mission" : "missions"}${asks > 0 ? `, ${asks} ${asks === 1 ? "waits" : "wait"} on you` : ""}`;
  return (
    // a span with the button's role, not a <button>: Firefox starts no drag on a button inside the draggable head
    <span
      role="button"
      tabIndex={0}
      data-group-toggle
      aria-expanded={!shut}
      aria-controls={lines}
      aria-label={shut ? foldedName() : undefined}
      className="flex h-6 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-sm text-left outline-none focus-visible:ring-1 focus-visible:ring-primary active:cursor-grabbing"
      onClick={flip}
      onKeyDown={(event) => {
        // Enter or Space, as a button; Alt+Shift+↑/↓ go on to the head
        // a held key repeats: only its first press flips the group
        if ((event.key !== "Enter" && event.key !== " ") || event.repeat) return;

        event.preventDefault();
        flip();
      }}
    >
      <ChevronRight
        aria-hidden
        className={cn(
          "size-3.5 shrink-0 text-primary/60 transition-transform",
          !shut && "rotate-90",
        )}
      />
      <span className="min-w-0 truncate">{project}</span>
      {shut ? (
        <span data-group-count className="shrink-0 font-normal text-primary/60 tabular-nums">
          {count}
        </span>
      ) : null}
      {/* folded, how many of its missions wait on you, in the red as text (their lines still show) */}
      {shut && asks > 0 ? (
        <span data-group-asks className="shrink-0 text-signal-text tabular-nums">
          {asks}
        </span>
      ) : null}
    </span>
  );
}

/** One project: its name (a drag or Alt+Shift+↑/↓ on it moves the project) over its lines, and its + (NewIn). */
function ProjectGroup({
  group,
  full,
  projects,
  allProjects,
  row,
}: {
  group: Group;
  full: readonly string[];
  projects: readonly string[];
  allProjects: readonly string[];
  row: (project: string, slug: string) => ReactNode;
}) {
  const lift = useRun(moveProject);
  const kit = useResource(moves);
  const kind = "application/x-mission-project";
  const at = projects.indexOf(group.project);
  const shut = useData(folded, (all) => all.includes(group.project));
  // its missions that wait on you, from the group the menu already has: no read of every mission here, which drew
  // every group again on each change (rows left and came back as a tab reloaded offline turned ready, menu-back test)
  const asks = group.asks.filter((slug) => group.missions.includes(slug)).length;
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
        className={projectHead}
        onDragStart={(event) => {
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
        <FoldToggle
          projects={allProjects}
          project={group.project}
          lines={id}
          shut={shut}
          count={group.missions.length}
          asks={asks}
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
  row,
}: {
  groups: readonly Group[];
  all: readonly Group[];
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
