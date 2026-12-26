import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { cdp, page } from "vite-plus/test/browser/context";
import { z } from "zod/mini";

import type { Login, LoginBook } from "@/paseo/account-contract";
import { readLogins } from "@/paseo/account-logins";
import {
  checkRetire,
  followRetire,
  openRetire,
  retireDraft,
  routeRetire,
  runRetire,
  setRetire,
} from "@/paseo/account-retire";
import { AccountsSection } from "@/paseo/accounts-tab";
import { readEngines, saveEngines } from "@/paseo/engines";
import { readHarnesses } from "@/paseo/harness";
import { cli } from "@/paseo/profile-cli.server";
import { readProfiles } from "@/paseo/profiles";

import "@/style.css";

import { silentBook } from "./accounts-place";
import { loginWorkspace } from "./login-workspace";
import { enginesChanges, fakeLink, joined, loginsNow } from "./paseo-side";

// Accounts > Pause and Remove in a page: the work on it in two groups, one button, then what was done. Four Claude Code subscriptions:
// Max (to retire) and Team on this server ("home") and a linked one ("lab"); Solo on home only; Pro is out. Every
// name is made up.

type Agent = {
  id: string;
  provider: string;
  status: string;
  title?: string;
  updatedAt?: string;
  pendingPermissions?: unknown[];
  labels: Record<string, string>;
};

type Profile = { extends: string; enabled?: boolean; env?: Record<string, string> };

const models = [{ id: "opus", label: "Opus" }];

const place = (server: string, provider: string): Login["places"][number] => ({
  server,
  serverName: server === "home" ? "This server" : "lab",
  provider,
  enabled: true,
  signedIn: true,
  leads: 1,
  chats: 0,
});

const login = (
  key: string,
  name: string,
  status: Login["status"],
  left: number,
  places: Login["places"],
): Login => ({
  key,
  harness: "claude",
  kind: "subscription",
  name,
  status,
  room: { left, resetsAt: "", source: "usage", at: new Date().toISOString() },
  places,
});

const patchSaid = z.object({
  removeProviders: z.optional(z.array(z.string())),
  providers: z.optional(z.record(z.string(), z.object({ enabled: z.boolean() }))),
});

/** A config's profiles after a patch, as Paseo merges it: removeProviders out, the rest merged in. */
const patched = (sets: Record<string, Profile>, patch: unknown) => {
  const said = patchSaid.parse(patch);
  const kept = Object.fromEntries(
    Object.entries(sets).filter(([id]) => !said.removeProviders?.includes(id)),
  );
  for (const [id, set] of Object.entries(said.providers ?? {})) {
    kept[id] = { extends: "claude", ...kept[id], ...set };
  }
  return kept;
};

/** A profile on Claude Code; its own login folder, when it has one (a check on a linked server needs it). */
const profile = (folder = ""): Profile =>
  folder ? { extends: "claude", env: { CLAUDE_CONFIG_DIR: folder } } : { extends: "claude" };

