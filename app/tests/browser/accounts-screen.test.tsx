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
  filterLogins,
  loginBook,
  openRolling,
  pickLogin,
  probeLogin,
  readLogins,
  useInRolling,
} from "@/paseo/account-book";
import type { Login, LoginBook, LoginRoom } from "@/paseo/account-contract";
import { AccountsSection } from "@/paseo/accounts-tab";
import { readEngines } from "@/paseo/engines";
import { readHarnesses } from "@/paseo/harness";
import { cli } from "@/paseo/profile-cli.server";
import { readProfiles } from "@/paseo/profiles";

import "@/style.css";

import { enginesChanges, enginesDown, fakeLink, joined, loginsNow, probeNow } from "./paseo-side";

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
      places: [place("home", "claude", { leads: 5, chats: 2 }), place("lab", "max", { chats: 1 })],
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
async function mount() {
  loginsNow.book = book();
  probeNow.answer = () => ({ kind: "refused", why: "not a token" });
  enginesDown.now = false;

  const providers = {
    work: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/w" } },
    trip: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/t" } },
  };
  const entry = (provider: string, label: string) => ({
    provider,
    label,
    status: "ready",
    enabled: true,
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
  const accounts = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => (
      // the Engines tab's own padding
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
  return { live, host, close };
}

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

const text = (host: HTMLElement, selector: string) =>
  host.querySelector(selector)?.textContent ?? "";

/** A picture for the human, only when VITE_SHOT is set: app/.shots/<name>.png. */
const shot = async (name: string) => {
  if (import.meta.env.VITE_SHOT) await page.screenshot({ path: `../../.shots/${name}.png` });
};

test("one row per login, however many servers share it; Needs you lists each fix; desktop sits side by side", async () => {
  await page.viewport(1440, 900);
  const { host, close } = await mount();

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

    // desktop: the first login is open beside the list
    const list = host.querySelector("[data-login='sub-max']");
    const detail = host.querySelector("[data-login-detail='sub-max']");
    expect(seen(list) && seen(detail)).toBe(true);
    const [left, right] = [list, detail].map((one) => one?.getBoundingClientRect().left ?? 0);
    expect(right).toBeGreaterThan((left ?? 0) + 300);
    expect(seen(host.querySelector("[data-login-detail] > button"))).toBe(false);

    // the detail: its servers, its work (the first 3, then All 5), how it works; no email, token or key shows
    expect(
      [...host.querySelectorAll("[data-place]")].map((one) => one.getAttribute("data-place")),
    ).toEqual(["home", "lab"]);
    expect(text(host, "[data-place='lab']")).toContain("signed in · 1 chat");
    expect([...host.querySelectorAll("[data-work] > div > [data-lead]")]).toHaveLength(3);
    expect(text(host, "[data-all-work] summary")).toBe("All 5");
    expect(text(host, "[data-how]")).toContain("Browser login on each server");
    expect(text(host, "[data-use-for]")).toBe("In rolling, place 1");
    expect(host.textContent).not.toMatch(/sub-max|tok-|@/);

    // the signed-out token on a linked server offers its sign-in there
    await click(host.querySelector("[data-needs='tok-out'] [data-fix]"));
    await expect
      .poll(() => host.querySelector("[data-login-detail='tok-out'] [data-fix-for='lab'] button"))
      .not.toBeNull();
    expect(text(host, "[data-login-detail='tok-out'] [data-fix-for='lab']")).toContain(
      "Sign in on host",
    );

    // the line opens the rolling and the new-lead defaults in a sheet
    await click(host.querySelector("[data-rolling-line]"));
    await expect
      .poll(() => document.querySelector("[data-rolling-sheet] [data-rolling]"))
      .not.toBeNull();
    if (import.meta.env.VITE_SHOT) {
      await click(document.querySelector("[data-rolling-sheet] [data-slot=sheet-close]"));
      await expect.poll(() => document.querySelector("[data-rolling-sheet]")).toBeNull();
      await click(host.querySelector("[data-login='tok-trip']"));
      await shot("accounts-desktop");
    }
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
    await click(host.querySelector("[data-login='tok-long']"));
    await expect
      .poll(() => text(host, "[data-login-detail='tok-long'] [data-room-left]"))
      .toBe("71 %");
    expect(text(host, "[data-login-detail='tok-long'] [data-room-read]")).toMatch(
      /^probe · just now · resets /,
    );

    // a failed probe says why under its room; a probe refused now says why by its button
    probeNow.answer = () => ({ kind: "refused", why: "the token does not read" });
    await click(host.querySelector("[data-login='tok-trip']"));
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

test("the chips show one harness or one server; Use for puts an account in the rolling", async () => {
  await page.viewport(1440, 900);
  const { live, host, close } = await mount();
  const rows = () =>
    [...host.querySelectorAll("[data-login]")].map((one) => one.getAttribute("data-login"));

  try {
    await expect.poll(rows).toHaveLength(5);
    expect([...host.querySelectorAll("[data-filter]")].map((one) => one.textContent)).toEqual([
      "All",
      "Claude Code",
      "Codex",
      "This server",
      "lab",
    ]);
    await click(host.querySelector("[data-filter='h:codex']"));
    await expect.poll(rows).toEqual(["sub-pro"]);
    expect(host.querySelector("[data-filter='h:codex']")?.getAttribute("aria-pressed")).toBe(
      "true",
    );
    await click(host.querySelector("[data-filter='s:lab']"));
    await expect.poll(rows).toEqual(["sub-max", "tok-out"]);
    await click(host.querySelector("[data-filter='all']"));
    await expect.poll(rows).toHaveLength(5);

    // Pro is not in the rolling: Put in rolling writes it last
    await click(host.querySelector("[data-login='sub-pro']"));
    await expect
      .poll(() => text(host, "[data-login-detail='sub-pro'] [data-use-for]"))
      .toBe("Not in rolling");
    await click(host.querySelector("[data-login-detail='sub-pro'] [data-use-for] + button"));
    await expect
      .poll(() => enginesChanges.at(-1)?.rotation?.accounts)
      .toEqual(["claude", "work", "codex"]);
    expect(enginesChanges.at(-1)).toMatchObject({
      lead: { provider: "claude", model: "opus" },
      mode: "auto",
    });

    // with the defaults not read, a change is refused and nothing is written
    enginesDown.now = true;
    await live.run(readEngines, { input: {} });
    const before = enginesChanges.length;
    expect(await live.run(useInRolling, { input: { provider: "codex", on: false } })).toEqual({
      kind: "refused",
      why: "The defaults are not read yet. Refresh to try again.",
    });
    expect(enginesChanges).toHaveLength(before);

    // the tab's own cells: the filter, the pick and the sheet say what they did
    expect(await live.run(filterLogins, { input: { filter: "h:claude" } })).toEqual({
      kind: "some",
    });
    expect(await live.run(filterLogins, { input: { filter: "all" } })).toEqual({ kind: "all" });
    expect(await live.run(openRolling, { input: { open: true } })).toEqual({ kind: "open" });
    expect(await live.run(openRolling, { input: { open: false } })).toEqual({ kind: "closed" });
  } finally {
    await close();
  }
});

test("on a phone: the list, then the detail with a back bar and its fix at the bottom", async () => {
  await page.viewport(390, 844);
  const { live, host, close } = await mount();

  try {
    await expect.poll(() => host.querySelectorAll("[data-login]").length).toBe(5);
    // the list shows; the detail waits until a login is picked
    expect(seen(host.querySelector("[data-login='sub-max']"))).toBe(true);
    expect(seen(host.querySelector("[data-login-detail]"))).toBe(false);
    // 16 px at each side
    const box = host.querySelector("[data-accounts]")?.getBoundingClientRect();
    expect([box?.left, 390 - (box?.right ?? 0)]).toEqual([16, 16]);
    await shot("accounts-phone-list");

    await click(host.querySelector("[data-login='tok-long']"));
    await expect.poll(() => seen(host.querySelector("[data-login-detail='tok-long']"))).toBe(true);
    expect(seen(host.querySelector("[data-login='sub-max']"))).toBe(false);
    expect(text(host, "[data-login-detail='tok-long'] > button")).toBe("Accounts");
    // its fix is the one main action, full width at the bottom
    const main = host.querySelector("[data-login-detail='tok-long'] [data-main-action] button");
    expect(main?.textContent).toBe("Probe now");
    expect(main?.getBoundingClientRect().width).toBe(358);
    await shot("accounts-phone-detail");

    await click(host.querySelector("[data-login-detail='tok-long'] > button"));
    await expect.poll(() => seen(host.querySelector("[data-login='sub-max']"))).toBe(true);
    expect(seen(host.querySelector("[data-login-detail]"))).toBe(false);
    expect(await live.run(pickLogin, { input: { key: "sub-pro" } })).toEqual({ kind: "detail" });
    expect(await live.run(pickLogin, { input: { key: null } })).toEqual({ kind: "list" });
    expect(live.resolve(loginBook).kind).toBe("read");
  } finally {
    await close();
  }
});
