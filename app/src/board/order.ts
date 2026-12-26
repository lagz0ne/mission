import { capsule, data, operation, remoteData, resource, rpc } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import type { Agent } from "@/paseo/contract";
import { offDay } from "@/paseo/far";
import { activeDays, older } from "@/shell/state";

import { answerSays, type Unsent, unsent } from "./answered";
import { type Mission } from "./contract";
import { board } from "./index";

// The missions menu's order (the human, 12-14: "Categorized the menu mission by project, static position and can change
// position"). As Slack's sidebar sections and Linear's: the missions in groups by project, each at a place that stays
// while they work (no sort by what moved last, so no row jumps), and the human moves a mission in its project, or a
// project, where they want. The server keeps the order (order.server.ts), so the phone and the desk show the same one.
// A mission not in it yet goes first in its project, the newest first, and a new project first among the projects (the
// human opens a new mission next; mission/bugee, b-create): the server adds it to the order as it comes, so its place
// stays after that (order.server.ts).

/** The order: the projects as the human set them, and each project's missions. */
export const menuOrder = z.object({
  projects: z.array(z.string()),
  missions: z.record(z.string(), z.array(z.string())),
});

export type MenuOrder = z.infer<typeof menuOrder>;

/** The order the server keeps, live in each tab. */
export const order = data<MenuOrder>({
  label: "board.order",
  initial: { projects: [], missions: {} },
});

/** The order, live: the server serves it, each tab reads it. */
export const orderLive = remoteData({ order });

/** A new order for the server to keep; it answers with the order it keeps. */
export const orderApi = rpc({ "order.set": { input: menuOrder, output: menuOrder } });

/** The menu's order: the live cell and the call that sets it (`menus.live`, `menus.api`). */
export const menus = capsule({ label: "menus", exports: { live: orderLive, api: orderApi } });

/** Keep the same membership object across unrelated agent updates, so the menu stays still. */
const sameWaits = resource({
  label: "board.order.sameWaits",
  factory: () => {
    let last: ReadonlySet<string> = new Set();
    return (next: ReadonlySet<string>) => {
      if (next.size !== last.size || [...next].some((key) => !last.has(key))) last = next;
      return last;
    };
  },
});

/** The same for the missions at work (atWork). */
const sameAtWork = resource({
  label: "board.order.sameAtWork",
  factory: () => {
    let last: ReadonlySet<string> = new Set();
    return (next: ReadonlySet<string>) => {
      if (next.size !== last.size || [...next].some((key) => !last.has(key))) last = next;
      return last;
    };
  },
});

/** An agent that waits on a permission, and the linked host it is on ("" here). */
export type Waiting = { agent: Agent; server: string };

/**
 * Every agent the tab holds that waits on a permission: here, and the leads and doers on linked hosts whose rows are
 * not stale. The menus' marks and numbers read this one list, so none is seen in its own chat alone.
 */
export const waitingAgents = resource({
  label: "board.order.waitingAgents",
  config: {},
  depends: {
    agents,
    leads: bridge.live.farLeads.where({}),
    doers: bridge.live.farDoers.where({}),
  },
  factory: ({ agents, leads, doers }): readonly Waiting[] => {
    // A linked daemon can also be listed locally. Prefer the local copy, as doerOf does.
    const far = [...leads.get(), ...doers.get()].filter(
      (one) => !one.stale && !agents.some((here) => here.id === one.agent.id),
    );
    return [
      ...agents.map((agent) => ({ agent, server: "" })),
      ...far.map(({ agent, server }) => ({ agent, server })),
    ].filter(({ agent }) => agent.asks?.length && agent.status !== "closed");
  },
});

/** The missions with a lead or a doer that waits on a permission: any assigned doer, even when the newest is busy. */
export const permissionWaits = resource({
  label: "board.order.permissionWaits",
  config: {},
  depends: { sameWaits, all: waitingAgents({}) },
  factory: ({ all, sameWaits }) => {
    const waiting = new Set<string>();
    for (const { agent } of all.get()) {
      const { role, project, mission } = agent.labels;
      if (role === "lead" || role === "doer") waiting.add(`${project}/${mission}`);
    }
    return sameWaits(waiting);
  },
});

