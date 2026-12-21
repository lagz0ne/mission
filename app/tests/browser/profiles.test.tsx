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
import { page as browser } from "vite-plus/test/browser/context";

import { fsModule } from "@/paseo/own.server";
import { loginProcess } from "@/paseo/pairing.server";
import { cli } from "@/paseo/profile-cli.server";
import { ProfilesSection } from "@/paseo/profiles-screen";
import { accountChecks, osModule } from "@/paseo/profiles.server";

import "@/style.css";

import { fakeLink, joined } from "./paseo-side";

/** Settings at "/", and a terminal's page that says which terminal it opened. */
function routed() {
  const root = createRootRoute();
  const settings = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: ProfilesSection,
  });
  const terminal = createRoute({
    getParentRoute: () => root,
    path: "/terminals/$terminal",
    component: () => <p data-opened>{terminal.useParams().terminal}</p>,
  });
  return createRouter({
    routeTree: root.addChildren([settings, terminal]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

// Settings > Profiles: each provider with what it is built on, whether it runs, and whether its CLI is signed in.

const listed = {
  entries: [
    { provider: "claude", label: "Claude", status: "ready", enabled: true, source: "builtin" },
    { provider: "work", label: "Claude (work)", status: "ready", enabled: true, source: "custom" },
    {
      provider: "gemini",
      label: "Gemini",
      status: "unavailable",
      enabled: true,
      source: "builtin",
    },
    {
      provider: "opencode",
      label: "OpenCode",
      status: "unavailable",
      enabled: false,
      source: "builtin",
    },
  ],
};

const config = {
  config: {
    providers: {
      claude: { env: { CLAUDE_CODE_OAUTH_TOKEN: "test-token" } },
      work: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/p/work" } },
    },
  },
};

/** The daemon's word on usage: Claude's 5-hour window is full, its weekly one is not. */
const usage = {
  providers: [
    {
      providerId: "claude",
      displayName: "Claude",
      status: "available",
      planLabel: "Max 20x",
      windows: [
        { id: "five_hour", label: "5-hour", usedPct: 100, resetsAt: "2026-12-16T09:10:00Z" },
        { id: "weekly", label: "Weekly", usedPct: 54.4, resetsAt: "2026-12-20T07:00:00Z" },
      ],
    },
    // a plan with no windows yet, and a window with a reset time that is no date: no "Invalid Date"
    {
      providerId: "gemini",
      displayName: "Gemini",
      status: "available",
      planLabel: "Free",
      windows: [],
    },
    {
      providerId: "opencode",
      displayName: "OpenCode",
      status: "available",
      planLabel: null,
      windows: [{ id: "day", label: "Day", usedPct: null, resetsAt: "soon" }],
    },
  ],
};

/** The daemon's answers by method: one linked host, whose usage comes through its route (the server says which). */
const answers: Record<string, unknown> = {
  getProvidersSnapshot: listed,
  listProviderUsage: usage,
  listHosts: { hosts: [{ serverId: "srv_box", label: "box", status: "online", enabled: true }] },
};

function required(host: HTMLElement, selector: string) {
  const element = host.querySelector<HTMLElement>(selector);
  if (!element) throw new Error("Missing " + selector);
  return element;
}

const checkHeight = (control: Element, rect: DOMRect) => {
  if (control.matches("input,select")) expect(rect.height).toBe(28);
  else if (control.matches("button") && rect.height < 40) {
    expect(rect.height).toBe(28);
    expect(getComputedStyle(control, "::after").height).toBe("40px");
  } else expect(rect.height, control.outerHTML).toBeGreaterThanOrEqual(40);
};

test("phone account controls fit long names, linked limits and expanded token forms", async () => {
  const label = "EngineeringDesignAndIllustrationInternational";
  const long = "claude-engineeringdesignandillustrationinternational";

  const reports: Record<string, unknown> = {
    ...answers,
    getProvidersSnapshot: {
      entries: [
        { provider: "work", label, status: "unavailable", enabled: true, source: "custom" },
      ],
    },
    listProviderUsage: {
      providers: usage.providers.map((entry) => ({
        ...entry,
        providerId: entry.providerId === "claude" ? long : entry.providerId,
      })),
    },
  };
  const fake = fakeLink([], false, { call: async (method) => reports[method] ?? config });
  const run = async () => ({ code: 0, out: '{"loggedIn":false}' });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
    server: [
      preset(cli, async () => ({ run, exec: run, feed: run, where: async (name: string) => name })),
    ],
  });
  const host = document.createElement("div");

  host.style.paddingInline = "16px";
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <ScopeProvider scope={live}>
          <RouterProvider router={routed()} />
        </ScopeProvider>,
      ),
    );
    await expect
      .poll(() => host.querySelector(`[data-usage='srv_box/${long}']`)?.textContent)
      .toContain("100%");

    // A custom account must stay editable even while its provider is unavailable.
    const account = required(host, "[data-profile='work']");
    expect(account.hasAttribute("open")).toBe(false);
    expect(required(account, "summary").checkVisibility()).toBe(true);
    required(account, "summary").click();
    expect(account.hasAttribute("open")).toBe(true);
    required(host, "[data-add=profile] summary").click();
    required(host, "[data-token] summary").click();
    expect(host.querySelector("[data-token][open]")).not.toBeNull();

    for (const width of [320, 390]) {
      await browser.viewport(width, 840);
      expect(host.scrollWidth).toBeLessThanOrEqual(host.clientWidth);
      const sign = host.querySelector(`[aria-label='Sign in to ${label}']`);
      if (!sign) throw new Error("missing sign-in button");
      expect(sign.scrollWidth).toBeLessThanOrEqual(sign.clientWidth);

      const title = [...host.querySelectorAll("[data-profile] *")].find(
        (node) => node.textContent === label,
      );
      if (!title) throw new Error("missing account name");

      expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
      expect(title.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        sign.getBoundingClientRect().top,
      );

      for (const control of host.querySelectorAll("input, button, select, summary")) {
        if (!control.checkVisibility()) continue;
        const rect = control.getBoundingClientRect();
        checkHeight(control, rect);
        expect(rect.left).toBeGreaterThanOrEqual(16);
        expect(rect.right).toBeLessThanOrEqual(width - 16);
      }
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
    await live.close();
  }
});

