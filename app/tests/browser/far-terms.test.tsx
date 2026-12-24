import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { makeTestClock, preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser/context";

import { paseo } from "@/paseo";
import { bridge } from "@/paseo/bridge";
import { followVia, inputVia, type Told } from "@/paseo/bridge.server";
import type { TermInput, TermSeen } from "@/paseo/contract";
import type { Daemon } from "@/paseo/daemon";
import { loadHosts } from "@/paseo/hosts";
import { Permits } from "@/paseo/permits";
import { TerminalScreen } from "@/paseo/terminal-screen";
import { terminalList } from "@/paseo/terminals";
import { endTerm, liveTerms, loadAll } from "@/terms/terms";
import { TermsScreen } from "@/terms/terms-screen";

import { fakeLink, joined } from "./paseo-side";

import "@/style.css";

// A far lead's terminals (a lead on a linked host; mission/bugee S7): the terminal it waits in is on its host, so the
// page lists, asks, follows, types in and ends it through that host. Home's "Terminal not found" says nothing of it,
// and a host out of reach cannot know. Two fake daemons: home, and the host "srv-far"; only the daemons are fake.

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

/** Home's workspace of its own lead. */
const workspace = JSON.parse(
  JSON.stringify({
    id: "w1",
    projectId: "mission",
    projectDisplayName: "mission",
    projectRootPath: "/mission",
    workspaceDirectory: "/mission/w1",
    projectKind: "git",
    workspaceKind: "worktree",
    name: "w1",
    status: "idle",
    createdAt: "2026-12-17T08:00:00Z",
  }),
);

/** A lead that waits in a terminal: `id` on its host, in workspace `space` at `cwd`. */
const lead = (id: string, slug: string, terminal: string, space: string, cwd: string) => ({
  agent: {
    id,
    title: `m: mission/${slug}`,
    status: "running",
    provider: "claude",
    workspaceId: space,
    cwd,
    createdAt: "2026-12-17T08:00:00Z",
    updatedAt: "2026-12-17T08:00:00Z",
    requiresAttention: false,
    labels: { role: "lead", project: "mission", mission: slug },
    pendingPermissions: [],
    metadata: { terminal: { id: terminal, workspace: space, name: "For you: sudo true" } },
  },
  project: { projectName: "mission" },
});

/** The daemon's hosts: one linked host, online. */
const farHosts = {
  self: { serverId: "srv-self", label: "home" },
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

/** The name made from each terminal's id (src/terms/name.ts): no name was given. */
const named: Readonly<Record<string, string>> = { t1: "honest-stork-12e", t7: "warm-yak-92e" };

const waits = (id: string) => `Waits for you in a terminal: ${named[id] ?? id}Open`;

/**
 * Home has its lead "a1", waiting in t1 (listed there); the host srv-far has the lead "far-a", waiting in t7. Home has
 * no t7: asked of it, it says "Terminal not found". `far.listed`: the far host's terminals; `far.dead`: the ones it has
 * not; `far.out`: its route cannot open. `calls`, `follows`, `typed`: each by "<server or home> ...".
 */
/** The far host's agents watch, as the server holds it: a test tells it a change. */
const farTold: { listener: (told: Told) => void } = { listener: () => undefined };

async function setUp(
  first: string,
  far: {
    listed: string[];
    dead: string[];
    out: boolean;
    followOut?: boolean;
    held?: Promise<void>;
    refused?: boolean;
  },
) {
  const calls: string[] = [];
  const follows: string[] = [];
  const typed: string[] = [];
  const farTerms = far.listed.map((id) => ({ id, name: `Far ${id}` }));

  const fake = fakeLink(
    JSON.parse(JSON.stringify([lead("a1", "app", "t1", "w1", "/mission/w1")])),
    false,
    {
      call: async (method, args, server) => {
        const where = server ?? "home";
        calls.push(`${where} ${method} ${JSON.stringify(args)}`);
        if (where !== "home" && far.out) throw new Error(`host ${where} is not reachable`);

        // a host answers its list when `far.held` lets it
        if (where !== "home") await far.held;
        const answers: Record<string, unknown> = {
          listHosts: farHosts,
          listTerminals: {
            terminals: where === "home" ? [{ id: "t1", name: "Terminal 1" }] : [...farTerms],
          },
          killTerminal: { terminalId: args[0], success: !far.refused },
        };
        if (method in answers) return answers[method];

        throw new Error(`no ${method} in this test`);
      },
      term: (terminal: string, listener: (seen: TermSeen) => void, server?: string) => {
        const where = server ?? "home";
        follows.push(`${where} ${terminal}`);
        if (where !== "home" && (far.out || far.followOut)) {
          listener({ kind: "end", error: `host ${where} is not reachable` });
          return () => undefined;
        }

        const has = where === "home" ? terminal === "t1" : !far.dead.includes(terminal);
        if (!has) {
          listener({ kind: "end", error: "Terminal not found" });
          return () => undefined;
        }

        listener({ kind: "begin", rows: 24, cols: 80 });
        listener({ kind: "data", data: btoa(`hello from ${terminal} on ${where}\r\n$ `) });
        listener({ kind: "ready" });
        return () => undefined;
      },
      input: (
        terminal: string,
        message: TermInput,
        server?: string,
        told?: (error: string | null) => void,
      ) => {
        typed.push(`${server ?? "home"} ${terminal} ${JSON.stringify(message)}`);
        told?.(server !== undefined && far.out ? `host ${server} is not reachable` : null);
      },
      hosts: async () => farHosts,
      watchHost: (_server, listener) => {
        farTold.listener = listener;
        const told = setTimeout(
          () =>
            listener({
              kind: "all",
              entries: JSON.parse(JSON.stringify([lead("far-a", "far", "t7", "wf", "/far/wf")])),
            }),
          0,
        );
        return () => clearTimeout(told);
      },
    },
    [workspace],
  );
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });
  const root = createRootRoute();
  const terminal = createRoute({
    getParentRoute: () => root,
    path: "/terminals/$terminal",
    validateSearch: (search: Record<string, unknown>) => ({
      space: typeof search.space === "string" ? search.space : "",
      ...(typeof search.host === "string" && search.host !== "" ? { host: search.host } : {}),
    }),
    component: () => <TerminalScreen {...terminal.useParams()} {...terminal.useSearch()} />,
  });
  // an agent's asks, as its chat and /asks show them
  const asks = createRoute({
    getParentRoute: () => root,
    path: "/a/$agent",
    component: () => <Permits {...asks.useParams()} />,
  });
  // every terminal: the way back from a far one
  const all = createRoute({
    getParentRoute: () => root,
    path: "/terminals",
    component: () => <TermsScreen />,
  });
  const router = createRouter({
    routeTree: root.addChildren([all, terminal, asks]),
    history: createMemoryHistory({ initialEntries: [first] }),
  });
  const host = document.createElement("div");
  host.style.cssText = "display:flex;flex-direction:column;width:640px;height:480px";
  document.body.append(host);
  const page = createRoot(host);
  await act(async () =>
    page.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );
  // the tab has the far lead's row
  const farRows = live.resolve(bridge.live.farLeads.where({}));
  const watching = farRows.watch(() => undefined);
  await expect.poll(() => farRows.get().length).toBe(1);
  return {
    live,
    calls,
    follows,
    typed,
    heard: () => live.resolve(terminalList).heard,
    host,
    router,
    close: async () => {
      watching();
      await act(async () => page.unmount());
      host.remove();
      await live.close();
    },
  };
}

