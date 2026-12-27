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
import { page, userEvent } from "vite-plus/test/browser/context";

import { openRolling, probeLogin, useInRolling } from "@/paseo/account-book";
import type { Login, LoginBook, LoginRoom } from "@/paseo/account-contract";
import { loginBook, readLogins } from "@/paseo/account-logins";
import { AccountsSection } from "@/paseo/accounts-tab";
import { readEngines, saveEngines } from "@/paseo/engines";
import { readHarnesses } from "@/paseo/harness";
import { cli } from "@/paseo/profile-cli.server";
import { readProfiles } from "@/paseo/profiles";

import "@/style.css";

import {
  enginesChanges,
  enginesDown,
  enginesOther,
  fakeLink,
  joined,
  loginsNow,
  probeNow,
  tokenNow,
} from "./paseo-side";

// Engines > Accounts in a page: each login once with its servers, "Needs you" with each fix, a probe by hand, the
// filter chips, and the layout: side by side on a desktop, list then detail on a phone. Every name here is made up.

const now = () => new Date().toISOString();
const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

const room = (left: number | null, more: Partial<LoginRoom> = {}): LoginRoom => ({
  left,
  resetsAt: left === null ? "" : inHours(2),
  source: left === null ? "none" : "usage",
  at: left === null ? "" : now(),
  ...more,
});

const place = (server: string, provider: string, more: Partial<Login["places"][number]> = {}) => ({
  server,
  serverName: server === "home" ? "This server" : server,
  provider,
  enabled: true,
  signedIn: true,
  leads: 0,
  chats: 0,
  ...more,
});

/** Five logins: a subscription on two servers, three tokens (never probed, signed out, a failed probe), a Codex one. */
function logins(): Login[] {
  return [
    {
      key: "sub-max",
      harness: "claude",
      kind: "subscription",
      name: "Max",
      status: "ready",
      room: room(36),
      places: [
        place("home", "claude", {
          leads: 5,
          chats: 2,
          check: { ok: true, why: "", at: Date.now(), by: "usage" },
        }),
        place("lab", "max", {
          chats: 1,
          check: { ok: false, why: "Invalid API key", at: Date.now(), by: "heartbeat" },
        }),
      ],
    },
    {
      key: "tok-long",
      harness: "claude",
      kind: "token",
      name: "longterm",
      status: "notchecked",
      room: room(null),
      places: [place("home", "work")],
    },
    {
      key: "tok-out",
      harness: "claude",
      kind: "token",
      name: "outlook",
      status: "signedout",
      room: room(null),
      places: [place("lab", "outlook", { signedIn: false })],
    },
    {
      key: "tok-trip",
      harness: "claude",
      kind: "token",
      name: "tripglobal",
      status: "low",
      room: room(12, { source: "probe", failed: { why: "the provider said 401", at: now() } }),
      places: [place("home", "trip", { leads: 1 })],
    },
    {
      key: "sub-pro",
      harness: "codex",
      kind: "subscription",
      name: "Pro",
      status: "ready",
      room: room(90),
      places: [place("home", "codex", { chats: 3 })],
    },
  ];
}

const book = (): LoginBook => ({
  kind: "read",
  home: "home",
  logins: logins(),
  servers: [
    { server: "home", name: "This server", note: "" },
    { server: "lab", name: "lab", note: "" },
  ],
  note: "",
});

const models = [{ id: "opus", label: "Opus" }];

/** Five leads on Max here, one on tripglobal. */
const agents = [
  ...["web/a", "web/b", "api/c", "docs/d", "ops/e"].map((name, index) => ({
    id: "lead-" + index,
    provider: "claude",
    labels: { role: "lead", project: name.split("/")[0] ?? "", mission: name.split("/")[1] ?? "" },
  })),
  {
    id: "lead-trip",
    provider: "trip",
    labels: { role: "lead", project: "easel", mission: "canvas" },
  },
];

