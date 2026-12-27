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

import {
  addAccount,
  addDraft,
  checkAdd,
  finishAdd,
  forgetAdd,
  leadsFirst,
  nextAdd,
  openAdd,
  recheckAdd,
  setAdd,
  stepAdd,
} from "@/paseo/account-add";
import { placeOpen } from "@/paseo/account-book";
import type { Login } from "@/paseo/account-contract";
import { readLogins } from "@/paseo/account-logins";
import { AccountsSection } from "@/paseo/accounts-tab";
import { readEngines } from "@/paseo/engines";
import { readHarnesses } from "@/paseo/harness";
import { cli } from "@/paseo/profile-cli.server";
import { readProfiles } from "@/paseo/profiles";

import "@/style.css";

import { addNow, fakeLink, joined, loginsNow, probeNow } from "./paseo-side";

// Accounts > Add an account in a page: six steps on a desktop and on a phone; the token guard with its two choices; the
// check with each server's word. Every name and token here is made up.

const TOKEN = "tok-test-2-abcdefgh";

type Set = { extends?: string; label?: string; enabled?: boolean; env?: Record<string, string> };

const models = [{ id: "opus", label: "Opus" }];

/** A login of the book, on these places. */
const login = (key: string, name: string, kind: Login["kind"], places: Login["places"]): Login => ({
  key,
  harness: "claude",
  kind,
  name,
  status: "ready",
  room: { left: 80, resetsAt: "", source: "usage", at: new Date().toISOString() },
  places,
});

const place = (server: string, provider: string): Login["places"][number] => ({
  server,
  serverName: server === "home" ? "This server" : "lab",
  provider,
  enabled: true,
  signedIn: true,
  leads: 0,
  chats: 0,
});

/** This server ("home") and a linked one ("lab"); lab has a token profile (claude-old) with TOKEN. */
async function mount() {
  const providers: Record<string, Record<string, Set>> = {
    home: {},
    lab: {
      "claude-old": { extends: "claude", label: "old", env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } },
    },
  };
  loginsNow.book = {
    kind: "read",
    home: "home",
    logins: [login("sub-max", "Max", "subscription", [place("home", "claude")])],
    servers: [
      // this server is known by its id, not by its place here
      { server: "lab", name: "lab", note: "" },
      { server: "home", name: "This server", note: "" },
    ],
    note: "",
  };
  // a probe's room shows in the next read of the logins, as the server keeps it
  probeNow.answer = (ask) => {
    const room = { left: 71, resetsAt: "", source: "probe", at: new Date().toISOString() } as const;
    const book = loginsNow.book;
    loginsNow.book = {
      ...book,
      logins: book.logins.map((one) =>
        one.places.some((at) => at.provider === ask.provider) ? { ...one, room } : one,
      ),
    };
    return { kind: "probed", room };
  };

  const entries = (at: string) => [
    {
      provider: "claude",
      label: "Claude Code",
      status: "ready",
      enabled: true,
      source: "builtin",
      models,
    },
    ...Object.entries(providers[at] ?? {}).map(([id, set]) => ({
      provider: id,
      label: set.label ?? id,
      status: "ready",
      enabled: set.enabled !== false,
      source: "custom",
      models,
    })),
  ];
  const answers: Record<string, (at: string) => unknown> = {
    listHosts: () => ({
      self: { serverId: "home", label: "This server" },
      hosts: [{ serverId: "lab", label: "lab", status: "online", enabled: true }],
    }),
    getLastServerInfoMessage: (at) => ({ serverId: at }),
    getDaemonConfig: (at) => ({ config: { providers: providers[at] ?? {} } }),
    getProvidersSnapshot: (at) => ({ entries: entries(at) }),
    listProviderUsage: () => ({ providers: [] }),
    listAvailableProviders: () => ({ providers: [] }),
    fetchAgents: () => ({ entries: [], pageInfo: { nextCursor: null } }),
  };
  const fake = fakeLink([], false, {
    call: async (method, _args, server) => (answers[method] ?? (() => null))(server ?? "home"),
  });
  const run = async () => ({ code: 0, out: '{"loggedIn":true}' });
  // the add, as account-add.server.ts does it (tests/account-add.test.ts holds the real one): the guard, the move, a
  // profile with its name on each server
  addNow.asked = [];
  addNow.answer = (ask) => {
    const id = ask.harness + "-" + ask.name.trim().toLowerCase();
    const old = providers.lab?.["claude-old"];
    if (
      ask.kind === "token" &&
      ask.secret === TOKEN &&
      old?.env?.CLAUDE_CODE_OAUTH_TOKEN === TOKEN
    ) {
      if (!ask.move) return { kind: "elsewhere", server: "lab", provider: "claude-old" };
      old.env = { CLAUDE_CODE_OAUTH_TOKEN: "" };
      old.enabled = false;
    }
    return {
      kind: "added",
      servers: ask.servers.map((at) => {
        providers[at] = {
          ...providers[at],
          [id]: { extends: ask.harness, label: ask.name.trim() },
        };
        return {
          server: at,
          name: at === "home" ? "This server" : "lab",
          id,
          state: "added",
          why: "",
        };
      }),
    };
  };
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
  return { live, host, close, providers };
}