test("Settings lists the profiles as it shows, says how each signs in, and reads them again on a tap", async () => {
  const asked: string[] = [];
  const down = { now: false };
  const item = (id: string, labels: Record<string, string>) =>
    JSON.parse(
      JSON.stringify({
        agent: {
          id,
          title: id,
          status: "idle",
          provider: "claude",
          workspaceId: "w1",
          cwd: "/repo",
          createdAt: "2026-12-11T10:00:00Z",
          updatedAt: "2026-12-11T12:00:00Z",
          requiresAttention: false,
          labels,
          pendingPermissions: [],
        },
        project: { projectName: "mission" },
      }),
    );
  const fake = fakeLink(
    [
      item("chat1", {}),
      item("child", { "paseo.parent-agent-id": "chat1" }),
      item("lead", { role: "lead", project: "mission", mission: "app" }),
    ],
    false,
    {
      watchHost: (_server, listener) => {
        listener({
          kind: "all",
          entries: [
            item("there", {}),
            item("remote", { role: "lead", project: "mission", mission: "far" }),
          ],
        });
        return () => undefined;
      },
      call: async (method) => {
        asked.push(method);
        if (down.now) throw new Error("Paseo is down");
        return answers[method] ?? config;
      },
    },
  );
  const run = async (
    _name: string,
    _args: readonly string[],
    env: Readonly<Record<string, string>>,
  ) =>
    env.CLAUDE_CODE_OAUTH_TOKEN
      ? { code: 0, out: '{"loggedIn":true,"authMethod":"oauth_token"}' }
      : { code: 1, out: '{"loggedIn":false}' };
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
    server: [
      preset(cli, async () => ({ run, exec: run, feed: run, where: async (name: string) => name })),
    ],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={routed()} />
      </ScopeProvider>,
    ),
  );

  const row = (id: string) =>
    host.querySelector(`[data-profile='${id}'] [data-identity]`)?.textContent;
  // grouped by account (the human, 12-20): Claude is on this server and on box, one row with both inside
  await expect
    .poll(() => host.querySelector("[data-account='claude'] [data-account-places]")?.textContent)
    .toBe("This server · box");
  const group = required(host, "[data-account='claude'] > button");
  expect(group.textContent).toContain("Claude");
  expect(group.textContent).toContain("2 missions · 2 chats");
  expect(group.textContent).toContain("100%");
  expect(group.getBoundingClientRect().height).toBeLessThanOrEqual(125);
  const summary = required(host, "[data-profile='claude'] > summary");
  expect(summary.checkVisibility()).toBe(false);
  group.click();
  await expect.poll(() => summary.checkVisibility()).toBe(true);
  expect(group.getAttribute("aria-expanded")).toBe("true");
  group.click();
  await expect.poll(() => summary.checkVisibility()).toBe(false);
  group.click();
  await expect.poll(() => summary.checkVisibility()).toBe(true);
  expect(row("claude")).toBe("This serversigned in · oauth token");
  expect(summary.textContent).toContain("1 mission · 1 chat");
  const sign = required(host, "[aria-label='Sign in to Claude']");
  expect(sign.checkVisibility()).toBe(false);
  summary.click();
  expect(sign.checkVisibility()).toBe(true);
  expect(required(host, "[data-host-account='claude'] > summary").textContent).toContain(
    "1 mission · 1 chat",
  );
  const links = (key: string) =>
    [...host.querySelectorAll(`[data-account-use="${key}"] a`)]
      .map((a) => a.getAttribute("href"))
      .sort((a, b) => (a ?? "").localeCompare(b ?? ""));
  await expect.poll(() => links("claude")).toEqual(["/chats/chat1", "/m/mission/app"]);
  await expect
    .poll(() => links("srv_box/claude"))
    .toEqual(["/hosts/srv_box/a/there", "/m/mission/far"]);
  // on one machine only: its own row, the machine beside the name
  expect(row("work")).toBe("Claude (work)signed out");
  const inactive = host
    .querySelector("[data-profile='gemini']")
    ?.closest<HTMLDetailsElement>("details[data-inactive]");
  expect(inactive?.open).toBe(false);
  inactive?.querySelector("summary")?.click();
  expect(inactive?.open).toBe(true);
  expect(row("gemini")).toBe("This serverunavailable");
  // a provider turned off waits in the closed fold, where it can be turned on again
  expect(row("opencode")).toBe("This serveroff");
  expect(required(host, "[data-profile='opencode']").closest("details[data-inactive]")).toBe(
    inactive,
  );

  // each account's usage under its row, as the daemon reports it: a full window in red; none for an account it skips
  const at = (iso: string) =>
    new Date(iso).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
  const used = (id: string) => host.querySelector(`[data-usage='${id}']`)?.textContent ?? null;
  const tone = (id: string, window: string) =>
    host.querySelector(`[data-usage='${id}'] [data-window='${window}']`)?.className;
  // one short line: a reset only on a full window; how full shows on the row's border
  expect(used("claude")).toBe(`Max 20x5-hour 100% resets ${at("2026-12-16T09:10:00Z")}Weekly 54%`);
  expect(
    required(host, "[data-profile='claude'] [data-usage-edge]").getAttribute("data-usage-edge"),
  ).toBe("100");
  expect(tone("claude", "five_hour")).toBe("text-destructive");
  expect(tone("claude", "weekly")).toBe("");
  expect(used("work")).toBeNull();
  expect(used("gemini")).toBe("Free");
  expect(used("opencode")).toBe("Day —");

  // box's row of Claude, inside the account, with its own usage
  expect(used("srv_box/claude")).toBe(
    `Max 20x5-hour 100% resets ${at("2026-12-16T09:10:00Z")}Weekly 54%`,
  );

  // a tap reads them again; a daemon that does not answer says why, and what was read stays
  down.now = true;
  const button = host.querySelector("[aria-label='Read the profiles again']");
  if (!(button instanceof HTMLButtonElement)) throw new Error("no read again");
  await act(async () => button.click());
  await expect
    .poll(() => host.querySelector("[role=alert]")?.textContent)
    .toBe("Could not read the profiles: Paseo is down");
  expect(row("claude")).toBe("Claudesigned in · oauth token");
  // two reads of the profiles; the tap's read of Engines > Harnesses stops at the server's id, which does not come
  await expect.poll(() => asked.filter((one) => one === "getProvidersSnapshot")).toHaveLength(2);

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});

