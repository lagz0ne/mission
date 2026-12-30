import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { capsule, type Clock, createScope, operation, type Scope } from "@tinkered/core";
import { memory, preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect } from "vite-plus/test";

import { board } from "@/board";
import {
  boardApi,
  type ChatPins,
  missions,
  pins,
  pinsApi,
  type Leg,
  type Mission,
} from "@/board/contract";
import { menus } from "@/board/order";
import { readAskKey, readPinKey } from "@/board/question-key";
import { MissionChat } from "@/chats/mission-chat";
import { paseo } from "@/paseo";
import { bridge } from "@/paseo/bridge";
import type { Link } from "@/paseo/bridge.server";
import { agents, workspaces } from "@/paseo/contract";
import type { Daemon, TimelineMessage } from "@/paseo/daemon";
import { farLeads, farReach } from "@/paseo/far";
import { chatOnHost } from "@/paseo/far-homes";
import { hostEntries } from "@/paseo/far-names.server";
import { MovePanel } from "@/paseo/move-panel";
import { PluginToasts } from "@/paseo/slots";
import { TerminalScreen } from "@/paseo/terminal-screen";
import { questionDisk, questionServer } from "@/questions/keeper.server";
import { missionChat, routeTree } from "@/routes";
import { shell } from "@/shell";
import { builds } from "@/shell/build";
import { connection } from "@/shell/connection";
import { PhonePlaces, Rail } from "@/shell/rail";
import { briefKey } from "@/shell/state";
import { terms } from "@/terms/contract";

import "@/style.css";

import type { chatLog } from "./chat-log";
import { firstOr, type firstSide } from "./first-doer";
import { fakeLink, serverSide, tabSide } from "./paseo-side";

// A mission's screen on a stand-in server, for the tests of the brief, its foot, the ask bar and a row's menu: the
// missions and the leads given, the board's calls kept as they were asked (`<command> <project>/<slug>`), a stop
// kept as the lead it stopped; a command on mission/stuck fails, and so does a stop of its lead. Only the daemon and the command line are fake.

/** A leg, at a made-up time. */
export const leg = (
  name: string,
  state: Leg["state"],
  text = `${name} text`,
  more: Partial<Leg> = {},
): Leg => ({
  leg: name,
  state,
  text,
  since: "2026-12-11T10:00:00Z",
  ...more,
});

/** When the stand-in ledger says an answer came: after every leg's made-up since. */
export const answeredAt = "2026-12-11T11:00:00Z";

/** A mission of the project "mission". */
export const mission = (slug: string, legs: Leg[]): Mission => ({
  project: "mission",
  slug,
  legs,
  state: legs.some((one) => one.state === "ask")
    ? "ask"
    : legs.some((one) => one.state === "now")
      ? "now"
      : "done",
  last: "2026-12-11T12:00:00Z",
  focus: { leg: legs.at(-1)?.leg ?? "", text: "", more: 0 },
});

/** A mission's lead as the daemon lists it, by its status ("running" or "idle"). */
export const lead = (id: string, slug: string, status: string) => ({
  agent: {
    id,
    title: `m: mission/${slug}`,
    status,
    provider: "claude",
    workspaceId: "w1",
    cwd: "/repo",
    createdAt: "2026-12-11T10:00:00Z",
    updatedAt: "2026-12-11T12:00:00Z",
    labels: { role: "lead", project: "mission", mission: slug },
    pendingPermissions: [],
  },
  project: { projectName: "mission" },
});

/** A mission's doer as the daemon lists it (the pair), by its status and its change time; its parent the mission's lead. */
const doer = (
  slug: string,
  status: string,
  updatedAt = "2026-12-11T12:00:00Z",
  id = `doer-${slug}`,
  createdAt = "2026-12-11T11:00:00Z",
  parent = false,
) => {
  const one = lead(id, slug, status);
  return {
    ...one,
    agent: {
      ...one.agent,
      title: `doer: mission/${slug}`,
      createdAt,
      updatedAt,
      labels: {
        role: "doer",
        project: "mission",
        mission: slug,
        ...(parent ? { "paseo.parent-agent-id": `lead-${slug}` } : {}),
      },
    },
  };
};

/** A doer given in full: its status, the leg it works on (its label), and whether it waits on a permission. */
export type DoerGiven = {
  status: string;
  leg?: string;
  waits?: boolean;
  terminal?: string;
  mode?: string;
  /** the modes its provider takes, as the daemon lists them (availableModes) */
  modes?: { id: string; label: string }[];
};

type Assigned = {
  slug: string;
  id: string;
  status: string;
  created: string;
  /** Its last activity; created when omitted. */
  updated?: string;
  /** What it was made for, as its `leg` label. */
  leg?: string;
  waits?: boolean;
  /** A far doer is a child of its lead; a local one has no parent label. */
  parent?: boolean;
};

const assigned = (rows: readonly Assigned[] = [], far = false) =>
  rows.map(({ slug, id, status, created, updated, leg, waits, parent }) => {
    const one = doer(slug, status, updated ?? created, id, created, far || parent === true);
    return {
      ...one,
      agent: {
        ...one.agent,
        ...(leg ? { labels: { ...one.agent.labels, leg } } : {}),
        ...(waits
          ? {
              pendingPermissions: [
                {
                  id: "p1",
                  provider: "claude",
                  name: "Edit",
                  kind: "tool",
                  title: "Review edit",
                  detail: { type: "edit" },
                },
              ],
            }
          : {}),
      },
    };
  });