/** What a terminal's screen shows, as text. */
const shown = (host: HTMLElement) => host.querySelector(".xterm-rows")?.textContent ?? "";

test("a far lead's waiting terminal is asked of its host, not home: its link stays, opens there, and its keys go there", async () => {
  const { calls, follows, typed, heard, host, router, close } = await setUp("/a/far-a", {
    listed: [],
    dead: [],
    out: false,
  });

  await expect.poll(() => host.querySelector("[data-term-wait=t7]")?.textContent).toBe(waits("t7"));
  // its host lists its workspace's terminals; they do not list t7, so its host is asked of it, and has it
  await expect
    .poll(() => calls)
    .toContain('srv-far listTerminals ["/far/wf",null,{"workspaceId":"wf"}]');
  await expect.poll(() => heard()["srv-far wf t7"]).toBe("here");
  expect(follows).toEqual(["srv-far t7"]);
  await act(async () => new Promise((done) => setTimeout(done, 300)));
  expect(host.querySelector("[data-term-wait=t7]")?.textContent).toBe(waits("t7"));

  // it opens through its host, and the keys go there
  await userEvent.click(host.querySelector("[data-term-wait=t7]") ?? host);
  await expect.poll(() => router.state.location.href).toBe("/terminals/t7?space=wf&host=srv-far");
  await expect.poll(() => shown(host), { timeout: 15_000 }).toContain("hello from t7 on srv-far");
  // its head knows the far lead waits there, and what it runs (the lead's note), though its host lists no t7
  await expect
    .poll(() => host.querySelector("[data-terminal-head] [data-term-about]")?.textContent)
    .toBe("waits for you·sudo true");
  await userEvent.click(host.querySelector(".xterm") ?? host);
  await userEvent.keyboard("x");
  await expect.poll(() => typed).toContain('srv-far t7 {"type":"input","data":"x"}');
  await userEvent.click(host.querySelector("[aria-label=Tab]") ?? host);
  await expect
    .poll(() => typed)
    .toContain(`srv-far t7 ${JSON.stringify({ type: "input", data: "\t" })}`);
  expect(typed.filter((one) => one.startsWith("home "))).toEqual([]);
  expect(follows.filter((one) => one.startsWith("home "))).toEqual([]);

  // its way back is every terminal (its workspace is not this daemon's); End ends it on its host, and goes there
  // Check the named breadcrumb separately from the phone's history arrow.
  const crumb = host.querySelector("header div a[href='/terminals']");
  expect(crumb?.textContent).toBe("Terminals");
  await userEvent.click(host.querySelector("[aria-label='End this terminal']") ?? host);
  await expect.poll(() => router.state.location.pathname).toBe("/terminals");
  expect(calls).toContain('srv-far killTerminal ["t7"]');
  expect(calls).not.toContain('home killTerminal ["t7"]');

  await close();
});