test("a profile added in Settings shows in the list, signed out; a name with no letter says why", async () => {
  const patched: unknown[] = [];
  const made: string[] = [];
  const entries = [
    { provider: "claude", label: "Claude", status: "ready", enabled: true, source: "builtin" },
  ];
  const providers: Record<string, object> = {};
  const down = { now: false };
  const fake = fakeLink([], false, {
    call: async (method, args) => {
      if (down.now) throw new Error("Paseo is down");
      if (method === "patchDaemonConfig") {
        patched.push(args[0]);
        providers["codex-gpt"] = {
          extends: "codex",
          env: { CODEX_HOME: "/.local/share/mission/profiles/codex-gpt" },
        };
        entries.push({
          provider: "codex-gpt",
          label: "GPT",
          status: "ready",
          enabled: true,
          source: "custom",
        });
        return {};
      }
      return method === "getProvidersSnapshot" ? { entries } : { config: { providers } };
    },
  });
  const run = async () => ({ code: 1, out: "Not logged in" });
  const disk = {
    readFile: async () => {
      throw new Error("no config");
    },
    mkdir: async (folder: unknown) => {
      made.push(typeof folder === "string" ? folder : "");
      return undefined;
    },
    chmod: async () => undefined,
    writeFile: async () => undefined,
    rename: async () => undefined,
    rm: async () => undefined,
  };
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
    server: [
      preset(cli, async () => ({ run, exec: run, feed: run, where: async (name: string) => name })),
      preset(fsModule, async () => disk),
      preset(osModule, async () => ({ platform: () => "linux" as const })),
    ],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={routed()} />
      </ScopeProvider>,
    ),
  );

  await expect.poll(() => host.querySelector("[data-profile='claude']")).not.toBeNull();
  required(host, "[data-add=profile] summary").click();
  const form = host.querySelector("form[aria-label='Add a profile']");
  const name = host.querySelector("[aria-label='Profile name']");
  const base = host.querySelector("[aria-label='Built on']");
  if (!(form instanceof HTMLFormElement) || !(name instanceof HTMLInputElement)) {
    throw new Error("no form");
  }
  if (!(base instanceof HTMLSelectElement)) throw new Error("no base");

  // a name with no letter or digit: not added, and why
  name.value = "!!";
  await act(async () => form.requestSubmit());
  await expect
    .poll(() => host.querySelector("[role=alert]")?.textContent)
    .toBe("A profile's name needs a letter or a digit.");
  expect(patched).toEqual([]);

  name.value = "GPT";
  base.value = "codex";
  await act(async () => form.requestSubmit());
  await expect
    .poll(() => host.querySelector("[data-profile='codex-gpt'] [data-identity]")?.textContent)
    .toBe("GPTon codexsigned out");
  const folder = "/.local/share/mission/profiles/codex-gpt";
  expect(made).toEqual([folder]);
  expect(patched).toEqual([
    { providers: { "codex-gpt": { extends: "codex", label: "GPT", env: { CODEX_HOME: folder } } } },
  ]);
  expect(host.querySelector("[role=status]")?.textContent).toBe(
    `Added codex-gpt. It keeps its sign-in in ${folder}.`,
  );
  expect(name.value).toBe("");

  // a daemon that does not answer: not added, and why; the name stays to try again
  down.now = true;
  name.value = "Home";
  await act(async () => form.requestSubmit());
  await expect
    .poll(() => host.querySelector("[role=alert]")?.textContent)
    .toBe("Could not add it: Paseo is down");
  expect(name.value).toBe("Home");

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});