/** The doers given (`<slug>: <status>`, or in full), as the daemon lists them; none given: none. */
const doersListed = (doers: Record<string, string | DoerGiven> = {}) =>
  JSON.parse(
    JSON.stringify(
      Object.entries(doers).map(([slug, given]) => {
        const full = typeof given === "string" ? { status: given } : given;
        const one = doer(slug, full.status);
        return {
          ...one,
          agent: {
            ...one.agent,
            labels: { ...one.agent.labels, ...(full.leg ? { leg: full.leg } : {}) },
            ...(full.mode ? { currentModeId: full.mode } : {}),
            ...(full.modes ? { availableModes: full.modes } : {}),
            metadata: full.terminal
              ? { terminal: { id: full.terminal, workspace: "w1", name: "Terminal 3" } }
              : undefined,
            pendingPermissions: full.waits
              ? [
                  {
                    id: "p1",
                    provider: "claude",
                    name: "Bash",
                    kind: "tool",
                    title: "Run a command",
                    detail: { type: "shell", command: "bun run build" },
                  },
                ]
              : [],
          },
        };
      }),
    ),
  );

/** The daemon's hosts when a test has far leads: one linked host, online. */
const farHosts = {
  self: { label: "home" },
  hosts: [
    {
      serverId: "srv-far",
      label: "far",
      targetDescription: "ssh://far",
      status: "online",
      enabled: true,
    },
  ],
};

/** The config's host entry that says the linked host was switched off; no day, no entry. */
const offOf = (off?: string) =>
  off
    ? [preset(hostEntries, async () => [{ key: "far", serverId: "", port: 0, projects: {}, off }])]
    : [];

const daemon: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async () => undefined,
  subscribe: () => () => {
    throw new Error("no subscriptions in this test");
  },
  api: () =>
    JSON.parse(JSON.stringify({ workspaces: {}, agents: {}, projects: {}, terminals: {} })),
};

/** The daemon put in place of the tab's own: the one given, one with no plugins, or none (null: the tab's own stays). */
const daemonOf = (given: Daemon | null = daemon) => (given ? [given] : []);

/** The app's frame asks whether Mission answers: here it always does. */
const probes = capsule({
  label: "test.screen.probe",
  exports: { ask: operation({ label: "test.screen.probe.ask", run: async () => "ok" as const }) },
});

/** What the app's own frame reads, when it is drawn. */
const frameOf = (drawn = false) =>
  drawn ? [builds.live({ serve: true }), connection({ probe: probes.ask }), probes()] : [];

/** The daemon's calls that a test gives whole; one not given stays the fake's own. */
const wholeCalls = ({ term, upload }: Partial<Pick<Link, "term" | "upload">>) => ({
  ...(term ? { term } : {}),
  ...(upload ? { upload } : {}),
});

const needsAppTree = (path: string, full?: boolean) => full || path.startsWith("/accounts");

/**
 * A tab on `path`, with these missions and leads (`<slug>: <status>`, the lead's id `lead-<slug>`). The page of a
 * mission is "# <slug>" in a project with worktrees, none made yet. A mission in `hold` loads when its promise does,
 * so a test can keep a navigation to it pending. The first `pageFails` reads of a page fail, as a server that could not
 * read it; a read of a page waits for `pageGate` while it holds.
 */