test("a home lead's waiting terminal is still asked of home", async () => {
  const { calls, follows, host, close } = await setUp("/a/a1", {
    listed: [],
    dead: [],
    out: false,
  });

  await expect.poll(() => host.querySelector("[data-term-wait=t1]")?.textContent).toBe(waits("t1"));
  await expect
    .poll(() => calls)
    .toContain('home listTerminals ["/mission/w1",null,{"workspaceId":"w1"}]');
  expect(calls.filter((one) => one.startsWith("srv-far "))).toEqual([]);
  expect(follows).toEqual([]);

  await close();
});

test("only the far lead's own host says its terminal is gone; a host out of reach cannot know, and keeps the link", async () => {
  // its host has no t7: the link goes
  const gone = await setUp("/a/far-a", { listed: [], dead: ["t7"], out: false });
  await expect.poll(() => gone.heard()["srv-far wf t7"]).toBe("gone");
  await expect.poll(() => gone.host.querySelector("[data-term-wait]")).toBeNull();
  expect(gone.follows).toEqual(["srv-far t7"]);
  await gone.close();

  // its host is out of reach: unknown, never gone, and the link stays
  const out = await setUp("/a/far-a", { listed: [], dead: [], out: true });
  await expect
    .poll(() => out.calls)
    .toContain('srv-far listTerminals ["/far/wf",null,{"workspaceId":"wf"}]');
  await act(async () => new Promise((done) => setTimeout(done, 300)));
  expect(out.host.querySelector("[data-term-wait=t7]")?.textContent).toBe(waits("t7"));
  expect(out.heard()).toEqual({});
  expect(out.follows.filter((one) => one.startsWith("home "))).toEqual([]);
  await out.close();
});