test("a Claude or Codex profile signs in from its row: the terminal of its login opens; a failure says why", async () => {
  const entries = [
    { provider: "claude-work", label: "Work", status: "ready", enabled: true, source: "custom" },
    { provider: "gemini", label: "Gemini", status: "ready", enabled: true, source: "builtin" },
  ];
  const work = { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/p/w" } };
  const made: { now: unknown } = { now: { terminal: null, error: "no pty" } };
  const asked: string[] = [];
  const fake = fakeLink([], false, {
    call: async (method, args) => {
      asked.push(`${method} ${JSON.stringify(args)}`);
      if (method === "getProvidersSnapshot") return { entries };
      return method === "getDaemonConfig"
        ? { config: { providers: { "claude-work": work } } }
        : made.now;
    },
  });
  const run = async () => ({ code: 1, out: '{"loggedIn":false}' });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
    server: [
      preset(cli, async () => ({ run, exec: run, feed: run, where: async (name: string) => name })),
    ],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={routed()} />
      </ScopeProvider>,
    ),
  );

  await expect.poll(() => host.querySelector("[data-profile='claude-work']")).not.toBeNull();
  expect(host.querySelector("[data-profile='gemini'] [aria-label^='Sign in']")).toBeNull();
  host.querySelector<HTMLElement>("[data-profile='claude-work'] > summary")?.click();
  const button = () => host.querySelector("[aria-label='Sign in to Work']");
  const tap = async () => {
    const one = button();
    if (!(one instanceof HTMLButtonElement)) throw new Error("no sign in");
    await act(async () => one.click());
  };

  // the config changed under it: not a provider Mission signs in
  work.extends = "opencode";
  await tap();
  await expect
    .poll(() => host.querySelector("[data-profile='claude-work'] [role=alert]")?.textContent)
    .toBe("Mission signs in Claude and Codex profiles; claude-work is on opencode.");

  // Paseo makes no terminal: it says why
  work.extends = "claude";
  await tap();
  await expect
    .poll(() => host.querySelector("[data-profile='claude-work'] [role=alert]")?.textContent)
    .toBe("no pty");

  // the terminal of its login opens
  made.now = { terminal: { id: "t7" }, error: null };
  await tap();
  await expect.poll(() => host.querySelector("[data-opened]")?.textContent).toBe("t7");
  expect(asked.at(-1)).toBe(
    'createTerminal ["/","Sign in: claude-work",null,{"command":"/bin/sh","args":["-c","exec env -i HOME=\\"$HOME\\" PATH=\\"$PATH\\" LANG=C.UTF-8 \\"$@\\"","login","CLAUDE_CONFIG_DIR=/p/w","claude","auth","login"]}]',
  );

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});