export async function openMission(
  path: string,
  given: {
    appRoutes?: boolean;
    clock?: Clock.Handle;
    /** Extra presets for the tab's scope, after its own. */
    presets?: Scope.Preset[];
    term?: Link["term"];
    /** Takes a file for a message, as the daemon does. None: an upload fails. */
    upload?: Link["upload"];
    farDoer?: boolean;
    missions: Mission[];
    leads?: Record<string, string>;
    reporters?: object[];
    reporterRun?: (project: string) => Promise<{ code: number; out: string; err: string }>;
    /** The missions' doers (the pair), by slug: their status; the doer's id `doer-<slug>`. */
    doers?: Record<string, string | DoerGiven>;
    assigned?: Assigned[];
    farAssigned?: Assigned[];
    /** The linked host is the daemon the server runs beside home: the agents listed here are its own. */
    beside?: boolean;
    hold?: Record<string, Promise<void>>;
    pageFails?: number;
    pageGate?: { held: Promise<void> };
    /** The missions whose worktree is made, by slug: its branch (the others have none yet). */
    made?: Record<string, string>;
    /** More of the daemon's calls, by method: each answers with what its function gives (none: the call fails). */
    calls?: Record<string, (args: readonly unknown[], server?: string) => unknown>;
    /** What another host has, by its server id, as its daemon lists it (spaces and entries): none, the read fails. */
    onHosts?: Record<string, object>;
    /** Leads on a linked host ("far", online), by slug: their status, as that host's daemon lists them. */
    farLeads?: Record<string, string>;
    /** That linked host was switched off for good on this day (YYYY-MM-DD), as the config's host entry says it. */
    farOff?: string;
    /** Doers on that linked host, by slug: their status (id `doer-<slug>`), as its daemon lists them. */
    farDoers?: Record<string, string>;
    /** A retire (mission.run) answers only once this holds no more: a test sees the page while it runs. */
    runHold?: { held: Promise<void> };
    /** Capture navigation when the test needs to inspect the page before it leaves. */
    go?: (to: string) => void;
    /** An answer (ask.answer) answers only once this holds no more: a test types on while it runs. */
    answerHold?: { held: Promise<void> };
    /** An answer to an ask is refused with these words (ask.answer); none: it is noted. */
    answerRefuses?: string;
    /** The same fake ledger across reloads. Drop the first acknowledgement after the write. */
    answerNotes?: string[];
    /** An answer moves its leg back to its doer ("now", its task), as the ledger does for a leg a doer holds. */
    answerMoves?: string;
    /** The pins of the chats, as the server reads them from the ledgers. */
    pins?: ChatPins[];
    /** Taking a pin off is refused with these words (pin.off); none: it goes. */
    unpinRefuses?: string;
    /**
     * The server keeps the human's questions, as the app's does, in these files (by name): the same files again are the
     * same server after a restart. None given: no keeper, and a move is taken as asked. `down`: a write fails.
     */
    questions?: QuestionFiles;
    /** Chats as Paseo keeps them, in pages, by "<server> <agent>" (no server: ""), in place of `timelines`. */
    logs?: Record<string, ReturnType<typeof chatLog>>;
    leadMode?: string;
    /** The modes the leads' provider takes, as the daemon lists them (availableModes); none given: not said. */
    leadModes?: { id: string; label: string }[];
    /** The provider the leads run on (a profile: "claude-work"); none given: the lead's own. */
    leadProvider?: string;
    /** The doer commands (doer.run, a stub) end refused with these words, as the command line says them. */
    doerRefuses?: string;
    /** Mission's own first doer (contract v1), as the server reads and moves it: none given, there is none. */
    firstDoer?: ReturnType<typeof firstSide>;
    /** The permissions a far lead waits on, by slug, as its host's daemon lists them (none: it waits on none). */
    farAsks?: Record<string, readonly object[]>;
    /** The leads' sub-agents, as the daemon lists them (listProviderSubagents). */
    subagents?: object[];
    /** The workspaces, as the daemon lists them. */
    spaces?: Parameters<typeof fakeLink>[3];
    /** Hold the workspace answers until the test releases them. */
    spacesReply?: Promise<void>;
    /** The server refuses the tab's read of the workspaces, as one that cannot answer it: a fault. */
    spacesRefused?: boolean;
    /** Hold the linked hosts' reach until the test releases it. */
    farReply?: Promise<void>;
    /**
     * Where the tab keeps its own state (the menu's fold, the theme, the plugins' approvals): none given, the page's localStorage. The test
     * files a worker runs one after another share that one, and a menu an earlier file left shut folds this one's on a
     * desktop.
     */
    store?: Pick<Storage, "getItem" | "setItem">;
    /**
     * The lead's brief, wide: open, as the tab keeps it once the human opened it (none given; a store that keeps
     * "folded" stays folded), or "first": as a first visit finds it, folded (slice 3).
     */
    brief?: "first";
    /** The screen fills the view, as the app's does (fixed, a column): its foot stays at the bottom as it draws. */
    fill?: boolean;
    /** Draws the frame's places around the screen: the rail, and the phone's dock. */
    places?: boolean;
    /** The app's own frame around its own pages (appRoutes), in the page's flow as in cmds/browser.tsx. */
    frame?: boolean;
    /**
     * The tab starts from the page's first data, as the app's (cmds/browser.tsx, src/first.server.ts): the missions,
     * the agents and the workspaces the server has, each part ready at its first reader before the socket answers.
     */
    first?: boolean;
    /** The daemon the tab's plugins come from (its catalog, its plugins). None: one with no plugins; null: its own. */
    daemon?: Daemon | null;
    /** Each agent's newest items, by its id, as the daemon reads its timeline: a lead's chat. None: no timelines. */
    timelines?: Record<string, readonly object[]>;
    /** The same, as the linked host's daemon reads them (none given: as `timelines`). */
    farTimelines?: Record<string, readonly object[]>;
    /** The agents whose timeline read fails from the start (a daemon down for them); the test's timelineFails changes it. */
    timelineFails?: readonly string[];
    /** How long to hold a timeline in ms, or a signal to release it. */
    timelineLate?: number | Promise<void>;
    /** How long the server takes to read a mission's page, in ms, as over a real link (none: at once). */
    pageLate?: number;
    /** A link pointed at preloads its route, as the app's router does (cmds/browser.tsx). None: no preload. */
    intent?: boolean;
    /** One mission to another crossfades the mission pane in a view transition, as the app's router does
     * (cmds/browser.tsx, shell.switchTypes). None: no view transition. */
    switchFade?: boolean;
  },
) {
  const pageFails = { left: given.pageFails ?? 0 };
  const asked: string[] = [];
  // what the doer commands were asked (a stub: no real doer)
  const doerRan: object[] = [];
  const stopped: string[] = [];
  // each daemon call as `<method> <server>`: the host its route went to, "home" for none
  const routed: string[] = [];
  // each message as `<agent> <server>: <text>`, "home" for none
  const sends: string[] = [];
  const sendIds: (string | undefined)[] = [];
  // each timeline read, as "<agent> <limit>"
  const timelineReads: string[] = [];
  // the agents whose timeline read fails now (a daemon that is down for them)
  const timelineFails = new Set<string>(given.timelineFails);
  const answers: string[] = [];
  // the linked host's watch, once the tab starts it: farNow tells it what that host lists now
  const farTell: { listener?: Parameters<Link["watchHost"]>[1] } = {};
  // each chat follow as "<agent> <server>" ("home" for none), and how to end it as a lost route does
  const follows: string[] = [];
  // each watch of a linked host's agents, by its server id
  const watches: string[] = [];
  const endOf = new Map<string, () => void>();
  const stream = new Map<string, (message: TimelineMessage) => void>();
  const listed = (leads: Record<string, string>) =>
    JSON.parse(
      JSON.stringify(
        Object.entries(leads).map(([slug, status]) => {
          const made = lead(`lead-${slug}`, slug, status);
          const one = given.leadProvider
            ? {
                ...made,
                agent: {
                  ...made.agent,
                  provider: given.leadProvider,
                  currentModeId: given.leadMode,
                },
              }
            : made;
          // the modes its provider takes, when a test gives them
          return given.leadModes
            ? { ...one, agent: { ...one.agent, availableModes: given.leadModes } }
            : one;
        }),
      ),
    );
  const reporters = (rows: object[] = []) => [...listed(given.leads ?? {}), ...rows];
  const fake = fakeLink(
    [...reporters(given.reporters), ...doersListed(given.doers), ...assigned(given.assigned)],
    false,
    {
      call: async (method, args, server) => {
        routed.push(`${method} ${server ?? "home"}`);
        if (method === "listProviderSubagents") {
          return JSON.parse(
            JSON.stringify({
              parentAgentId: args[0],
              subagents: (given.subagents ?? []).filter(
                (one) => "parentAgentId" in one && one.parentAgentId === args[0],
              ),
              error: null,
            }),
          );
        }

        const more = given.calls?.[method];
        if (more) return more(args, server);

        if (method !== "cancelAgent") throw new Error(`no ${method} in this test`);
        if (args[0] === "lead-stuck") throw new Error("lead-stuck did not stop");
        stopped.push(String(args[0]));
        return true;
      },
      // as fakeLink's own send (a text that ends "unsent" fails, as a lead out of reach), and kept with its host
      send: async (agent, text, server, id) => {
        if (text.endsWith("unsent")) throw new Error("Paseo is down");
        sendIds.push(id);
        sends.push(`${agent} ${server ?? "home"}: ${text}`);
      },
      observe: (_method, _args, listener) => {
        setTimeout(() => listener({ kind: "snapshot", value: { subscriptionId: "s" } }), 0);
        return () => undefined;
      },
      hosts: async () =>
        given.farLeads || given.farDoers || given.farAssigned
          ? farHosts
          : { self: { label: "home" }, hosts: [] },
      besideId: () => (given.beside ? "srv-far" : undefined),
      follow: (agent, listener, server, ended) => {
        stream.set(agent, listener);
        follows.push(`${agent} ${server ?? "home"}`);
        if (ended) endOf.set(agent, ended);
        return () => {
          if (stream.get(agent) === listener) stream.delete(agent);
        };
      },
      watchHost: (server, listener) => {
        watches.push(server);
        farTell.listener = listener;
        const far = [
          ...Object.entries(given.farLeads ?? {}).map(([slug, status]) => {
            const one = lead(`far-${slug}`, slug, status);
            return {
              ...one,
              agent: {
                ...one.agent,
                currentModeId: given.leadMode,
                pendingPermissions: given.farAsks?.[slug] ?? [],
              },
            };
          }),
          ...assigned(given.farAssigned, true),
          ...Object.entries(given.farDoers ?? {}).map(([slug, status]) =>
            doer(slug, status, undefined, undefined, undefined, true),
          ),
        ];
        const told = setTimeout(
          () => listener({ kind: "all", entries: JSON.parse(JSON.stringify(far)) }),
          0,
        );
        return () => clearTimeout(told);
      },
      host: async (server) => {
        const there = given.onHosts?.[server];
        if (!there) throw new Error(`no host ${server} in this test`);
        return JSON.parse(JSON.stringify(there));
      },
      ...wholeCalls(given),
      ...timelinesOf(given, timelineReads, timelineFails),
    },
    given.spaces,
  );
  let missionsNow: () => readonly Mission[] = () => [];
  let pinsNow: () => readonly ChatPins[] = () => given.pins ?? [];
  const api = board.api({
    implement: {
      "question.stands": operation({
        label: "test.screen.stands",
        input: boardApi["question.stands"].input,
        depends: { readAskKey, readPinKey },
        run: ({ readAskKey, readPinKey }, { input }) => {
          const ask = input.ask === undefined ? undefined : readAskKey.run({ input: input.ask });
          const pin = input.pin === undefined ? undefined : readPinKey.run({ input: input.pin });

          const keysRead = () =>
            (input.ask === undefined || ask !== undefined) &&
            (input.pin === undefined || pin !== undefined);
          const askGone = () => {
            if (!ask) return undefined;

            const mission = missionsNow().find(
              (one) => one.project === ask.project && one.slug === ask.slug,
            );
            const leg = mission?.legs.find((one) => one.leg === ask.leg);
            if (leg?.state !== "ask") return { kind: "changed", newer: false } as const;
            if ((leg.textAt ?? leg.since) !== ask.since) {
              return { kind: "changed", newer: true } as const;
            }

            return undefined;
          };
          const pinGone = () => {
            if (!pin) return undefined;

            const chat = pinsNow().find(
              (one) => one.project === pin.project && one.slug === pin.slug,
            );
            if (!chat?.pins.some((one) => one.pin === pin.name && one.at === pin.at)) {
              return { kind: "changed", newer: false } as const;
            }

            return undefined;
          };

          if (!keysRead()) return { kind: "changed", newer: false } as const;

          const asked = askGone();
          if (asked) return asked;

          const pinned = pinGone();
          if (pinned) return pinned;

          return { kind: "stands" } as const;
        },
      }),
      "board.read": operation({
        label: "test.screen.read",
        input: boardApi["board.read"].input,
        run: () => ({ projects: [], asks: [] }),
      }),
      "mission.read": operation({
        label: "test.screen.detail",
        input: boardApi["mission.read"].input,
        run: () => ({ kind: "missing" }) as const,
      }),
      "ask.answer": operation({
        label: "test.screen.answer",
        input: boardApi["ask.answer"].input,
        run: async (_, { input }) => {
          answers.push(`${input.leg}: ${input.text}`);
          await given.answerHold?.held;
          if (given.answerRefuses) return { kind: "refused", why: given.answerRefuses } as const;

          const { answered, ...question } = input;
          const key = JSON.stringify(question);
          const conflict = (): string | undefined => {
            const current = write
              .get()
              .find((m) => m.slug === input.slug && m.project === input.project)
              ?.legs.find((l) => l.leg === input.leg);
            if (current?.state !== "ask") return undefined;
            if (input.since && input.since !== (current.textAt ?? current.since)) {
              return "The question changed. Check it before trying again.";
            }
            return otherAnswer(current.answered);
          };
          const otherAnswer = (at?: string) =>
            answered !== undefined && answered !== (at ?? "")
              ? "Another answer came first. Check it before trying again."
              : undefined;
          const prior = () => {
            if (input.since && given.answerNotes?.includes(key)) return { kind: "noted" } as const;
            const why = conflict();
            if (why) return { kind: "refused", why } as const;
            return undefined;
          };
          const known = prior();
          if (known) return known;

          // as the ledger: the human: note on the leg makes its ask answered (the board's leg.answered)
          for (const one of write.get().filter((m) => m.slug === input.slug)) {
            write.set({
              ...one,
              // no other leg of these tests asks: its mission moves again
              ...(given.answerMoves ? { state: "now" as const } : {}),
              legs: one.legs.map((l) =>
                l.leg !== input.leg || l.state !== "ask"
                  ? l
                  : given.answerMoves
                    ? leg(l.leg, "now", given.answerMoves, { since: answeredAt })
                    : { ...l, answered: answeredAt },
              ),
            });
          }

          if (given.answerNotes?.push(key) === 1) throw new Error("Link lost");
          return { kind: "noted" } as const;
        },
      }),
      "mission.run": operation({
        label: "test.screen.run",
        input: boardApi["mission.run"].input,
        run: async (_, { input }) => {
          asked.push(`${input.command} ${input.project}/${input.slug}`);
          if (input.command === "reporter" && given.reporterRun) {
            return { kind: "ran", ...(await given.reporterRun(input.project)) } as const;
          }

          if (input.command === "retire") await given.runHold?.held;
          if (input.slug === "broken") throw new Error("the link dropped");
          if (input.slug === "stuck") {
            return { kind: "failed", why: "mission/stuck is locked" } as const;
          }

          return { kind: "ran", code: 0, out: `${input.command} done\n`, err: "" } as const;
        },
      }),
      // a stub: no test starts, ends or sets a real doer
      ...firstOr(given.firstDoer),
      "doer.run": operation({
        label: "test.screen.doer",
        input: boardApi["doer.run"].input,
        run: (_, { input }) => {
          doerRan.push(input);
          const refused = given.doerRefuses;
          if (refused) {
            return { kind: "ran", code: 1, out: "", err: `mission: ${refused}\n` } as const;
          }
          return { kind: "ran", code: 0, out: `doer ${input.command} done\n`, err: "" } as const;
        },
      }),
      "projects.read": operation({
        label: "test.screen.projects",
        input: boardApi["projects.read"].input,
        run: () => ({ projects: [], parent: "", farDoer: given.farDoer }),
      }),
      "project.add": operation({
        label: "test.screen.addProject",
        input: boardApi["project.add"].input,
        run: () => ({ kind: "failed", why: "not here" }) as const,
      }),
      "mission.page": operation({
        label: "test.screen.page",
        input: boardApi["mission.page"].input,
        run: async (_, { input }) => {
          if (pageFails.left > 0) {
            pageFails.left -= 1;
            throw new Error("the page could not be read");
          }

          await given.pageGate?.held;
          if (given.pageLate) await new Promise((done) => setTimeout(done, given.pageLate));
          const branch = given.made?.[input.slug];
          return {
            page: `# ${input.slug}`,
            path: `docs/missions/${input.slug}.md`,
            ...(branch === undefined
              ? ({ worktree: "none", branch: "" } as const)
              : ({ worktree: "made", branch } as const)),
          };
        },
      }),
    },
  });

  const pinning = pinSide(given);
  const paseoSide = serverSide(fake.link);
  const server = await createScope({
    capsules: [
      board.live({ serve: true }),
      api,
      pinning.capsule,
      ...paseoSide.capsules,
      ...pinning.keeps,
      memory.server({ services: [board.live, board.api, board.pins, ...paseoSide.services] }),
    ],
    presets: [...paseoSide.presets, ...pinning.disk, ...offOf(given.farOff)],
  }).ready;
  const write = server.controller(missions);
  missionsNow = () => write.get();
  pinsNow = () => pinning.now();
  for (const one of given.missions) write.set(one);
  const { slow, paseoTab } = await linkOf(server, given);

  const store = given.store ?? localStorage;
  keepBrief(store, given.brief);
  const history = createMemoryHistory({ initialEntries: [path] });
  const backend = paseo({ store, go: (to) => (given.go ? given.go(to) : history.push(to)) });
  const starting = createScope({
    clock: given.clock,
    capsules: [
      exits({ store: localStorage }),
      memory.client({ peer: slow.peer }),
      board.live({
        read: memory.client,
        initial: {
          missions: given.first ? [{ read: "where", part: {}, members: given.missions }] : [],
        },
      }),
      board.api({ remote: memory.client }),
      board.pins({ remote: memory.client }),
      ...paseoTab,
      shell({ store }),
      backend,
      ...frameOf(given.frame),
    ],
    presets: [
      ...(given.presets ?? []),
      ...daemonOf(given.daemon).map((one) => preset(backend.daemon, async () => one)),
    ],
  });
  const tab = await starting.ready;

  const root = createRootRouteWithContext<{ scope: Scope.Starting }>()({
    component: () =>
      given.places ? (
        <div className="flex h-full flex-col">
          <div className="flex min-h-0 flex-1">
            <Rail />
            <Outlet />
          </div>
          <PhonePlaces />
        </div>
      ) : (
        <Outlet />
      ),
  });
  const screen = createRoute({
    getParentRoute: () => root,
    path: "/m/$project/$slug",
    // the app's route's own (src/routes.tsx): shown (entered, or another mission on the same route), the mission is
    // kept as the last one and opens on its chat (shell.showMission); before each move to it, its lead's chat is read
    onEnter: missionChat.options.onEnter,
    onStay: missionChat.options.onStay,
    beforeLoad: missionChat.options.beforeLoad,
    loader: ({ params }) => given.hold?.[params.slug]?.then(() => undefined),
    component: () => <MissionChat {...screen.useParams()} />,
  });
  const terminal = createRoute({
    getParentRoute: () => root,
    path: "/terminals/$terminal",
    validateSearch: (search: Record<string, unknown>) => ({
      space: typeof search.space === "string" ? search.space : "",
      host: typeof search.host === "string" ? search.host : "",
    }),
    component: () => <TerminalScreen {...terminal.useParams()} {...terminal.useSearch()} />,
  });
  const router = createRouter({
    routeTree: needsAppTree(path, given.appRoutes)
      ? routeTree
      : root.addChildren([
          createRoute({ getParentRoute: () => root, path: "/", component: () => null }),
          createRoute({
            getParentRoute: () => root,
            path: "/chats",
            // loaded as the app does, with the route: a test file may hold this module back (mobile-dock)
            component: lazyRouteComponent(() => import("@/chats/chats-screen"), "ChatsScreen"),
          }),
          createRoute({
            getParentRoute: () => root,
            path: "/chats/$agent",
            component: lazyRouteComponent(() => import("./chat-routes"), "ChatsAgentPage"),
          }),
          createRoute({
            getParentRoute: () => root,
            path: "/agents/$agent",
            component: lazyRouteComponent(() => import("./chat-routes"), "AgentPage"),
          }),
          createRoute({
            getParentRoute: () => root,
            path: "/hosts/$server/a/$agent",
            // the app's own (src/routes.tsx): the host is set for the agent before its chat reads
            loader: ({ params }) => tab.run(chatOnHost, { input: params }),
            component: lazyRouteComponent(() => import("./chat-routes"), "HostPage"),
          }),
          terminal,
          screen,
        ]),
    history,
    context: { scope: starting },
    ...intentOf(given.intent === true),
    ...fadeOf(given.switchFade === true, (input) => tab.run(shell.switchTypes, { input })),
  });
  const element = document.createElement("div");
  if (given.fill) {
    element.className = "flex flex-col";
    element.style.cssText = "position:fixed;inset:0";
  }
  document.body.append(element);
  const page = createRoot(element);
  await act(async () => {
    page.render(
      <ScopeProvider scope={tab}>
        <RouterProvider router={router} />
        <PluginToasts />
        <MovePanel />
      </ScopeProvider>,
    );
  });

  return {
    element,
    router,
    tab,
    server,
    backend,
    write,
    writePins: pinning.start(server.controller(pins)),
    unpins: pinning.unpins,
    asked,
    doerRan,
    stopped,
    routed,
    sends,
    sendIds,
    timelineReads,
    timelineFails,
    answers,
    /** How many answers on the workspaces came late, and how many reads of them were refused. */
    told: slow.told,
    reportersNow: (rows: object[]) => fake.tell({ kind: "all", entries: reporters(rows) }),
    assignedNow: (rows: Assigned[]) =>
      fake.tell({ kind: "all", entries: [...listed(given.leads ?? {}), ...assigned(rows)] }),
    /** The daemon lists these leads now, in place of the ones before (a lead gone, or a new one). */
    leadsNow: (leads: Record<string, string>) => fake.tell({ kind: "all", entries: listed(leads) }),
    farOut: () => farTell.listener?.({ kind: "reach", reach: "out" }),
    farAssignedNow: (rows: Assigned[]) =>
      farTell.listener?.({ kind: "all", entries: JSON.parse(JSON.stringify(assigned(rows, true))) }),
    /** The linked host lists these leads now (by slug: status; ids far-<slug>), in place of the ones before. */
    farNow: (leads: Record<string, string>) =>
      farTell.listener?.({
        kind: "all",
        entries: JSON.parse(
          JSON.stringify(
            Object.entries(leads).map(([slug, status]) => lead(`far-${slug}`, slug, status)),
          ),
        ),
      }),
    /** Each chat follow, as "<agent> <server>"; and a host's route that drops under one, as its follow hears. */
    follows,
    watches,
    stream,
    dropRoute: (agent: string) => endOf.get(agent)?.(),
    /** The daemon lists these leads and doers now (a doer's status, and its change time: a new message). */
    pairNow: (
      leads: Record<string, string>,
      /** by slug: its status, its change time, and (a newer doer) its id and start */
      doers: Record<string, { status: string; at: string; id?: string; since?: string }>,
    ) =>
      fake.tell({
        kind: "all",
        entries: [
          ...listed(leads),
          ...JSON.parse(
            JSON.stringify(
              Object.entries(doers).map(([slug, one]) =>
                doer(slug, one.status, one.at, one.id, one.since),
              ),
            ),
          ),
        ],
      }),
    close: async () => {
      // in act, so the page's effect cleanups run before the scope closes (Preact runs them after paint)
      await act(async () => page.unmount());
      element.remove();
      await tab.close();
      await server.close();
    },
  };
}