test("every terminal: home's and each far lead's host's; one ended on its host", async () => {
  const { live, calls, close } = await setUp("/a/none", { listed: ["t7"], dead: [], out: false });

  expect(await live.run(loadAll, { input: {} })).toEqual({ kind: "read", count: 2 });
  expect(calls).toContain("home listTerminals []");
  expect(calls).toContain("srv-far listTerminals []");
  expect(live.resolve(liveTerms).terms.map((one) => `${one.server ?? "home"} ${one.id}`)).toEqual([
    "home t1",
    "srv-far t7",
  ]);

  expect(await live.run(endTerm, { input: { id: "t7" } })).toEqual({ kind: "ended" });
  expect(calls).toContain('srv-far killTerminal ["t7"]');
  expect(calls).not.toContain('home killTerminal ["t7"]');

  await close();
});

test("every terminal: a far lead waiting in its host's terminal marks its row, as at home", async () => {
  const { host, router, close } = await setUp("/terminals", {
    listed: ["t7"],
    dead: [],
    out: false,
  });

  await expect
    .poll(() => host.querySelector("[data-terminal=t7] [data-term-waits]")?.textContent, {
      timeout: 15_000,
    })
    .toBe("waits on you");
  expect(host.querySelector("[data-terminal=t7] [data-term-name]")?.textContent).toBe("Far t7");

  // its lead's wait in the chat names it as its row does: Paseo's name, not the lead's "For you:" note
  await act(async () => router.history.push("/a/far-a"));
  await expect
    .poll(() => host.querySelector("[data-term-wait=t7]")?.textContent, { timeout: 15_000 })
    .toBe("Waits for you in a terminal: Far t7Open");

  await close();
});

test("End requires daemon confirmation from the linked host on the list and detail", async () => {
  const { live, calls, host, router, close } = await setUp("/terminals/t7?space=wf&host=srv-far", {
    listed: ["t7"],
    dead: [],
    out: false,
    refused: true,
  });
  try {
    await expect.poll(() => shown(host), { timeout: 15_000 }).toContain("hello from t7 on srv-far");
    await userEvent.click(host.querySelector("[aria-label='End this terminal']") ?? host);
    await expect
      .poll(() => host.querySelector("[role=alert]")?.textContent)
      .toBe("Paseo did not confirm the terminal ended");
    expect(router.state.location.pathname).toBe("/terminals/t7");

    expect(await live.run(loadAll, { input: {} })).toEqual({ kind: "read", count: 2 });
    expect(await live.run(endTerm, { input: { id: "t7" } })).toEqual({
      kind: "failed",
      error: "Paseo did not confirm the terminal ended",
    });
    expect(calls.filter((call) => call.includes("killTerminal"))).toEqual([
      'srv-far killTerminal ["t7"]',
      'srv-far killTerminal ["t7"]',
    ]);
  } finally {
    await close();
  }
});

test("a far host out of reach: every terminal says why, and keeps that host's last ones", async () => {
  const far = { listed: ["t7"], dead: [], out: false };
  const { live, close } = await setUp("/a/none", far);
  expect(await live.run(loadAll, { input: {} })).toEqual({ kind: "read", count: 2 });

  far.out = true;
  expect(await live.run(loadAll, { input: {} })).toEqual({ kind: "read", count: 2 });
  expect(live.resolve(liveTerms).error).toBe("host srv-far is not reachable");
  expect(live.resolve(liveTerms).terms.map((one) => one.id)).toEqual(["t1", "t7"]);

  await close();
});

for (const server of ["srv-self", "srv-far"]) {
  test(`a terminal's workspace back link waits for host identity: ${server}`, async () => {
    const { host, live, follows, close } = await setUp(`/terminals/t1?space=w1&host=${server}`, {
      listed: ["t1"],
      dead: [],
      out: false,
    });
    const back = () => host.querySelector("[data-terminal-head] a")?.getAttribute("href");

    try {
      await expect.poll(back).toBe("/terminals");
      await expect.poll(() => follows).toEqual([`${server} t1`]);
      expect(await live.run(loadHosts, { input: {} })).toEqual({ kind: "listed", count: 1 });

      const expected = server === "srv-self" ? "/workspaces/w1/terminals" : "/terminals";
      await expect.poll(back).toBe(expected);
      expect(follows).toEqual([`${server} t1`]);
    } finally {
      await close();
    }
  });
}

