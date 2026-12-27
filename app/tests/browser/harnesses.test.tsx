import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { operation } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";
import { z } from "zod/mini";

import { NewScratch } from "@/chats/new-scratch";
import type { HarnessRead } from "@/paseo/account-contract";
import { overviewBook } from "@/paseo/account-logins";
import { harnessRows, readHarnesses, setHarness } from "@/paseo/harness";
import { HarnessesSection } from "@/paseo/harnesses";
import { ModelPicker } from "@/paseo/model-picker";
import { cli } from "@/paseo/profile-cli.server";
import { profileList, saveHarness } from "@/paseo/profiles";
import { providers as pickable } from "@/paseo/start-agent";
import { openPicker } from "@/paseo/tune";

import "@/style.css";

import { fakeBook } from "./accounts-place";
import { fakeLink, joined } from "./paseo-side";

// Engines > Harnesses in a page: only harnesses with an account are listed; pins set here lead the model picker; the
// compact form writes once on the base provider and keeps the rest of its env.

type Provider = {
  extends?: string;
  options?: unknown;
  env?: Record<string, string>;
  shownModels?: string[];
  enabled?: boolean;
};

const models = [
  { id: "opus", label: "Opus", contextWindowMaxTokens: 1_000_000 },
  { id: "sonnet", label: "Sonnet" },
  { id: "haiku", label: "Haiku" },
];