export type QuestionFiles = { files: Map<string, string>; down?: boolean };

const diskOf = (kept: QuestionFiles) => ({
  read: async (name: string) => kept.files.get(name) ?? "",
  write: async (name: string, text: string) => {
    if (kept.down) throw new Error("No space left on the disk");
    kept.files.set(name, text);
  },
});

/** The chats' pins on the stand-in server, and those the human took off, each as "<project>/<slug> <pin>" (unpins). */
function pinSide(given: { pins?: ChatPins[]; unpinRefuses?: string; questions?: QuestionFiles }) {
  const unpins: string[] = [];
  const files = given.questions;
  const keeper = questionServer({ env: {} });
  const taken = {
    move: operation({
      label: "test.screen.moveQuestion",
      input: pinsApi["question.move"].input,
      run: () => ({ kind: "kept" }) as const,
    }),
    seen: operation({
      label: "test.screen.seeQuestion",
      input: pinsApi["question.seen"].input,
      run: () => ({ kind: "kept" }) as const,
    }),
  };
  const held: { write?: { get(): readonly ChatPins[]; set(one: ChatPins): void } } = {};
  const capsule = board.pins({
    implement: {
      "pin.off": operation({
        label: "test.screen.unpin",
        input: pinsApi["pin.off"].input,
        run: (_, { input }) => {
          if (given.unpinRefuses) return { kind: "refused", why: given.unpinRefuses } as const;

          const { project, slug, pin, at } = input;
          const mine = held.write
            ?.get()
            .find((one) => one.project === project && one.slug === slug);
          const here = mine?.pins.find((one) => one.pin === pin);
          // as the ledger: one of another time than the human saw stays (src/board/ledgers.server.ts)
          if (here && here.at !== at) return { kind: "changed" } as const;

          unpins.push(`${project}/${slug} ${pin}`);
          if (mine) held.write?.set({ ...mine, pins: mine.pins.filter((one) => one !== here) });
          return { kind: "off" } as const;
        },
      }),
      "question.move": files ? keeper.move : taken.move,
      "question.seen": files ? keeper.seen : taken.seen,
    },
  });

  return {
    capsule,
    keeps: files ? [keeper] : [],
    disk: files ? [preset(questionDisk, async () => diskOf(files))] : [],
    unpins,
    now: () => held.write?.get() ?? given.pins ?? [],
    /** The server's pins from here on: the given ones, and what the test writes. */
    start: <Write extends { get(): readonly ChatPins[]; set(one: ChatPins): void }>(
      write: Write,
    ) => {
      held.write = write;
      for (const one of given.pins ?? []) write.set(one);
      return write;
    },
  };
}