test("a far terminal's link, opened anew (a reload): it follows the host its link names, not home", async () => {
  const { follows, typed, host, close } = await setUp("/terminals/t8?space=wf&host=srv-far", {
    listed: [],
    dead: [],
    out: false,
  });

  await expect.poll(() => shown(host), { timeout: 15_000 }).toContain("hello from t8 on srv-far");
  expect(follows).toEqual(["srv-far t8"]);
  await userEvent.click(host.querySelector("[aria-label=Escape]") ?? host);
  await expect
    .poll(() => typed)
    .toContain(`srv-far t8 ${JSON.stringify({ type: "input", data: "\x1b" })}`);

  await close();
});

test("a far lead's host that cannot follow its terminal: the ask ends with why, unknown, and the link stays; keys there say why", async () => {
  const { follows, heard, host, close } = await setUp("/a/far-a", {
    listed: [],
    dead: [],
    out: false,
    followOut: true,
  });

  await expect.poll(() => follows).toEqual(["srv-far t7"]);
  await expect.poll(() => heard()["srv-far wf t7"]).toBe("unknown");
  expect(host.querySelector("[data-term-wait=t7]")?.textContent).toBe(waits("t7"));
  await close();

  const out = await setUp("/a/none", { listed: [], dead: [], out: true });
  expect(
    await out.live.run(bridge.api["terminal.input"], {
      input: { terminal: "t7", message: { type: "input", data: "x" }, server: "srv-far" },
    }),
  ).toEqual({ kind: "failed", error: "host srv-far is not reachable" });
  await out.close();
});

test("every terminal: a host with no far lead any more drops its terminals at the next read", async () => {
  const { live, close } = await setUp("/a/none", { listed: ["t7"], dead: [], out: false });
  expect(await live.run(loadAll, { input: {} })).toEqual({ kind: "read", count: 2 });

  // its lead goes: the host is not read, and its terminals leave the list
  await act(async () => farTold.listener({ kind: "remove", id: "far-a" }));
  const rows = live.resolve(bridge.live.farLeads.where({}));
  const watching = rows.watch(() => undefined);
  await expect.poll(() => rows.get().length).toBe(0);
  expect(await live.run(loadAll, { input: {} })).toEqual({ kind: "read", count: 1 });
  expect(live.resolve(liveTerms).terms.map((one) => one.id)).toEqual(["t1"]);

  watching();
  await close();
});

test("every terminal: home's show before a slow host answers; the host's come after", async () => {
  let land = () => {};
  const held = new Promise<void>((done) => {
    land = done;
  });
  const { live, close } = await setUp("/a/none", { listed: ["t7"], dead: [], out: false, held });

  const reading = live.run(loadAll, { input: {} });
  await expect.poll(() => live.resolve(liveTerms).terms.map((one) => one.id)).toEqual(["t1"]);
  land();
  expect(await reading).toEqual({ kind: "read", count: 2 });
  expect(live.resolve(liveTerms).terms.map((one) => one.id)).toEqual(["t1", "t7"]);

  await close();
});

/**
 * A daemon's client, as the server holds one: `has` its terminals; each follow it opens is kept as "<name> <id>", each
 * key as "<name> <id> <data>". Its status watch tells the state now, then each change, as Paseo's does; `drop` loses
 * its link, and then keys throw, as Paseo's client does.
 */