test("a profile keeps a long-term token from its row: Claude's in its folder, Codex's by codex login; Make one opens setup-token", async () => {
  const entries = [
    { provider: "claude", label: "Claude", status: "ready", enabled: true, source: "builtin" },
    { provider: "claude-work", label: "Work", status: "ready", enabled: true, source: "custom" },
    { provider: "codex-gpt", label: "GPT", status: "ready", enabled: true, source: "custom" },
  ];
  const providers = {
    "claude-work": { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/p/w" } },
    "codex-gpt": { extends: "codex", env: { CODEX_HOME: "/p/g" } },
  };
  const asked: string[] = [];
  const down = { now: false };
  const fake = fakeLink([], false, {
    call: async (method, args) => {
      asked.push(`${method} ${JSON.stringify(args)}`);
      if (down.now) throw new Error("Paseo is down");
      if (method === "getProvidersSnapshot") return { entries };
      return method === "getDaemonConfig"
        ? { config: { providers } }
        : { terminal: { id: "t9" }, error: null };
    },
  });
  const run = async () => ({ code: 1, out: '{"loggedIn":false}' });
  const fed: string[] = [];
  const feed = async (
    name: string,
    args: readonly string[],
    _env: Readonly<Record<string, string>>,
    text: string,
  ) => {
    fed.push(`${name} ${args.join(" ")} ${text}`);
    return { code: 0, out: "" };
  };
  const wrote: string[] = [];
  const disk = {
    readFile: async () => {
      throw new Error("no file");
    },
    mkdir: async () => undefined,
    chmod: async () => undefined,
    writeFile: async (file: unknown, text: unknown) => {
      wrote.push(`${typeof file === "string" ? file : ""} ${typeof text === "string" ? text : ""}`);
      return undefined;
    },
    rename: async () => undefined,
    rm: async () => undefined,
  };
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
    server: [
      preset(cli, async () => ({ run, exec: run, feed, where: async (name: string) => name })),
      preset(fsModule, async () => disk),
    ],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={routed()} />
      </ScopeProvider>,
    ),
  );

  await expect.poll(() => host.querySelector("[data-token='claude-work']")).not.toBeNull();
  expect(host.querySelector("[data-token='claude']")).toBeNull();
  const field = (id: string) => host.querySelector(`[data-token='${id}'] input[name='token']`);
  const said = (id: string) =>
    host.querySelector(`[data-token='${id}'] [role=status], [data-token='${id}'] p[role=alert]`)
      ?.textContent;
  const submit = async (id: string, token: string) => {
    const box = field(id);
    const form = host.querySelector(`[data-token='${id}'] form`);
    if (!(box instanceof HTMLInputElement) || !(form instanceof HTMLFormElement)) {
      throw new Error("no token form");
    }
    box.value = token;
    await act(async () => form.requestSubmit());
  };

  // too short: not kept, and why
  await submit("claude-work", "abc");
  await expect.poll(() => said("claude-work")).toBe("A token is one word of 8 signs or more.");
  expect(wrote).toEqual([]);

  // Claude's in its folder's settings; the field is cleared
  await submit("claude-work", "sk-ant-oat01-test-only");
  await expect.poll(() => said("claude-work")).toBe("Saved. It stays in this profile's folder.");
  expect(wrote).toEqual([
    '/p/w/settings.json {\n  "env": {\n    "CLAUDE_CODE_OAUTH_TOKEN": "sk-ant-oat01-test-only"\n  }\n}\n',
  ]);
  const claudeField = field("claude-work");
  expect(claudeField instanceof HTMLInputElement ? claudeField.value : "gone").toBe("");

  // Codex's goes to codex login; Codex has no token to make here
  await submit("codex-gpt", "sk-test-only-key");
  await expect.poll(() => said("codex-gpt")).toBe("Saved. It stays in this profile's folder.");
  expect(fed).toEqual(["codex login --with-api-key sk-test-only-key"]);

  // a daemon that does not answer: not kept, and why
  down.now = true;
  await submit("codex-gpt", "sk-test-only-key");
  await expect.poll(() => said("codex-gpt")).toBe("Could not save it: Paseo is down");
  expect(fed).toHaveLength(1);
  down.now = false;
  expect(host.querySelector("[data-token='codex-gpt'] [aria-label^='Make a token']")).toBeNull();

  // Make one: claude setup-token in a terminal, with the profile's folder, and the terminal opens
  const make = host.querySelector("[aria-label='Make a token for Work']");
  if (!(make instanceof HTMLButtonElement)) throw new Error("no make");
  await act(async () => make.click());
  await expect.poll(() => host.querySelector("[data-opened]")?.textContent).toBe("t9");
  expect(asked.at(-1)).toBe(
    'createTerminal ["/","Sign in: claude-work",null,{"command":"/bin/sh","args":["-c","exec env -i HOME=\\"$HOME\\" PATH=\\"$PATH\\" LANG=C.UTF-8 \\"$@\\"","login","CLAUDE_CONFIG_DIR=/p/w","claude","setup-token"]}]',
  );

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});