/** One daemon with a Claude profile, Codex off and Gemini not installed; patches merge as Paseo's do in memory. */
async function mount(
  {
    login = { said: '{"loggedIn":true}' },
    profile = true,
    linked,
    at = "/harnesses/claude",
    pins = ["opus"],
    saved = () => Promise.resolve(),
  }: {
    login?: { said: string };
    linked?: boolean;
    profile?: boolean;
    at?: string;
    pins?: string[];
    saved?: () => Promise<void>;
  } = {},
  savedMode?: string,
) {
  const providers: Record<string, Provider> = {
    claude: { env: { OTHER: "x" }, shownModels: pins },
    ...(profile ? { work: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/c" } } } : {}),
    codex: { enabled: false },
  };
  const loft: Record<string, Provider> = {
    claude: {
      shownModels: ["sonnet", "opus"],
      options: { extraArgs: { "max-turns": "25", settings: "private text" } },
    },
  };
  const snapshot = () => ({
    entries: [
      { provider: "claude", label: "Claude Code", status: "ready", enabled: true, models },
      { provider: "work", label: "Work", status: "ready", enabled: true, models },
      {
        provider: "codex",
        label: "Codex",
        status: "ready",
        enabled: providers.codex?.enabled ?? true,
        models: [],
      },
      { provider: "gemini", label: "Gemini", status: "unavailable", enabled: true, models: [] },
    ],
  });
  const reads: Record<string, (args: readonly unknown[]) => unknown> = {
    getLastServerInfoMessage: () => ({ serverId: "home" }),
    listHosts: () => ({
      hosts: linked ? [{ serverId: "loft", label: "Loft", enabled: true, status: "online" }] : [],
    }),
    getProvidersSnapshot: snapshot,
    getDaemonConfig: () => ({
      config: {
        providers: structuredClone(providers),
        agentProfiles: savedMode
          ? [{ id: "mission-work", provider: "work", modeId: savedMode }]
          : [],
      },
    }),
    listProviderModels: (args) => ({ provider: args[0], models, error: null, fetchedAt: "" }),
    listAvailableProviders: () => ({
      providers: ["claude", "work", "codex", "gemini"].map((provider) => ({
        provider,
        available: provider !== "gemini",
      })),
    }),
    fetchAgents: () => ({ entries: [], pageInfo: { nextCursor: null } }),
    patchDaemonConfig: (args) => {
      for (const [id, change] of Object.entries<Provider>(Object(args[0]).providers)) {
        const was = providers[id] ?? {};
        const env = change.env ? { env: { ...was.env, ...change.env } } : {};
        providers[id] = { ...was, ...change, ...env };
      }
      return {};
    },
  };
  const fake = fakeLink([], false, {
    call: async (method, args, server) => {
      if (server === "loft") {
        if (method === "getDaemonConfig") return { config: { providers: structuredClone(loft) } };
        if (method === "patchDaemonConfig") {
          loft.claude = { ...loft.claude, ...Object(args[0]).providers.claude };
          return {};
        }
      }
      if (method === "patchDaemonConfig") await saved();
      return (reads[method] ?? (() => null))(args);
    },
  });
  const run = async () => ({ code: 0, out: login.said });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
    server: [
      preset(cli, async () => ({ run, exec: run, feed: run, where: async (name: string) => name })),
    ],
  });
  const host = document.createElement("div");
  document.body.append(host);

  // the place as the app has it: /harnesses, and /harnesses/$id beside its menu
  const top = createRootRoute();
  const harnesses = createRoute({
    getParentRoute: () => top,
    path: "/harnesses",
    component: () => (
      <div className="flex h-dvh flex-col">
        <HarnessesSection />
      </div>
    ),
  });
  const one = createRoute({ getParentRoute: () => harnesses, path: "$id", component: () => null });
  const router = createRouter({
    routeTree: top.addChildren([harnesses.addChildren([one])]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={router} />
        <ModelPicker id="new" onChoose={() => undefined} />
      </ScopeProvider>,
    ),
  );
  await live.run(readHarnesses, { input: {} });
  const close = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  return { live, host, providers, loft, close, router };
}

/** What a tab holds: the accounts as last read, and the providers a new agent can start on. */
const peek = operation({
  label: "test.harnesses.peek",
  depends: { list: profileList.controller, pickable: pickable.controller },
  run: ({ list, pickable }) => ({ list: list.get(), pickable: pickable.get() }),
});

/** Whether a harness's detail shows: on a phone it waits until the harness is picked. */
const shows = (host: HTMLElement, id: string) => {
  const pane = host.querySelector(`[data-harness-detail=${id}]`)?.parentElement;
  return pane ? getComputedStyle(pane).display !== "none" : false;
};

/** The compact form of a harness and its two fields, or the test stops. */
const compactForm = (host: HTMLElement, id: string) => {
  const form = host.querySelector<HTMLFormElement>(`form[aria-label='Auto compact of ${id}']`);
  const window = form?.querySelector<HTMLInputElement>("input[name=window]");
  const pct = form?.querySelector<HTMLInputElement>("input[name=pct]");
  if (!form || !window || !pct) throw new Error("Missing the form");
  return { form, window, pct };
};

/** A tap on a row of the menu: a link to the harness's own address. */
const follow = async (link: Element | null | undefined) => {
  if (!(link instanceof HTMLAnchorElement)) throw new Error("Missing the link");
  await act(async () => link.click());
};

const click = async (button: Element | null | undefined) => {
  if (!(button instanceof HTMLButtonElement)) throw new Error("Missing the button");
  await act(async () => button.click());
};

test("the list holds only harnesses with an account; the rest fold away, and one still on is turned off", async () => {
  await page.viewport(1440, 900);
  const { live, host, providers, close } = await mount();

  try {
    await expect
      .poll(() => host.querySelector("[data-harness=claude]")?.textContent)
      .toContain("2 accounts · 1 model pinned");
    expect(host.querySelector("[data-harness=claude]")?.textContent).toContain(
      "Compacts at Claude Code's own default",
    );
    expect(host.querySelector("[data-harness=codex]")).toBeNull();
    expect(host.querySelector("[data-harness=gemini]")).toBeNull();
    expect(host.querySelector("[data-unused] summary")?.textContent).toBe(
      "Not used (2) · off on every server",
    );
    expect(host.querySelector("[data-unused-harness=codex]")?.textContent).toContain(
      "Off on every server",
    );
    expect(host.querySelector("[data-unused-harness=gemini]")?.textContent).toContain(
      "Still on: This server",
    );
    // on a desktop the first harness in use is open beside the list
    expect(host.querySelector("[data-harness-detail=claude]")).not.toBeNull();

    // a harness no server has is refused, and nothing is written
    expect(
      await live.run(setHarness, { input: { kind: "on", harness: "nope", on: true } }),
    ).toEqual({ kind: "refused", why: "nope is no harness on any server" });
    expect(
      await live.run(saveHarness, { input: { kind: "pins", harness: "nope", pins: [] } }),
    ).toEqual({ kind: "refused", why: "nope is no harness on any server" });

    await click(host.querySelector("[data-unused-harness=gemini] button"));
    await expect.poll(() => providers.gemini?.enabled).toBe(false);
    await expect
      .poll(() => host.querySelector("[data-unused-harness=gemini]")?.textContent)
      .toContain("Off on every server");
  } finally {
    await close();
  }
});

test("model pins show the default permission and keep separate choices on their accounts", async () => {
  for (const [savedMode, word] of [
    ["", "Auto"],
    ["plan", "Varies by account"],
  ] as const) {
    const { host, close } = await mount({}, savedMode);
    try {
      await expect
        .poll(() => host.querySelector("[data-my-models]")?.textContent)
        .toContain("Permission · " + word);
    } finally {
      await close();
    }
  }
});

test("a pin and a new default show first in the model picker, in pin order", async () => {
  await page.viewport(1440, 900);
  const { live, host, providers, close } = await mount();

  try {
    await expect.poll(() => host.querySelector("[data-unpinned=haiku] button")).not.toBeNull();
    expect(host.querySelector("[data-server-state='pins/home']")?.textContent).toBe(
      "This server: set",
    );
    await click(host.querySelector("[data-unpinned=haiku] button"));
    await expect.poll(() => providers.work?.shownModels).toEqual(["opus", "haiku"]);
    await expect.poll(() => host.querySelector("[data-pin=haiku]")).not.toBeNull();

    await click(host.querySelector("[data-pin=haiku] button[aria-label='Make Haiku the default']"));
    await expect.poll(() => providers.claude?.shownModels).toEqual(["haiku", "opus"]);
    expect(providers.work?.shownModels).toEqual(["haiku", "opus"]);
    await expect
      .poll(() =>
        [...host.querySelectorAll("[data-pin]")].map((one) => one.getAttribute("data-pin")),
      )
      .toEqual(["haiku", "opus"]);
    expect(host.querySelector("[data-pin=haiku]")?.textContent).toContain("default");
    expect(host.querySelector("[role=status]")?.textContent).toBe("This server: set");
    if (import.meta.env.VITE_SHOT) {
      await page.screenshot({ path: "../../.shots/harnesses-desktop.png" });
    }

    await act(async () => {
      await live.run(openPicker, { input: { for: "new", provider: "work", cwd: "/" } });
    });
    const rows = () =>
      [...document.querySelectorAll("[data-model] > button")].map((one) =>
        one.getAttribute("aria-label"),
      );
    await expect.poll(rows).toEqual(["Haiku", "Opus", "Sonnet"]);
    expect([...document.querySelectorAll("[data-model][data-pinned]")]).toHaveLength(2);

    // the save read the accounts again: each account's defaults picker lists the pins first too
    const work = () =>
      live
        .run(peek, { input: undefined })
        .list.book?.entries.find((one) => one.id === "work")
        ?.models.map((one) => one.id);
    await expect.poll(work).toEqual(["haiku", "opus", "sonnet"]);
  } finally {
    await close();
  }
});

test("a new chat lists only providers on a harness in use: Codex (no account) and Gemini (not installed) leave", async () => {
  const { live, close } = await mount();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <NewScratch />
      </ScopeProvider>,
    ),
  );

  try {
    await click(host.querySelector('button[aria-label="New scratch chat"]'));
    // the daemon lists Codex: it runs here, but is off with no account, so not in use; Gemini is not installed
    await expect
      .poll(() => live.run(peek, { input: undefined }).pickable)
      .toEqual(["claude", "work", "codex"]);
    await expect
      .poll(() =>
        [...document.querySelectorAll<HTMLOptionElement>("select[name=provider] option")].map(
          (one) => one.value,
        ),
      )
      .toEqual(["claude", "work"]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    await close();
  }
});

