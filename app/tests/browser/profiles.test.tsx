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

import type { Login } from "@/paseo/account-contract";
import { readLogins } from "@/paseo/account-logins";
import { AccountsSection } from "@/paseo/accounts-tab";
import { fsModule } from "@/paseo/own.server";
import { loginProcess } from "@/paseo/pairing.server";
import { cli } from "@/paseo/profile-cli.server";
import { readProfiles } from "@/paseo/profiles";

import "@/style.css";

import { loginWorkspace } from "./login-workspace";
import { fakeLink, joined, loginsNow } from "./paseo-side";

/** Accounts at /accounts (a login at /accounts/$login), and a terminal's page that says which terminal it opened. */
function routed() {
  const root = createRootRoute();
  const settings = createRoute({
    getParentRoute: () => root,
    path: "/accounts",
    component: AccountsSection,
  });
  const picked = createRoute({
    getParentRoute: () => settings,
    path: "$login",
    component: () => null,
  });
  const terminal = createRoute({
    getParentRoute: () => root,
    path: "/terminals/$terminal",
    component: () => <p data-opened>{terminal.useParams().terminal}</p>,
  });
  return createRouter({
    routeTree: root.addChildren([settings.addChildren([picked]), terminal]),
    history: createMemoryHistory({ initialEntries: ["/accounts"] }),
  });
}

// Engines > Accounts: the forms of a profile on this server it reuses: sign one in, keep a token, set its
// defaults. Every name and token here is made up.

/** One login signed out on this server: the Accounts tab offers its sign-in in its detail. */
const signedOut = (key: string, kind: Login["kind"], harness: string, provider: string): Login => ({
  key,
  harness,
  kind,
  name: provider,
  status: "signedout",
  room: { left: null, resetsAt: "", source: "none", at: "" },
  places: [
    {
      server: "home",
      serverName: "This server",
      provider,
      enabled: true,
      signedIn: false,
      leads: 0,
      chats: 0,
    },
  ],
});

/** The tab's reads, as the route's loader runs them: the logins and the profiles. */
async function loaded(live: Awaited<ReturnType<typeof joined>>, logins: Login[]) {
  loginsNow.book = {
    kind: "read",
    home: "home",
    logins,
    servers: [{ server: "home", name: "This server", note: "" }],
    note: "",
  };
  await live.run(readLogins, { input: {} });
  await live.run(readProfiles, { input: {} });
}

function required(host: HTMLElement, selector: string) {
  const element = host.querySelector<HTMLElement>(selector);
  if (!element) throw new Error("Missing " + selector);
  return element;
}

/** The last terminal opened for a sign-in, without its folder's and its mark's random names. */
const signLine = (asked: readonly string[]) =>
  asked
    .findLast((call) => call.startsWith("createTerminal "))
    ?.replace(/\/scratch\/\.mission-login-[a-f0-9-]+/, "/scratch")
    .replace(/signed-in-[a-f0-9-]+/, "signed-in");

test("a profiles read from a daemon that does not answer fails and says why", async () => {
  const fake = fakeLink([], false, {
    call: async () => {
      throw new Error("Paseo is down /private/place");
    },
  });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
    server: [],
  });

  expect(await live.run(readProfiles, { input: {} })).toMatchObject({
    kind: "failed",
    error: "Could not read the accounts.",
  });

  await live.close();
});

