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
  nextAdd,
  openAdd,
  setAdd,
  stepAdd,
} from "@/paseo/account-add";
import { openLogin } from "@/paseo/account-book";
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
    logins: [login("sub-max", "Max", "subscription", [place("home", "claude")])],
    servers: [
      { server: "home", name: "This server", note: "" },
      { server: "lab", name: "lab", note: "" },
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
  const accounts = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => (
      <div className="px-4 py-2 sm:px-6">
        <AccountsSection />
      </div>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([accounts]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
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
    expect(live.resolve(openLogin)).toBe("tok-new");
    await expect.poll(() => host.querySelector("[data-login-detail='tok-new']")).not.toBeNull();
  } finally {
    await close();
  }
});

test("phone: full screen with a step bar; a subscription on two servers signs in on each, then each server's word", async () => {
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

    // subscription: one or more servers (checkboxes)
    await expect.poll(step).toBe("2");
    expect(words("[data-step-bar]")).toBe("Add an account · step 3 of 6");
    expect(attr("[data-add-dialog] [data-server-pick='lab'] input", "type")).toBe("checkbox");
    await click(inDialog("[data-server-pick='lab'] input"));
    await type("input[name='name']", "Team");
    // Back and Next sit at the bottom, full width between them
    expect(boxOf("[data-back]").width + boxOf("[data-next]").width).toBeGreaterThan(340);
    expect(boxOf("[data-next]").bottom).toBeGreaterThan(800);
    await shot("add-phone-step3");
    await click(inDialog("[data-next]"));

    // a profile on each server, then the sign-in of each: this server's here, lab's in a terminal there
    await expect.poll(step).toBe("3");
    expect(providers).toMatchObject({
      home: { "claude-team": { extends: "claude", label: "Team" } },
      lab: { "claude-team": { extends: "claude", label: "Team" } },
    });
    await expect.poll(() => words("[data-sign-on='lab']")).toContain("Sign in on host");
    await expect.poll(() => words("[data-sign-on='home']")).toContain("Sign in");

    // the check: this server signed in; lab not seen yet
    loginsNow.book = {
      ...loginsNow.book,
      logins: [login("sub-team", "Team", "subscription", [place("home", "claude-team")])],
    };
    await click(inDialog("[data-next]"));
    await expect.poll(step).toBe("4");
    await expect.poll(() => words("[data-check='home']")).toContain("Signed in");
    expect(words("[data-check='lab']")).toContain("Not seen yet");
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
    expect(live.resolve(openLogin)).toBe("sub-team");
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