test("a harness with only logins a read cannot check shows Turn off; the server checks, and says why it refuses", async () => {
  await page.viewport(1440, 900);
  // the CLI's answer says nothing, and Claude Code has no profile: its one login is not known
  const login = { said: "unclear" };
  const { host, providers, close } = await mount({ login, profile: false });

  try {
    await expect
      .poll(() => host.querySelector("[data-harness=claude]")?.textContent)
      .toContain("0 accounts · 1 login not checked");
    await click(host.querySelector("[data-harness-detail=claude] [data-check-off] button"));
    await expect
      .poll(() => host.querySelector("[data-turned] [role=alert]")?.textContent)
      .toBe("Claude Code: cannot check its login on This server");
    expect(providers.claude?.enabled).toBeUndefined();

    // checked now, the CLI says signed out: it is turned off, and what each server said stays when the harness
    // leaves the list it was turned in
    login.said = '{"loggedIn":false}';
    await click(host.querySelector("[data-harness-detail=claude] [data-check-off] button"));
    await expect.poll(() => providers.claude?.enabled).toBe(false);
    // it leaves the list for the fold; its page stays open, its address unchanged
    await expect.poll(() => host.querySelector("[data-unused-harness=claude]")).not.toBeNull();
    expect(host.querySelector("[data-harness=claude]")).toBeNull();
    expect(host.querySelector("[data-turned]")?.textContent).toBe("Claude CodeThis server: set");
  } finally {
    await close();
  }
});

