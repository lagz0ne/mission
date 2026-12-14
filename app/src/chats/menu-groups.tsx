import { useRun } from "@tinkered/react";
import { cn } from "cn";
import type { ReactNode } from "react";

import { type Group, moveMission, moveProject } from "@/board/order";

// The missions menu in groups by project, each mission at a place that stays (the human, 12-14: "Categorized the menu
// mission by project, static position and can change position"). As Slack's sidebar sections: a project's name over
// its missions; a drag moves a mission in its project, or a project among the projects (a line shows where it lands),
// and so does Alt+Shift+↑/↓ on a focused row or name. The server keeps the order (src/board/order.ts), every tab
// follows. A drop of a mission onto another project's row is refused: a mission belongs to its project.

/** Where a drop lands on a row, by the pointer's half: a line over it, or under it. */
const drops =
  "data-[drop=before]:shadow-[inset_0_2px_0_var(--color-primary)] data-[drop=after]:shadow-[inset_0_-2px_0_var(--color-primary)] data-dragging:opacity-40";

/** One mission's place in its group: a drag or Alt+Shift+↑/↓ moves it; the row itself is the menu's (`children`). */
function MissionItem({
  project,
  slug,
  list,
  children,
}: {
  project: string;
  slug: string;
  list: string[];
  children: ReactNode;
}) {
  const move = useRun(moveMission);
  const kind = `application/x-mission.${project}`;
  const at = list.indexOf(slug);

  return (
    <li
      data-item={slug}
      draggable
      className={drops}
      onDragStart={(event) => {
        event.stopPropagation();
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(kind, slug);
        event.currentTarget.setAttribute("data-dragging", "");
      }}
      onDragEnd={(event) => event.currentTarget.removeAttribute("data-dragging")}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(kind)) return;

        event.preventDefault();
        event.stopPropagation();
        const box = event.currentTarget.getBoundingClientRect();
        event.currentTarget.setAttribute("data-drop", event.clientY < box.top + box.height / 2 ? "before" : "after");
      }}
      onDragLeave={(event) => event.currentTarget.removeAttribute("data-drop")}
      onDrop={(event) => {
        const moved = event.dataTransfer.getData(kind);
        const after = event.currentTarget.getAttribute("data-drop") === "after";
        event.currentTarget.removeAttribute("data-drop");
        if (!moved || moved === slug) return;

        event.preventDefault();
        event.stopPropagation();
        const to = list.filter((one) => one !== moved).indexOf(slug) + Number(after);
        move.run({ input: { project, slug: moved, to } });
      }}
      onKeyDown={(event) => {
        const by = { ArrowUp: -1, ArrowDown: 1 }[event.key] ?? 0;
        if (!by || !event.altKey || !event.shiftKey) return;

        event.preventDefault();
        move.run({ input: { project, slug, to: at + by } });
      }}
    >
      {children}
    </li>
  );
}

/** One project: its name (a drag or Alt+Shift+↑/↓ on it moves the project) over its missions. */
function ProjectGroup({
  group,
  projects,
  row,
}: {
  group: Group;
  projects: string[];
  row: (project: string, slug: string) => ReactNode;
}) {
  const lift = useRun(moveProject);
  const kind = "application/x-mission-project";
  const at = projects.indexOf(group.project);

  return (
    <li
      data-group-of={group.project}
      className={cn("border-b", drops)}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(kind)) return;

        event.preventDefault();
        const box = event.currentTarget.getBoundingClientRect();
        event.currentTarget.setAttribute("data-drop", event.clientY < box.top + box.height / 2 ? "before" : "after");
      }}
      onDragLeave={(event) => event.currentTarget.removeAttribute("data-drop")}
      onDrop={(event) => {
        const moved = event.dataTransfer.getData(kind);
        const after = event.currentTarget.getAttribute("data-drop") === "after";
        event.currentTarget.removeAttribute("data-drop");
        if (!moved || moved === group.project) return;

        event.preventDefault();
        const to = projects.filter((one) => one !== moved).indexOf(group.project) + Number(after);
        lift.run({ input: { project: moved, to } });
      }}
    >
      <h3
        data-project-head
        draggable
        tabIndex={0}
        className="flex h-8 cursor-grab items-center gap-2 px-4 pt-2 font-mono text-xs text-muted-foreground outline-none select-none focus-visible:text-foreground active:cursor-grabbing"
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData(kind, group.project);
        }}
        onKeyDown={(event) => {
          const by = { ArrowUp: -1, ArrowDown: 1 }[event.key] ?? 0;
          if (!by || !event.altKey || !event.shiftKey) return;

          event.preventDefault();
          lift.run({ input: { project: group.project, to: at + by } });
        }}
      >
        <span className="min-w-0 flex-1 truncate">{group.project}</span>
        <span className="tabular-nums">{group.missions.length}</span>
      </h3>
      <ol>
        {group.missions.map((slug) => (
          <MissionItem key={slug} project={group.project} slug={slug} list={group.missions}>
            {row(group.project, slug)}
          </MissionItem>
        ))}
      </ol>
    </li>
  );
}

/** The menu's missions in their groups; `row` draws one mission's row, as the menu has it. */
export function MenuGroups({
  groups,
  row,
}: {
  groups: Group[];
  row: (project: string, slug: string) => ReactNode;
}) {
  const projects = groups.map((one) => one.project);
  return (
    <ol data-groups>
      {groups.map((group) => (
        <ProjectGroup key={group.project} group={group} projects={projects} row={row} />
      ))}
    </ol>
  );
}