const waitForTimeline = (late: number | Promise<void>) =>
  typeof late === "number" ? new Promise((done) => setTimeout(done, late)) : late;

/**
 * The daemon's timelines: an agent's newest items, all at once (a read after a cursor gets those after it); an agent
 * with none has an empty chat. Each entry is `{ seqStart, timestamp, item }`, numbered from 1.
 */
const timelineOf = (
  here: Record<string, readonly object[]>,
  far: Record<string, readonly object[]>,
  late: number | Promise<void>,
  reads: string[],
  fails: Set<string>,
) => {
  const of = (server?: string) => (server ? far : here);
  return async (
    agent: string,
    limit?: number,
    after?: { seq: number },
    _before?: unknown,
    server?: string,
  ) => {
    const all = of(server);
    reads.push(`${agent} ${limit ?? ""}`);
    if (fails.has(agent)) throw new Error("Paseo is down");

    if (late) await waitForTimeline(late);
    const entries = (all[agent] ?? []).filter(
      (one) => !after || Number(Reflect.get(one, "seqStart")) > after.seq,
    );
    const last = (all[agent] ?? []).length;
    return JSON.parse(
      JSON.stringify({
        entries,
        startCursor: entries.length ? { epoch: "e1", seq: 1 } : null,
        endCursor: last ? { epoch: "e1", seq: last } : null,
        reset: false,
        hasOlder: false,
        hasNewer: false,
      }),
    );
  };
};