test("the compact form saves once for the harness; the profile keeps its folder; on a phone the detail is its own page", async () => {
  await page.viewport(390, 844);
  const { host, providers, close, router } = await mount({ at: "/harnesses" });

  try {
    // a phone shows the list first: the detail waits until a harness is picked
    await expect.poll(() => host.querySelector("[data-harness=claude]")).not.toBeNull();
    expect(shows(host, "claude")).toBe(false);
    await follow(host.querySelector("[data-harness=claude]"));
    await expect.poll(() => shows(host, "claude")).toBe(true);
    expect(router.state.location.pathname).toBe("/harnesses/claude");

    const { form, window, pct } = compactForm(host, "claude");
    // Claude Code's own window shows as the hint, the field left empty
    expect([window.value, window.placeholder, pct.placeholder]).toEqual([
      "",
      "1000: its own",
      "its own",
    ]);
    expect(form.querySelector("[data-server-state='compact/home']")?.textContent).toBe(
      "This server: set",
    );
    window.value = "400";
    pct.value = "80";
    await act(async () => form.requestSubmit());

    await expect
      .poll(() => form.querySelector("[role=status]")?.textContent)
      .toBe("This server: set");
    expect(providers).toMatchObject({
      claude: {
        env: {
          OTHER: "x",
          CLAUDE_CODE_AUTO_COMPACT_WINDOW: "400000",
          CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "80",
        },
      },
    });
    // the profile has no compact keys of its own: it takes the base's, and keeps its folder
    expect(providers.work).toEqual({ extends: "claude", env: { CLAUDE_CONFIG_DIR: "/c" } });
    await expect
      .poll(() => host.querySelector("[data-harness=claude]")?.textContent)
      .toContain("Compacts at 80 % of 400k");
    // the state shows once: the answer of the save in place of the chips
    expect(form.querySelectorAll("[data-server-state]")).toHaveLength(0);
    if (import.meta.env.VITE_SHOT) {
      await page.screenshot({ path: "../../.shots/harnesses-phone.png" });
    }

    // back (a swipe, src/shell/back-swipe.tsx) goes to the list, the page of its own
    await act(async () => router.history.back());
    await expect.poll(() => shows(host, "claude")).toBe(false);
    expect(router.state.location.pathname).toBe("/harnesses");
  } finally {
    await close();
  }
});

test("as the mission page: the menu's rows and the detail's section heads; at 1440 and 390", async () => {
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    await page.viewport(width, height);
    const { host, close } = await mount({ at: "/harnesses" });
    try {
      await expect.poll(() => host.querySelector("[data-harness=claude]")).not.toBeNull();
      const row = host.querySelector("[data-harness=claude]")?.closest("li");
      expect(row instanceof HTMLElement ? getComputedStyle(row).borderBottomWidth : "").toBe("1px");
      if (import.meta.env.VITE_SHOT) {
        await page.screenshot({ path: `../../.shots/md-harnesses-${width}.png` });
      }

      await follow(host.querySelector("[data-harness=claude]"));
      await expect.poll(() => host.querySelector("[data-harness-detail=claude] h3")).not.toBeNull();
      const head = host.querySelector("[data-harness-detail=claude] h3");
      expect(head instanceof HTMLElement ? getComputedStyle(head).fontSize : "").toBe("12px");
      if (import.meta.env.VITE_SHOT) {
        await page.screenshot({ path: `../../.shots/md-harness-${width}.png` });
      }
    } finally {
      await close();
    }
  }
});

