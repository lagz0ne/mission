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
import { followMove, moveDraft, openMove, runMove, setMove, tickMove } from "@/paseo/account-move";
import { AccountsSection } from "@/paseo/accounts-tab";
import { readEngines, saveEngines } from "@/paseo/engines";
import { readHarnesses } from "@/paseo/harness";
import { cli } from "@/paseo/profile-cli.server";
import { readProfiles } from "@/paseo/profiles";

import "@/style.css";

import { silentBook } from "./accounts-place";
import { loginWorkspace } from "./login-workspace";
import { enginesChanges, fakeLink, joined, loginsNow } from "./paseo-side";

// Accounts > Move work here in a page: pick, confirm, move; a lead in a turn waits, then shows verified. Two Claude
// Code subscriptions (Max and Pro) on this server ("home") and a linked one ("lab"); Pro is out. Every name is made up.

type Agent = {
  id: string;
  provider: string;
  status: string;
  title?: string;
  labels: Record<string, string>;
};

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

const login = (key: string, name: string, status: Login["status"], id: string): Login => ({
  key,
  harness: "claude",
  kind: "subscription",
  name,
  status,
  room: {
    left: status === "out" ? 0 : 64,
    resetsAt: "",
    source: "usage",
    at: new Date().toISOString(),
  },
  places: [place("home", id), place("lab", id)],
});