test("manage an exact profile on a phone, save defaults and verify guided login again", async () => {
  const methods: string[] = [];
  const settings = {
    providers: { work: { extends: "codex", env: { CODEX_HOME: "/work" } } },
    agentProfiles: [],
  };
  const config = { config: settings };
  const fake = fakeLink([], false, {
    call: async (method, args) => {
      methods.push(method);
      if (method === "patchDaemonConfig") Object.assign(settings, args[0]);
      const answers: Record<string, unknown> = {
        getLastServerInfoMessage: { serverId: "home" },
        fetchAgents: { entries: [], pageInfo: { nextCursor: null } },
        listHosts: { hosts: [] },
        listProviderUsage: { providers: [] },
        getProvidersSnapshot: {
          entries: [
            {
              provider: "work",
              label: "Work",
              source: "custom",
              status: "ready",
              models: [{ id: "picked", thinkingOptions: [{ id: "low" }] }],
            },
          ],
        },
      };
      return answers[method] ?? config;
    },
  });
  let checked = 0;
  const run = async (
    _name: string,
    _args: readonly string[],
    env: Readonly<Record<string, string>>,
  ) => {
    expect(env.CODEX_HOME).toBe("/work");
    checked++;
    return { code: 0, out: "Logged in using ChatGPT" };
  };

  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
    server: [
      preset(cli, async () => ({ run, exec: run, feed: run, where: async (name: string) => name })),
      preset(
        loginProcess,
        async () =>
          async (_base: string, _folder: string, _key: string, job: { exit?: number }) => {
            job.exit = 0;
          },
      ),
    ],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await browser.viewport(320, 700);
    await act(async () =>
      root.render(
        <ScopeProvider scope={live}>
          <RouterProvider router={routed()} />
        </ScopeProvider>,
      ),
    );
    const summary = (name: string) =>
      [...host.querySelectorAll("summary")].find((one) => one.textContent === name);
    const manage = () => host.querySelector<HTMLElement>("[data-profile] > summary");
    await expect.poll(manage).toBeTruthy();
    manage()?.click();

    const select = host.querySelector<HTMLSelectElement>("select[name=model]");
    if (!select) throw new Error("no model");
    select.value = "picked";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    select.form?.requestSubmit();
    await expect
      .poll(() => settings.agentProfiles)
      .toMatchObject([{ model: "picked", provider: "work" }]);

    expect(host.scrollWidth).toBeLessThanOrEqual(host.clientWidth);
    summary("Guided sign-in")?.click();
    const before = checked;
    const login = [...host.querySelectorAll("button")].find(
      (one) => one.textContent === "Start guided login",
    );
    login?.click();
    await expect
      .poll(() => host.textContent, { timeout: 7000 })
      .toContain("Signed in and verified for this profile.");
    await expect.poll(() => checked).toBeGreaterThanOrEqual(before + 2);
    expect(methods).not.toContain("createTerminal");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    await live.close();
    await browser.viewport(1024, 768);
  }
}, 15000);