/** The harness rows of a tab, read, or written in place of a read. */
const rows = operation({
  label: "test.harnesses.rows",
  input: z.custom<HarnessRead | null>(),
  depends: { rows: harnessRows.controller },
  run: ({ rows }, { input }) => {
    if (input) rows.set(input);
    return rows.get();
  },
});

test("the list and detail count one login on two servers once and omit zero pins", async () => {
  await page.viewport(1440, 900);
  const { live, host, close } = await mount({ pins: [], profile: false });
  try {
    const now = live.run(rows, { input: null });
    if (now.kind !== "read") throw new Error("no rows");
    const book = fakeBook();
    const login = book.logins[0]!;
    login.places.push({ ...login.places[0]!, server: "loft", provider: "team" });

    await act(async () => {
      live.run(showOverview, { input: book });
      live.run(rows, {
        input: {
          ...now,
          harnesses: now.harnesses.map((one) => {
            if (one.id !== "claude") return one;
            const home = one.servers[0]!;
            const loft = {
              ...home,
              home: false,
              server: "loft",
              name: "Loft",
              accounts: [{ id: "team", label: "Team" }],
            };
            return { ...one, servers: [home, loft] };
          }),
        },
      });
    });

    const row = host.querySelector("[data-harness=claude]")?.textContent;
    expect.soft(row).toContain("1 account");
    expect.soft(row).not.toContain("0 models pinned");
    expect(host.querySelector("[data-harness-detail=claude]")?.textContent).toContain(
      "1 account on 2 servers",
    );
  } finally {
    await close();
  }
});

const showOverview = operation({
  label: "test.harnesses.overview",
  input: z.custom<ReturnType<typeof fakeBook>>(),
  depends: { book: overviewBook.controller },
  run: ({ book }, { input }) => book.set(input),
});

test("a server kept from an earlier read shows once, waiting offline: never set or differs on its old rows", async () => {
  await page.viewport(1440, 900);
  const { live, host, close } = await mount();

  try {
    await expect.poll(() => host.querySelector("[data-server-state='pins/home']")).not.toBeNull();
    const now = live.run(rows, { input: null });
    if (now.kind !== "read") throw new Error("no rows");

    // box answered before with the same settings; the last read found it offline, and kept its rows stale
    await act(async () => {
      live.run(rows, {
        input: {
          ...now,
          offline: [{ server: "srv_box", name: "box" }],
          harnesses: now.harnesses.map((one) => ({
            ...one,
            servers: [
              ...one.servers,
              ...one.servers.map((at) => ({
                ...at,
                server: "srv_box",
                name: "box",
                home: false,
                stale: true,
              })),
            ],
          })),
        },
      });
    });
    for (const kind of ["pins", "compact"]) {
      expect(host.querySelector(`[data-server-state='${kind}/srv_box']`)).toBeNull();
      expect(host.querySelector(`[data-server-state='${kind}/home']`)?.textContent).toBe(
        "This server: set",
      );
    }
    const box = [...host.querySelectorAll("[data-harness-detail=claude] span")].filter(
      (one) => one.textContent === "box: waiting: offline",
    );
    expect(box).toHaveLength(2);
  } finally {
    await close();
  }
});

test("a pin dragged while the last order is still being saved does not undo that order", async () => {
  await page.viewport(1440, 900);
  const slow = Promise.withResolvers<void>();
  const { host, providers, close } = await mount({
    pins: ["opus", "sonnet", "haiku"],
    saved: () => slow.promise,
  });
  const pin = (id: string) => host.querySelector(`[data-pin=${id}]`);
  const drag = async (id: string, onto: string) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData("text/plain", id);
    await act(async () =>
      pin(onto)?.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer })),
    );
  };

  try {
    await expect.poll(() => pin("haiku")).not.toBeNull();
    await drag("haiku", "opus");
    await expect.poll(() => pin("sonnet")?.getAttribute("draggable")).toBe("false");
    await drag("sonnet", "opus");
    slow.resolve();

    await expect.poll(() => providers.claude?.shownModels).toEqual(["haiku", "opus", "sonnet"]);
    await expect.poll(() => pin("sonnet")?.getAttribute("draggable")).toBe("true");
    expect(providers.claude?.shownModels).toEqual(["haiku", "opus", "sonnet"]);
  } finally {
    slow.resolve();
    await close();
  }
});