function daemonClient(name: string, has: string[], opened: string[], replays = true) {
  const status = new Set<Parameters<DaemonClient["subscribeConnectionStatus"]>[0]>();
  const held = { on: true };

  const beforeFollow: string[][] = [];
  const sent: string[] = [];
  const self = {
    sent,
    beforeFollow,
    drop: () => {
      held.on = false;
      status.forEach((one) => one({ status: "disconnected" }));
    },
    observeTerminal: (
      terminal: string,
      receive: Parameters<DaemonClient["observeTerminal"]>[1],
    ) => {
      beforeFollow.push([...sent]);
      opened.push(`${name} ${terminal}`);
      if (!has.includes(terminal)) {
        return {
          subscriptionId: null,
          ready: Promise.reject(
            Object.assign(new Error("rpc"), { userMessage: "Terminal not found" }),
          ),
          subscribe: () => () => undefined,
          release: async () => undefined,
        };
      }

      setTimeout(() => {
        if (!replays) return;
        const at = { terminalId: terminal, subscriptionId: "s1" };
        receive({ ...at, type: "replay", replay: { type: "begin", rows: 24, cols: 80 } });
        receive({ ...at, type: "replay", replay: { type: "end" } });
      }, 0);
      return {
        subscriptionId: "s1",
        ready: Promise.resolve(
          JSON.parse(
            JSON.stringify({ subscriptionId: "s1", terminalId: terminal, slot: 1, error: null }),
          ),
        ),
        subscribe: () => () => undefined,
        release: async () => undefined,
      };
    },
    subscribeConnectionStatus: (
      listener: Parameters<DaemonClient["subscribeConnectionStatus"]>[0],
    ) => {
      status.add(listener);
      listener(held.on ? { status: "connected" } : { status: "disconnected" });
      return () => void status.delete(listener);
    },
    sendTerminalInput: (terminal: string, message: TermInput) => {
      if (!held.on) throw new Error("Transport not connected");
      sent.push(`${name} ${terminal} ${JSON.stringify(message)}`);
    },
  };
  return self;
}

/** Home and the host srv-far, each a fake daemon, and the routes to hosts as the server opens them (`via`). */
function twoDaemons() {
  const opened: string[] = [];
  const home = daemonClient("home", ["t1"], opened);
  const routes = new Map<string, Promise<ReturnType<typeof daemonClient>>>([
    ["srv-far", Promise.resolve(daemonClient("srv-far", ["t7"], opened))],
  ]);
  const via = (server?: string) =>
    server === undefined
      ? Promise.resolve(home)
      : (routes.get(server) ?? Promise.reject(new Error(`no route to ${server}`)));
  return { opened, home, routes, via };
}

test("the server follows a terminal on the daemon that has it: a host's through its route; one never opened ends it, never as gone", async () => {
  const scope = await createScope({ capsules: [exits({ store: localStorage })] }).ready;
  const { opened, routes, via } = twoDaemons();
  const late = { open: () => {} };
  routes.set(
    "srv-late",
    new Promise((done) => {
      late.open = () => done(daemonClient("srv-late", ["t7"], opened));
    }),
  );
  const follow = async (terminal: string, server?: string) => {
    const seen: TermSeen[] = [];
    const stop = await scope.run(followVia, {
      input: { via, terminal, server, listener: (one) => seen.push(one) },
    });
    return { seen, stop };
  };

  // t7 is the host's: its stream comes through the route, and home is not asked
  const there = await follow("t7", "srv-far");
  await expect
    .poll(() => there.seen)
    .toEqual([{ kind: "begin", rows: 24, cols: 80 }, { kind: "ready" }]);
  expect(opened).toEqual(["srv-far t7"]);
  there.stop();

  // home has no t7: its own words, from home only
  const mine = await follow("t7");
  await expect.poll(() => mine.seen).toEqual([{ kind: "end", error: "Terminal not found" }]);
  mine.stop();

  // no route: out of reach
  const away = await follow("t7", "srv-gone");
  await expect
    .poll(() => away.seen)
    .toEqual([{ kind: "end", error: "Host srv-gone out of reach: no route to srv-gone" }]);

  // let go before its route opens: nothing is followed
  const before = await follow("t7", "srv-late");
  before.stop();
  late.open();
  await act(async () => new Promise((done) => setTimeout(done, 50)));
  expect(before.seen).toEqual([]);
  expect(opened).toEqual(["srv-far t7", "home t7"]);

  await scope.close();
});