test("each account row shows its last check, short: checked at a time, or check failed with its words on hover; the account's line shows a failed one first", async () => {
  const fake = fakeLink([], false, { call: async (method) => answers[method] ?? config });
  const run = async () => ({ code: 0, out: '{"loggedIn":true,"authMethod":"oauth_token"}' });
  // box's checks: now; this server's: two days ago (a day, not a time)
  const at = Date.now() - 2 * 86_400_000;
  const now = Date.now();
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
    server: [
      preset(cli, async () => ({ run, exec: run, feed: run, where: async (name: string) => name })),
      preset(accountChecks, async () => ({
        home: { claude: { ok: true, why: "", at, by: "usage" as const } },
        srv_box: {
          claude: { ok: false, why: "Invalid API key", at: now, by: "heartbeat" as const },
          // box reads no usage of work: its check still shows
          work: { ok: false, why: "Token expired", at: now, by: "heartbeat" as const },
        },
      })),
    ],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={routed()} />
      </ScopeProvider>,
    ),
  );

  // the line of Claude (this server and box): box's failed check first
  await expect
    .poll(() => host.querySelector("[data-account='claude'] > button [data-check]")?.textContent)
    .toBe("check failed");
  // inside: this server's row says when it was checked; box's says it failed
  const checks = [
    ...host.querySelectorAll(
      "[data-account='claude'] [data-profile] [data-check], [data-account='claude'] [data-check]",
    ),
  ].map((one) => `${one.getAttribute("data-check")} ${one.textContent}`);
  expect(checks).toContain(
    `ok checked ${new Date(at).toLocaleDateString([], { month: "short", day: "numeric" })}`,
  );
  expect(checks.filter((one) => one.startsWith("failed")).length).toBeGreaterThanOrEqual(1);
  expect(host.querySelector("[data-account='work'] > button [data-check]")?.textContent).toBe(
    "check failed",
  );
  // the words show in the row too: a phone has no hover
  expect(
    [...host.querySelectorAll("[data-account='work'] [data-check-why]")].map(
      (one) => one.textContent,
    ),
  ).toContain("Token expired");

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});