/** The daemon's timelines, when the test gives them (else the fake link refuses each read). */
const timelinesOf = (
  given: {
    timelines?: Record<string, readonly object[]>;
    farTimelines?: Record<string, readonly object[]>;
    timelineLate?: number | Promise<void>;
    logs?: Record<string, ReturnType<typeof chatLog>>;
  },
  reads: string[],
  fails: Set<string>,
): Partial<Pick<Link, "timeline">> => {
  const { logs } = given;
  if (logs) {
    return {
      timeline: async (agent, limit, after, before, server = "") => {
        reads.push(`${agent} ${limit}`);
        const log = logs[`${server} ${agent}`];
        if (!log || fails.has(agent)) throw new Error("Paseo is down");
        return log.page(limit, after, before);
      },
    };
  }
  return given.timelines
    ? {
        timeline: timelineOf(
          given.timelines,
          given.farTimelines ?? given.timelines,
          given.timelineLate ?? 0,
          reads,
          fails,
        ),
      }
    : {};
};

/** A link pointed at preloads its route, as the app's router does (cmds/browser.tsx); off: no preload. */
const intentOf = (on: boolean) => (on ? { defaultPreload: "intent" as const } : {});

/** The router's view transition from one mission to another, as the app's (cmds/browser.tsx); off: none. */
const fadeOf = (on: boolean, types: (move: { from: string; to: string }) => string[] | false) =>
  on
    ? {
        defaultViewTransition: {
          types: ({
            fromLocation,
            toLocation,
          }: {
            fromLocation?: { pathname: string };
            toLocation: { pathname: string };
          }) => types({ from: fromLocation?.pathname ?? "", to: toLocation.pathname }),
        },
      }
    : {};