const click = async (button: Element | null | undefined) => {
  if (!(button instanceof HTMLButtonElement) && !(button instanceof HTMLInputElement)) {
    throw new Error("Missing the button");
  }
  await act(async () => button.click());
};

const dialog = () => document.querySelector("[data-add-dialog]");
const inDialog = (selector: string) => dialog()?.querySelector(selector) ?? null;
const step = () => dialog()?.getAttribute("data-step");
const words = (selector: string) => inDialog(selector)?.textContent ?? "";

/** A part's box in the dialog (the dialog's own with no selector); zeros when it is not there. */
const boxOf = (selector?: string) => {
  const part = selector ? inDialog(selector) : dialog();
  return part ? part.getBoundingClientRect() : new DOMRect();
};

/** An attribute of a part of the page; "" when it is not there. */
const attr = (selector: string, name: string) =>
  document.querySelector(selector)?.getAttribute(name) ?? "";

/** Types into a field as a person does, so React hears it. */
const type = async (selector: string, value: string) => {
  const field = inDialog(selector);
  if (!(field instanceof HTMLInputElement)) throw new Error("Missing the field " + selector);
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

/** A picture for the human, only when VITE_SHOT is set: app/.shots/<name>.png. */
const shot = async (name: string) => {
  if (import.meta.env.VITE_SHOT) await page.screenshot({ path: `../../.shots/${name}.png` });
};

test("desktop: harness, kind, server and name, a token stopped by the guard, moved here, checked, opened", async () => {
  await page.viewport(1440, 900);
  const { live, host, close, providers } = await mount();

  try {
    await expect.poll(() => host.querySelector("[data-add-account]")).not.toBeNull();
    expect(host.querySelector("[data-add]")).toBeNull();
    expect(host.querySelector("[data-add-account]")?.textContent).toBe("Add an account");
    await click(host.querySelector("[data-add-account]"));
    await expect.poll(step).toBe("0");
    // the steps sit on the left
    expect(
      [...document.querySelectorAll("[data-add-dialog] [data-step-of]")].map(
        (one) => one.textContent,
      ),
    ).toEqual(["1Harness", "2Kind", "3Server and name", "4Sign in", "5Check", "6Put work on it"]);
    expect(words("[data-choice='claude']")).toContain("In use · 1 account");
    expect(words("[data-choice='codex']")).toContain("Off now: turns on with this account");
    await click(inDialog("[data-next]"));

    // the kind, each with its nature
    await expect.poll(step).toBe("1");
    expect(words("[data-choice='token']")).toContain("Servers: One only");
    await click(inDialog("[data-choice='token']"));
    expect(inDialog("[data-choice='token']")?.getAttribute("aria-pressed")).toBe("true");
    await shot("add-step2");
    await click(inDialog("[data-next]"));

    // a token: one server (a radio); Next waits for a name
    await expect.poll(step).toBe("2");
    expect(inDialog("[data-server-pick='home'] input")?.getAttribute("type")).toBe("radio");
    expect(inDialog("[data-next]")?.hasAttribute("disabled")).toBe(true);
    await type("input[name='name']", "Research");
    await expect.poll(() => words("[data-id-preview]")).toContain("claude-research");
    await click(inDialog("[data-next]"));

    // the paste: the token is on lab already, so it stops here and writes nothing
    await expect.poll(step).toBe("3");
    await type("input[name='secret']", TOKEN);
    await click(inDialog("[data-save-secret]"));
    await expect
      .poll(() => words("[data-token-guard]"))
      .toContain("This token already runs on lab. A token runs on one server.");
    expect(providers.home).toEqual({});
    expect(addNow.asked.at(-1)).toEqual({
      harness: "claude",
      kind: "token",
      servers: ["home"],
      name: "Research",
      secret: "secret",
    });
    expect(document.body.innerHTML).not.toContain(TOKEN);
    await shot("add-guard");

    // Cancel: the guard goes, the field is cleared
    await click(inDialog("[data-guard-cancel]"));
    await expect.poll(() => inDialog("[data-token-guard]")).toBeNull();
    expect(inDialog("input[name='secret']")).toHaveProperty("value", "");

    // Move it here: off lab first, then saved here; the check probes it once and says so
    loginsNow.book = {
      ...loginsNow.book,
      logins: [
        ...(loginsNow.book.kind === "read" ? loginsNow.book.logins : []),
        login("tok-new", "Research", "token", [place("home", "claude-research")]),
      ],
    };
    await type("input[name='secret']", TOKEN);
    await click(inDialog("[data-save-secret]"));
    await expect.poll(() => inDialog("[data-move-here]")).not.toBeNull();
    await click(inDialog("[data-move-here]"));
    await expect.poll(step).toBe("4");
    expect(providers.lab?.["claude-old"]).toMatchObject({
      enabled: false,
      env: { CLAUDE_CODE_OAUTH_TOKEN: "" },
    });
    expect(providers.home?.["claude-research"]).toMatchObject({
      extends: "claude",
      label: "Research",
    });
    await expect.poll(() => words("[data-check='home']")).toContain("Signed in");
    expect(words("[data-check='home']")).toContain("71 % room");
    expect(document.body.innerHTML).not.toContain(TOKEN);
    await shot("add-check");

    // the last step: Put work on it opens the new account
    await click(inDialog("[data-next]"));
    await expect.poll(step).toBe("5");
    expect(inDialog("[data-back]")).toBeNull();
    await click(inDialog("[data-put-work]"));
    await expect.poll(dialog).toBeNull();
    await expect.poll(() => host.querySelector("[data-login-detail='tok-new']")).not.toBeNull();
  } finally {
    await close();
  }
});

test("phone: full screen with a step bar; a subscription on this server signs in, then its word", async () => {
  await page.viewport(390, 844);
  const { host, close, providers } = await mount();

  try {
    await expect.poll(() => host.querySelector("[data-add-account]")).not.toBeNull();
    // a "+" on a phone
    expect(attr("[data-add-account]", "aria-label")).toBe("Add an account");
    await click(host.querySelector("[data-add-account]"));
    await expect.poll(step).toBe("0");

    // it fills the screen, once it has grown in
    await expect.poll(() => [boxOf().width, boxOf().height]).toEqual([390, 844]);
    expect(words("[data-step-bar]")).toBe("Add an account · step 1 of 6");
    await click(inDialog("[data-next]"));
    await expect.poll(step).toBe("1");
    await click(inDialog("[data-next]"));

    // subscription: checkboxes, on this server only for now (Paseo does not say where lab keeps its folders)
    await expect.poll(step).toBe("2");
    expect(words("[data-step-bar]")).toBe("Add an account · step 3 of 6");
    expect(attr("[data-add-dialog] [data-server-pick='lab'] input", "type")).toBe("checkbox");
    expect(inDialog("[data-server-pick='lab'] input")?.hasAttribute("disabled")).toBe(true);
    expect(words("[data-server-pick='lab']")).toContain(
      "a subscription is added on this server for now",
    );
    await type("input[name='name']", "Team");
    // Back and Next sit at the bottom, full width between them
    expect(boxOf("[data-back]").width + boxOf("[data-next]").width).toBeGreaterThan(340);
    expect(boxOf("[data-next]").bottom).toBeGreaterThan(800);
    await shot("add-phone-step3");
    await click(inDialog("[data-next]"));

    // its profile, then its sign-in here
    await expect.poll(step).toBe("3");
    expect(providers).toMatchObject({
      home: { "claude-team": { extends: "claude", label: "Team" } },
    });
    expect(providers.lab?.["claude-team"]).toBeUndefined();
    await expect.poll(() => words("[data-sign-on='home']")).toContain("Sign in");

    // This fake has no isolated folder, so the new dialog can retry or return to this exact step.
    await page.elementLocator(inDialog("[data-sign-on='home'] button")!).click();
    await expect
      .poll(() => document.querySelector("[data-pair]")?.textContent)
      .toContain("Get a new link");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect.poll(() => document.querySelector("[data-pair]")).toBeNull();
    expect(step()).toBe("3");

    // the check: this server signed in
    loginsNow.book = {
      ...loginsNow.book,
      logins: [login("sub-team", "Team", "subscription", [place("home", "claude-team")])],
    };
    await click(inDialog("[data-next]"));
    await expect.poll(step).toBe("4");
    await expect.poll(() => words("[data-check='home']")).toContain("Signed in");
    expect(inDialog("[data-check='lab']")).toBeNull();
  } finally {
    await close();
  }
});

test("the dialog's own steps say what they did", async () => {
  await page.viewport(1440, 900);
  const { live, close } = await mount();

  try {
    loginsNow.book = {
      ...loginsNow.book,
      logins: [login("sub-team", "Team", "subscription", [place("home", "claude-team")])],
    };
    await live.run(readLogins, { input: {} });

    expect(await live.run(openAdd, { input: { open: true } })).toEqual({ kind: "open" });
    expect(await live.run(setAdd, { input: { name: "Team" } })).toEqual({ kind: "set" });
    expect(await live.run(stepAdd, { input: { step: 2 } })).toEqual({ kind: "step", step: 2 });

    // Next from "Server and name": a subscription is made, then signs in
    expect(await live.run(nextAdd, { input: {} })).toEqual({ kind: "step" });
    expect(live.resolve(addDraft).step).toBe(3);
    expect(await live.run(nextAdd, { input: {} })).toEqual({ kind: "step" });
    expect(live.resolve(addDraft).checks.map((one) => one.state)).toEqual(["signedin"]);

    // the last step: Next is Done, and the new account opens
    expect(await live.run(stepAdd, { input: { step: 9 } })).toEqual({ kind: "step", step: 5 });
    expect(await live.run(nextAdd, { input: {} })).toEqual({ kind: "done" });
    expect(await live.run(finishAdd, { input: {} })).toEqual({ kind: "opened", key: "sub-team" });
  } finally {
    await close();
  }
});

test("the dialog's refusals: Codex has no token, an add that says no stays on its step", async () => {
  await page.viewport(1440, 900);
  const { live, close } = await mount();

  try {
    expect(await live.run(openAdd, { input: { open: true } })).toEqual({ kind: "open" });
    expect(await live.run(setAdd, { input: { harness: "codex", kind: "token" } })).toEqual({
      kind: "kind",
    });
    expect(live.resolve(addDraft).kind).toBe("subscription");
    expect(await live.run(checkAdd, { input: {} })).toEqual({ kind: "none" });

    addNow.answer = () => ({ kind: "refused", why: "A name needs a letter or a digit." });
    await live.run(stepAdd, { input: { step: 2 } });
    expect(await live.run(nextAdd, { input: {} })).toEqual({ kind: "stopped" });
    expect(live.resolve(addDraft).step).toBe(2);
    addNow.answer = () => ({ kind: "failed", error: "Paseo is down" });
    expect(await live.run(addAccount, { input: {} })).toEqual({
      kind: "failed",
      error: "Paseo is down",
    });
    expect(await live.run(forgetAdd, { input: {} })).toEqual({ kind: "forgot" });
    expect(await live.run(finishAdd, { input: {} })).toEqual({ kind: "closed" });
    expect(await live.run(openAdd, { input: { open: false } })).toEqual({ kind: "closed" });
  } finally {
    await close();
  }
});

test("an add that fails on a server: Try again asks only there; failed everywhere stays on its step", async () => {
  await page.viewport(1440, 900);
  const { live, close } = await mount();

  try {
    expect(await live.run(openAdd, { input: { open: true } })).toEqual({ kind: "open" });
    await live.run(setAdd, { input: { kind: "apikey", servers: ["home", "lab"], name: "Keys" } });
    const on = (server: string, state: "added" | "failed") => ({
      server,
      name: server === "home" ? "This server" : "lab",
      id: "claude-keys",
      state,
      why: state === "failed" ? "lab is down" : "",
    });
    addNow.answer = (ask) => ({
      kind: "added",
      servers: ask.servers.map((at) => on(at, at === "lab" ? "failed" : "added")),
    });
    expect(await live.run(addAccount, { input: { secret: "key-test-1-abcdefgh" } })).toEqual({
      kind: "added",
      servers: [on("home", "added"), on("lab", "failed")],
    });

    // the check: lab failed (Paste it again), and this server's profile is in the logins
    loginsNow.book = {
      ...loginsNow.book,
      logins: [login("key-keys", "Keys", "apikey", [place("home", "claude-keys")])],
    };
    await live.run(stepAdd, { input: { step: 4 } });
    const checked = await live.run(checkAdd, { input: {} });
    expect(checked.kind === "checked" ? checked.checks.map((one) => one.state) : []).toEqual([
      "signedin",
      "failed",
    ]);

    // Paste it again, through the form: the key typed keeps the partial add, and only lab is asked again
    await expect.poll(() => inDialog("[data-check='lab'] [data-retry]")).not.toBeNull();
    await click(inDialog("[data-check='lab'] [data-retry]"));
    await expect.poll(step).toBe("3");
    addNow.answer = (ask) => ({ kind: "added", servers: ask.servers.map((at) => on(at, "added")) });
    await type("input[name='secret']", "key-test-1-abcdefgh");
    expect(live.resolve(addDraft).added?.kind).toBe("added");
    await click(inDialog("[data-save-secret]"));
    await expect.poll(step).toBe("4");
    expect(addNow.asked.at(-1)?.servers).toEqual(["lab"]);
    expect(live.resolve(addDraft).added).toEqual({
      kind: "added",
      servers: [on("home", "added"), on("lab", "added")],
    });

    // a server not in the logins yet: not seen yet
    loginsNow.book = { ...loginsNow.book, logins: [] };
    const missing = await live.run(checkAdd, { input: {} });
    expect(missing.kind === "checked" ? missing.checks.map((one) => one.state) : []).toEqual([
      "missing",
      "missing",
    ]);

    // a kind only this server takes drops the others picked
    await live.run(setAdd, { input: { kind: "apikey", servers: ["home", "lab"] } });
    await live.run(setAdd, { input: { kind: "subscription" } });
    expect(live.resolve(addDraft).servers).toEqual(["home"]);
    await live.run(setAdd, { input: { kind: "apikey", servers: ["home", "lab"] } });
    await live.run(setAdd, { input: { harness: "codex" } });
    expect(live.resolve(addDraft).servers).toEqual(["home"]);

    // a subscription added nowhere: not a success; Next stays, and Try again is offered
    expect(await live.run(openAdd, { input: { open: true } })).toEqual({ kind: "open" });
    await live.run(setAdd, { input: { name: "Team" } });
    await live.run(stepAdd, { input: { step: 2 } });
    addNow.answer = (ask) => ({
      kind: "added",
      servers: ask.servers.map((at) => ({
        ...on(at, "failed"),
        why: "Paseo did not keep the profile",
      })),
    });
    expect(await live.run(nextAdd, { input: {} })).toEqual({ kind: "stopped" });
    expect(live.resolve(addDraft).step).toBe(2);
    await expect
      .poll(() => words("[data-add-said]"))
      .toContain("Not added on This server: Paseo did not keep the profile");
    expect(inDialog("[data-retry]")?.textContent).toBe("Try again");
    expect(await live.run(addAccount, { input: {} })).toEqual({
      kind: "failed",
      error: "Not added on any server: try again.",
    });
  } finally {
    await close();
  }
});

test("while an add runs the dialog stays; an add whose draft closed is dropped; Move leads first opens their row", async () => {
  await page.viewport(1440, 900);
  const { live, host, close } = await mount();

  try {
    expect(await live.run(openAdd, { input: { open: true } })).toEqual({ kind: "open" });
    await live.run(setAdd, { input: { name: "Slow" } });
    let release: () => void = () => {};
    addNow.answer = (ask) =>
      new Promise((done) => {
        release = () =>
          done({
            kind: "added",
            servers: ask.servers.map((at) => ({
              server: at,
              name: at,
              id: "claude-slow",
              state: "added",
              why: "",
            })),
          });
      });
    const slow = live.run(addAccount, { input: {} });
    await expect.poll(() => live.resolve(addDraft).busy).toBe(true);
    expect(await live.run(openAdd, { input: { open: false } })).toEqual({ kind: "busy" });
    expect(await live.run(stepAdd, { input: { step: 1 } })).toEqual({ kind: "busy" });
    expect(live.resolve(addDraft).open).toBe(true);

    // a new draft meanwhile: the old add's answer is not its own
    expect(await live.run(openAdd, { input: { open: true } })).toEqual({ kind: "open" });
    release();
    expect(await slow).toEqual({ kind: "stale" });
    expect(live.resolve(addDraft).added).toBeNull();

    // a move refused while a lead runs on it on lab: Move leads first closes the dialog and opens that row's Turn off
    loginsNow.book = {
      ...loginsNow.book,
      logins: [
        ...(loginsNow.book.kind === "read" ? loginsNow.book.logins : []),
        login("tok-old", "old", "token", [place("lab", "claude-old")]),
      ],
    };
    await live.run(readLogins, { input: {} });
    await live.run(setAdd, { input: { kind: "token", name: "Moved" } });
    await live.run(stepAdd, { input: { step: 3 } });
    addNow.answer = () => ({
      kind: "refused",
      why: "1 lead runs on it on lab.",
      leads: { server: "lab", provider: "claude-old" },
    });
    expect(await live.run(addAccount, { input: { secret: TOKEN, move: true } })).toMatchObject({
      kind: "refused",
    });
    await expect.poll(() => inDialog("[data-leads-first]")).not.toBeNull();
    await click(inDialog("[data-leads-first]"));
    await expect.poll(dialog).toBeNull();
    expect(live.resolve(placeOpen)).toEqual({
      key: "lab/claude-old",
      sheet: false,
      action: "power",
    });
    await expect.poll(() => host.querySelector("[data-login-detail='tok-old']")).not.toBeNull();

    // a row that is gone meanwhile: nothing to open
    expect(
      await live.run(leadsFirst, { input: { server: "lab", provider: "gone", sheet: false } }),
    ).toEqual({ kind: "missing" });
  } finally {
    await close();
  }
});

test("a move whose save here fails: the token is on no server; Try again here, or Put it back, with the token still pasted", async () => {
  await page.viewport(1440, 900);
  const { live, close } = await mount();

  try {
    expect(await live.run(openAdd, { input: { open: true } })).toEqual({ kind: "open" });
    await live.run(setAdd, { input: { kind: "token", name: "Moved" } });
    await live.run(stepAdd, { input: { step: 3 } });
    const adrift = {
      kind: "adrift",
      why: "Not saved on This server: disk full. The token left lab, so it is on no server now.",
      from: { server: "lab", name: "lab" },
    } as const;
    addNow.answer = () => adrift;
    await type("input[name='secret']", TOKEN);
    await click(inDialog("[data-save-secret]"));
    await expect.poll(() => words("[data-adrift]")).toContain("it is on no server now");
    expect(words("[data-adrift-back]")).toBe("Put it back on lab");

    // Try again here: the same token, on this server, no move
    await click(inDialog("[data-adrift-retry]"));
    await expect.poll(() => addNow.asked.length).toBeGreaterThan(1);
    expect(addNow.asked.at(-1)).toMatchObject({ servers: ["home"], secret: "secret" });
    expect(addNow.asked.at(-1)?.move).toBeUndefined();

    // Put it back on lab: the token goes back to the server it left
    await expect.poll(() => inDialog("[data-adrift-back]")).not.toBeNull();
    addNow.answer = (ask) => ({
      kind: "added",
      servers: ask.servers.map((at) => ({
        server: at,
        name: at,
        id: "claude-moved",
        state: "added",
        why: "",
      })),
    });
    await click(inDialog("[data-adrift-back]"));
    await expect.poll(step).toBe("4");
    expect(addNow.asked.at(-1)).toMatchObject({ servers: ["lab"], secret: "secret" });
    expect(document.body.innerHTML).not.toContain(TOKEN);
  } finally {
    await close();
  }
});

test("after adrift a retry that fails keeps both choices; a save not known says so, and Check again only reads", async () => {
  await page.viewport(1440, 900);
  const { live, close } = await mount();

  try {
    await live.run(openAdd, { input: { open: true } });
    await live.run(setAdd, { input: { kind: "token", name: "Moved" } });
    await live.run(stepAdd, { input: { step: 3 } });
    addNow.answer = () => ({
      kind: "adrift",
      why: "Not saved on This server: disk full. The token left lab, so it is on no server now.",
      from: { server: "lab", name: "lab" },
    });
    await type("input[name='secret']", TOKEN);
    await click(inDialog("[data-save-secret]"));
    await expect.poll(() => inDialog("[data-adrift-back]")).not.toBeNull();

    // Try again here finds the token on a server again: the guard shows, and Move it here can be adrift again
    addNow.answer = () => ({ kind: "elsewhere", server: "lab", provider: "claude-old" });
    await click(inDialog("[data-adrift-retry]"));
    await expect.poll(() => inDialog("[data-token-guard]")).not.toBeNull();
    addNow.answer = () => ({
      kind: "adrift",
      why: "Not saved on This server: disk full. The token left lab, so it is on no server now.",
      from: { server: "lab", name: "lab" },
    });
    await click(inDialog("[data-move-here]"));
    await expect.poll(() => inDialog("[data-adrift-back]")).not.toBeNull();

    // Try again here fails again: still adrift, with the new why and both choices
    const on = (state: "failed" | "unknown", why: string) => ({
      kind: "added" as const,
      servers: [
        { server: "home", name: "This server", id: "claude-moved", key: "tok-moved", state, why },
      ],
    });
    addNow.answer = () => on("failed", "disk still full");
    await click(inDialog("[data-adrift-retry]"));
    await expect
      .poll(() => words("[data-adrift]"))
      .toContain("Not saved on This server: disk still full. The token left lab");
    expect(inDialog("[data-adrift-back]")).not.toBeNull();

    // a retry not known to have arrived: no Save, no Put it back; Check again only
    addNow.answer = () => on("unknown", "Not sure it arrived on This server.");
    await click(inDialog("[data-adrift-retry]"));
    await expect
      .poll(() => words("[data-add-unsure]"))
      .toContain("Not sure it arrived on This server. Check again.");
    expect(inDialog("[data-save-secret]")).toBeNull();
    expect(inDialog("[data-adrift-back]")).toBeNull();
    await shot("account-add-unsure-1440");

    // Check again while this server is not read: still not known, and nothing is written
    const asked = addNow.asked.length;
    loginsNow.book = {
      ...loginsNow.book,
      servers: [
        { server: "home", name: "This server", note: "Did not answer in 5 s." },
        { server: "lab", name: "lab", note: "" },
      ],
    };
    expect(await live.run(recheckAdd, { input: {} })).toMatchObject({ kind: "checked" });
    expect(inDialog("[data-add-unsure]")).not.toBeNull();

    // read, and not there: the token is on no server, and both choices come back
    loginsNow.book = {
      ...loginsNow.book,
      servers: [
        { server: "home", name: "This server", note: "" },
        { server: "lab", name: "lab", note: "" },
      ],
    };
    await click(inDialog("[data-recheck]"));
    await expect.poll(() => words("[data-adrift]")).toContain("it did not arrive");
    expect(inDialog("[data-adrift-back]")).not.toBeNull();

    // not known again, then read there: added, and Next goes on
    addNow.answer = () => on("unknown", "Not sure it arrived on This server.");
    await click(inDialog("[data-adrift-retry]"));
    await expect.poll(() => inDialog("[data-recheck]")).not.toBeNull();
    loginsNow.book = {
      ...loginsNow.book,
      logins: [
        ...loginsNow.book.logins,
        login("tok-moved", "Moved", "token", [place("home", "claude-moved")]),
      ],
    };
    await click(inDialog("[data-recheck]"));
    await expect.poll(() => inDialog("[data-add-unsure]")).toBeNull();
    expect(inDialog("[data-next]")?.hasAttribute("disabled")).toBe(false);
    expect(addNow.asked.length).toBe(asked + 1);
    expect(await live.run(recheckAdd, { input: {} })).toEqual({ kind: "none" });

    // a Check again whose dialog moved to a new draft before the read came back: dropped
    await live.run(openAdd, { input: { open: true } });
    await live.run(setAdd, { input: { kind: "token", name: "Late" } });
    addNow.answer = () => on("unknown", "Not sure it arrived on This server.");
    await live.run(addAccount, { input: { secret: TOKEN } });
    let release = () => {};
    loginsNow.wait = () => new Promise<void>((done) => (release = done));
    const reads = loginsNow.reads;
    const late = live.run(recheckAdd, { input: {} });
    await expect.poll(() => loginsNow.reads).toBeGreaterThan(reads);
    await live.run(openAdd, { input: { open: true } });
    release();
    expect(await late).toEqual({ kind: "stale" });
    loginsNow.wait = async () => undefined;
  } finally {
    await close();
  }
});

test("Check again knows a token by its fingerprint; nothing is written while a server is not known; a changed choice drops a late check", async () => {
  await page.viewport(1440, 900);
  const { live, close } = await mount();

  try {
    await live.run(openAdd, { input: { open: true } });
    await live.run(setAdd, { input: { kind: "token", name: "Print" } });
    await live.run(stepAdd, { input: { step: 3 } });
    const unknown = {
      server: "home",
      name: "This server",
      id: "claude-print",
      state: "unknown" as const,
      why: "Not sure it arrived on This server.",
      key: "tok:aaaaaaaaaaaa",
    };
    addNow.answer = () => ({ kind: "added", servers: [unknown] });
    expect(await live.run(addAccount, { input: { secret: TOKEN } })).toEqual({ kind: "unsure" });

    // while not known, an add (an Enter in the field) writes nothing
    const asked = addNow.asked.length;
    expect(await live.run(addAccount, { input: { secret: TOKEN } })).toEqual({ kind: "unsure" });
    expect(addNow.asked.length).toBe(asked);
    expect(inDialog("[data-next]")?.hasAttribute("disabled")).toBe(true);

    // a login there Mission cannot name (its token unread): still not known
    const book = loginsNow.book;
    loginsNow.book = {
      ...book,
      logins: [
        ...book.logins,
        login("home/claude-print", "Print", "token", [place("home", "claude-print")]),
      ],
    };
    expect(await live.run(recheckAdd, { input: {} })).toMatchObject({
      added: { servers: [{ state: "unknown" }] },
    });

    // another token there: failed, and Paste it again comes back
    loginsNow.book = {
      ...book,
      logins: [
        ...book.logins,
        login("tok:bbbbbbbbbbbb", "Print", "token", [place("home", "claude-print")]),
      ],
    };
    expect(await live.run(recheckAdd, { input: {} })).toMatchObject({
      added: { servers: [{ state: "failed", why: "Another token is on it." }] },
    });

    // its own fingerprint there: added
    await live.run(setAdd, { input: { name: "Print" } });
    expect(await live.run(addAccount, { input: { secret: TOKEN } })).toEqual({ kind: "unsure" });
    loginsNow.book = {
      ...book,
      logins: [
        ...book.logins,
        login("tok:aaaaaaaaaaaa", "Print", "token", [place("home", "claude-print")]),
      ],
    };
    expect(await live.run(recheckAdd, { input: {} })).toMatchObject({
      added: { servers: [{ state: "added" }] },
    });

    // no fingerprint came back: no login there confirms it, not even a token login
    await live.run(setAdd, { input: { name: "Print" } });
    addNow.answer = () => ({ kind: "added", servers: [{ ...unknown, key: undefined }] });
    expect(await live.run(addAccount, { input: { secret: TOKEN } })).toEqual({ kind: "unsure" });
    expect(await live.run(recheckAdd, { input: {} })).toMatchObject({
      added: {
        servers: [
          {
            state: "unknown",
            why: "Mission cannot tell this token from another one there. Look at its account on This server.",
          },
        ],
      },
    });

    // one added, one not known: still Check again first, Next waits
    await live.run(setAdd, { input: { kind: "apikey", servers: ["home", "lab"] } });
    addNow.answer = () => ({
      kind: "added",
      servers: [
        { ...unknown, state: "added", why: "", key: undefined },
        { ...unknown, server: "lab", name: "lab", key: undefined },
      ],
    });
    expect(await live.run(addAccount, { input: { secret: TOKEN } })).toEqual({ kind: "unsure" });
    await expect.poll(() => inDialog("[data-add-unsure]")).not.toBeNull();
    expect(inDialog("[data-next]")?.hasAttribute("disabled")).toBe(true);

    // a choice changed while Check again reads: its answer is dropped
    let release = () => {};
    loginsNow.wait = () => new Promise<void>((done) => (release = done));
    const reads = loginsNow.reads;
    const late = live.run(recheckAdd, { input: {} });
    await expect.poll(() => loginsNow.reads).toBeGreaterThan(reads);
    await live.run(setAdd, { input: { name: "Other" } });
    release();
    expect(await late).toEqual({ kind: "stale" });
    expect(live.resolve(addDraft).added).toBeNull();
    loginsNow.wait = async () => undefined;
  } finally {
    await close();
  }
});