test("a signed-out Claude or Codex profile signs in from its account: the dialog stays here and hides terminal errors", async () => {
  const entries = [
    { provider: "claude-work", label: "Work", status: "ready", enabled: true, source: "custom" },
    { provider: "gemini", label: "Gemini", status: "ready", enabled: true, source: "builtin" },
    { provider: "other", label: "Other", status: "ready", enabled: true, source: "custom" },
  ];
  const work = { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/p/w" } };
  const made: { now: unknown } = { now: { terminal: null, error: "no pty" } };
  const asked: string[] = [];
  const fake = fakeLink([], false, {
    call: async (method, args) => {
      const workspace = loginWorkspace(method, args ?? []);
      if (workspace) return workspace;

      asked.push(`${method} ${JSON.stringify(args)}`);
      const reads: Record<string, unknown> = {
        getLastServerInfoMessage: { serverId: "home" },
        listHosts: { hosts: [] },
        fetchAgents: { entries: [], pageInfo: { nextCursor: null } },
        listProviderUsage: { providers: [] },
      };
      if (method in reads) return reads[method];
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

  // missing usage is not evidence of a refusal
  const unread = signedOut("k-other", "subscription", "claude", "other");
  const places = unread.places.map((one) => ({ ...one, signedIn: null }));
  await loaded(live, [
    signedOut("k-work", "subscription", "claude", "claude-work"),
    { ...unread, status: "notchecked", places },
  ]);
  await expect.poll(() => host.querySelector("[data-login='k-other']")).not.toBeNull();
  expect(host.querySelector("[data-needs-server='home']")).toBeNull();
  required(host, "[data-login='k-other']").click();
  await expect.poll(() => host.querySelector("[data-login-detail='k-other']")).not.toBeNull();
  expect(host.querySelector("[data-login-detail='k-other'] [data-fix-for]")).toBeNull();
  await expect.poll(() => host.querySelector("[data-login='k-work']")).not.toBeNull();
  required(host, "[data-login='k-work']").click();
  await expect
    .poll(() => host.querySelector("[data-login-detail='k-work'] [data-fix-for='home']"))
    .not.toBeNull();
  const button = () => host.querySelector("[aria-label='Sign in to Work']");
  const tap = async () => {
    const one = button();
    if (!(one instanceof HTMLButtonElement)) throw new Error("no sign in");
    await act(async () => one.click());
  };

  const dialog = () => document.querySelector("[role=dialog]");
  const retry = async () => {
    const button = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "Get a new link",
    );
    await act(async () => button?.click());
  };
  work.extends = "opencode";
  await tap();
  await expect.poll(() => dialog()?.textContent).toContain("Get a new link");
  expect(asked.some((line) => line.startsWith("createTerminal"))).toBe(false);
  work.extends = "claude";
  await retry();
  await expect.poll(() => asked.some((line) => line.startsWith("createTerminal"))).toBe(true);
  await expect.poll(() => dialog()?.textContent).toContain("Get a new link");
  expect(dialog()?.textContent).not.toContain("no pty");
  made.now = { terminal: { id: "t7" }, error: null };
  await retry();
  await expect.poll(() => signLine(asked)).toContain("auth");
  expect(signLine(asked)).toContain("timeout --foreground 900 env -i");
  expect(signLine(asked)).toContain('"CLAUDE_CONFIG_DIR=/p/w","claude","auth","login"');
  expect(host.querySelector("[data-opened]")).toBeNull();
  await act(async () =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === "Cancel")?.click(),
  );

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});

test("a signed-out token or key is pasted from its account: Claude's in its folder, Codex's by codex login; Make one opens setup-token", async () => {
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
      const workspace = loginWorkspace(method, args ?? []);
      if (workspace) return workspace;

      asked.push(`${method} ${JSON.stringify(args)}`);
      if (down.now) throw new Error("Paseo is down");

      const reads: Record<string, unknown> = {
        getLastServerInfoMessage: { serverId: "home" },
        listHosts: { hosts: [] },
        fetchAgents: { entries: [], pageInfo: { nextCursor: null } },
        listProviderUsage: { providers: [] },
      };
      if (method in reads) return reads[method];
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
  const files = new Map<unknown, unknown>();
  function realpath(path: unknown, options: unknown): Promise<never>;
  function realpath(path: unknown): Promise<string>;
  async function realpath(path: unknown, options?: unknown) {
    if (options !== undefined) throw new Error("expected a string path");
    return String(path);
  }
  const disk = {
    lstat: async () => {
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    },
    readFile: async () => {
      throw Object.assign(new Error("no file"), { code: "ENOENT" });
    },
    mkdir: async () => undefined,
    chmod: async () => undefined,
    writeFile: async (file: unknown, text: unknown) => {
      files.set(file, text);
      return undefined;
    },
    rename: async (file: unknown, next: unknown) => {
      wrote.push(String(next) + " " + String(files.get(file)));
    },
    rm: async () => undefined,
    realpath,
    readlink: async () => {
      throw new Error("not a link");
    },
    stat: async () => {
      throw new Error("no disk in this test");
    },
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

  await loaded(live, [
    signedOut("k-work", "token", "claude", "claude-work"),
    signedOut("k-gpt", "apikey", "codex", "codex-gpt"),
  ]);
  const keys: Record<string, string> = { "claude-work": "k-work", "codex-gpt": "k-gpt" };
  const pick = async (id: string) => {
    await expect.poll(() => host.querySelector(`[data-login='${keys[id]}']`)).not.toBeNull();
    await act(async () => required(host, `[data-login='${keys[id]}']`).click());
    await expect.poll(() => host.querySelector(`[data-token='${id}']`)).not.toBeNull();
  };
  await pick("claude-work");
  expect(host.querySelector("[data-token='claude']")).toBeNull();
  const field = (id: string) => host.querySelector(`[data-token='${id}'] input[name='token']`);
  const said = (id: string) =>
    host.querySelector(`[data-token='${id}'] [role=status], [data-token='${id}'] p[role=alert]`)
      ?.textContent;
  const submit = async (id: string, token: string) => {
    if (!field(id)) await pick(id);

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

  await pick("claude-work");
  // Make one: claude setup-token in a terminal, with the profile's folder, and the terminal opens
  const make = host.querySelector("[aria-label='Make a token for Work']");
  if (!(make instanceof HTMLButtonElement)) throw new Error("no make");
  // A changed profile or an unavailable daemon must leave this page open for another try.
  const problem = () =>
    host.querySelector('[data-token="claude-work"] span[role=alert]')?.textContent;
  providers["claude-work"].extends = "opencode";
  await act(async () => make.click());
  await expect.poll(problem).toContain("claude-work is on opencode.");
  providers["claude-work"].extends = "claude";
  down.now = true;
  await act(async () => make.click());
  await expect.poll(problem).toContain("Paseo is down");
  expect(host.querySelector("[data-opened]")).toBeNull();
  down.now = false;
  await act(async () => make.click());
  await expect.poll(() => host.querySelector("[data-opened]")?.textContent).toBe("t9");
  expect(signLine(asked)).toBe(
    'createTerminal ["/scratch","Sign in: claude-work",null,{"workspaceId":"login-home","command":"/bin/sh","args":["-c","env -i HOME=\\"$HOME\\" PATH=\\"$PATH\\" LANG=C.UTF-8 \\"$@\\" && : > \\"$0\\"","signed-in","CLAUDE_CONFIG_DIR=/p/w","claude","setup-token"]}]',
  );

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});

test("on a phone, an account saves its defaults and signs in again by the guided login", async () => {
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
          async (
            _base: string,
            _folder: string,
            _key: string,
            job: { end: (code: number) => void },
          ) => {
            job.end(0);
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
    await loaded(live, [signedOut("k-work", "subscription", "codex", "work")]);
    await expect.poll(() => host.querySelector("[data-login='k-work']")).not.toBeNull();
    await act(async () => required(host, "[data-login='k-work']").click());
    await expect.poll(() => host.querySelector("select[name=model]")).not.toBeNull();

    const select = host.querySelector<HTMLSelectElement>("select[name=model]");
    if (!select) throw new Error("no model");
    select.value = "picked";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    select.form?.requestSubmit();
    await expect
      .poll(() => settings.agentProfiles)
      .toMatchObject([{ model: "picked", provider: "work" }]);

    expect(host.scrollWidth).toBeLessThanOrEqual(host.clientWidth);

    const before = checked;
    const login = [...host.querySelectorAll("button")].find(
      (one) => one.getAttribute("aria-label") === "Sign in to Work",
    );
    login?.click();
    await expect
      .poll(() => document.querySelector("[role=dialog]")?.textContent, { timeout: 7000 })
      .toContain("Signed in");
    await expect.poll(() => checked).toBeGreaterThanOrEqual(before + 2);
    expect(methods).not.toContain("createTerminal");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    await live.close();
    await browser.viewport(1024, 768);
  }
}, 15000);