/** The brief a test starts with, wide: open as the tab keeps it (unless it keeps one), or as a first visit finds it. */
const keepBrief = (store: Pick<Storage, "getItem" | "setItem">, brief?: "first") => {
  if (brief !== "first" && store.getItem(briefKey) === null) store.setItem(briefKey, "open");
};

/**
 * A per-test store: what the tab keeps, in memory, so no other test's kept state (a pane's width, the brief folded,
 * the last chat) reaches it through the page's shared localStorage.
 */
export const memoryStore = (kept: Record<string, string> = {}) => {
  const all = new Map(Object.entries(kept));
  return {
    getItem: (key: string) => all.get(key) ?? null,
    setItem: (key: string, value: string) => void all.set(key, value),
  };
};

/**
 * The tab's link to the server: slow or refused on the workspaces when asked; Paseo's half, from the page's first data
 * when asked (what the server's firstPage puts in), once the server has read the daemon, as a live server long has.
 */
async function linkOf<Server extends Scope.Handle>(
  server: Server,
  given: {
    spaces?: readonly object[];
    spacesReply?: Promise<void>;
    spacesRefused?: boolean;
    farReply?: Promise<void>;
    first?: boolean;
    farLeads?: Record<string, string>;
  },
) {
  const spaces = server.resolve(workspaces.where({}));
  await expect.poll(() => spaces.get().length).toBe(given.spaces?.length ?? 0);
  const far = server.resolve(farLeads.where({}));
  await expect.poll(() => far.get().length).toBe(Object.keys(given.farLeads ?? {}).length);
  // each linked host's reach once its leads are told (a test with far leads lists host "far"), as firstPage carries it
  const hosts = server.controller(farReach);
  await expect
    .poll(() => {
      const now = Object.values(hosts.get());
      return now.length === (given.farLeads ? 1 : 0) && now.every((one) => one.reach !== "unread");
    })
    .toBe(true);

  const slow = slowOf(server, given);
  const first = {
    agents: [{ read: "where", part: {}, members: server.resolve(agents.where({})).get() }] as const,
    workspaces: [{ read: "where", part: {}, members: spaces.get() }] as const,
    farLeads: [{ read: "where", part: {}, members: far.get() }] as const,
    farReach: hosts.get(),
  };
  const paseoTab = given.first
    ? [
        bridge.live({ read: memory.client, initial: first }),
        bridge.api({ remote: memory.client }),
        menus.live({ read: memory.client }),
        menus.api({ remote: memory.client }),
        terms.live({ read: memory.client }),
        terms.api({ remote: memory.client }),
      ]
    : tabSide();
  return { slow, paseoTab };
}