async function mount() {
  const providers: Record<string, Record<string, Profile>> = {
    home: {
      "claude-max": profile(),
      "claude-team": profile("/team"),
      "claude-solo": profile("/solo"),
      "claude-pro": profile("/pro"),
    },
    lab: {
      "claude-max": profile("/max"),
      "claude-team": profile("/team"),
      "claude-pro": profile("/pro"),
    },
  };
  const agents: Record<string, Agent[]> = {
    home: [
      {
        id: "lead-a",
        provider: "claude-max",
        status: "idle",
        labels: { role: "lead", project: "web", mission: "fix" },
      },
      { id: "chat-a", provider: "claude-max", status: "running", title: "Notes", labels: {} },
    ],
    lab: [
      {
        id: "lead-b",
        provider: "claude-max",
        status: "idle",
        labels: { role: "lead", project: "api", mission: "speed" },
      },
    ],
  };
  // hold: one agents read held until the test lets it go; slow: one switch held; broken: a switch or an archive Paseo
  // refuses; archived: the chats archived, in order; blind: no config read after a write; hung: lab answers no call
  // until the test lets it go; asked: the calls lab got meanwhile
  const state: {
    held: number;
    hold?: Promise<void>;
    slow?: Promise<void>;
    broken: string;
    archived: unknown[];
    blind: boolean;
    wrote: boolean;
    hung?: Promise<void>;
    asked: string[];
  } = { held: 0, broken: "", archived: [], blind: false, wrote: false, asked: [] };
  loginsNow.book = {
    kind: "read",
    home: "home",
    logins: [
      login("sub-max", "Max", "ready", 64, [
        place("home", "claude-max"),
        place("lab", "claude-max"),
      ]),
      login("sub-team", "Team", "ready", 25, [
        place("home", "claude-team"),
        place("lab", "claude-team"),
      ]),
      login("sub-solo", "Solo", "low", 10, [place("home", "claude-solo")]),
      login("sub-pro", "Pro", "out", 0, [place("home", "claude-pro"), place("lab", "claude-pro")]),
    ],
    servers: [
      // this server is known by its id, not by its place here
      { server: "lab", name: "lab", note: "" },
      { server: "home", name: "This server", note: "" },
    ],
    note: "",
  };

  const answers: Record<string, (at: string, args: readonly unknown[]) => unknown> = {
    listHosts: () => ({
      self: { serverId: "home", label: "This server" },
      hosts: [{ serverId: "lab", label: "lab", status: "online", enabled: true }],
    }),
    getLastServerInfoMessage: (at) => ({ serverId: at }),
    getDaemonConfig: (at) => {
      if (state.blind && state.wrote) throw new Error("offline");
      return { config: { providers: structuredClone(providers[at] ?? {}) } };
    },
    patchDaemonConfig: (at, args) => {
      state.wrote = true;
      providers[at] = patched(providers[at] ?? {}, args[0]);
      return {};
    },
    getProvidersSnapshot: (at) => ({
      entries: Object.entries(providers[at] ?? {}).map(([provider, set]) => ({
        provider,
        label: provider.replace("claude-", ""),
        status: "ready",
        enabled: set.enabled ?? true,
        source: "custom",
        models,
      })),
    }),
    listProviderUsage: () => ({ providers: [] }),
    listAvailableProviders: () => ({ providers: [] }),
    fetchAgents: async (at) => {
      const hold = state.hold;
      state.hold = undefined;
      if (hold) {
        state.held++;
        await hold;
      }
      return {
        entries: (agents[at] ?? []).map((agent) => ({ agent: { ...agent } })),
        pageInfo: { nextCursor: null },
      };
    },
    archiveAgent: (at, [id]) => {
      if (id === state.broken) throw new Error("Paseo refused");
      state.archived.push(id);
      agents[at] = (agents[at] ?? []).filter((one) => one.id !== id);
      return {};
    },
    createTerminal: () => ({ terminal: { id: "check" } }),
    captureTerminal: () => ({ lines: ["LOGIN_YES"] }),
    killTerminal: () => ({}),
    switchAgentProvider: async (at, args) => {
      await state.slow;
      const agent = agents[at]?.find((one) => one.id === args[0]);
      if (agent?.id === state.broken) throw new Error("Paseo refused");
      if (agent?.status === "running") return { deliveryStatus: "queued" };

      // it moves to the profile asked for
      const asked = z.object({ provider: z.string() }).safeParse(args[1]);
      if (agent && asked.success) agent.provider = asked.data.provider;
      return {};
    },
  };
  const fake = fakeLink([], false, {
    call: async (method, args, server) => {
      if (state.hung && server === "lab") {
        state.asked.push(method);
        await state.hung;
        throw new Error("no answer");
      }
      return (
        loginWorkspace(method, args ?? [], server) ??
        (answers[method] ?? (() => null))(server ?? "home", args ?? [])
      );
    },
  });
  const run = async () => ({ code: 0, out: '{"loggedIn":true}' });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
    server: [
      preset(cli, async () => ({ run, exec: run, feed: run, where: async (name: string) => name })),
    ],
  });

  const root = createRootRoute();
  // the place as the app has it: /accounts, and /accounts/$login beside its menu
  const accounts = createRoute({
    getParentRoute: () => root,
    path: "/accounts",
    component: () => (
      <div className="flex h-dvh flex-col">
        <AccountsSection />
      </div>
    ),
  });
  const picked = createRoute({
    getParentRoute: () => accounts,
    path: "$login",
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([accounts.addChildren([picked])]),
    history: createMemoryHistory({ initialEntries: ["/accounts"] }),
  });
  const host = document.createElement("div");
  document.body.append(host);
  const view = createRoot(host);
  await act(async () =>
    view.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );
  await Promise.all([
    live.run(readLogins, { input: {} }),
    live.run(readProfiles, { input: {} }),
    live.run(readEngines, { input: {} }),
    live.run(readHarnesses, { input: {} }),
  ]);
  const close = async () => {
    await act(async () => view.unmount());
    host.remove();
    await live.close();
  };
  return { live, host, close, providers, agents, state };
}

const click = async (button: Element | null | undefined) => {
  if (!(button instanceof HTMLButtonElement) && !(button instanceof HTMLInputElement)) {
    throw new Error("Missing the button");
  }
  await act(async () => button.click());
};