/** A lead or a doer at work or starting, as a mission's row shows it in semibold (mission-row.tsx). */
const working = new Set(["running", "initializing"]);

/**
 * The missions whose lead or a doer is at work, by `<project>/<slug>`: each mission once, however many of its agents
 * work. From the live lists the tab already holds (here, and the linked hosts' rows that are not stale); it reads,
 * never asks. A host out of reach shows none at work, not its last seen.
 */
export const atWork = resource({
  label: "board.order.atWork",
  config: {},
  depends: {
    agents,
    sameAtWork,
    reach: bridge.live.reach,
    faults: bridge.live.faults,
    leads: bridge.live.farLeads.where({}),
    doers: bridge.live.farDoers.where({}),
  },
  factory: ({ agents, leads, doers, reach, faults, sameAtWork }) => {
    const busy = new Set<string>();
    // A disconnected tab keeps the last snapshot of both local and linked agents.
    if (faults.get().reach?.fault === "link") return sameAtWork(busy);

    const here = reach.get() === "on" ? agents : [];
    const far = [...leads.get(), ...doers.get()]
      .filter((one) => !one.stale)
      .map((one) => one.agent);
    for (const agent of [...here, ...far]) {
      if (!working.has(agent.status)) continue;
      const { role, project, mission } = agent.labels;
      if (role === "lead" || role === "doer") busy.add(`${project}/${mission}`);
    }
    return sameAtWork(busy);
  },
});

/** One project's missions in the menu, by slug; asks: those that wait on the human (a folded head counts them). */
/** `again`: an older group of a project that has an active one too, whose head counts the Project chat. */
export type Group = { project: string; missions: string[]; asks: string[]; again?: boolean };

/** Sorts what is shown by the kept order: the projects, then each project's missions; one not in it yet first. */
export const ordered = resource({
  label: "board.order.view",
  depends: { says: answerSays },
  factory: ({ says }) => ({
    /**
     * open: the asks this tab has not sent yet (unsent); answered on the leg, they still wait on the human. off: the
     * mission's server was switched off for good: it stays in its group, and waits on nobody.
     */
    groups: (
      all: readonly Mission[],
      kept: MenuOrder,
      open: readonly Unsent[] = [],
      off?: (mission: Mission) => boolean,
    ): Group[] =>
      [
        ...new Set(
          all.filter((one) => !one.retired && one.slug !== "reporter").map((one) => one.project),
        ),
      ]
        .sort((a, b) => kept.projects.indexOf(a) - kept.projects.indexOf(b) || a.localeCompare(b))
        .map((project) => ({
          project,
          missions: all
            .filter((one) => one.project === project && !one.retired && one.slug !== "reporter")
            .sort(
              (a, b) =>
                (kept.missions[project] ?? []).indexOf(a.slug) -
                  (kept.missions[project] ?? []).indexOf(b.slug) ||
                b.last.localeCompare(a.last) ||
                a.slug.localeCompare(b.slug),
            )
            .map((one) => one.slug),
          // a mission whose asks are all answered does not wait on the human (b-answered)
          asks: all
            .filter(
              (one) => one.project === project && !off?.(one) && says.stateOf(one, open) === "ask",
            )
            .map((one) => one.slug),
        })),
  }),
});

/** What waits on the human in a group: its missions, and, on the project's first head, its Project chat (a lead of the
 * mission "reporter"), so it counts once. */
export const groupWaits = resource({
  label: "board.order.groupWaits",
  factory: () => ({
    missions: (group: Group, waiting: ReadonlySet<string>) =>
      group.missions.filter(
        (slug) => group.asks.includes(slug) || waiting.has(`${group.project}/${slug}`),
      ).length,
    chat: ({ project, again }: Group, waiting: ReadonlySet<string>) =>
      !again && waiting.has(`${project}/reporter`),
  }),
});

const all = board.live.missions.where({});