const takePictures = async () => {
  if (import.meta.env.VITE_SHOT) {
    for (const tone of ["light", "dark"]) {
      document.documentElement.classList.toggle("dark", tone === "dark");
      await page.screenshot({ path: "../../.shots/harness-" + tone + ".png" });
    }
  }
};

test("on a phone the selected server owns its pins and start arguments", async () => {
  await page.viewport(390, 844);
  const { host, providers, loft, close } = await mount({ linked: true });
  try {
    await expect.poll(() => host.querySelector("[data-pin=opus]")).not.toBeNull();
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Server"]');
    if (!select) throw new Error("No server choice");
    const choose = async (value: string) =>
      act(async () => {
        select.value = value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
    await choose("loft");
    expect(host.querySelector("[data-pin]")).toHaveAttribute("data-pin", "sonnet");

    const turns = () => {
      const field = host.querySelector<HTMLInputElement>('input[name="max-turns"]');
      if (!field) throw new Error("Missing turn limit");
      return field;
    };
    expect(turns().value).toBe("25");
    expect(turns().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    expect(host.querySelector("[data-start] button")).toBeDisabled();
    expect(host.innerHTML).not.toContain("private text");

    expect(host.scrollWidth).toBeLessThanOrEqual(390);

    await takePictures();

    await click(host.querySelector("[aria-label='Move Opus up']"));
    await expect.poll(() => loft.claude?.shownModels).toEqual(["opus", "sonnet"]);
    expect(providers.claude?.shownModels).toEqual(["opus"]);

    await page.getByRole("spinbutton", { name: "Turn limit" }).fill("50");
    expect(turns().value).toBe("50");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect
      .poll(() => loft.claude?.options)
      .toEqual({ extraArgs: { "max-turns": "50", settings: "private text" } });

    expect(providers.claude?.options).toBeUndefined();
    await choose("home");
    expect(turns().value).toBe("");
    expect(host.querySelector("[data-pin=sonnet]")).toBeNull();
  } finally {
    document.documentElement.classList.remove("dark");
    await close();
  }
});

test("all start argument fields stay locked while Save runs", async () => {
  const slow = Promise.withResolvers<void>();
  const { host, close } = await mount({ saved: () => slow.promise });
  const fields = () => [...host.querySelectorAll("[data-start] input, [data-start] select")];
  try {
    await expect.poll(() => fields().length).toBe(3);
    await page.getByRole("spinbutton", { name: "Turn limit" }).fill("50");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => host.querySelector("[data-start] button")).toBeDisabled();

    for (const field of fields()) expect(field).toBeDisabled();
    slow.resolve();
    await expect.poll(() => fields().every((el) => el.matches(":enabled"))).toBe(true);
    expect(host.querySelector("[data-start] input[name=max-turns]")).toHaveValue(50);
  } finally {
    slow.resolve();
    await close();
  }
});

test("all Auto compact fields stay locked while Save runs", async () => {
  const slow = Promise.withResolvers<void>();
  const { host, close } = await mount({ saved: () => slow.promise });
  try {
    await expect.poll(() => shows(host, "claude")).toBe(true);
    const { form, window, pct } = compactForm(host, "claude");
    window.value = "400";
    pct.value = "80";
    await act(async () => form.requestSubmit());

    await expect.poll(() => form.querySelector("button")).toBeDisabled();
    const fields = [form.querySelector("input[name=on]"), window, pct];
    for (const field of fields) expect(field).toBeDisabled();

    slow.resolve();
    await expect.poll(() => fields.every((field) => field?.matches(":enabled"))).toBe(true);
  } finally {
    slow.resolve();
    await close();
  }
});