const pick = async (select: Element | null | undefined, value: string) => {
  if (!(select instanceof HTMLSelectElement)) throw new Error("Missing the select");
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

const dialog = () => document.querySelector("[data-retire-dialog]");
const inDialog = (selector: string) => dialog()?.querySelector(selector) ?? null;
const words = (selector: string) => inDialog(selector)?.textContent ?? "";

/** The rows of a group: "<server>/<id> <its state in words>". */
const group = (pick: "move" | "archive") =>
  [...(inDialog("[data-group='" + pick + "']")?.querySelectorAll("[data-run-row]") ?? [])].map(
    (row) =>
      row.getAttribute("data-run-row") + " " + row.querySelector("[data-row-state]")?.textContent,
  );

/** The accounts all moves can go to. */
const offered = () =>
  [...(inDialog("[data-one]")?.querySelectorAll("option") ?? [])].map((one) => one.textContent);

const states = (kind: "move-line" | "change") =>
  [...(dialog()?.querySelectorAll("[data-" + kind + "]") ?? [])].map(
    (line) =>
      line.getAttribute("data-" + kind) +
      " " +
      line.getAttribute(kind === "change" ? "data-change-state" : "data-line-state"),
  );

/** A tap on a login's row in the menu: its page opens at /accounts/<key>. */
const openLogin = async (host: HTMLElement, key: string) => {
  await expect.poll(() => host.querySelector(`[data-login='${key}']`)).not.toBeNull();
  const link = host.querySelector(`[data-login='${key}']`);
  if (!(link instanceof HTMLAnchorElement)) throw new Error("Missing the link");
  await act(async () => link.click());
};

/** A picture for the human, only when VITE_SHOT is set: app/.shots/<name>.png. */
const shot = async (name: string) => {
  if (import.meta.env.VITE_SHOT) await page.screenshot({ path: `../../.shots/${name}.png` });
};

test("desktop: Remove moves its work to the account with most room on each server, then removes it there, read back", async () => {
  await page.viewport(1440, 900);
  const { live, host, close, providers, agents } = await mount();

  try {
    await openLogin(host, "sub-max");
    await expect.poll(() => host.querySelector("[data-retire='remove']")).not.toBeNull();

    // What is on it: two leads and a chat in a turn; all of it is alive, so all of it moves
    await click(host.querySelector("[data-retire='remove']"));
    await expect
      .poll(() => group("move"))
      .toEqual([
        "home/lead-a Lead of web/fix · This server",
        "home/chat-a Working now · This server",
        "lab/lead-b Lead of api/speed · lab",
      ]);
    expect(group("archive")).toEqual([]);
    expect(words("[data-hand-over]")).toBe("Move 3 and remove");

    // one account for all: Solo is not on lab and Pro is out, so only Team can take them
    expect(offered()).toEqual(["Team · 25% left"]);
    expect(live.resolve(retireDraft).rows?.map((row) => row.to)).toEqual(
      Array(3).fill("claude-team"),
    );
    await shot("account-retire-1440");

    // the tick to delete its folder is there (this server is one of its servers)
    await click(inDialog("[data-wipe]"));
    expect(live.resolve(retireDraft).wipe).toBe(true);

    // Hand over: lab changes at once; this server waits for the chat's turn
    await click(inDialog("[data-hand-over]"));
    await expect
      .poll(() => states("move-line"))
      .toEqual(["home/lead-a moved", "home/chat-a waits", "lab/lead-b moved"]);
    await expect
      .poll(() => states("change"))
      .toEqual(["home/claude-max waits", "lab/claude-max done"]);
    expect(providers.lab?.["claude-max"]).toBeUndefined();
    expect(providers.home?.["claude-max"]).toBeDefined();
    await shot("account-retire-hand-1440");

    // a read again while its turn runs: it still waits
    expect(await live.run(followRetire, { input: {} })).toMatchObject({
      kind: "followed",
      waiting: 1,
    });

    // the turn ends and the chat moves: read again, verified, then this server changes, and its folder
    const chat = agents.home?.find((one) => one.id === "chat-a");
    Object.assign(chat ?? {}, { provider: "claude-team", status: "idle" });
    expect(await live.run(followRetire, { input: {} })).toMatchObject({
      kind: "followed",
      waiting: 0,
      changes: [
        { state: "done", said: "Removed from this server. Its login folder: it has none." },
        { state: "done", said: "Removed from this server." },
      ],
    });
    expect(providers.home?.["claude-max"]).toBeUndefined();
    await expect
      .poll(() => states("change"))
      .toEqual(["home/claude-max done", "lab/claude-max done"]);

    await click(inDialog("[data-close]"));
    await expect.poll(dialog).toBeNull();
  } finally {
    await close();
  }
});

for (const mode of ["pause", "remove", "takeoff"] as const) {
  test(mode + " from one account's page changes only the picked profile", async () => {
    const { live, close, providers, agents } = await mount();
    try {
      agents.home = [];
      agents.lab = [];
      const places = [
        place("home", "claude-max"),
        place("home", "claude-team"),
        place("lab", "claude-max"),
      ];
      loginsNow.book = {
        ...loginsNow.book,
        logins: [login("sub-max", "Max", "ready", 64, places)],
      };
      await live.run(readLogins, { input: {} });

      const input = { key: "sub-max", mode, server: "home", provider: "claude-max" };
      expect(await live.run(openRetire, { input })).toEqual({ kind: "open", rows: 0 });
      expect(await live.run(runRetire, { input: {} })).toMatchObject({
        kind: "handed",
        changes: [{ server: "home", provider: "claude-max", state: "done" }],
      });
      expect(providers.home?.["claude-team"]).toEqual(profile("/team"));
      expect(providers.lab?.["claude-max"]).toEqual(profile("/max"));
    } finally {
      await close();
    }
  });
}

test("phone: Pause with nothing on it only confirms; it is off on every server, and out of the rolling", async () => {
  await page.viewport(390, 844);
  const { live, close, providers, agents } = await mount();

  try {
    // Max's profile on this server is "work", which the test server's rolling holds (with "claude")
    const onWork = () => {
      agents.home = [];
      agents.lab = [];

      const home = providers.home ?? {};
      home.work = profile();
      delete home["claude-max"];

      loginsNow.book = {
        ...loginsNow.book,
        logins: loginsNow.book.logins.map((one) =>
          one.key === "sub-max"
            ? { ...one, places: [place("home", "work"), place("lab", "claude-max")] }
            : one,
        ),
      };
    };
    onWork();
    await live.run(readLogins, { input: {} });
    // the default lead runs on Max ("work") too: it goes to the account left in the rolling
    await live.run(saveEngines, {
      input: {
        lead: { provider: "work", model: "opus" },
        mode: "auto",
        thinking: "high",
        rotation: { accounts: ["claude", "work"], switchAt: 95, fallback: [] },
      },
    });
    await live.run(readEngines, { input: {} });
    const before = enginesChanges.length;

    expect(await live.run(openRetire, { input: { key: "sub-max", mode: "pause" } })).toEqual({
      kind: "open",
      rows: 0,
    });
    await expect.poll(() => dialog()?.getBoundingClientRect().width).toBe(390);
    expect(words("h2")).toBe("Pause Max");
    expect(words("[data-retire-empty]")).toBe("Nothing runs on it.");
    // nothing to move: no account is asked; pause keeps the login: no tick to delete it
    expect(inDialog("[data-one]")).toBeNull();
    expect(inDialog("[data-wipe]")).toBeNull();
    expect(words("[data-hand-over]")).toBe("Pause");
    await shot("account-retire-empty-390");

    expect(await live.run(runRetire, { input: {} })).toMatchObject({
      kind: "handed",
      lines: [],
      changes: [
        { server: "home", state: "done", said: "Paused on this server." },
        { server: "lab", state: "done", said: "Paused on this server." },
      ],
    });
    expect(providers.home?.work?.enabled).toBe(false);
    expect(providers.lab?.["claude-max"]?.enabled).toBe(false);
    expect(enginesChanges.length).toBe(before + 1);
    expect(enginesChanges.at(-1)?.rotation?.accounts).toEqual(["claude"]);
    expect(enginesChanges.at(-1)?.lead).toEqual({ provider: "claude", model: "opus" });
    expect(live.resolve(retireDraft).rolled).toBe("");
  } finally {
    await close();
  }
});

test("a paused account that is only a fallback leaves the fallback list too", async () => {
  await page.viewport(1440, 900);
  const { live, close, providers, agents } = await mount();

  try {
    // Max's profile on this server is "spare": not in the rolling, only its fallback
    agents.home = [];
    agents.lab = [];

    const home = providers.home ?? {};
    home.spare = profile();
    delete home["claude-max"];

    loginsNow.book = {
      ...loginsNow.book,
      logins: loginsNow.book.logins.map((one) =>
        one.key === "sub-max"
          ? { ...one, places: [place("home", "spare"), place("lab", "claude-max")] }
          : one,
      ),
    };
    await live.run(readLogins, { input: {} });
    await live.run(saveEngines, {
      input: {
        lead: { provider: "claude", model: "opus" },
        mode: "auto",
        thinking: "high",
        rotation: { accounts: ["claude", "work"], switchAt: 95, fallback: ["spare", "other"] },
      },
    });
    await live.run(readEngines, { input: {} });
    const before = enginesChanges.length;

    expect(await live.run(openRetire, { input: { key: "sub-max", mode: "pause" } })).toEqual({
      kind: "open",
      rows: 0,
    });
    expect(await live.run(runRetire, { input: {} })).toMatchObject({ kind: "handed" });

    // the rolling and the lead stay; only the fallback loses it
    expect(enginesChanges.length).toBe(before + 1);
    expect(enginesChanges.at(-1)?.rotation).toEqual({
      accounts: ["claude", "work"],
      switchAt: 95,
      fallback: ["other"],
    });
    expect(enginesChanges.at(-1)?.lead).toEqual({ provider: "claude", model: "opus" });
  } finally {
    await close();
  }
});

test("take off a server: only that server's work moves, and only there it changes; the other stays", async () => {
  await page.viewport(1440, 900);
  const { live, host, close, providers } = await mount();

  try {
    const found = async (selector: string) => {
      await expect.poll(() => host.querySelector(selector)).not.toBeNull();
      return host.querySelector(selector);
    };

    await openLogin(host, "sub-max");
    await click(await found("[data-place='lab'] [data-place-menu]"));
    await click(await found("[data-take-off='lab']"));
    await expect.poll(() => dialog()?.querySelectorAll("[data-run-row]").length).toBe(1);
    expect(words("[data-run-row='lab/lead-b']")).toContain("api/speed");

    expect(words("[data-hand-over]")).toBe("Move 1 and take off");
    // lab is not this server: no tick to delete a folder there
    expect(inDialog("[data-wipe]")).toBeNull();
    expect(await live.run(runRetire, { input: {} })).toMatchObject({
      kind: "handed",
      changes: [{ server: "lab", state: "done" }],
    });
    expect(providers.lab?.["claude-max"]).toBeUndefined();
    expect(providers.home?.["claude-max"]).toBeDefined();
  } finally {
    await close();
  }
});

test("a move that fails holds its server's change; a change refused or not sure says so, and Check again sends it again", async () => {
  await page.viewport(1440, 900);
  const { live, close, providers, agents, state } = await mount();

  try {
    // lab's lead cannot move: lab does not change; this server's work moves, but a new chat came on meanwhile
    state.broken = "lead-b";
    const home = agents.home ?? [];
    Object.assign(home.find((one) => one.id === "chat-a") ?? {}, { status: "idle" });
    await live.run(openRetire, { input: { key: "sub-max", mode: "remove" } });
    let release = () => {};
    state.slow = new Promise<void>((done) => (release = done));
    const handing = live.run(runRetire, { input: {} });
    await expect.poll(() => live.resolve(retireDraft).lines.at(0)?.state).toBe("moving");
    // while it runs, nothing else in the dialog changes
    await live.run(setRetire, { input: { wipe: true } });
    expect(live.resolve(retireDraft).wipe).toBe(false);
    expect(await live.run(routeRetire, { input: { one: "sub-team" } })).toEqual({ kind: "busy" });
    expect(await live.run(openRetire, { input: { key: null } })).toEqual({ kind: "busy" });
    expect(await live.run(runRetire, { input: {} })).toEqual({ kind: "none" });
    expect(await live.run(followRetire, { input: {} })).toEqual({ kind: "none" });
    expect(await live.run(checkRetire, { input: {} })).toEqual({ kind: "none" });
    home.push({ id: "chat-new", provider: "claude-max", status: "idle", title: "New", labels: {} });
    state.slow = undefined;
    release();
    expect(await handing).toMatchObject({
      kind: "handed",
      changes: [
        {
          server: "home",
          state: "failed",
          said: "1 lead or chat still runs on it here. Move them first.",
        },
        {
          server: "lab",
          state: "held",
          said: "Not all of its work is done, so it does not change.",
        },
      ],
    });
    expect(providers.lab?.["claude-max"]).toBeDefined();
    await expect.poll(() => inDialog("[data-check-again]")).not.toBeNull();

    // the new chat leaves; the answer of the next write does not come: not sure
    home.splice(
      home.findIndex((one) => one.id === "chat-new"),
      1,
    );
    state.blind = true;
    state.wrote = false;
    expect(await live.run(checkRetire, { input: {} })).toMatchObject({
      kind: "checked",
      changes: [
        { state: "unknown", said: "Not sure it changed on this server. Check again." },
        { state: "held" },
      ],
    });

    // Check again: a read shows it gone, so it is done
    state.blind = false;
    await click(inDialog("[data-check-again]"));
    await expect
      .poll(() => states("change"))
      .toEqual(["home/claude-max done", "lab/claude-max held"]);
    expect(await live.run(checkRetire, { input: {} })).toEqual({ kind: "none" });
  } finally {
    await close();
  }
});

test("the dialog: missing, a server's own, closed, stale, pending; where a row goes", async () => {
  await page.viewport(1440, 900);
  const { live, close, state, agents } = await mount();

  try {
    expect(await live.run(openRetire, { input: { key: "gone" } })).toEqual({ kind: "missing" });
    // the server's own sign-in: a remove says so before any work is read
    loginsNow.book = {
      ...loginsNow.book,
      logins: [
        ...loginsNow.book.logins,
        login("sub-own", "Claude", "out", 0, [place("home", "claude")]),
      ],
    };
    await live.run(readLogins, { input: {} });
    expect(await live.run(openRetire, { input: { key: "sub-own", mode: "remove" } })).toEqual({
      kind: "own",
    });
    expect(live.resolve(retireDraft)).toMatchObject({ own: ["This server"], rows: null });
    expect(await live.run(runRetire, { input: {} })).toEqual({ kind: "none" });
    expect(
      await live.run(openRetire, { input: { key: "sub-solo", mode: "takeoff", server: "lab" } }),
    ).toEqual({ kind: "missing" });
    // no rows yet: none to route
    expect(await live.run(routeRetire, { input: { one: "sub-team" } })).toEqual({ kind: "busy" });

    const first = live.run(openRetire, { input: { key: "sub-max", mode: "remove" } });
    const second = live.run(openRetire, { input: { key: "sub-max", mode: "remove" } });
    expect(await first).toEqual({ kind: "stale" });
    expect(await second).toEqual({ kind: "open", rows: 3 });
    const goes = () =>
      live.resolve(retireDraft).rows?.map((row) => row.id + ">" + (row.to || row.pick));
    const route = (input: { one?: string; row?: string }) => live.run(routeRetire, { input });

    // Solo is not on lab: it can take them only once lab's lead does not move
    await route({ one: "sub-solo" });
    expect(goes()).toEqual(["lead-a>claude-team", "chat-a>claude-team", "lead-b>claude-team"]);
    await route({ row: "lab/lead-b" });
    expect(goes()).toEqual(["lead-a>claude-solo", "chat-a>claude-solo", "lead-b>archive"]);
    // a chat that works only moves
    await route({ row: "home/chat-a" });
    expect(goes()).toEqual(["lead-a>claude-solo", "chat-a>claude-solo", "lead-b>archive"]);
    await route({ row: "lab/lead-b" });
    expect(goes()).toEqual(["lead-a>claude-team", "chat-a>claude-team", "lead-b>claude-team"]);

    // the chat waits: a hand-over that waits opens again, not a new one; it cannot run twice
    expect(await live.run(runRetire, { input: {} })).toMatchObject({ kind: "handed" });
    expect(await live.run(openRetire, { input: { key: null } })).toEqual({ kind: "closed" });
    expect(await live.run(openRetire, { input: { key: "sub-solo", mode: "pause" } })).toEqual({
      kind: "pending",
    });
    expect(live.resolve(retireDraft)).toMatchObject({ open: true, key: "sub-max" });
    expect(await live.run(runRetire, { input: {} })).toEqual({ kind: "none" });

    // a follow while one still reads: none; a new dialog meanwhile shows this one
    let release = () => {};
    state.hold = new Promise<void>((done) => (release = done));
    const reading = live.run(followRetire, { input: {} });
    await expect.poll(() => state.held).toBe(1);
    expect(await live.run(followRetire, { input: {} })).toEqual({ kind: "none" });
    expect(await live.run(openRetire, { input: { key: "sub-team", mode: "pause" } })).toEqual({
      kind: "pending",
    });
    release();
    expect(await reading).toMatchObject({ kind: "followed", waiting: 1 });

    // its turn ends, and the change of this server runs: nothing waits any more
    Object.assign(agents.home?.find((one) => one.id === "chat-a") ?? {}, {
      provider: "claude-team",
      status: "idle",
    });
    expect(await live.run(followRetire, { input: {} })).toMatchObject({
      kind: "followed",
      waiting: 0,
    });
    expect(await live.run(followRetire, { input: {} })).toEqual({ kind: "none" });
    expect(await live.run(openRetire, { input: { key: null } })).toEqual({ kind: "closed" });
  } finally {
    await close();
  }
});

test("an account signed out on a server is not offered there, even when it is ready elsewhere", async () => {
  await page.viewport(1440, 900);
  const { live, close } = await mount();

  try {
    loginsNow.book = {
      ...loginsNow.book,
      logins: loginsNow.book.logins.map((one) =>
        one.key === "sub-team"
          ? {
              ...one,
              places: [
                place("home", "claude-team"),
                { ...place("lab", "claude-team"), signedIn: false },
              ],
            }
          : one,
      ),
    };
    await live.run(readLogins, { input: {} });

    await live.run(openRetire, { input: { key: "sub-max", mode: "remove" } });
    expect(
      live.resolve(retireDraft).rows?.map((row) => row.server + "/" + row.id + ">" + row.to),
    ).toEqual(["home/lead-a>claude-team", "home/chat-a>claude-team", "lab/lead-b>"]);
    expect(words("[data-nowhere]")).toBe("No other account on lab can take it.");
    expect(inDialog("[data-hand-over]")?.hasAttribute("disabled")).toBe(true);
    expect(await live.run(runRetire, { input: {} })).toEqual({ kind: "none" });

    // archived instead, it needs none
    await click(inDialog("[data-run-row='lab/lead-b']"));
    expect(group("archive")).toEqual(["lab/lead-b Lead of api/speed · lab"]);
    expect(words("[data-hand-over]")).toBe("Move 2, archive 1 and remove");
    expect(inDialog("[data-hand-over]")?.hasAttribute("disabled")).toBe(false);
  } finally {
    await close();
  }
});

/** The dialog fades in: until it has, a picture shows the page through it. */
const faded = () => Promise.all((dialog()?.getAnimations() ?? []).map((one) => one.finished));

const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

const chat = (id: string, title: string, hours: number, more: Partial<Agent> = {}): Agent => ({
  id,
  provider: "claude-max",
  status: "idle",
  title,
  updatedAt: ago(hours),
  labels: {},
  ...more,
});

/** Max's work on this server alone: a lead, one that works, one that asks, one used today, and three that need not stay. */
const mixed = (): Agent[] => [
  chat("lead-a", "Lead", 72, { labels: { role: "lead", project: "web", mission: "fix" } }),
  chat("chat-a", "Notes", 0, { status: "running" }),
  chat("chat-q", "Which port?", 30, { pendingPermissions: [{}] }),
  chat("chat-t", "Release text", 2),
  chat("old-1", "Colour of the menu", 73),
  chat("old-2", "Try the new font", 121, { status: "closed" }),
  chat("old-3", "Port list", 49, { status: "closed" }),
];

test("phone: what is alive moves, the rest is archived; each says its state, and a tap changes its group", async () => {
  await page.viewport(390, 844);
  const { live, close, providers, agents, state } = await mount();

  try {
    agents.home = mixed();
    agents.lab = [];
    await live.run(openRetire, { input: { key: "sub-max", mode: "remove" } });
    await expect
      .poll(() => group("move"))
      .toEqual([
        "home/lead-a Lead of web/fix",
        "home/chat-a Working now",
        "home/chat-q Waits for you",
        "home/chat-t At rest · 2 h",
      ]);
    expect(group("archive")).toEqual([
      "home/old-1 At rest · 3 d",
      "home/old-2 Closed · 5 d",
      "home/old-3 Closed · 2 d",
    ]);
    expect(words("[data-group='archive']")).toContain("Archived chats can be brought back.");
    expect(words("[data-hand-over]")).toBe("Move 4, archive 3 and remove");
    // only moves are on this server: Solo can take them too, after Team, which has more room
    expect(offered()).toEqual(["Team · 25% left", "Solo · 10% left"]);
    for (const row of dialog()?.querySelectorAll("[data-run-row]") ?? []) {
      expect(row.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    }
    await faded();
    await shot("account-retire-390");

    // what works or waits for the human only moves; the rest changes with a tap, and back
    const taps = [...(dialog()?.querySelectorAll("button[data-run-row]") ?? [])];
    expect(taps.map((row) => row.getAttribute("data-run-row"))).toEqual([
      "home/lead-a",
      "home/chat-t",
      "home/old-1",
      "home/old-2",
      "home/old-3",
    ]);
    await click(inDialog("[data-run-row='home/chat-t']"));
    await click(inDialog("[data-run-row='home/old-1']"));
    await click(inDialog("[data-run-row='home/old-2']"));
    await click(inDialog("[data-run-row='home/old-2']"));
    expect(words("[data-hand-over]")).toBe("Move 4, archive 3 and remove");
    await pick(inDialog("[data-one]"), "sub-solo");
    await shot("account-retire-picked-390");

    await click(inDialog("[data-hand-over]"));
    await expect.poll(() => words("[data-archived]")).toContain("Archived 3 of 3");
    expect(state.archived.toSorted()).toEqual(["chat-t", "old-2", "old-3"]);
    const on = (id: string) => agents.home?.find((one) => one.id === id)?.provider;
    expect([on("lead-a"), on("old-1")]).toEqual(["claude-solo", "claude-solo"]);
    // the chat in a turn moves after it: this server waits, and nothing of it was stopped
    await expect.poll(() => states("change")).toContain("home/claude-max waits");
    expect(providers.home?.["claude-max"]).toBeDefined();
    await shot("account-retire-hand-390");
  } finally {
    await close();
  }
});

test("the picked account says when it resets; one with no known time says nothing", async ({
  onTestFinished,
}) => {
  onTestFinished(async () => {
    await cdp().send("Emulation.setLocaleOverride", {});
  });
  await cdp().send("Emulation.setLocaleOverride", { locale: "fr-FR" });
  await page.viewport(390, 844);
  const { live, close, agents } = await mount();

  try {
    agents.home = mixed();
    agents.lab = [];
    const back = new Date(Date.now() + 75 * 3_600_000);
    loginsNow.book = {
      ...loginsNow.book,
      logins: loginsNow.book.logins.map((one) =>
        one.key === "sub-team"
          ? { ...one, room: { ...one.room, resetsAt: back.toISOString(), of: "Week" } }
          : one,
      ),
    };
    await live.run(readLogins, { input: {} });

    await live.run(openRetire, { input: { key: "sub-max", mode: "remove" } });
    const day = back.toLocaleDateString([], { month: "short", day: "numeric" });
    await expect.poll(() => words("[data-room-line]")).toBe("Week resets " + day + " · just now");
    await faded();
    await shot("account-retire-reset-390");

    await pick(inDialog("[data-one]"), "sub-solo");
    await expect.poll(() => inDialog("[data-room-line]")).toBeNull();
  } finally {
    await close();
  }
});

test("only chats that need not stay: no account is asked, they are archived and the account goes", async () => {
  await page.viewport(390, 844);
  const { live, close, providers, agents, state } = await mount();

  try {
    agents.home = mixed().filter((one) => one.id.startsWith("old"));
    agents.lab = [];
    await live.run(openRetire, { input: { key: "sub-max", mode: "remove" } });
    await expect.poll(() => words("[data-hand-over]")).toBe("Archive 3 and remove");
    expect(inDialog("[data-one]")).toBeNull();
    expect(inDialog("[data-group='move']")).toBeNull();

    await click(inDialog("[data-hand-over]"));
    await expect
      .poll(() => states("change"))
      .toEqual(["home/claude-max done", "lab/claude-max done"]);
    expect(state.archived).toEqual(["old-1", "old-2", "old-3"]);
    expect(providers.home?.["claude-max"]).toBeUndefined();
  } finally {
    await close();
  }
});

test("a chat that began to work, or a new one: nothing is done, and it is named", async () => {
  await page.viewport(390, 844);
  const { live, close, providers, agents, state } = await mount();

  try {
    agents.home = mixed().filter((one) => one.id.startsWith("old"));
    agents.lab = [];
    await live.run(openRetire, { input: { key: "sub-max", mode: "remove" } });
    Object.assign(agents.home.at(0) ?? {}, { status: "running" });
    agents.home.push(chat("new", "Just asked", 0));

    await click(inDialog("[data-hand-over]"));
    await expect
      .poll(() => words("[data-changed]"))
      .toBe("Changed just now: Colour of the menu, Just asked. Look again.");
    expect(state.archived).toEqual([]);
    expect(providers.lab?.["claude-max"]).toBeDefined();
    expect(words("[data-run-row='home/old-1']")).toContain("Working now");
    expect(words("[data-hand-over]")).toBe("Move 2, archive 2 and remove");
    await shot("account-retire-changed-390");
  } finally {
    await close();
  }
});

test("a resting chat used again while the dialog is open is not archived; the human's own pick stays", async () => {
  await page.viewport(390, 844);
  const { live, close, agents, state } = await mount();

  try {
    agents.home = mixed().filter((one) => one.id.startsWith("old"));
    agents.lab = [];
    await live.run(openRetire, { input: { key: "sub-max", mode: "remove" } });
    // the human picks one: to Move and back to Archive
    await expect.poll(() => group("archive").length).toBe(3);
    await click(inDialog("[data-run-row='home/old-2']"));
    await click(inDialog("[data-run-row='home/old-2']"));

    for (const one of agents.home) one.updatedAt = ago(0);
    await click(inDialog("[data-hand-over]"));
    await expect
      .poll(() => words("[data-changed]"))
      .toBe("Changed just now: Colour of the menu, Port list. Look again.");
    expect(state.archived).toEqual([]);
    expect(group("archive")).toEqual(["home/old-2 Closed · 0 min"]);
    expect(words("[data-hand-over]")).toBe("Move 2, archive 1 and remove");
  } finally {
    await close();
  }
});

test("an archive that fails is named and holds the change; the page says what was done", async () => {
  await page.viewport(390, 844);
  const { live, close, providers, agents, state } = await mount();

  try {
    agents.home = mixed().filter((one) => one.id.startsWith("old") || one.id === "lead-a");
    agents.lab = [];
    state.broken = "old-2";
    await live.run(openRetire, { input: { key: "sub-max", mode: "remove" } });
    await expect.poll(() => words("[data-hand-over]")).toBe("Move 1, archive 3 and remove");

    await click(inDialog("[data-hand-over]"));
    await expect.poll(() => words("[data-archived]")).toContain("Archived 2 of 3");
    expect(states("move-line")).toEqual(["home/lead-a moved", "home/old-2 failed"]);
    expect(words("[data-move-line='home/old-2']")).toContain(
      "Paseo did not archive it. Try again.",
    );
    await expect.poll(() => states("change")).toContain("home/claude-max held");
    expect(providers.home?.["claude-max"]).toBeDefined();
    await shot("account-retire-failed-390");
  } finally {
    await close();
  }
});

/** The fake book after a read that lab did not answer; Far is on lab only, with the most room of all. */
const labSilent = (book: LoginBook): LoginBook =>
  silentBook(
    {
      ...book,
      logins: [...book.logins, login("sub-far", "Far", "ready", 99, [place("lab", "claude-far")])],
    },
    "lab",
  );

test("a server that did not answer is named, gets nothing done and holds no other: this server's work moves and it changes", async () => {
  await page.viewport(390, 844);
  const { live, host, close, providers, agents, state } = await mount();
  const hung = Promise.withResolvers<void>();

  try {
    Object.assign(
      agents.home!.find((one) => one.id === "chat-a")!,
      { status: "idle" },
    );
    loginsNow.book = labSilent(loginsNow.book);
    await live.run(readLogins, { input: {} });
    state.hung = hung.promise;

    // the list still shows its rows, and says from when they are
    await expect
      .poll(() => host.querySelector("[data-server-note='lab']")?.textContent)
      .toBe("lab: no answer in 5 s. Its logins show as they were.");
    expect(host.querySelector("[data-login='sub-far']")).not.toBeNull();

    const opened = live.run(openRetire, { input: { key: "sub-max", mode: "remove" } });
    await expect.poll(() => live.resolve(retireDraft).rows, { timeout: 3_000 }).not.toBeNull();
    expect(await opened).toEqual({ kind: "open", rows: 2 });
    const draft = live.resolve(retireDraft);
    expect(draft.rows?.map((row) => row.server + " " + row.to)).toEqual([
      "home claude-team",
      "home claude-team",
    ]);
    expect(draft.takers.map((to) => to.server + " " + to.name)).toEqual(["home Team", "home Solo"]);
    expect(dialog()?.textContent).toContain("lab: no answer in 5 s");
    expect(dialog()?.textContent).not.toContain("api/speed");
    await shot("retire-silent-390");

    // the one button does all of it here, and says nothing changed since
    await click(inDialog("[data-hand-over]"));
    await expect.poll(() => states("change")).toEqual(["home/claude-max done"]);
    expect(states("move-line")).toEqual(["home/lead-a moved", "home/chat-a moved"]);
    expect(Object.keys(providers.home!)).not.toContain("claude-max");
    expect(Object.keys(providers.lab!)).toContain("claude-max");
    expect(agents.lab!.map((one) => one.provider)).toEqual(["claude-max"]);
    expect(state.asked).toEqual([]);
  } finally {
    hung.resolve();
    await close();
  }
});

test("an account that only a server without an answer has: its page says which, and no action opens on it", async () => {
  await page.viewport(1440, 900);
  const { live, host, close } = await mount();

  try {
    loginsNow.book = labSilent(loginsNow.book);
    await live.run(readLogins, { input: {} });
    await openLogin(host, "sub-far");
    await expect
      .poll(() => host.textContent)
      .toContain("lab did not answer. Read the accounts again.");
    expect(host.querySelector("[data-retire]")).toBeNull();

    const missing = { kind: "missing" };
    expect(await live.run(openRetire, { input: { key: "sub-far", mode: "pause" } })).toEqual(
      missing,
    );
    // nor to take the account off the one server that is silent
    const off = { key: "sub-max", mode: "takeoff", server: "lab" } as const;
    expect(await live.run(openRetire, { input: off })).toEqual(missing);
    expect(live.resolve(retireDraft).open).toBe(false);

    // it answers again: all as before
    loginsNow.book = {
      ...loginsNow.book,
      logins: loginsNow.book.logins.map((one) => ({
        ...one,
        places: one.places.map(({ old: _, ...at }) => at),
      })),
      servers: loginsNow.book.servers.map((one) => ({ ...one, note: "" })),
    };
    await live.run(readLogins, { input: {} });
    expect(await live.run(openRetire, { input: off })).toMatchObject({ kind: "open" });
  } finally {
    await close();
  }
});