/** The link's slow part, if any: the workspaces (late or refused), else the linked hosts' reach (late), else none. */
function slowOf<Peer extends object>(
  server: Peer,
  given: { spacesReply?: Promise<void>; spacesRefused?: boolean; farReply?: Promise<void> },
) {
  if (given.spacesReply || given.spacesRefused) {
    return late(server, {
      reply: given.spacesReply ?? Promise.resolve(),
      refused: given.spacesRefused === true,
      on: /workspace/i,
    });
  }
  if (given.farReply) {
    return late(server, { reply: given.farReply, refused: false, on: /farReach/i });
  }
  return { peer: server, told: { late: 0, refused: 0, came: 0 } };
}

/** What a call on `target` gives back: its value, a function bound to it. */
const bound = (target: object, key: string | symbol) => {
  const value: unknown = Reflect.get(target, key);
  return typeof value === "function" ? value.bind(target) : value;
};

/**
 * Each matching answer waits for `reply`, or none comes (`refused`). The rest arrive at once.
 * The memory wire runs a stream in a session of the peer, its
 * answers given to `push`. `told` counts each, so a test sees that it matched: a wire that changed would match none.
 */
function late<Peer extends object>(
  server: Peer,
  { reply, refused, on }: { reply: Promise<void>; refused: boolean; on: RegExp },
) {
  // late: answers held back; came: those given to the tab since; refused: reads not served
  const told = { late: 0, refused: 0, came: 0 };
  const slowed = (run: (...args: unknown[]) => unknown) => (op: unknown, call: unknown) => {
    const input: unknown = Reflect.get(Object(call), "input");
    const push: unknown = Reflect.get(Object(input), "push");
    const said = `${String(Reflect.get(Object(input), "address"))} ${String(Reflect.get(Object(input), "text"))}`;

    if (typeof push !== "function" || !on.test(said)) return run(op, call);
    // refused: the stream is not served (the wire reads it as missing)
    if (refused) {
      told.refused += 1;
      return Promise.resolve(false);
    }

    return run(op, {
      ...Object(call),
      input: {
        ...Object(input),
        push: (answer: unknown) => {
          told.late += 1;
          void reply.then(() => {
            told.came += 1;
            push(answer);
          });
          return true;
        },
      },
    });
  };
  const peer = new Proxy(server, {
    get: (target, key) => {
      const value = bound(target, key);
      if (key !== "createSession" || typeof value !== "function") return value;
      return (...args: unknown[]) => {
        const session: unknown = value(...args);
        if (typeof session !== "object" || session === null) return session;
        return new Proxy(session, {
          get: (inner, name) => {
            const one = bound(inner, name);
            return name === "run" && typeof one === "function" ? slowed(one) : one;
          },
        });
      };
    },
  });
  return { peer, told };
}

/** A button, a link or a menu item by its words, in `within`. */
export const named = (within: ParentNode, name: string) =>
  [...within.querySelectorAll<HTMLElement>("button, a, summary, [role='menuitem']")].find(
    (one) => one.textContent?.trim() === name,
  );

export const click = async (one: HTMLElement | null | undefined) => {
  if (!one) throw new Error("nothing to click");
  await act(async () => one.click());
};