/**
 * The menu's groups: the active missions in theirs (a step in the tab's active days, Settings), then, when the older
 * ones are shown, theirs under the older row. A group with none is left out. `quiet`: the older ones, shown or not.
 * `all`: every group with every mission not retired, the order a move counts in; `pages`: the missions in the menu's
 * order, as a swipe goes through them.
 */
export const menuOf = resource({
  label: "board.order.menu",
  depends: { ordered },
  factory: ({ ordered }) => ({
    of: (
      rows: readonly Mission[],
      kept: MenuOrder,
      days: number,
      wide: boolean,
      open: readonly Unsent[] = [],
      off?: (mission: Mission) => boolean,
    ) => {
      const missions = rows.filter((one) => one.slug !== "reporter");
      const newest =
        Date.parse(missions.reduce((last, one) => (one.last > last ? one.last : last), "")) || 0;
      const since = new Date(newest - days * 86_400_000).toISOString();
      const fresh = new Set(
        missions.filter((one) => one.last >= since).map((one) => `${one.project}/${one.slug}`),
      );
      const groups = ordered.groups(missions, kept, open, off);

      const active = groups
        .map((one) => ({
          ...one,
          missions: one.missions.filter((slug) => fresh.has(`${one.project}/${slug}`)),
        }))
        .filter((one) => one.missions.length > 0);
      const quiet = groups
        .map((one) => ({
          ...one,
          missions: one.missions.filter((slug) => !fresh.has(`${one.project}/${slug}`)),
          again: active.some(({ project }) => project === one.project),
        }))
        .filter((one) => one.missions.length > 0);
      const shown = [...active, ...(wide ? quiet : [])];
      return {
        active,
        older: wide ? quiet : [],
        quiet,
        hidden: quiet.reduce((sum, one) => sum + one.missions.length, 0),
        all: groups,
        pages: shown.flatMap((one) => one.missions.map((slug) => ({ project: one.project, slug }))),
      };
    },
  }),
});

/** The menu's groups, live (menuOf). */
export const groupsOf = resource({
  label: "board.order.groups",
  config: {},
  depends: {
    rows: all,
    kept: orderLive.order,
    days: activeDays,
    wide: older,
    open: unsent,
    hosts: bridge.live.farReach,
    offDay,
    menu: menuOf,
  },
  factory: ({ rows, kept, days, wide, open, hosts, offDay, menu }) =>
    menu.of(
      [...rows.get()],
      kept.get(),
      days,
      wide,
      open,
      (one) => offDay(hosts.get(), one.host) !== "",
    ),
});

/** A mission to a place in its project (0 is the top; past the end is the end). The server keeps the new order. */
export const moveMission = operation({
  label: "board.order.moveMission",
  input: z.object({ project: z.string(), slug: z.string(), to: z.number() }),
  depends: { rows: all, kept: orderLive.order, ordered, set: orderApi["order.set"] },
  run: async ({ rows, kept, ordered, set }, { input }) => {
    const groups = ordered.groups([...rows.get()], kept.get());
    const missions = Object.fromEntries(groups.map((one) => [one.project, one.missions]));
    const list = (missions[input.project] ?? []).filter((one) => one !== input.slug);
    list.splice(Math.max(0, Math.min(list.length, input.to)), 0, input.slug);

    const projects = groups.map((one) => one.project);
    return set.run({ input: { projects, missions: { ...missions, [input.project]: list } } });
  },
});

/** A project to a place among the projects (0 is the top). The server keeps the new order. */
export const moveProject = operation({
  label: "board.order.moveProject",
  input: z.object({ project: z.string(), to: z.number() }),
  depends: { rows: all, kept: orderLive.order, ordered, set: orderApi["order.set"] },
  run: async ({ rows, kept, ordered, set }, { input }) => {
    const groups = ordered.groups([...rows.get()], kept.get());
    const projects = groups.map((one) => one.project).filter((one) => one !== input.project);
    projects.splice(Math.max(0, Math.min(projects.length, input.to)), 0, input.project);

    const missions = Object.fromEntries(groups.map((one) => [one.project, one.missions]));
    return set.run({ input: { projects, missions } });
  },
});