/** This daemon ("home") with Claude, two Claude profiles and Codex; the tab shows the Accounts tab at "/". */
async function mount(shown = book()) {
  loginsNow.book = shown;
  probeNow.answer = () => ({ kind: "refused", why: "not a token" });
  enginesDown.now = false;

  const providers: Record<string, object> = {
    work: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/w" } },
    trip: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/t" } },
  };
  const patched: unknown[] = [];
  const entry = (provider: string, label: string) => ({
    provider,
    label,
    status: "ready",
    enabled: true,
    source: provider === "work" || provider === "trip" ? "custom" : "builtin",
    models,
  });
  const reads: Record<string, (args: readonly unknown[]) => unknown> = {
    getLastServerInfoMessage: () => ({ serverId: "home" }),
    listHosts: () => ({ hosts: [] }),
    getProvidersSnapshot: () => ({
      entries: [
        entry("claude", "Claude Code"),
        entry("work", "longterm"),
        entry("trip", "tripglobal"),
        entry("codex", "Codex"),
      ],
    }),
    getDaemonConfig: () => ({ config: { providers } }),
    listProviderModels: (args) => ({ provider: args[0], models, error: null, fetchedAt: "" }),
    listAvailableProviders: () => ({
      providers: ["claude", "work", "trip", "codex"].map((provider) => ({
        provider,
        available: true,
      })),
    }),
    listProviderUsage: () => ({ providers: [] }),
    patchDaemonConfig: (args) => {
      patched.push(args[0]);
      return {};
    },
    fetchAgents: () => ({
      entries: agents.map((agent) => ({ agent })),
      pageInfo: { nextCursor: null },
    }),
  };
  const fake = fakeLink([], false, {
    call: async (method, args) => (reads[method] ?? (() => null))(args),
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
  return { live, host, close, patched, router };
}

/** A tap on a row of the menu: a link to the login's own address. */
const follow = async (link: Element | null | undefined) => {
  if (!(link instanceof HTMLAnchorElement)) throw new Error("Missing the link");
  await act(async () => link.click());
};

const click = async (button: Element | null | undefined) => {
  if (!(button instanceof HTMLButtonElement)) throw new Error("Missing the button");
  await act(async () => button.click());
};

/** Whether a part shows: on a phone the list or the detail waits in a hidden pane. */
const seen = (element: Element | null | undefined) => {
  let at = element instanceof HTMLElement ? element : null;
  if (!at) return false;
  while (at) {
    if (getComputedStyle(at).display === "none") return false;
    at = at.parentElement;
  }
  return true;
};

/** A part's computed style, one property; "" when the part is missing. */
const styleOf = (element: Element | null, key: "paddingLeft" | "visibility") =>
  element instanceof HTMLElement ? getComputedStyle(element)[key] : "";

/** A part's room to the left and right edges of a 390 px phone. */
const edges = (element: Element | null) => {
  const box = element?.getBoundingClientRect();
  return box ? [box.left, 390 - box.right] : [];
};

const text = (host: HTMLElement, selector: string) =>
  host.querySelector(selector)?.textContent ?? "";

/** A picture for the human, only when VITE_SHOT is set: app/.shots/<name>.png. */
const shot = async (name: string) => {
  if (import.meta.env.VITE_SHOT) await page.screenshot({ path: `../../.shots/${name}.png` });
};

test("when Mission’s checks cannot be read, Accounts and Rolling name no next login", async () => {
  const { host, live, close } = await mount();
  try {
    enginesDown.memory = true;
    await live.run(readEngines, { input: {} });
    await expect
      .poll(() => text(host, "[data-rolling-line]"))
      .toContain("Couldn’t read Mission’s account checks.");
    expect(text(host, "[data-rolling-line]")).not.toContain("New leads go to");

    await click(host.querySelector("[data-rolling-line]"));
    await expect
      .poll(() => document.querySelector("[data-rolling-sheet] [data-next]")?.textContent)
      .toBe("Not known");
  } finally {
    enginesDown.memory = false;
    await close();
  }
});

test("two servers of one name: a login signed out on both says the name once", async () => {
  await page.viewport(1440, 900);
  const twins = book();
  if (twins.kind !== "read") throw new Error("Missing the book");
  twins.mission = "lab-2";
  twins.servers.push({ server: "lab-2", name: "lab", note: "" });
  twins.logins
    .find((one) => one.key === "tok-out")
    ?.places.push(place("lab-2", "outlook", { signedIn: false, serverName: "lab" }));
  const { host, close } = await mount(twins);

  try {
    await expect.poll(() => text(host, "[data-needs='tok-out']")).toContain("Signed out on lab");
    expect(text(host, "[data-needs='tok-out']")).not.toContain("lab, lab");

    await follow(host.querySelector("[data-login='tok-out']"));
    await expect.poll(() => host.querySelector("[data-place='lab-2']")).not.toBeNull();
    expect(text(host, "[data-place='lab']")).toContain("Linked server · signed out");
    expect(text(host, "[data-place='lab-2']")).toContain("Mission's Paseo · signed out");
  } finally {
    await close();
  }
});

test("one row per login, however many servers share it; Needs you lists each fix; desktop sits side by side", async () => {
  await page.viewport(1440, 900);
  const { host, close, router } = await mount();

  try {
    await expect.poll(() => host.querySelectorAll("[data-login]").length).toBe(5);
    // Max is on two servers: one row, both its servers as chips
    expect(host.querySelectorAll("[data-login='sub-max']")).toHaveLength(1);
    expect(
      [...host.querySelectorAll("[data-login='sub-max'] [data-server-chip]")].map(
        (one) => one.textContent,
      ),
    ).toEqual(["This server", "lab"]);
    expect(text(host, "[data-login='sub-max']")).toContain("Ready");
    expect(text(host, "[data-login='sub-max']")).toContain("36 %");
    expect(text(host, "[data-login='sub-max']")).toContain("resets ");
    expect(text(host, "[data-login='sub-max']")).toContain("5 leads · 3 chats");
    expect(
      host.querySelector("[data-login='sub-max'] [data-room-bar]")?.getAttribute("data-room-bar"),
    ).toBe("36");
    // the signed-out place is a dashed chip
    expect(host.querySelector("[data-login='tok-out'] [data-server-chip]")?.className).toContain(
      "border-dashed",
    );

    // Needs you: the signed-out token, the token never probed, the failed probe; each with its fix
    await expect
      .poll(() =>
        [...host.querySelectorAll("[data-needs]")].map((one) => one.getAttribute("data-needs")),
      )
      .toEqual(["tok-long", "tok-out", "tok-trip"]);
    expect(text(host, "[data-needs='tok-out']")).toContain("Signed out on lab");
    expect(text(host, "[data-needs='tok-out'] [data-fix]")).toBe("Paste a new token");
    expect(text(host, "[data-needs='tok-long']")).toContain("Never probed");
    expect(text(host, "[data-needs='tok-trip']")).toContain("Probe failed: the provider said 401");

    // the rolling line: where new leads go, and how many roll
    expect(text(host, "[data-rolling-line]")).toBe("New leads go to longterm · rolling 2");
    expect(text(host, "[data-login='tok-long']")).toContain("rolling 2");

    // desktop: none is open until one is picked; then it sits beside the menu, its row marked, at its own address
    expect(host.querySelector("[data-login-detail]")).toBeNull();
    await follow(host.querySelector("[data-login='sub-max']"));
    await expect.poll(() => router.state.location.pathname).toBe("/accounts/sub-max");
    const list = host.querySelector("[data-login='sub-max']");
    const detail = host.querySelector("[data-login-detail='sub-max']");
    expect(seen(list) && seen(detail)).toBe(true);
    const [left, right] = [list, detail].map((one) => one?.getBoundingClientRect().left ?? 0);
    expect(right).toBeGreaterThan((left ?? 0) + 300);
    expect(list?.getAttribute("aria-current")).toBe("page");
    expect(host.querySelector("[data-login-detail] > button")).toBeNull();

    // the detail: its servers, its work (the first 3, then All 5), how it works; no email, token or key shows
    expect(
      [...host.querySelectorAll("[data-place]")].map((one) => one.getAttribute("data-place")),
    ).toEqual(["home", "lab"]);
    expect(text(host, "[data-place='lab']")).toContain("signed in · 1 chat");
    // each server row's last check, short; a failed one with its words, and a tag on the login's row
    expect(text(host, "[data-place='home'] [data-check='ok']")).toMatch(/checked \d/);
    expect(text(host, "[data-place='lab'] [data-check='failed']")).toContain("check failed");
    expect(text(host, "[data-place='lab'] [data-check='failed']")).toContain("Invalid API key");
    expect(text(host, "[data-login='sub-max'] [data-check-tag]")).toBe("check failed");
    expect(host.querySelector("[data-login='sub-pro'] [data-check-tag]")).toBeNull();
    expect([...host.querySelectorAll("[data-work] > div > [data-lead]")]).toHaveLength(3);
    expect(text(host, "[data-all-work] summary")).toBe("All 5");
    expect(text(host, "[data-how]")).toContain("Browser login on each server");
    expect(text(host, "[data-use-for]")).toBe("In rolling, place 1 · out now");
    expect(host.textContent).not.toMatch(/sub-max|tok-|@/);

    // the signed-out token on a linked server takes a new one there, as on this server
    await follow(host.querySelector("[data-needs='tok-out'] [data-fix]"));
    await expect
      .poll(() => host.querySelector("[data-login-detail='tok-out'] [data-fix-for='lab'] button"))
      .not.toBeNull();
    expect(text(host, "[data-login-detail='tok-out'] [data-fix-for='lab']")).toContain(
      "Paste it here; it stays in",
    );

    // the line opens the rolling and the new-lead defaults in a sheet
    await click(host.querySelector("[data-rolling-line]"));
    await expect
      .poll(() => document.querySelector("[data-rolling-sheet] [data-rolling]"))
      .not.toBeNull();
    if (import.meta.env.VITE_SHOT) {
      await click(document.querySelector("[data-rolling-sheet] [data-slot=sheet-close]"));
      await expect.poll(() => document.querySelector("[data-rolling-sheet]")).toBeNull();
      await follow(host.querySelector("[data-login='tok-trip']"));
      await shot("accounts-desktop");
    }
  } finally {
    await close();
  }
});

test("as the mission page: rows between lines in the menu, small grey section heads in the detail; at 1440 and 390", async () => {
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    await page.viewport(width, height);
    const { host, close } = await mount();
    try {
      await expect.poll(() => host.querySelectorAll("[data-login]").length).toBe(5);
      const row = host.querySelector("[data-login='sub-max']")?.closest("li");
      expect(row instanceof HTMLElement ? getComputedStyle(row).borderBottomWidth : "").toBe("1px");
      await shot("md-accounts-" + width);

      await follow(host.querySelector("[data-login='tok-trip']"));
      await expect
        .poll(() => host.querySelector("[data-login-detail='tok-trip'] [data-room] h3"))
        .not.toBeNull();
      const head = host.querySelector("[data-login-detail='tok-trip'] [data-room] h3");
      expect(head instanceof HTMLElement ? getComputedStyle(head).fontSize : "").toBe("12px");
      await shot("md-account-" + width);
    } finally {
      await close();
    }
  }
});

test("unknown usage never asks for another sign-in; one Paseo gives no usage for offers no sign-in and names its server", async () => {
  await page.viewport(1440, 900);
  const { live, host, close } = await mount();
  try {
    const unread = (key: string, ...places: Login["places"]) => ({
      key,
      harness: "claude",
      kind: "subscription" as const,
      name: key,
      status: "notchecked" as const,
      room: room(null),
      places,
    });
    const at = (server: string, key: string, none = false) =>
      place(server, key, { signedIn: null, ...(none ? { usage: "none" as const } : {}) });
    loginsNow.book = {
      ...book(),
      logins: [
        ...logins(),
        unread("u-1", at("lab", "u-1")),
        unread("u-2", at("lab", "u-2")),
        unread("u-3", at("lab", "u-3")),
        unread("u-4", at("home", "u-4")),
        // Paseo gives no Claude usage on far at all: signing in again fixes nothing there
        unread("n-1", at("far", "n-1", true)),
        unread("n-2", at("far", "n-2", true), at("lab", "n-2")),
      ],
    };
    await live.run(readLogins, { input: {} });
    await expect.poll(() => host.querySelector("[data-login='u-1']")).not.toBeNull();
    expect(host.querySelector("[data-needs-server]")).toBeNull();
    expect(text(host, "[data-needs-you] h3")).toBe("Needs you · 3");
    await follow(host.querySelector("[data-login='u-1']"));
    await expect.poll(() => host.querySelector("[data-login-detail='u-1']")).not.toBeNull();
    expect(host.querySelector("[data-login-detail='u-1'] [data-fix-for]")).toBeNull();
    expect(text(host, "[data-login-detail='u-1'] [data-room-read]")).toContain(
      "Its usage does not read.",
    );

    // one Paseo gives no usage for: why, and no sign-in
    await follow(host.querySelector("[data-login='n-1']"));
    await expect.poll(() => host.querySelector("[data-login-detail='n-1']")).not.toBeNull();
    expect(text(host, "[data-login-detail='n-1'] [data-room-read]")).toContain(
      "Paseo gives no Claude usage on this server.",
    );
    expect(host.querySelector("[data-login-detail='n-1'] [data-fix-for]")).toBeNull();

    // on several servers: the one without usage is named
    await follow(host.querySelector("[data-login='n-2']"));
    await expect.poll(() => host.querySelector("[data-login-detail='n-2']")).not.toBeNull();
    expect(text(host, "[data-login-detail='n-2'] [data-room-read]")).toContain(
      "Paseo gives no Claude usage on far.",
    );
    expect(host.querySelector("[data-login-detail='n-2'] [data-fix-for='far']")).toBeNull();
    expect(host.querySelector("[data-login-detail='n-2'] [data-fix-for='lab']")).toBeNull();
  } finally {
    await close();
  }
});

test("Probe now updates the room and its age; a failed probe shows its reason", async () => {
  await page.viewport(1440, 900);
  const { live, host, close } = await mount();

  try {
    await expect
      .poll(() => host.querySelector("[data-needs='tok-long'] [data-probe]"))
      .not.toBeNull();
    probeNow.answer = (ask) => {
      const probed: LoginRoom = { left: 71, resetsAt: inHours(3), source: "probe", at: now() };
      loginsNow.book = {
        ...book(),
        logins: logins().map((one) =>
          one.key === "tok-long" ? { ...one, status: "ready", room: probed } : one,
        ),
      };
      return ask.provider === "work"
        ? { kind: "probed", room: probed }
        : { kind: "refused", why: "no" };
    };
    await click(host.querySelector("[data-needs='tok-long'] [data-probe]"));

    // it leaves Needs you, and its row and detail show the room from the probe, just now
    await expect.poll(() => host.querySelector("[data-needs='tok-long']")).toBeNull();
    expect(text(host, "[data-login='tok-long']")).toContain("71 %");
    await follow(host.querySelector("[data-login='tok-long']"));
    await expect
      .poll(() => text(host, "[data-login-detail='tok-long'] [data-room-left]"))
      .toBe("71 %");
    expect(text(host, "[data-login-detail='tok-long'] [data-room-read]")).toMatch(
      /^probe · just now · resets /,
    );

    // a failed probe says why under its room; a probe refused now says why by its button
    probeNow.answer = () => ({ kind: "refused", why: "the token does not read" });
    await follow(host.querySelector("[data-login='tok-trip']"));
    await expect
      .poll(() => text(host, "[data-login-detail='tok-trip'] [data-probe-failed]"))
      .toBe("Probe failed just now: the provider said 401");
    await click(host.querySelector("[data-login-detail='tok-trip'] [data-room] [data-probe]"));
    await expect
      .poll(() => text(host, "[data-login-detail='tok-trip'] [data-probe-refused]"))
      .toBe("the token does not read");

    // the operation's own word: probed, or refused with why
    expect(
      await live.run(probeLogin, { input: { key: "tok-long", server: "home", provider: "nope" } }),
    ).toEqual({ kind: "refused", why: "the token does not read" });
  } finally {
    await close();
  }
});

test("Accounts lists only logins enabled somewhere, including in counts and Needs you", async () => {
  await page.viewport(1440, 900);
  const { live, host, close } = await mount();
  const rows = () =>
    [...host.querySelectorAll("[data-login]")].map((one) => one.getAttribute("data-login"));
  const enableOn = async (...servers: string[]) => {
    loginsNow.book = {
      ...book(),
      logins: logins().map((login) => {
        const places = login.places.map((one) => ({
          ...one,
          enabled: servers.includes(one.server),
        }));
        const on = places.some((one) => one.enabled);
        return {
          ...login,
          places,
          status: on || login.status === "signedout" ? login.status : "off",
        };
      }),
    };
    await live.run(readLogins, { input: {} });
  };

  try {
    await expect.poll(rows).toHaveLength(5);
    // Max still runs on lab and the signed-out token still needs attention.
    await enableOn("lab");
    await expect.poll(rows).toEqual(["sub-max", "tok-out"]);
    expect(text(host, "[data-harness-group='claude'] h3")).toContain("2 accounts");
    expect(host.querySelector("[data-harness-group='codex']")).toBeNull();
    expect(text(host, "[data-needs-you] h3")).toBe("Needs you · 1");
    expect(text(host, "[data-needs='tok-out']")).toContain("Signed out on lab");

    // A signed-out login can also be switched off.
    await enableOn();
    await expect.poll(rows).toEqual([]);
    expect(host.querySelector("[data-needs-you]")).toBeNull();
    expect(text(host, "[data-accounts]")).toContain("No account here.");

    await enableOn("home", "lab");
    await expect.poll(rows).toHaveLength(5);
  } finally {
    await close();
  }
});

test("the menu has no chips; Use for puts an account in the rolling", async () => {
  await page.viewport(1440, 900);
  const { live, host, close } = await mount();
  const rows = () =>
    [...host.querySelectorAll("[data-login]")].map((one) => one.getAttribute("data-login"));

  try {
    await expect.poll(rows).toHaveLength(5);
    // as the other menus, no chip row: enabled logins show by harness
    expect(host.querySelector("[data-filter]")).toBeNull();
    expect(
      [...host.querySelectorAll("[data-harness-group]")].map((one) =>
        one.getAttribute("data-harness-group"),
      ),
    ).toEqual(["claude", "codex"]);

    // Codex is a fallback now
    await live.run(saveEngines, {
      input: {
        lead: { provider: "claude", model: "opus" },
        mode: "auto",
        thinking: "high",
        rotation: { accounts: ["claude", "work"], switchAt: 95, fallback: ["codex"] },
      },
    });
    await live.run(readEngines, { input: {} });

    // Pro is only a fallback: Put in rolling writes it last, and takes it out of the fallback
    await follow(host.querySelector("[data-login='sub-pro']"));
    await expect
      .poll(() => text(host, "[data-login-detail='sub-pro'] [data-use-for]"))
      .toBe("Fallback");
    // another program gives new leads another model at that moment: the button's change is made again, on top of it
    enginesOther.next = {
      lead: { provider: "claude", model: "sonnet" },
      mode: "auto",
      thinking: "high",
      rotation: { accounts: ["claude", "work"], switchAt: 95, fallback: ["codex"] },
    };
    await click(host.querySelector("[data-login-detail='sub-pro'] [data-rolling-in='codex']"));
    await expect
      .poll(() => enginesChanges.at(-1)?.rotation?.accounts)
      .toEqual(["claude", "work", "codex"]);
    expect(enginesChanges.at(-1)).toMatchObject({
      lead: { provider: "claude", model: "sonnet" },
      mode: "auto",
      rotation: { fallback: [] },
      was: {
        lead: { provider: "claude", model: "sonnet" },
        rotation: { accounts: ["claude", "work"], switchAt: 95, fallback: ["codex"] },
      },
    });

    // one login on two profiles here: its place is the one in the rolling, and it comes out whole
    loginsNow.book = {
      ...book(),
      logins: [
        ...logins(),
        {
          key: "sub-twin",
          harness: "claude",
          kind: "subscription",
          name: "twin",
          status: "ready",
          room: room(50),
          places: [place("home", "codex"), place("home", "work")],
        },
      ],
    };
    await live.run(readLogins, { input: {} });
    await expect.poll(() => text(host, "[data-login='sub-twin']")).toContain("rolling 2");
    await follow(host.querySelector("[data-login='sub-twin']"));
    await expect
      .poll(() => text(host, "[data-login-detail='sub-twin'] [data-use-for]"))
      .toBe("In rolling, place 2");
    await click(host.querySelector("[data-login-detail='sub-twin'] [data-rolling-out]"));
    await expect.poll(() => enginesChanges.at(-1)?.rotation?.accounts).toEqual(["claude"]);

    // with the defaults not read, a change is refused and nothing is written
    enginesDown.now = true;
    await live.run(readEngines, { input: {} });
    const before = enginesChanges.length;
    expect(await live.run(useInRolling, { input: { providers: ["codex"], on: false } })).toEqual({
      kind: "refused",
      why: "The defaults are not read yet. Refresh to try again.",
    });
    expect(enginesChanges).toHaveLength(before);

    // the sheet says what it did
    expect(await live.run(openRolling, { input: { open: true } })).toEqual({ kind: "open" });
    expect(await live.run(openRolling, { input: { open: false } })).toEqual({ kind: "closed" });
  } finally {
    await close();
  }
});

test("on a phone: the list, then the detail as its own page with its fix at the bottom", async () => {
  await page.viewport(390, 844);
  const { live, host, close, router } = await mount();

  try {
    await expect.poll(() => host.querySelectorAll("[data-login]").length).toBe(5);
    // the list shows; the detail waits until a login is picked
    expect(seen(host.querySelector("[data-login='sub-max']"))).toBe(true);
    expect(seen(host.querySelector("[data-login-detail]"))).toBe(false);
    // the menu is the page: rows edge to edge, their words 16 px in
    const row = host.querySelector("[data-login='sub-max']");
    // the menu's own right line is the 1 px left
    expect(edges(row)).toEqual([0, 1]);
    expect(styleOf(row, "paddingLeft")).toBe("16px");
    await shot("accounts-phone-list");

    await follow(host.querySelector("[data-login='tok-long']"));
    await expect.poll(() => seen(host.querySelector("[data-login-detail='tok-long']"))).toBe(true);
    // the menu waits under it, hidden, for a swipe back
    expect(styleOf(host.querySelector("nav[aria-label='Accounts menu']"), "visibility")).toBe(
      "hidden",
    );
    expect(router.state.location.pathname).toBe("/accounts/tok-long");
    // its fix is the one main action, full width at the bottom
    const main = host.querySelector("[data-login-detail='tok-long'] [data-main-action] button");
    expect(main?.textContent).toBe("Probe now");
    expect(main?.getBoundingClientRect().width).toBe(358);
    // the room card's own Probe now waits on a phone: the sticky one is the one
    expect(
      seen(host.querySelector("[data-login-detail='tok-long'] [data-room] [data-probe]")),
    ).toBe(false);
    await shot("accounts-phone-detail");

    // a server row's actions open in a sheet from the bottom
    await click(
      host.querySelector("[data-login-detail='tok-long'] [data-place='home'] [data-place-menu]"),
    );
    await expect
      .poll(() => document.querySelector("[data-place-sheet] [data-action='token']"))
      .not.toBeNull();
    expect(host.querySelector("[data-place-actions]")).toBeNull();
    await click(document.querySelector("[data-place-sheet] [data-action='token']"));
    await expect
      .poll(() =>
        document.querySelector("[data-place-sheet] [data-token='work'] input[name='token']"),
      )
      .not.toBeNull();
    await shot("accounts-server-actions-phone");
    await click(document.querySelector("[data-place-sheet] [data-slot=sheet-close]"));
    await expect.poll(() => document.querySelector("[data-place-sheet]")).toBeNull();

    // back (a swipe, src/shell/back-swipe.tsx) goes to the list
    await act(async () => router.history.back());
    await expect.poll(() => seen(host.querySelector("[data-login='sub-max']"))).toBe(true);
    expect(seen(host.querySelector("[data-login-detail]"))).toBe(false);
    expect(live.resolve(loginBook).kind).toBe("read");
  } finally {
    await close();
  }
});

test("each server row has its actions: sign in, a token, turn off; a profile read reads the logins again", async () => {
  await page.viewport(1440, 900);
  const { live, host, close, patched } = await mount();

  try {
    await expect.poll(() => host.querySelector("[data-login='tok-long']")).not.toBeNull();
    await follow(host.querySelector("[data-login='tok-long']"));
    const row = "[data-login-detail='tok-long'] [data-place='home']";
    await click(host.querySelector(row + " [data-place-menu]"));
    await expect
      .poll(() =>
        [...host.querySelectorAll(row + " [data-place-actions] [data-action]")].map(
          (one) => one.textContent,
        ),
      )
      .toEqual(["Sign in again", "Replace token", "Turn off"]);

    // a token signed in here can be replaced from its row
    await click(host.querySelector(row + " [data-action='token']"));
    await expect
      .poll(() => host.querySelector(row + " [data-token='work'] input[name='token']"))
      .not.toBeNull();
    await shot("accounts-server-actions-desktop");

    // turn it off here: the existing form, ticked, then Paseo's config says so
    await click(host.querySelector(row + " [data-action='power']"));
    const form = host.querySelector(row + " [data-place-actions] form");
    const tick = form?.querySelector("input[type=checkbox]");
    if (!(form instanceof HTMLFormElement) || !(tick instanceof HTMLInputElement)) {
      throw new Error("Missing the turn-off form");
    }
    tick.checked = true;
    await act(async () => form.requestSubmit());
    await expect.poll(() => text(host, row + " [data-place-actions] [role]")).not.toBe("");
    expect(JSON.stringify(patched)).toContain('"enabled":false');

    // the menu closes again
    await click(host.querySelector(row + " [data-place-menu]"));
    await expect.poll(() => host.querySelector(row + " [data-place-actions]")).toBeNull();

    // a read of the profiles (after a sign-in, a token, a new profile) reads the logins too
    loginsNow.book = {
      ...book(),
      logins: [
        ...logins(),
        {
          key: "sub-new",
          harness: "claude",
          kind: "subscription",
          name: "fresh",
          status: "notchecked",
          room: room(null),
          places: [place("home", "trip", { signedIn: null })],
        },
      ],
    };
    await live.run(readProfiles, { input: {} });
    await expect.poll(() => host.querySelector("[data-login='sub-new']")).not.toBeNull();
  } finally {
    await close();
  }
});

test("a Needs you fix opens its login at its own address; Needs you rows sit on top of the menu", async () => {
  await page.viewport(1440, 900);
  const { live, host, close, router } = await mount();

  try {
    await expect.poll(() => host.querySelector("[data-needs='tok-out'] [data-fix]")).not.toBeNull();
    // the marked rows come first, before the rolling and the logins
    const order = [
      ...host.querySelectorAll("[data-needs-you], [data-rolling-line], [data-harness-group]"),
    ];
    expect(order[0]?.hasAttribute("data-needs-you")).toBe(true);

    await follow(host.querySelector("[data-needs='tok-out'] [data-fix]"));
    await expect.poll(() => host.querySelector("[data-login-detail='tok-out']")).not.toBeNull();
    expect(router.state.location.pathname).toBe("/accounts/tok-out");
  } finally {
    await close();
  }
});

test("a new token for a signed-out login of a linked server: its page stays open under its new key", async () => {
  await page.viewport(1440, 900);
  const { host, close, router } = await mount();
  const answer = tokenNow.answer;

  try {
    await expect.poll(() => host.querySelector("[data-needs='tok-out'] [data-fix]")).not.toBeNull();
    await follow(host.querySelector("[data-needs='tok-out'] [data-fix]"));
    const form = () => host.querySelector("[data-fix-for='lab'] form");
    await expect.poll(form).not.toBeNull();

    tokenNow.answer = () => {
      const fresh = { status: "notchecked", places: [place("lab", "outlook")] } as const;
      loginsNow.book = {
        ...book(),
        logins: logins().map((one) =>
          one.key === "tok-out"
            ? { ...one, ...fresh, places: [...fresh.places], key: "tok-in" }
            : one,
        ),
      };
      return { kind: "saved" };
    };
    await userEvent.fill(form()!.querySelector("input")!, "fake-token-1");
    await click(form()!.querySelector("button[type=submit]"));
    await expect.poll(() => host.querySelector("[data-login-detail='tok-in']")).not.toBeNull();
    expect(router.state.location.pathname).toBe("/accounts/lab%2Foutlook");
    expect(tokenNow.asked.at(-1)).toEqual({ server: "lab", id: "outlook", length: 12 });
  } finally {
    tokenNow.answer = answer;
    tokenNow.asked.length = 0;
    await close();
  }
});

test("a login on one server twice: each server row and its actions name the profile", async () => {
  await page.viewport(1440, 900);
  const { live, host, close } = await mount();

  try {
    loginsNow.book = {
      ...book(),
      logins: [
        {
          key: "sub-twin",
          harness: "claude",
          kind: "subscription",
          name: "twin",
          status: "ready",
          room: room(50),
          places: [place("home", "trip"), place("home", "work"), place("lab", "max")],
        },
      ],
    };
    await live.run(readLogins, { input: {} });
    await expect.poll(() => host.querySelector("[data-login='sub-twin']")).not.toBeNull();
    await follow(host.querySelector("[data-login='sub-twin']"));
    const detail = "[data-login-detail='sub-twin']";
    await expect
      .poll(() =>
        [...host.querySelectorAll(detail + " [data-place-name]")].map((one) => one.textContent),
      )
      .toEqual(["This server · tripglobal", "This server · longterm", "lab"]);
    expect(
      [...host.querySelectorAll(detail + " [data-place-menu]")].map((one) =>
        one.getAttribute("aria-label"),
      ),
    ).toEqual([
      "Actions on This server · tripglobal",
      "Actions on This server · longterm",
      "Actions on lab",
    ]);

    await click(host.querySelectorAll(detail + " [data-place-menu]")[1]);
    await expect
      .poll(() =>
        host
          .querySelector(detail + " [data-place-actions] [role=group]")
          ?.getAttribute("aria-label"),
      )
      .toBe("Actions on This server · longterm");
  } finally {
    await close();
  }
});

test("the layout without More keeps Updates inside the existing settings sheet", async () => {
  await page.viewport(390, 844);
  const { host, close } = await mount();
  try {
    await expect.poll(() => host.querySelector("[data-rolling-line]")).not.toBeNull();
    expect(host.querySelector("[data-updates]")).toBeNull();
    await click(host.querySelector("[data-rolling-line]"));
    await expect
      .poll(() => document.querySelector("[data-rolling-sheet] [data-updates]"))
      .not.toBeNull();

    await click(document.querySelector("[data-rolling-sheet] [data-updates]"));
    await expect
      .poll(() => document.querySelector("[data-updates-sheet]")?.textContent)
      .toContain("Check now");
  } finally {
    await close();
  }
});
