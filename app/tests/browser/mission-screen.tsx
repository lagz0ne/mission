import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope, operation } from "@tinkered/core";
import { memory, preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { board } from "@/board";
import { boardApi, missions, type Leg, type Mission } from "@/board/contract";
import { MissionChat } from "@/chats/mission-chat";
import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { shell } from "@/shell";

import "@/style.css";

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
const lead = (id: string, slug: string, status: string) => ({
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

/**
 * A tab on `path`, with these missions and leads (`<slug>: <status>`, the lead's id `lead-<slug>`). The page of a
 * mission is "# <slug>" in a project with worktrees, none made yet. A mission in `hold` loads when its promise does,
 * so a test can keep a navigation to it pending. The first `pageFails` reads of a page fail, as a server that could not
 * read it; a read of a page waits for `pageGate` while it holds.
 */
export async function openMission(
  path: string,
  given: {
    missions: Mission[];
    leads?: Record<string, string>;
    hold?: Record<string, Promise<void>>;
    pageFails?: number;
    pageGate?: { held: Promise<void> };
    /** The leads' sub-agents, as the daemon lists them (listProviderSubagents). */
    subagents?: object[];
    /** The workspaces, as the daemon lists them. */
    spaces?: Parameters<typeof fakeLink>[3];
    /** How long the tab waits for each answer on the workspaces, in ms, as a tab over a slow link (none: at once). */
    spacesLate?: number;
    /** The server refuses the tab's read of the workspaces, as one that cannot answer it: a fault. */
    spacesRefused?: boolean;
    /** The screen fills the view, as the app's does (fixed, a column): its foot stays at the bottom as it draws. */
    fill?: boolean;
  },
) {
  const pageFails = { left: given.pageFails ?? 0 };
  const asked: string[] = [];
  const stopped: string[] = [];
  const answers: string[] = [];
  const listed = (leads: Record<string, string>) =>
    JSON.parse(
      JSON.stringify(
        Object.entries(leads).map(([slug, status]) => lead(`lead-${slug}`, slug, status)),
      ),
    );
  const fake = fakeLink(
    listed(given.leads ?? {}),
    false,
    {
      call: async (method, args) => {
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
        if (method !== "cancelAgent") throw new Error(`no ${method} in this test`);
        if (args[0] === "lead-stuck") throw new Error("lead-stuck did not stop");
        stopped.push(String(args[0]));
        return true;
      },
      observe: (_method, _args, listener) => {
        setTimeout(() => listener({ kind: "snapshot", value: { subscriptionId: "s" } }), 0);
        return () => undefined;
      },
    },
    given.spaces,
  );
  const api = board.api({
    implement: {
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
        run: (_, { input }) => {
          answers.push(`${input.leg}: ${input.text}`);
          return { kind: "noted" } as const;
        },
      }),
      "mission.run": operation({
        label: "test.screen.run",
        input: boardApi["mission.run"].input,
        run: (_, { input }) => {
          asked.push(`${input.command} ${input.project}/${input.slug}`);
          if (input.slug === "stuck") {
            return { kind: "failed", why: "mission/stuck is locked" } as const;
          }

          return { kind: "ran", code: 0, out: `${input.command} done\n`, err: "" } as const;
        },
      }),
      "projects.read": operation({
        label: "test.screen.projects",
        input: boardApi["projects.read"].input,
        run: () => ({ projects: [], parent: "" }),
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
          return {
            page: `# ${input.slug}`,
            path: `docs/missions/${input.slug}.md`,
            worktree: "none",
            branch: "",
          } as const;
        },
      }),
    },
  });

  const paseoSide = serverSide(fake.link);
  const server = await createScope({
    capsules: [
      board.live({ serve: true }),
      api,
      ...paseoSide.capsules,
      memory.server({ services: [board.live, board.api, ...paseoSide.services] }),
    ],
    presets: paseoSide.presets,
  }).ready;
  const write = server.controller(missions);
  for (const one of given.missions) write.set(one);

  const backend = paseo({ store: localStorage, go: () => undefined });
  const tab = await createScope({
    capsules: [
      exits({ store: localStorage }),
      memory.client({
        peer:
          given.spacesLate || given.spacesRefused
            ? late(server, { ms: given.spacesLate ?? 0, refused: given.spacesRefused === true })
            : server,
      }),
      board.live({ read: memory.client }),
      board.api({ remote: memory.client }),
      ...tabSide(),
      shell({ store: localStorage }),
      backend,
    ],
    presets: [preset(backend.daemon, async () => daemon)],
  }).ready;

  const root = createRootRoute();
  const screen = createRoute({
    getParentRoute: () => root,
    path: "/m/$project/$slug",
    // as the app's route (src/routes.tsx): shown (entered, or another mission on the same route), the mission is kept
    // as the last one and opens on its chat (shell.showMission)
    onEnter: ({ params, pathname }) =>
      void tab.run(shell.showMission, { input: { ...params, path: pathname } }),
    onStay: ({ params, pathname }) =>
      void tab.run(shell.showMission, { input: { ...params, path: pathname } }),
    loader: ({ params }) => given.hold?.[params.slug],
    component: () => <MissionChat {...screen.useParams()} />,
  });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: () => null }),
      screen,
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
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
      </ScopeProvider>,
    );
  });

  return {
    element,
    router,
    tab,
    server,
    write,
    asked,
    stopped,
    answers,
    /** The daemon lists these leads now, in place of the ones before (a lead gone, or a new one). */
    leadsNow: (leads: Record<string, string>) => fake.tell({ kind: "all", entries: listed(leads) }),
    close: async () => {
      page.unmount();
      element.remove();
      await tab.close();
      await server.close();
    },
  };
}

/** What a call on `target` gives back: its value, a function bound to it. */
const bound = (target: object, key: string | symbol) => {
  const value: unknown = Reflect.get(target, key);
  return typeof value === "function" ? value.bind(target) : value;
};

/**
 * The server as a tab over a slow link sees it: each answer on the workspaces (their stream and its state) comes `ms`
 * late, or none comes (`refused`); the rest at once. The memory wire runs a stream in a session of the peer, its
 * answers given to `push`.
 */
function late<Peer extends object>(
  server: Peer,
  { ms, refused }: { ms: number; refused: boolean },
): Peer {
  const slowed = (run: (...args: unknown[]) => unknown) => (op: unknown, call: unknown) => {
    const input: unknown = Reflect.get(Object(call), "input");
    const push: unknown = Reflect.get(Object(input), "push");
    const said = `${String(Reflect.get(Object(input), "address"))} ${String(Reflect.get(Object(input), "text"))}`;

    if (typeof push !== "function" || !/workspace/i.test(said)) return run(op, call);
    // refused: the stream is not served (the wire reads it as missing)
    if (refused) return Promise.resolve(false);
    return run(op, {
      ...Object(call),
      input: {
        ...Object(input),
        push: (told: unknown) => {
          setTimeout(() => push(told), ms);
          return true;
        },
      },
    });
  };
  return new Proxy(server, {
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