async function mount() {
  const providers: Record<
    string,
    Record<string, { extends: string; env: Record<string, string> }>
  > = {
    home: {
      "claude-max": { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/max" } },
      "claude-pro": { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/pro" } },
    },
    lab: {
      "claude-max": { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/max" } },
      "claude-pro": { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/pro" } },
    },
  };
  const agents: Record<string, Agent[]> = {
    home: [
      {
        id: "lead-a",
        provider: "claude-pro",
        status: "idle",
        labels: { role: "lead", project: "web", mission: "fix" },
      },
      { id: "chat-a", provider: "claude-pro", status: "running", title: "Notes", labels: {} },
    ],
    lab: [
      {
        id: "lead-b",
        provider: "claude-pro",
        status: "idle",
        labels: { role: "lead", project: "api", mission: "speed" },
      },
    ],
  };
  const state: { silent: boolean; held: number; hold?: Promise<void>; off: string[] } = {
    silent: false,
    held: 0,
    off: [],
  };
  loginsNow.book = {
    kind: "read",
    home: "home",
    logins: [
      login("sub-max", "Max", "ready", "claude-max"),
      login("sub-pro", "Pro", "out", "claude-pro"),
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
    getLastServerInfoMessage: (at) => (state.silent && at === "lab" ? {} : { serverId: at }),
    getDaemonConfig: (at) => ({ config: { providers: providers[at] ?? {} } }),
    getProvidersSnapshot: (at) => ({
      entries: Object.keys(providers[at] ?? {}).map((provider) => ({
        provider,
        label: provider === "claude-max" ? "Max" : "Pro",
        status: "ready",
        enabled: !state.off.includes(provider),
        source: "custom",
        models,
      })),
    }),
    listProviderUsage: () => ({ providers: [] }),
    listAvailableProviders: () => ({ providers: [] }),
    fetchAgents: async (at) => {
      // one read held, when a test asks: it answers when the test lets it go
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
    switchAgentProvider: (at, args) => {
      const agent = agents[at]?.find((one) => one.id === args[0]);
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

const dialog = () => document.querySelector("[data-move-dialog]");
const inDialog = (selector: string) => dialog()?.querySelector(selector) ?? null;
const words = (selector: string) => inDialog(selector)?.textContent ?? "";

const states = () =>
  [...(dialog()?.querySelectorAll("[data-move-line]") ?? [])].map(
    (line) => line.getAttribute("data-move-line") + " " + line.getAttribute("data-line-state"),
  );

/** A picture for the human, only when VITE_SHOT is set: app/.shots/<name>.png. */
/** A tap on a login's row in the menu: its page opens at /accounts/<key>. */
const pick = async (host: HTMLElement, key: string) => {
  await expect.poll(() => host.querySelector(`[data-login='${key}']`)).not.toBeNull();
  const link = host.querySelector(`[data-login='${key}']`);
  if (!(link instanceof HTMLAnchorElement)) throw new Error("Missing the link");
  await act(async () => link.click());
};

const shot = async (name: string) => {
  if (import.meta.env.VITE_SHOT) await page.screenshot({ path: `../../.shots/${name}.png` });
};

test("desktop: Move work here picks the work on out accounts, moves it, and a lead in a turn shows verified when it ends", async () => {
  await page.viewport(1440, 900);
  const { live, host, close, agents } = await mount();

  try {
    await pick(host, "sub-max");
    await expect.poll(() => host.querySelector("[data-move-work='sub-max']")).not.toBeNull();
    // an out account offers no Move work here
    await pick(host, "sub-pro");
    await expect.poll(() => host.querySelector("[data-login-detail='sub-pro']")).not.toBeNull();
    expect(host.querySelector("[data-move-work='sub-pro']")).toBeNull();
    await pick(host, "sub-max");
    await expect.poll(() => host.querySelector("[data-move-work='sub-max']")).not.toBeNull();

    await click(host.querySelector("[data-move-work='sub-max']"));
    await expect.poll(() => dialog()?.querySelectorAll("[data-pick]").length).toBe(3);
    // work on Pro (out) is ticked at first; the running chat says working
    const ticked = () =>
      [...(dialog()?.querySelectorAll<HTMLInputElement>("[data-pick] input") ?? [])].map(
        (box) => box.checked,
      );
    expect(ticked()).toEqual([true, true, true]);
    expect(words("[data-pick='home/chat-a']")).toContain("working");
    expect(words("[data-pick='lab/lead-b']")).toContain("on Pro · out · lab");
    await shot("account-move-pick-1440");

    await click(inDialog("[data-tick-none]"));
    expect(ticked()).toEqual([false, false, false]);
    expect(inDialog("[data-next]")?.hasAttribute("disabled")).toBe(true);
    await click(inDialog("[data-tick-all]"));
    await click(inDialog("[data-pick='lab/lead-b'] input"));
    expect(ticked()).toEqual([true, true, false]);
    await click(inDialog("[data-pick='lab/lead-b'] input"));

    await click(inDialog("[data-next]"));
    await expect
      .poll(() => words("[data-move-count]"))
      .toContain("2 leads and 1 chat move to Max (64 % room)");
    await click(inDialog("[data-move-them]"));
    await expect
      .poll(states)
      .toEqual(["home/lead-a moved", "home/chat-a waits", "lab/lead-b moved"]);
    expect(words("[data-move-line='home/chat-a']")).toContain("Waits for its turn to end");
    expect(words("[data-move-line='home/lead-a']")).toContain("Moved · verified");
    await shot("account-move-moves-1440");

    // its turn ended: the switch ran; read again, it is verified
    const chat = agents.home?.find((one) => one.id === "chat-a");
    if (chat) chat.provider = "claude-max";
    expect(await live.run(followMove, { input: {} })).toEqual({ kind: "followed", waiting: 0 });
    await expect.poll(states).toContain("home/chat-a moved");
    expect(await live.run(followMove, { input: {} })).toEqual({ kind: "none" });

    await click(inDialog("[data-close]"));
    await expect.poll(dialog).toBeNull();
  } finally {
    await close();
  }
});

test("phone: the dialog fills the screen; Also put it first in rolling", async () => {
  await page.viewport(390, 844);
  const { live, close } = await mount();

  try {
    await live.run(saveEngines, {
      input: {
        lead: { provider: "claude", model: "opus" },
        mode: "auto",
        thinking: "high",
        rotation: { accounts: ["claude-pro"], switchAt: 95, fallback: [] },
      },
    });
    await live.run(readEngines, { input: {} });
    expect(await live.run(openMove, { input: { key: "sub-max" } })).toEqual({
      kind: "open",
      rows: 3,
    });
    await expect.poll(() => dialog()?.getBoundingClientRect().width).toBe(390);
    expect(words("[data-step-bar]")).toContain("step 1 of 3");

    await live.run(setMove, { input: { step: 1 } });
    await click(inDialog("[data-move-first]"));
    expect(live.resolve(moveDraft).first).toBe(true);
    await shot("account-move-confirm-390");
    expect(await live.run(runMove, { input: {} })).toMatchObject({
      kind: "moved",
      rolled: "",
    });
    // first in rolling: the rest keep their order after it
    expect(enginesChanges.at(-1)?.rotation?.accounts?.[0]).toBe("claude-max");
  } finally {
    await close();
  }
});

test("the dialog's own steps: missing, closed, busy, stale; a server that refuses or fails says so on each line", async () => {
  await page.viewport(1440, 900);
  const { live, close, providers, state } = await mount();

  try {
    expect(await live.run(openMove, { input: { key: "gone" } })).toEqual({ kind: "missing" });
    // a second dialog opened while the first reads: the first is stale
    const first = live.run(openMove, { input: { key: "sub-max" } });
    const second = live.run(openMove, { input: { key: "sub-max" } });
    expect(await first).toEqual({ kind: "stale" });
    expect(await second).toEqual({ kind: "open", rows: 3 });
    expect(await live.run(tickMove, { input: { pick: "none" } })).toEqual({
      kind: "ticked",
      count: 0,
    });
    expect(await live.run(runMove, { input: {} })).toEqual({ kind: "none" });
    expect(await live.run(followMove, { input: {} })).toEqual({ kind: "none" });
    expect(
      await live.run(tickMove, { input: { pick: "one", row: "lab/lead-b", on: true } }),
    ).toEqual({
      kind: "ticked",
      count: 1,
    });
    expect(
      await live.run(tickMove, { input: { pick: "one", row: "home/lead-a", on: true } }),
    ).toEqual({
      kind: "ticked",
      count: 2,
    });

    // lab does not say who it is; Max is gone from this server: each line says why
    state.silent = true;
    delete providers.home?.["claude-max"];
    const moving = live.run(runMove, { input: {} });
    expect(await live.run(setMove, { input: { step: 0 } })).toEqual({ kind: "busy" });
    expect(await live.run(openMove, { input: { key: null } })).toEqual({ kind: "busy" });
    expect(await moving).toMatchObject({
      kind: "moved",
      rolled: "",
      lines: [
        { id: "lead-a", state: "failed", why: "This account is not on this server." },
        { id: "lead-b", state: "failed", why: "This server did not answer." },
      ],
    });
    expect(await live.run(openMove, { input: { key: null } })).toEqual({ kind: "closed" });

    // a chat in a turn waits; a new dialog opens before its read again comes back: that read is dropped
    state.silent = false;
    const home = providers.home;
    if (home) home["claude-max"] = { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/max" } };
    await live.run(openMove, { input: { key: "sub-max" } });
    await live.run(tickMove, { input: { pick: "none" } });
    await live.run(tickMove, { input: { pick: "one", row: "home/chat-a", on: true } });
    expect(await live.run(runMove, { input: {} })).toMatchObject({ lines: [{ state: "waits" }] });
    let release = () => {};
    state.hold = new Promise<void>((done) => (release = done));
    const late = live.run(followMove, { input: {} });
    await expect.poll(() => state.held).toBe(1);
    // that read is slower than the 5 s between two: no second one starts beside it
    const beside = await live.run(followMove, { input: {} });
    await live.run(openMove, { input: { key: "sub-max" } });
    release();
    expect(beside).toEqual({ kind: "none" });
    expect(await late).toEqual({ kind: "stale" });

    // first in rolling for an account that is not on this server: refused, the moves still done
    loginsNow.book = {
      ...loginsNow.book,
      logins: loginsNow.book.logins.map((one) =>
        one.key === "sub-max"
          ? { ...one, places: one.places.filter((at) => at.server === "lab") }
          : one,
      ),
    };
    await live.run(readLogins, { input: {} });
    expect(await live.run(openMove, { input: { key: "sub-max" } })).toMatchObject({ kind: "open" });
    await live.run(setMove, { input: { first: true } });
    expect(await live.run(runMove, { input: {} })).toMatchObject({
      kind: "moved",
      rolled: "It is not on this server, so not in rolling.",
    });
    await expect.poll(() => words("[data-rolled-why]")).toContain("Not put first in rolling");
  } finally {
    await close();
  }
});

test("a login with two profiles on a server is one target there, and work already on either is not offered", async () => {
  await page.viewport(1440, 900);
  const { live, close, agents, providers } = await mount();
  const home = providers.home ?? {};

  try {
    // Max has a second profile on this server: one destination there, and no row for work already on it
    home["claude-max2"] = { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/max" } };

    agents.home?.push({
      id: "chat-m",
      provider: "claude-max2",
      status: "idle",
      title: "Mine",
      labels: {},
    });

    loginsNow.book = {
      ...loginsNow.book,
      logins: loginsNow.book.logins.map((one) =>
        one.key === "sub-max"
          ? { ...one, places: [...one.places, place("home", "claude-max2")] }
          : one,
      ),
    };

    await live.run(readLogins, { input: {} });

    expect(await live.run(openMove, { input: { key: "sub-max" } })).toEqual({
      kind: "open",
      rows: 3,
    });
    expect(
      live.resolve(moveDraft).rows?.map((row) => row.server + "/" + row.id + ">" + row.to),
    ).toEqual(["home/lead-a>claude-max", "home/chat-a>claude-max", "lab/lead-b>claude-max"]);
  } finally {
    await close();
  }
});

test("a read again ends a wait: a turn that ended twice without the move, an agent gone, or the server's refusal", async () => {
  await page.viewport(1440, 900);
  const { live, close, agents, providers } = await mount();
  const home = providers.home ?? {};
  const list = agents.home ?? [];

  try {
    await live.run(openMove, { input: { key: "sub-max" } });

    // the chat in a turn waits; its turn ends twice in a row without the move: failed
    await live.run(tickMove, { input: { pick: "none" } });
    await live.run(tickMove, { input: { pick: "one", row: "home/chat-a", on: true } });
    await live.run(runMove, { input: {} });
    expect(await live.run(followMove, { input: {} })).toEqual({ kind: "followed", waiting: 1 });
    const chat = list.find((one) => one.id === "chat-a") ?? list[0];
    expect(chat?.id).toBe("chat-a");
    Object.assign(chat ?? {}, { status: "idle" });
    expect(await live.run(followMove, { input: {} })).toEqual({ kind: "followed", waiting: 1 });
    expect(await live.run(followMove, { input: {} })).toEqual({ kind: "followed", waiting: 0 });
    await expect
      .poll(() => words("[data-move-line='home/chat-a']"))
      .toContain("Its turn ended, but it did not move");

    // gone from the server meanwhile: failed
    Object.assign(chat ?? {}, { status: "running" });
    await live.run(openMove, { input: { key: "sub-max" } });
    await live.run(tickMove, { input: { pick: "none" } });
    await live.run(tickMove, { input: { pick: "one", row: "home/chat-a", on: true } });
    await live.run(runMove, { input: {} });
    list.splice(
      list.findIndex((one) => one.id === "chat-a"),
      1,
    );
    expect(await live.run(followMove, { input: {} })).toEqual({ kind: "followed", waiting: 0 });
    expect(live.resolve(moveDraft).lines).toMatchObject([
      { state: "failed", why: "It is no longer on this server's work list." },
    ]);

    // the account left the server meanwhile: the server's refusal ends the wait
    list.push({
      id: "chat-a",
      provider: "claude-pro",
      status: "running",
      title: "Notes",
      labels: {},
    });
    await live.run(openMove, { input: { key: "sub-max" } });
    await live.run(tickMove, { input: { pick: "none" } });
    await live.run(tickMove, { input: { pick: "one", row: "home/chat-a", on: true } });
    await live.run(runMove, { input: {} });
    delete home["claude-max"];
    expect(await live.run(followMove, { input: {} })).toEqual({ kind: "followed", waiting: 0 });
    expect(live.resolve(moveDraft).lines).toMatchObject([
      { state: "failed", why: "This account is not on this server." },
    ]);
  } finally {
    await close();
  }
});

test("first profile off on this server: the moves and the rolling both use the second, which is on", async () => {
  await page.viewport(1440, 900);
  const { live, close, providers, state } = await mount();
  const home = providers.home ?? {};

  try {
    home["claude-max2"] = { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/max" } };
    state.off = ["claude-max"];

    loginsNow.book = {
      ...loginsNow.book,
      logins: loginsNow.book.logins.map((one) =>
        one.key === "sub-max"
          ? {
              ...one,
              places: [
                { ...place("home", "claude-max"), enabled: false },
                place("home", "claude-max2"),
                place("lab", "claude-max"),
              ],
            }
          : one,
      ),
    };

    await live.run(readLogins, { input: {} });
    await live.run(readEngines, { input: {} });
    await live.run(openMove, { input: { key: "sub-max" } });
    expect(live.resolve(moveDraft).rows?.map((row) => row.server + ">" + row.to)).toEqual([
      "home>claude-max2",
      "home>claude-max2",
      "lab>claude-max",
    ]);

    await live.run(setMove, { input: { first: true } });
    expect(await live.run(runMove, { input: {} })).toMatchObject({ kind: "moved", rolled: "" });
    expect(enginesChanges.at(-1)?.rotation?.accounts?.[0]).toBe("claude-max2");
  } finally {
    await close();
  }
});

test("a move of more than 200 agents goes to the server in parts, and each one is verified", async () => {
  await page.viewport(1440, 900);
  const { live, close, agents } = await mount();

  try {
    const many = Array.from({ length: 205 }, (_, at) => ({
      id: "chat-" + at,
      provider: "claude-pro",
      status: "idle",
      labels: {},
    }));
    agents.home = many;
    agents.lab = [];

    expect(await live.run(openMove, { input: { key: "sub-max" } })).toEqual({
      kind: "open",
      rows: 205,
    });

    const done = await live.run(runMove, { input: {} });
    const lines = done.kind === "moved" ? done.lines : [];
    expect(lines).toHaveLength(205);
    expect(lines.filter((line) => line.state === "moved")).toHaveLength(205);
    expect(many.every((agent) => agent.provider === "claude-max")).toBe(true);
  } finally {
    await close();
  }
});

test("a server that did not answer is named, and no work of it is read or moved; this server's work moves", async () => {
  await page.viewport(390, 844);
  const { live, close, agents } = await mount();

  try {
    Object.assign(agents.home?.find((one) => one.id === "chat-a") ?? {}, { status: "idle" });
    loginsNow.book = silentBook(loginsNow.book, "lab");
    await live.run(readLogins, { input: {} });

    expect(await live.run(openMove, { input: { key: "sub-max" } })).toEqual({
      kind: "open",
      rows: 2,
    });
    expect(live.resolve(moveDraft).rows?.map((row) => row.server)).toEqual(["home", "home"]);
    expect(dialog()?.textContent).toContain("lab: no answer in 5 s");

    await live.run(tickMove, { input: { pick: "all" } });
    expect(await live.run(runMove, { input: {} })).toMatchObject({
      kind: "moved",
      lines: [{ state: "moved" }, { state: "moved" }],
    });
    expect(agents.home?.map((one) => one.provider)).toEqual(["claude-max", "claude-max"]);
    expect(agents.lab?.map((one) => one.provider)).toEqual(["claude-pro"]);
  } finally {
    await close();
  }
});
