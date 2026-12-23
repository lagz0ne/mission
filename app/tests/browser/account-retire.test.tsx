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
import { page } from "vite-plus/test/browser/context";
import { z } from "zod/mini";

import type { Login } from "@/paseo/account-contract";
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

import { loginWorkspace } from "./login-workspace";
import { enginesChanges, fakeLink, joined, loginsNow } from "./paseo-side";

// Accounts > Hand-over in a page: what runs on it, where it goes, confirm, hand over. Four Claude Code subscriptions:
// Max (to retire) and Team on this server ("home") and a linked one ("lab"); Solo on home only; Pro is out. Every
// name is made up.

type Agent = {
  id: string;
  provider: string;
  status: string;
  title?: string;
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
  // hold: one agents read held until the test lets it go; slow: one switch held; broken: a switch Paseo refuses;
  // blind: no config read after a write
  const state: {
    held: number;
    hold?: Promise<void>;
    slow?: Promise<void>;
    broken: string;
    blind: boolean;
    wrote: boolean;
  } = { held: 0, broken: "", blind: false, wrote: false };
  loginsNow.book = {
    kind: "read",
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
      { server: "home", name: "This server", note: "" },
      { server: "lab", name: "lab", note: "" },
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
    call: async (method, args, server) =>
      loginWorkspace(method, args ?? [], server) ??
      (answers[method] ?? (() => null))(server ?? "home", args ?? []),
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

const states = (kind: "move-line" | "change") =>
  [...(dialog()?.querySelectorAll("[data-" + kind + "]") ?? [])].map(
    (line) =>
      line.getAttribute("data-" + kind) +
      " " +
      line.getAttribute(kind === "change" ? "data-change-state" : "data-line-state"),
  );

/** A picture for the human, only when VITE_SHOT is set: app/.shots/<name>.png. */
/** A tap on a login's row in the menu: its page opens at /accounts/<key>. */
const openLogin = async (host: HTMLElement, key: string) => {
  await expect.poll(() => host.querySelector(`[data-login='${key}']`)).not.toBeNull();
  const link = host.querySelector(`[data-login='${key}']`);
  if (!(link instanceof HTMLAnchorElement)) throw new Error("Missing the link");
  await act(async () => link.click());
};

const shot = async (name: string) => {
  if (import.meta.env.VITE_SHOT) await page.screenshot({ path: `../../.shots/${name}.png` });
};

test("desktop: Remove moves its work to the account with most room on each server, then removes it there, read back", async () => {
  await page.viewport(1440, 900);
  const { live, host, close, providers, agents } = await mount();

  try {
    await openLogin(host, "sub-max");
    await expect.poll(() => host.querySelector("[data-retire='remove']")).not.toBeNull();

    // What runs on it: two leads and a chat; the chat is in a turn
    await click(host.querySelector("[data-retire='remove']"));
    await expect.poll(() => dialog()?.querySelectorAll("[data-run-row]").length).toBe(3);
    expect(words("[data-runs-count]")).toContain("2 leads and 1 chat run on it");
    expect(words("[data-run-row='home/chat-a']")).toContain("working · moves after this turn");
    await shot("account-retire-runs-1440");

    // Where it goes: rolling picks Team (most room); Pro is out, not offered; little room said first
    await click(inDialog("[data-next]"));
    await expect.poll(() => words("[data-goes='home/lead-a']")).toContain("Team");
    expect(words("[data-goes='lab/lead-b']")).toContain("Team");
    expect(words("[data-not-offered]")).toContain("Pro (out)");
    expect(words("[data-little-room]")).toContain("Little room: Team has 25 %, Solo has 10 %");

    // One account for all: Solo is not on lab, so lab's lead has nowhere to go and Next waits
    await click(inDialog("[data-how='one']"));
    await pick(inDialog("[data-one]"), "sub-solo");
    expect(words("[data-goes='home/lead-a']")).toContain("Solo");
    expect(words("[data-goes='lab/lead-b']")).toContain("no account on lab");
    expect(inDialog("[data-next]")?.hasAttribute("disabled")).toBe(true);

    // Each its own: each keeps its pick (lab's lead, with none, gets rolling's); the chat goes to Solo
    await click(inDialog("[data-how='each']"));
    await pick(inDialog("[data-goes-to='home/chat-a']"), "claude-solo");
    expect(live.resolve(retireDraft).rows?.map((row) => row.id + ">" + row.to)).toEqual([
      "lead-a>claude-solo",
      "chat-a>claude-solo",
      "lead-b>claude-team",
    ]);
    await shot("account-retire-where-1440");

    // Confirm: the tick to delete its folder is there (this server is one of its servers)
    await click(inDialog("[data-next]"));
    expect(words("[data-retire-what]")).toContain("it is removed from every server");
    await click(inDialog("[data-wipe]"));
    expect(live.resolve(retireDraft).wipe).toBe(true);
    await shot("account-retire-confirm-1440");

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
    Object.assign(chat ?? {}, { provider: "claude-solo", status: "idle" });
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
    expect(words("[data-step-bar]")).toContain("Pause Max · step 1 of 4");
    expect(words("[data-retire-empty]")).toContain("Nothing runs on it");
    await shot("account-retire-runs-390");

    await live.run(setRetire, { input: { step: 2 } });
    // pause keeps the login: no tick to delete it
    await expect.poll(() => words("[data-retire-what]")).toContain("turned off on every server");
    expect(inDialog("[data-wipe]")).toBeNull();
    await shot("account-retire-confirm-390");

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
    await live.run(setRetire, { input: { step: 2 } });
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

    await live.run(setRetire, { input: { step: 2 } });
    expect(words("[data-retire-what]")).toContain(
      "removed from lab. It stays on its other servers",
    );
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
    await expect.poll(() => live.resolve(retireDraft).busy).toBe(true);
    // while it runs, nothing else in the dialog changes
    expect(await live.run(setRetire, { input: { step: 0 } })).toEqual({ kind: "busy" });
    expect(await live.run(routeRetire, { input: { how: "one" } })).toEqual({ kind: "busy" });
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
        { server: "lab", state: "held", said: "A move from it failed, so it does not change." },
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

test("the dialog's own steps: missing, refused, closed, stale, pending; where a row goes", async () => {
  await page.viewport(1440, 900);
  const { live, close, state, agents } = await mount();

  try {
    expect(await live.run(openRetire, { input: { key: "gone" } })).toEqual({ kind: "missing" });
    // the harness's own login: only a pause; a remove is refused before any work moves
    loginsNow.book = {
      ...loginsNow.book,
      logins: [
        ...loginsNow.book.logins,
        login("sub-own", "Claude", "out", 0, [place("home", "claude")]),
      ],
    };
    await live.run(readLogins, { input: {} });
    expect(await live.run(openRetire, { input: { key: "sub-own", mode: "remove" } })).toEqual({
      kind: "refused",
      why: "This is the harness's own login. Pause it instead.",
    });
    expect(
      await live.run(openRetire, { input: { key: "sub-solo", mode: "takeoff", server: "lab" } }),
    ).toEqual({ kind: "missing" });
    // nothing open yet: no rows to route
    expect(await live.run(routeRetire, { input: { how: "roll" } })).toEqual({ kind: "busy" });

    const first = live.run(openRetire, { input: { key: "sub-max", mode: "remove" } });
    const second = live.run(openRetire, { input: { key: "sub-max", mode: "remove" } });
    expect(await first).toEqual({ kind: "stale" });
    expect(await second).toEqual({ kind: "open", rows: 3 });
    expect(await live.run(setRetire, { input: { step: 9 } })).toEqual({ kind: "set", step: 2 });
    expect(
      await live.run(routeRetire, { input: { row: "home/lead-a", to: "claude-solo" } }),
    ).toEqual({
      kind: "routed",
      nowhere: 0,
    });
    // a pick that is not an account on that server: rolling's pick instead
    expect(
      await live.run(routeRetire, { input: { row: "lab/lead-b", to: "claude-solo" } }),
    ).toEqual({
      kind: "routed",
      nowhere: 0,
    });
    expect(live.resolve(retireDraft).rows?.map((row) => row.id + ">" + row.to)).toEqual([
      "lead-a>claude-solo",
      "chat-a>claude-team",
      "lead-b>claude-team",
    ]);
    expect(await live.run(routeRetire, { input: { how: "one", one: "sub-solo" } })).toEqual({
      kind: "routed",
      nowhere: 1,
    });
    expect(await live.run(runRetire, { input: {} })).toEqual({ kind: "none" });

    // the chat waits: a hand-over that waits opens again, not a new one; it cannot run twice
    await live.run(routeRetire, { input: { how: "roll" } });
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
    expect(await live.run(runRetire, { input: {} })).toEqual({ kind: "none" });
  } finally {
    await close();
  }
});