test("a host's route that drops is opened again, with its follow; one that stays gone ends the follow with why, not as gone", async () => {
  const clock = makeTestClock({ now: 0 });
  const scope = await createScope({ clock, capsules: [exits({ store: localStorage })] }).ready;
  const { opened, routes, via } = twoDaemons();
  const first = await routes.get("srv-far");
  const seen: TermSeen[] = [];
  const stop = await scope.run(followVia, {
    input: {
      via,
      terminal: "t7",
      server: "srv-far",
      preferred: () => ({ rows: 10, cols: 32 }),
      listener: (one) => seen.push(one),
    },
  });
  await expect.poll(() => seen.length).toBe(2);
  /** Time goes on, a wait at a time, until `done`. */
  const until = async (done: () => boolean) => {
    for (let step = 0; step < 30 && !done(); step += 1) {
      clock.advance(500);
      await new Promise((later) => setTimeout(later, 5));
    }
  };

  // the route drops; the server opens a new one, and the terminal's screen comes again through it
  const second = daemonClient("srv-far again", ["t7"], opened);
  routes.set("srv-far", Promise.resolve(second));
  first?.drop();
  await until(() => seen.length === 4);
  const claim = 't7 {"type":"resize","rows":10,"cols":32,"intent":"claim"}';
  expect(first?.beforeFollow).toEqual([[`srv-far ${claim}`]]);
  expect(second.beforeFollow).toEqual([[`srv-far again ${claim}`]]);
  expect(opened).toEqual(["srv-far t7", "srv-far again t7"]);
  expect(seen.slice(2)).toEqual([{ kind: "begin", rows: 24, cols: 80 }, { kind: "ready" }]);

  // it drops again, and no route opens: after its tries, the follow ends with why
  routes.delete("srv-far");
  second.drop();
  await until(() => seen.length === 5);
  expect(seen.at(-1)).toEqual({ kind: "end", error: "The route to host srv-far closed" });
  expect(opened).toEqual(["srv-far t7", "srv-far again t7"]);

  stop();
  await scope.close();
});

test("a host's route that drops again and again before its terminal is ready: its tries count across the drops, then the follow ends", async () => {
  const clock = makeTestClock({ now: 0 });
  const scope = await createScope({ clock, capsules: [exits({ store: localStorage })] }).ready;
  const opened: string[] = [];
  // each route opens, then drops at once: the terminal never says it is ready
  const via = async () => {
    const one = daemonClient("srv-flap", ["t7"], opened, false);
    one.drop();
    return one;
  };
  const seen: TermSeen[] = [];
  const stop = await scope.run(followVia, {
    input: { via, terminal: "t7", server: "srv-flap", listener: (one) => seen.push(one) },
  });

  for (let step = 0; step < 40 && seen.length === 0; step += 1) {
    clock.advance(500);
    await new Promise((later) => setTimeout(later, 5));
  }
  expect(seen).toEqual([{ kind: "end", error: "The route to host srv-flap closed" }]);
  // the first open, then its tries
  expect(opened.length).toBe(5);

  stop();
  await scope.close();
});

test("keys to a host's terminal go through its route: sent, or why not; never a throw nobody hears", async () => {
  const scope = await createScope({ capsules: [exits({ store: localStorage })] }).ready;
  const { home, routes, via } = twoDaemons();
  const far = await routes.get("srv-far");
  const key = (server: string) =>
    scope.run(inputVia, {
      input: { via, terminal: "t7", message: { type: "input", data: "x" }, server },
    });

  expect(await key("srv-far")).toEqual({ kind: "sent" });
  expect(far?.sent).toEqual(['srv-far t7 {"type":"input","data":"x"}']);
  expect(home.sent).toEqual([]);

  // its link is gone: the client throws, and the tab hears why
  far?.drop();
  expect(await key("srv-far")).toEqual({ kind: "failed", error: "Transport not connected" });

  // no route
  expect(await key("srv-gone")).toEqual({ kind: "failed", error: "no route to srv-gone" });

  await scope.close();
});
