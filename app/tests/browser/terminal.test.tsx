import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider, useResource } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { cdp } from "vite-plus/test/browser";
import type {} from "vite-plus/test/browser-playwright";
import { page as browser, userEvent } from "vite-plus/test/browser/context";

import { paseo } from "@/paseo";
import { PRIVATE_LOGIN } from "@/paseo/account-contract";
import type { TermInput, TermSeen } from "@/paseo/contract";
import type { Daemon } from "@/paseo/daemon";
import { Permits } from "@/paseo/permits";
import { TerminalScreen, TerminalsScreen } from "@/paseo/terminal-screen";
import { terminalList } from "@/paseo/terminals";
import { termsKit } from "@/terms/terms";

import { fakeLink, joined } from "./paseo-side";

import "@/style.css";

// A workspace's terminals, as Paseo's app has them: the list, one open whole and live (its screen replayed, keys typed
// and from the key bar, its end), a new one, and one ended. Only the daemon is fake.

const daemon: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async () => undefined,
  subscribe: () => () => {
    throw new Error("no subscriptions in this test");
  },
  api: () =>
    JSON.parse(JSON.stringify({ workspaces: {}, agents: {}, projects: {}, terminals: {} })),
};

const workspace = JSON.parse(
  JSON.stringify({
    id: "w1",
    projectId: "mission",
    projectDisplayName: "mission",
    projectRootPath: "/mission",
    workspaceDirectory: "/mission/w1",
    projectKind: "git",
    workspaceKind: "worktree",
    name: "w1",
    status: "idle",
    createdAt: "2026-12-14T08:00:00Z",
  }),
);

/**
 * `fails`: the daemon calls (and "input") that fail, as when Paseo is down. `listed`: the workspace's terminals.
 * `gate.held`: a list answer waits for it. `dead`: the terminals the daemon no longer has: a follow of one answers
 * "Terminal not found", as Paseo's does; "follow" in `fails`: a follow fails; "quiet": a follow says nothing.
 * `follows`: each terminal followed, and `screens` holds it until it is let go. `heard`: what the page heard of each
 * lead's terminal.
 */
/** The Terminals list's read of every live terminal (src/terms), with no list drawn: once, as the route opens. */
function ReadsAll() {
  return <span hidden ref={useResource(termsKit).once} />;
}

async function setUp(
  first: string,
  fails: string[] = [],
  entries: unknown[] = [],
  listed: { id: string; name: string; title?: string }[] = [{ id: "t1", name: "Terminal 1" }],
  dead: string[] = [],
  width = 640,
  listAnswer = Promise.resolve(),
) {
  const calls: string[] = [];
  const follows: string[] = [];
  const typed: string[] = [];
  const screens = new Map<string, (seen: TermSeen) => void>();
  const terms = [...listed];
  const gate = { held: listAnswer };

  const fake = fakeLink(
    JSON.parse(JSON.stringify(entries)),
    false,
    {
      call: async (method, args) => {
        calls.push(`${method} ${JSON.stringify(args)}`);
        if (fails.includes(method)) throw new Error("Paseo is down");
        if (method === "createTerminal") terms.push({ id: "t2", name: "Terminal 2" });
        if (method === "killTerminal") terms.splice(0, 1);
        if (method === "listTerminals") await gate.held;

        const answers: Record<string, unknown> = {
          listTerminals: {
            terminals: [...terms, { id: "private", name: PRIVATE_LOGIN }],
            requestId: "r",
          },
          createTerminal: {
            terminal: { id: "t2", name: "Terminal 2", cwd: "/mission/w1" },
            error: null,
            requestId: "r",
          },
          killTerminal: { terminalId: args[0], success: true },
        };
        return answers[method];
      },
      term: (terminal, listener, _server, preferred) => {
        const size = preferred?.();
        if (size) {
          typed.push(
            `${terminal} ${JSON.stringify({ type: "resize", rows: size.rows, cols: size.cols, intent: "claim" })}`,
          );
        }

        follows.push(terminal);
        if (fails.includes("follow")) throw new Error("Paseo is down");
        if (dead.includes(terminal)) {
          listener({ kind: "end", error: "Terminal not found" });
          return () => undefined;
        }
        screens.set(terminal, listener);
        if (fails.includes("quiet")) return () => void screens.delete(terminal);
        listener({ kind: "begin", ...(size ?? { rows: 24, cols: 80 }) });
        listener({ kind: "data", data: btoa(`hello from ${terminal}\r\n$ `) });
        listener({ kind: "ready" });

        return () => void screens.delete(terminal);
      },
      input: (terminal: string, message: TermInput) => {
        typed.push(`${terminal} ${JSON.stringify(message)}`);
        if (fails.includes("input")) throw new Error("Paseo is down");

        if (message.type === "input") {
          screens.get(terminal)?.({ kind: "data", data: btoa(message.data) });
        }
      },
    },
    [workspace],
  );
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });
  const root = createRootRoute();
  const terminal = createRoute({
    getParentRoute: () => root,
    path: "/terminals/$terminal",
    validateSearch: (search: Record<string, unknown>) => ({
      space: typeof search.space === "string" ? search.space : "",
    }),
    // as the app has it (routes.tsx): the Terminals list beside it reads every live terminal
    component: () => (
      <>
        <ReadsAll />
        <TerminalScreen {...terminal.useParams()} {...terminal.useSearch()} />
      </>
    ),
  });
  const list = createRoute({
    getParentRoute: () => root,
    path: "/workspaces/$space/terminals",
    component: () => <TerminalsScreen {...list.useParams()} />,
  });
  // an agent's asks, as its chat shows them
  const asks = createRoute({
    getParentRoute: () => root,
    path: "/a/$agent",
    component: () => <Permits {...asks.useParams()} />,
  });
  const all = createRoute({
    getParentRoute: () => root,
    path: "/terminals",
    component: () => <p>every terminal</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([list, terminal, asks, all]),
    history: createMemoryHistory({ initialEntries: [first] }),
  });
  const host = document.createElement("div");
  host.style.cssText = `display:flex;flex-direction:column;width:${width}px;height:480px`;
  document.body.append(host);
  const page = createRoot(host);
  await act(async () =>
    page.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );
  return {
    calls,
    follows,
    heard: () => live.resolve(terminalList).heard,
    terms,
    gate,
    typed,
    screens,
    host,
    router,
    close: async () => {
      await act(async () => page.unmount());
      host.remove();
      await live.close();
    },
  };
}

/** The two words made from each terminal's id (src/terms/name.ts): no name was given. */
const named: Readonly<Record<string, string>> = { t1: "honest-stork", t7: "warm-yak" };

/** A lead's wait in a terminal, as its row says it: the terminal's one name. */
const waits = (id: string) => `Waits for you in a terminal: ${named[id] ?? id}Open`;

/** What a terminal's screen shows, as text. */
const shown = (host: HTMLElement) => host.querySelector(".xterm-rows")?.textContent ?? "";

test("a workspace's terminals: one opens live, takes keys and the key bar's, ends; a new one opens; one is ended", async () => {
  const { calls, typed, screens, host, router, close } = await setUp("/workspaces/w1/terminals");

  // the list, read by the workspace's id and folder (its route's chunk loads first: slow when the box is busy)
  // no name given: two words made from its id, never Paseo's "Terminal 1"
  await expect
    .poll(() => host.querySelector("[data-terminal=t1] [data-term-name]")?.textContent, {
      timeout: 15_000,
    })
    .toBe("honest-stork");
  expect(host.querySelector("[data-terminal=private]")).toBeNull();
  expect(calls[0]).toBe('listTerminals ["/mission/w1",null,{"workspaceId":"w1"}]');

  // one opens whole: its screen as the daemon replays it, then live at this box's size
  await userEvent.click(host.querySelector("[data-terminal=t1] a") ?? host);
  await expect.poll(() => host.querySelector("[data-terminal-state]")?.textContent).toBe("live");
  await expect.poll(() => shown(host)).toContain("hello from t1");
  expect(typed.find((one) => one.startsWith('t1 {"type":"resize"'))).toBeDefined();

  // keys typed go to it, and it echoes them; the key bar sends what a phone lacks
  await userEvent.click(host.querySelector(".xterm") ?? host);
  await userEvent.keyboard("ls");
  await expect.poll(() => shown(host)).toContain("$ ls");
  await userEvent.click(host.querySelector("[aria-label=Escape]") ?? host);
  await userEvent.click(host.querySelector("[aria-label='Control C']") ?? host);
  expect(typed.filter((one) => one.includes('"type":"input"'))).toEqual([
    't1 {"type":"input","data":"l"}',
    't1 {"type":"input","data":"s"}',
    't1 {"type":"input","data":"\\u001b"}',
    't1 {"type":"input","data":"\\u0003"}',
  ]);

  // it ends: the screen says so, and the key bar stops
  await act(async () => screens.get("t1")?.({ kind: "end", error: null }));
  await expect.poll(() => host.querySelector("[data-terminal-state]")?.textContent).toBe("exited");
  expect(host.querySelector<HTMLButtonElement>("[aria-label=Escape]")?.disabled).toBe(true);

  // ended by the human: the daemon kills it, and the list comes back without it
  await userEvent.click(host.querySelector("[aria-label='End this terminal']") ?? host);
  await expect.poll(() => router.state.location.pathname).toBe("/workspaces/w1/terminals");
  expect(calls).toContain('killTerminal ["t1"]');
  await expect.poll(() => host.querySelector("[data-terminal=t1]")).toBeNull();

  // a new one, in the workspace's folder, opens at once
  await userEvent.click(
    [...host.querySelectorAll("button")].find(
      (one) => one.textContent?.trim() === "New terminal",
    ) ?? host,
  );
  await expect.poll(() => router.state.location.pathname).toBe("/terminals/t2");
  expect(calls).toContain('createTerminal ["/mission/w1","Terminal 1",null,{"workspaceId":"w1"}]');
  await expect.poll(() => shown(host)).toContain("hello from t2");

  await close();
});

test("a terminal's own page: its one name in its head and the tab's title; the command whole on a tap, with Copy", async () => {
  const long =
    "ssh -t deploy@example.invalid 'cd /srv/app && git pull --rebase && bun install && systemctl restart app'";
  const { host, close } = await setUp(
    "/terminals/t1?space=w1",
    [],
    [],
    [{ id: "t1", name: "Terminal 1", title: long }],
  );

  await expect
    .poll(() => host.querySelector("[data-terminal-head] [data-term-name]")?.textContent, {
      timeout: 15_000,
    })
    .toBe("honest-stork");
  await expect.poll(() => document.title).toContain("honest-stork");
  await expect
    .poll(() => host.querySelector("[data-term-command] summary")?.textContent)
    .toContain("…");
  const command = host.querySelector<HTMLElement>("[data-term-command] summary");
  await userEvent.click(command ?? host);
  expect(host.querySelector("[data-term-command-whole]")?.textContent).toBe(long);
  expect(host.querySelector("[aria-label='Copy the command']")).not.toBeNull();
  // a tap on it again folds it away
  await userEvent.click(host.querySelector<HTMLElement>("[data-term-command] summary") ?? host);
  expect(host.querySelector<HTMLDetailsElement>("details[data-term-command]")?.open).toBe(false);

  // a phone: the head stays inside the screen
  await browser.viewport(390, 844);
  const head = host.querySelector<HTMLElement>("[data-terminal-head]");
  expect(head && head.scrollWidth <= head.clientWidth + 1).toBe(true);
  await browser.viewport(1280, 800);

  await close();
});

test("a terminal's head: the page's own read wins over an older list; a cut \"For you:\" name is a preview, with no Copy", async () => {
  const one = { id: "t1", name: "For you: sudo apt update", title: "bun test" };
  const { host, router, close } = await setUp("/workspaces/w1/terminals", [], [], [one]);

  await expect
    .poll(() => host.querySelector("[data-terminal=t1] [data-term-command]")?.textContent, {
      timeout: 15_000,
    })
    .toBe("bun test");

  // the command ran on, and its shell is back: the workspace's list is older than the page's own read
  one.title = "zsh";
  await act(async () =>
    router.navigate({
      to: "/terminals/$terminal",
      params: { terminal: "t1" },
      search: { space: "w1" },
    }),
  );
  await expect
    .poll(() => host.querySelector("[data-terminal-head] [data-term-command]")?.textContent, {
      timeout: 15_000,
    })
    .toBe("sudo apt update");
  expect(host.querySelector("details[data-term-command]")).toBeNull();
  expect(host.querySelector("[aria-label='Copy the command']")).toBeNull();

  await close();
});

test("the terminal ends at or above the key bar: with no quiet line, with one, and when it opens on a tap", async () => {
  const long =
    "ssh -t deploy@example.invalid 'cd /srv/app && git pull --rebase && bun install && systemctl restart app'";
  // the black screen's bottom, and the key bar's top: the screen never covers the keys
  const gap = (host: HTMLElement) => {
    const keys = host.querySelector("[role=toolbar][aria-label=Keys]")?.getBoundingClientRect().top;
    if (keys === undefined || !host.querySelector(".xterm-screen")) return -1;
    const shown = [
      ...host.querySelectorAll<HTMLElement>(
        "[data-terminal-screen], [data-terminal-screen] .xterm, .xterm-screen",
      ),
    ];
    return keys - Math.max(...shown.map((one) => one.getBoundingClientRect().bottom));
  };

  for (const width of [390, 960, 1400]) {
    await browser.viewport(width, 844);
    for (const title of ["zsh", long]) {
      const { host, close, screens } = await setUp(
        "/terminals/t1?space=w1",
        [],
        [],
        [{ id: "t1", name: "Terminal 1", title }],
        [],
        width,
      );
      host.style.width = "100%";
      try {
        await expect
          .poll(() => host.querySelector("[data-terminal-state]")?.textContent, { timeout: 15_000 })
          .toBe("live");
        const summary = () => host.querySelector<HTMLElement>("[data-term-command] summary");
        await expect.poll(() => Boolean(summary())).toBe(title === long);

        // Put real text on the last fitted row. The emulator clamps the cursor to its current height.
        const last = () => host.querySelector(".xterm-rows > div:last-child");
        const check = async (state: string) => {
          await expect.poll(() => gap(host)).toBeGreaterThanOrEqual(0);
          screens.get("t1")?.({ kind: "data", data: btoa("\x1b[999;1HLAST-ROW") });
          await expect.poll(() => last()?.textContent).toContain("LAST-ROW");

          const row = last()?.getBoundingClientRect();
          const keys = host.querySelector("[aria-label=Keys]")?.getBoundingClientRect();
          if (!row || !keys) throw new Error("missing terminal row or keys");
          expect(row.height).toBeGreaterThan(0);
          expect(row.bottom).toBeLessThanOrEqual(keys.top);
          expect(host.getBoundingClientRect().width).toBe(width);

          if (import.meta.env.VITE_SHOT && state !== "none") {
            console.info(
              "terminal-fit",
              JSON.stringify({ width, state, bottom: row.bottom, keys: keys.top }),
            );
            await browser.screenshot({
              path: `../../.vitest/shots/term-${width}-${state}.png`,
              element: host,
            });
          }
        };

        await check(title === long ? "quiet" : "none");
        if (title === long) {
          await userEvent.click(summary() ?? host);
          expect(host.querySelector("details[open] [data-term-command-whole]")?.textContent).toBe(
            long,
          );
          await check("expanded");
        }
      } finally {
        await close();
      }
    }
  }
  await browser.viewport(1280, 800);
});

test("terminal shortcuts: Ctrl+V is no ^V; the bar's Ctrl and Alt go with the next key and let go; Paste pastes, or asks", async () => {
  const { typed, host, close } = await setUp("/terminals/t1?space=w1");
  await expect
    .poll(() => host.querySelector("[data-terminal-state]")?.textContent, { timeout: 15_000 })
    .toBe("live");
  const inputs = () =>
    typed
      .filter((one) => one.includes('"type":"input"'))
      .map((one) => JSON.parse(one.slice(3)).data);
  const button = (name: string) =>
    host.querySelector<HTMLButtonElement>(`[aria-label='${name}']`) ?? host;

  // Ctrl+C with nothing selected is ^C; Ctrl+V is the browser's paste, never ^V to the shell
  await userEvent.click(host.querySelector(".xterm") ?? host);
  await userEvent.keyboard("{Control>}c{/Control}");
  await userEvent.keyboard("{Control>}v{/Control}");
  await expect.poll(inputs).toEqual(["\x03"]);

  // Ctrl held from the bar goes with the next key typed, then lets go
  await userEvent.click(button("Control"));
  expect(button("Control").getAttribute("aria-pressed")).toBe("true");
  await userEvent.keyboard("d");
  await expect.poll(inputs).toEqual(["\x03", "\x04"]);
  expect(button("Control").getAttribute("aria-pressed")).toBe("false");

  // Alt held goes with the next key tapped; a key alone is as the screen reads it
  await userEvent.click(button("Alt"));
  await userEvent.click(button("Left"));
  await userEvent.click(button("Up"));
  await userEvent.click(button("Page up"));
  await userEvent.click(button("Enter"));
  await expect.poll(inputs).toEqual(["\x03", "\x04", "\x1bb", "\x1b[A", "\x1b[5~", "\r"]);
  expect(button("Alt").getAttribute("aria-pressed")).toBe("false");

  // Paste reads the clipboard; a browser that will not read it gets a box for the text (term-touch.test.tsx)
  let read: () => Promise<string> = async () => "echo hi";
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { readText: () => read() },
  });
  try {
    await userEvent.click(button("Paste"));
    await expect.poll(() => inputs().at(-1)).toBe("echo hi");

    read = async () => Promise.reject(new Error("NotAllowedError"));
    await userEvent.click(button("Paste"));
    await expect.poll(() => host.querySelector("[data-terminal-paste] textarea")).not.toBeNull();
    await userEvent.fill(host.querySelector("[data-terminal-paste] textarea") ?? host, "pwd");
    await userEvent.click(host.querySelector("[data-terminal-paste] [type=submit]") ?? host);
    await expect.poll(() => inputs().at(-1)).toBe("pwd");
  } finally {
    delete (navigator as { clipboard?: unknown }).clipboard;
  }

  await close();
});

test("End requires daemon confirmation and works without a workspace", async () => {
  const { host, router, calls, close } = await setUp("/terminals/t1");
  try {
    await expect.poll(() => shown(host), { timeout: 15_000 }).toContain("hello from t1");
    const end = host.querySelector<HTMLButtonElement>("[aria-label='End this terminal']");
    expect(end?.disabled).toBe(false);

    await userEvent.click(end ?? host);
    await expect.poll(() => router.state.location.pathname).toBe("/terminals");
    expect(calls).toContain('killTerminal ["t1"]');
    // only the page's one read of every terminal (its name), never the workspace's list
    expect(calls.some((call) => call.startsWith('listTerminals ["'))).toBe(false);
  } finally {
    await close();
  }
});

test("a terminal that is gone says why; a list Paseo cannot give says why", async () => {
  const gone = await setUp("/terminals/t9?space=w1");
  // its screen is open (its route's chunk and xterm load first: slow when cold) before the daemon ends it
  await expect
    .poll(() => gone.host.querySelector("[data-terminal-state]")?.textContent, { timeout: 15_000 })
    .toBe("live");
  await act(async () => gone.screens.get("t9")?.({ kind: "end", error: "Terminal t9 not found" }));
  await expect
    .poll(() => gone.host.querySelector("[role=alert]")?.textContent)
    .toBe("Terminal t9 not found");
  await gone.close();

  const down = await setUp("/workspaces/w1/terminals", ["listTerminals"]);
  await expect
    .poll(() => down.host.querySelector("[role=alert]")?.textContent)
    .toBe("Paseo is down");
  expect(down.host.textContent).toContain("No terminals in this workspace.");
  await down.close();
});

test("Paseo cannot make one, take its keys or end it: each says why, and the page stays", async () => {
  const { typed, host, router, close } = await setUp("/workspaces/w1/terminals", [
    "createTerminal",
    "killTerminal",
    "input",
  ]);

  // no new one: the list says why
  await expect.poll(() => host.querySelector("[data-terminal=t1]")).not.toBeNull();
  await userEvent.click(
    [...host.querySelectorAll("button")].find(
      (one) => one.textContent?.trim() === "New terminal",
    ) ?? host,
  );
  await expect.poll(() => host.querySelector("[role=alert]")?.textContent).toBe("Paseo is down");
  expect(router.state.location.pathname).toBe("/workspaces/w1/terminals");

  // a key that does not reach it is gone; the screen stays live
  await userEvent.click(host.querySelector("[data-terminal=t1] a") ?? host);
  await expect.poll(() => host.querySelector("[data-terminal-state]")?.textContent).toBe("live");
  await userEvent.click(host.querySelector("[aria-label=Tab]") ?? host);
  await expect.poll(() => typed).toContain('t1 {"type":"input","data":"\\t"}');
  expect(host.querySelector("[data-terminal-state]")?.textContent).toBe("live");

  // not ended: it says why, and stays open
  await userEvent.click(host.querySelector("[aria-label='End this terminal']") ?? host);
  await expect.poll(() => host.querySelector("[role=alert]")?.textContent).toBe("Paseo is down");
  expect(router.state.location.pathname).toBe("/terminals/t1");

  await close();
});

test("a lead that waits for the human in a terminal says so where it asks, and the link opens that terminal", async () => {
  const lead = {
    agent: {
      id: "a1",
      title: "m: mission/app",
      status: "running",
      provider: "claude",
      workspaceId: "w1",
      cwd: "/mission/w1",
      createdAt: "2026-12-14T08:00:00Z",
      updatedAt: "2026-12-14T08:00:00Z",
      requiresAttention: false,
      labels: { role: "lead", project: "mission", mission: "app" },
      pendingPermissions: [],
      metadata: { terminal: { id: "t1", workspace: "w1", name: "For you: sudo true" } },
    },
    project: { projectName: "mission" },
  };
  const { host, router, close } = await setUp("/a/a1", [], [lead]);

  await expect.poll(() => host.querySelector("[data-term-wait=t1]")?.textContent).toBe(waits("t1"));
  await userEvent.click(host.querySelector("[data-term-wait=t1]") ?? host);
  await expect.poll(() => router.state.location.href).toBe("/terminals/t1?space=w1");
  await expect.poll(() => shown(host)).toContain("hello from t1");

  await close();
});

test("a lead's terminal that is gone shows no Open link; one that is listed still does; a list Paseo cannot give keeps it", async () => {
  const lead = (id: string, terminal: string) => ({
    agent: {
      id,
      title: `m: mission/${id}`,
      status: "running",
      provider: "claude",
      workspaceId: "w1",
      cwd: "/mission/w1",
      createdAt: "2026-12-14T08:00:00Z",
      updatedAt: "2026-12-14T08:00:00Z",
      requiresAttention: false,
      labels: { role: "lead", project: "mission", mission: id },
      pendingPermissions: [],
      metadata: { terminal: { id: terminal, workspace: "w1", name: "For you: sudo true" } },
    },
    project: { projectName: "mission" },
  });
  const leads = [lead("a1", "t1"), lead("a2", "t7")];

  // t7 is not in the workspace's terminals, and the daemon has no t7: its link goes
  const { calls, host, router, close } = await setUp(
    "/a/a2",
    [],
    leads,
    [{ id: "t1", name: "Terminal 1" }],
    ["t7"],
  );
  await expect
    .poll(() => calls)
    .toContain('listTerminals ["/mission/w1",null,{"workspaceId":"w1"}]');
  await expect.poll(() => host.querySelector("[data-term-wait]")).toBeNull();

  // t1 is listed: its link stays
  await act(async () => router.history.push("/a/a1"));
  await expect.poll(() => host.querySelector("[data-term-wait=t1]")?.textContent).toBe(waits("t1"));
  await close();

  // Paseo cannot list them: the app cannot know, so the link stays
  const down = await setUp("/a/a2", ["listTerminals"], leads);
  await expect
    .poll(() => down.calls)
    .toContain('listTerminals ["/mission/w1",null,{"workspaceId":"w1"}]');
  await expect
    .poll(() => down.host.querySelector("[data-term-wait=t7]")?.textContent)
    .toBe(waits("t7"));
  await down.close();
});

test("an empty list keeps a lead's Open link; a list read before its terminal was made does not hide it before the new read", async () => {
  const lead = (id: string, terminal: string) => ({
    agent: {
      id,
      title: `m: mission/${id}`,
      status: "running",
      provider: "claude",
      workspaceId: "w1",
      cwd: "/mission/w1",
      createdAt: "2026-12-14T08:00:00Z",
      updatedAt: "2026-12-14T08:00:00Z",
      requiresAttention: false,
      labels: { role: "lead", project: "mission", mission: id },
      pendingPermissions: [],
      metadata: { terminal: { id: terminal, workspace: "w1", name: "For you: sudo true" } },
    },
    project: { projectName: "mission" },
  });
  const leads = [lead("a1", "t1"), lead("a2", "t7")];
  const listing = 'listTerminals ["/mission/w1",null,{"workspaceId":"w1"}]';

  // Paseo answers no terminals and no error (no terminal manager, or its list failed): the app cannot know, so the
  // link stays
  const empty = await setUp("/a/a2", [], leads, []);
  await expect.poll(() => empty.calls).toContain(listing);
  await act(async () => new Promise((done) => setTimeout(done, 500)));
  expect(empty.host.querySelector("[data-term-wait=t7]")?.textContent).toBe(waits("t7"));
  await empty.close();

  // the workspace's terminals are read before t7 is made
  const late = await setUp("/workspaces/w1/terminals", [], leads);
  await expect
    .poll(() => late.host.querySelector("[data-terminal=t1] [data-term-name]")?.textContent, {
      timeout: 15_000,
    })
    .toBe("honest-stork");

  // t7 is made, and its lead's wait shows: the old list does not hide it while the new read is on its way
  let land = () => {};
  late.gate.held = new Promise<void>((done) => {
    land = done;
  });
  late.terms.push({ id: "t7", name: "For you: sudo true" });
  await act(async () => late.router.history.push("/a/a2"));
  await expect.poll(() => late.calls.filter((one) => one === listing).length).toBe(2);
  await expect
    .poll(() => late.host.querySelector("[data-term-wait=t7]")?.textContent)
    .toBe(waits("t7"));

  // the new read lists it: the link stays
  await act(async () => land());
  await act(async () => new Promise((done) => setTimeout(done, 500)));
  expect(late.host.querySelector("[data-term-wait=t7]")?.textContent).toBe(waits("t7"));
  await late.close();
});

test("a lead's terminal that was its workspace's only terminal and is gone shows no Open link; a live one does; a failed ask keeps it", async () => {
  const lead = {
    agent: {
      id: "a2",
      title: "m: mission/a2",
      status: "running",
      provider: "claude",
      workspaceId: "w1",
      cwd: "/mission/w1",
      createdAt: "2026-12-14T08:00:00Z",
      updatedAt: "2026-12-14T08:00:00Z",
      requiresAttention: false,
      labels: { role: "lead", project: "mission", mission: "a2" },
      pendingPermissions: [],
      metadata: { terminal: { id: "t7", workspace: "w1", name: "For you: sudo true" } },
    },
    project: { projectName: "mission" },
  };

  // t7 was the workspace's only terminal and is gone: the list is empty, the daemon has no t7, and the link goes
  const gone = await setUp("/a/a2", [], [lead], [], ["t7"]);
  await expect.poll(() => gone.follows).toContain("t7");
  await expect.poll(() => gone.host.querySelector("[data-term-wait]")).toBeNull();
  await gone.close();

  // the daemon lists none, but t7 lives: the link stays, and the ask lets t7's stream go
  const live = await setUp("/a/a2", [], [lead], []);
  await expect.poll(() => live.heard()["w1 t7"]).toBe("here");
  await expect.poll(() => live.screens.has("t7")).toBe(false);
  expect(live.follows).toEqual(["t7"]);
  expect(live.host.querySelector("[data-term-wait=t7]")?.textContent).toBe(waits("t7"));
  await live.close();

  // the ask fails: the app cannot know, so the link stays
  const down = await setUp("/a/a2", ["follow"], [lead], []);
  await expect.poll(() => down.heard()["w1 t7"]).toBe("unknown");
  expect(down.host.querySelector("[data-term-wait=t7]")?.textContent).toBe(waits("t7"));
  await down.close();

  // the daemon says nothing: past the ask's time limit it cannot know, lets t7's stream go, and the link stays
  const quiet = await setUp("/a/a2", ["quiet"], [lead], []);
  await expect.poll(() => quiet.screens.has("t7")).toBe(true);
  await expect.poll(() => quiet.heard()["w1 t7"], { timeout: 10_000 }).toBe("unknown");
  await expect.poll(() => quiet.screens.has("t7")).toBe(false);
  expect(quiet.host.querySelector("[data-term-wait=t7]")?.textContent).toBe(waits("t7"));

  await quiet.close();
});

test("a lead's chat that goes while its terminal's ask waits stops the ask; an ask that cannot know does not undo a gone", async () => {
  const lead = {
    agent: {
      id: "a2",
      title: "m: mission/a2",
      status: "running",
      provider: "claude",
      workspaceId: "w1",
      cwd: "/mission/w1",
      createdAt: "2026-12-14T08:00:00Z",
      updatedAt: "2026-12-14T08:00:00Z",
      requiresAttention: false,
      labels: { role: "lead", project: "mission", mission: "a2" },
      pendingPermissions: [],
      metadata: { terminal: { id: "t7", workspace: "w1", name: "For you: sudo true" } },
    },
    project: { projectName: "mission" },
  };

  // the daemon says nothing, and the chat goes: the ask lets t7's stream go well before its time limit
  const quiet = await setUp("/a/a2", ["quiet"], [lead], []);
  await expect.poll(() => quiet.screens.has("t7")).toBe(true);
  await act(async () => quiet.router.history.push("/a/none"));
  await expect.poll(() => quiet.screens.has("t7"), { timeout: 1_500 }).toBe(false);
  await quiet.close();

  // t7 is gone; the chat comes back and this ask fails: it stays gone, with no link
  const fails: string[] = [];
  const gone = await setUp("/a/a2", fails, [lead], [], ["t7"]);
  await expect.poll(() => gone.heard()["w1 t7"]).toBe("gone");
  const before = gone.heard();
  await act(async () => gone.router.history.push("/a/none"));
  fails.push("follow");
  await act(async () => gone.router.history.push("/a/a2"));
  await expect.poll(() => gone.follows).toEqual(["t7", "t7"]);
  // the failed ask writes what it heard: a new record, still gone
  await expect.poll(() => gone.heard()).not.toBe(before);
  expect(gone.heard()["w1 t7"]).toBe("gone");
  expect(gone.host.querySelector("[data-term-wait]")).toBeNull();
  await gone.close();
});

async function changeBox(host: HTMLElement, width: number, typed: string[]) {
  // A touch on the phone claims the view while the keyboard changes the box.
  if (width === 390) {
    host.querySelector(".xterm")?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  }
  for (const height of [450, 420, 390, 360, 330]) {
    host.style.height = height + "px";
    await new Promise(requestAnimationFrame);
  }
  await expect.poll(() => typed.length).toBe(2);
  expect(typed[1]).toContain(width === 390 ? '"intent":"claim"' : '"intent":"update"');

  // A width transition without a new interaction updates without taking ownership.
  for (const delta of [15, 30, 45, 60]) {
    host.style.width = width - delta + "px";
    await new Promise(requestAnimationFrame);
  }
  await expect.poll(() => typed.length).toBe(3);
  expect(typed[2]).toContain('"intent":"update"');

  host.style.width = width + "px";
  await expect.poll(() => typed.length).toBe(4);
  expect(typed[3]).toContain('"intent":"update"');
}

for (const width of [390, 1400]) {
  test(`a ${width}px terminal keeps the last frame during a replay and sizes once after a keyboard change`, async () => {
    await browser.viewport(width, 844);
    const { host, screens, typed, close } = await setUp(
      "/terminals/t1?space=w1",
      [],
      [],
      undefined,
      [],
      width,
    );

    const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
    const send = (seen: TermSeen) => screens.get("t1")?.(seen);
    const write = (data: string) => send({ kind: "data", data: btoa(data) });
    const rows = () => [...host.querySelectorAll(".xterm-rows > div")];

    try {
      await expect.poll(() => shown(host)).toContain("hello from");
      expect(typed).toHaveLength(1);
      expect(typed[0]).toContain('"intent":"claim"');

      write(Array.from({ length: 1000 }, (_, i) => "log " + i + "\r\n").join(""));
      await expect.poll(() => shown(host)).toContain("log 999");
      for (let i = 1; i <= 50; i++) write("\x1b[2J\x1b[Hframe " + i + "\x1b[8;1Hfooter");
      await expect.poll(() => shown(host)).toContain("frame 50");

      await changeBox(host, width, typed);

      let previous = "footer";
      for (const next of ["reopen", "reconnect"]) {
        const blank: boolean[] = [];
        const watch = () => {
          if (!shown(host).trim()) blank.push(true);
          frame = requestAnimationFrame(watch);
        };
        let frame = requestAnimationFrame(watch);
        try {
          send({ kind: "begin", rows: 10, cols: 32 });
          await pause(100);
          expect(shown(host)).toContain(previous);
          write("\x1b[2J\x1b[Hfirst");
          await pause(60);
          expect(shown(host)).toContain(previous);

          write("\x1b[999;1H" + next + "\x1b[10;999HX");
          send({ kind: "ready" });
          await expect.poll(() => rows()[9]?.textContent).toContain(next);

          expect(rows()).toHaveLength(10);
          expect(rows()[9]?.textContent?.trimEnd()).toMatch(/X$/);
          expect(shown(host)).not.toContain(previous);
          expect(typed).toHaveLength(4);
          expect(blank).toEqual([]);
          previous = next;
        } finally {
          cancelAnimationFrame(frame);
        }
      }
      if (import.meta.env.VITE_SHOT) {
        await browser.screenshot({
          path: `../../.vitest/shots/replay-${width}.png`,
          element: host,
        });
      }
    } finally {
      await close();
      await browser.viewport(1280, 800);
    }
  });
}

test("a quiet line arriving before the first replay keeps the last row above the keys", async () => {
  const list = Promise.withResolvers<void>();
  const { host, typed, screens, close } = await setUp(
    "/terminals/t1?space=w1",
    ["quiet"],
    [],
    [{ id: "t1", name: "Terminal 1", title: "bun test" }],
    [],
    960,
    list.promise,
  );
  try {
    await expect.poll(() => screens.has("t1")).toBe(true);
    const size = (at: number) => JSON.parse(typed[at]?.slice(3) ?? "{}");
    const { rows, cols } = size(0);
    list.resolve();

    await expect.poll(() => typed.length).toBe(2);
    const fit = size(1);
    expect(fit.rows).toBeLessThan(rows);

    // The daemon already captured the original grid before the new height reached it.
    const send = screens.get("t1");
    send?.({ kind: "begin", rows, cols });
    send?.({ kind: "data", data: btoa("\x1b[999;1Hlast") });
    send?.({ kind: "ready" });

    const last = () => host.querySelector(".xterm-rows > div:last-child");
    await expect.poll(() => last()?.textContent).toContain("last");

    expect(host.querySelectorAll(".xterm-rows > div")).toHaveLength(fit.rows);
    const keys = host.querySelector("[aria-label=Keys]")?.getBoundingClientRect();
    if (!keys) throw new Error("missing keys");
    expect(last()?.getBoundingClientRect().bottom).toBeLessThanOrEqual(keys.top);
    expect(typed).toHaveLength(2);
  } finally {
    list.resolve();
    await close();
  }
});

test("a keyboard resize during replay keeps the new height and the final prompt", async () => {
  const { host, screens, typed, close } = await setUp(
    "/terminals/t1?space=w1",
    [],
    [],
    undefined,
    [],
    390,
  );
  try {
    await expect.poll(() => shown(host)).toContain("hello from");
    const size = () => JSON.parse(typed.at(-1)?.slice(3) ?? "{}");
    const send = screens.get("t1");
    const { rows, cols } = size();

    send?.({ kind: "begin", rows, cols });
    host.style.height = "265px";
    await expect.poll(() => size().rows).toBeLessThan(rows);
    const height = size().rows;

    send?.({ kind: "data", data: btoa("\x1b[999;1Hlast") });
    send?.({ kind: "ready" });
    send?.({ kind: "data", data: btoa("\r\nprompt> ") });
    await expect.poll(() => shown(host)).toContain("prompt>");
    expect(host.querySelectorAll(".xterm-rows > div")).toHaveLength(height);
  } finally {
    await close();
  }
});

test("an exit during replay shows the bytes already received and stays exited", async () => {
  const { host, screens, close } = await setUp("/terminals/t1?space=w1");
  try {
    await expect.poll(() => shown(host)).toContain("hello from");
    const send = screens.get("t1");
    send?.({ kind: "begin", rows: 10, cols: 32 });
    send?.({ kind: "data", data: btoa("last diagnostic") });

    send?.({ kind: "end", error: null });
    await expect.poll(() => shown(host)).toContain("last diagnostic");
    expect(host.querySelector("[data-terminal-state]")?.textContent).toBe("exited");
  } finally {
    await close();
  }
});

test("the workspace list shows ID pieces for twins but its terminal page keeps just the words", async () => {
  const { host, close } = await setUp(
    "/workspaces/w1/terminals",
    [],
    [],
    [
      { id: "t723", name: "Terminal 1" },
      { id: "t820", name: "Terminal 2" },
    ],
  );
  try {
    await expect.poll(() => host.querySelectorAll("[data-term-piece]").length).toBe(2);
    expect(host.querySelector("[data-terminal=t723] [data-term-piece]")?.textContent).toBe("723");
    await userEvent.click(host.querySelector("[data-terminal=t723] a") ?? host);

    const head = () => host.querySelector("[data-terminal-head]");
    await expect
      .poll(() => head()?.querySelector("[data-term-name]")?.textContent)
      .toBe("vivid-cobra");
    expect(head()?.querySelector("[data-term-piece]")).toBeNull();
  } finally {
    await close();
  }
});

const linkText = "https://example.org/approve?" + "a".repeat(51);
const osc = (label: string, href = linkText) => "\x1b]8;;" + href + "\x07" + label + "\x1b]8;;\x07";

type CapabilityState = {
  hoverHover: boolean;
  pointerFine: boolean;
  pointerCoarse: boolean;
  pointerNone: boolean;
  maxTouchPoints: number;
};

const capabilities = (): CapabilityState => ({
  hoverHover: matchMedia("(hover: hover)").matches,
  pointerFine: matchMedia("(pointer: fine)").matches,
  pointerCoarse: matchMedia("(pointer: coarse)").matches,
  pointerNone: matchMedia("(pointer: none)").matches,
  maxTouchPoints: navigator.maxTouchPoints,
});

async function linkView(width: number) {
  const touch = width === 390;
  const device = cdp();
  await browser.viewport(width, width === 390 ? 844 : 900);
  const before = capabilities();
  let restored = false;
  const restore = async () => {
    if (restored) return;
    restored = true;
    try {
      await browser.viewport(1280, 800);
    } finally {
      if (touch) {
        try {
          await device.send("Emulation.setTouchEmulationEnabled", { enabled: false });
        } finally {
          await device.send("Emulation.setEmulatedMedia", { features: [] });
        }
      }
    }
  };
  onTestFinished(restore);
  if (touch) {
    await device.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    expect(matchMedia("(pointer: coarse)").matches).toBe(true);
    expect(matchMedia("(hover: hover)").matches).toBe(false);
    expect(navigator.maxTouchPoints).toBeGreaterThan(0);
  }

  const term = await setUp("/terminals/t1?space=w1", [], [], undefined, [], width);
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  const key = () => term.host.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea")!;
  await expect.poll(() => shown(term.host)).toContain("hello from");

  const screen = term.host.querySelector<HTMLElement>(".xterm-screen")!;
  const rows = () => Array.from(screen.querySelectorAll<HTMLElement>(".xterm-rows > div"));
  const fit = JSON.parse(term.typed[0]!.slice(3));
  const cell = (column: number, row: number) => {
    const rect = rows()[row]!.getBoundingClientRect();
    return {
      x: rect.left + ((column + 0.5) * rect.width) / fit.cols,
      y: rect.top + rect.height / 2,
    };
  };

  let count = 0;
  const draw = async (data: string) => {
    const end = "ready" + ++count;
    term.screens.get("t1")!({ kind: "data", data: btoa("\x1b[2J\x1b[H" + data + "\r\n" + end) });
    await expect.poll(() => shown(term.host)).toContain(end);
    key().blur();
    term.typed.length = 0;
  };
  const gesture = async (col: number, row: number, kind: "tap" | "hold" | "drag", dy = 0) => {
    const at = cell(col, row);
    if (touch) {
      await device.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
      if (kind === "hold") await new Promise((resolve) => setTimeout(resolve, 620));
      if (kind === "drag") {
        const to = { ...at, y: at.y + dy };
        await device.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [to] });
        // Keep the finger down past the hold threshold after a small movement.
        if (dy === 7) await new Promise((resolve) => setTimeout(resolve, 620));
      }
      await device.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      return;
    }

    const to = kind === "drag" ? cell(18, row) : at;
    await device.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
    const left = { button: "left", clickCount: 1 } as const;
    await device.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      ...left,
      buttons: 1,
      ...at,
    });
    if (kind === "drag") {
      await device.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        ...left,
        buttons: 1,
        ...to,
      });
    }
    await device.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...left, ...to });
  };
  const close = async () => {
    let closeError: unknown;
    try {
      open.mockRestore();
      ask.mockRestore();
      await term.close();
    } catch (error) {
      closeError = error;
    } finally {
      await restore();
    }
    expect(capabilities()).toEqual(before);
    if (closeError) throw closeError;
  };
  const tap = (col: number, row = 0) => gesture(col, row, "tap");
  const select = () => gesture(4, 0, touch ? "hold" : "drag");
  const move = (dy: number) => gesture(4, 6, "drag", dy);
  return { term, ask, open, draw, screen, tap, key, close, select, move, cols: Number(fit.cols) };
}

for (const dy of [7, -55, 55]) {
  test(
    "terminal link touch movement of " + dy + " px neither selects nor opens at 390",
    async () => {
      const one = await linkView(390);
      try {
        await one.draw("\r\n".repeat(6) + osc(linkText));
        await one.move(dy);
        await new Promise(requestAnimationFrame);
        expect(one.screen.querySelector(".xterm-selection > div")).toBeNull();
        expect(one.open).not.toHaveBeenCalled();

        await one.tap(4, 6);
        expect(one.open).toHaveBeenCalledTimes(1);
      } finally {
        await one.close();
      }
    },
  );
}

for (const width of [390, 1400]) {
  test("terminal link opens from the printed OSC 8 address at " + width, async () => {
    const one = await linkView(width);
    try {
      await one.draw(osc(linkText));
      await one.tap(5, width === 390 ? 1 : 0);
      await expect.poll(() => one.open.mock.calls.length).toBe(1);
      expect(one.open).toHaveBeenCalledWith(linkText, "_blank", "noopener,noreferrer");
      expect(one.ask).not.toHaveBeenCalled();

      expect(document.activeElement).not.toBe(one.key());
      expect(one.term.typed).toEqual([]);
    } finally {
      await one.close();
    }
  });

  test("terminal link keeps its OSC target when just one cell wraps at " + width, async () => {
    const one = await linkView(width);
    try {
      const label = "https://other.example.org/".padEnd(one.cols + 1, "z");
      await one.draw(osc(label));
      await one.tap(0, 1);
      expect(one.ask).toHaveBeenCalledWith(expect.stringContaining(linkText));
      expect(one.open).not.toHaveBeenCalled();
    } finally {
      await one.close();
    }
  });

  test("terminal link keeps a balanced path and stops at a hard return at " + width, async () => {
    const one = await linkView(width);
    try {
      const url = "https://example.org/guide_(latest)";
      await one.draw("see (" + url + ").\r\nnext-line");
      await one.tap(10);
      expect(one.open).toHaveBeenCalledWith(url, "_blank", "noopener,noreferrer");
    } finally {
      await one.close();
    }
  });

  test(
    "terminal link reads plain wrapped cells, blocks mouse input and leaves the next tap alone at " +
      width,
    async () => {
      const one = await linkView(width);
      try {
        const url = "http://example.org/docs/" + "x".repeat(one.cols * 2) + "?a=1&b=two";
        await one.draw("\x1b[?1003h\x1b[?1006hsee (" + url + ").");
        await one.tap(12, 2);
        expect(one.open).toHaveBeenCalledWith(url, "_blank", "noopener,noreferrer");
        expect(one.ask).not.toHaveBeenCalled();

        expect(document.activeElement).not.toBe(one.key());
        await new Promise((resolve) => setTimeout(resolve, 230));
        expect(one.term.typed).toEqual([]);

        await one.tap(1);
        await expect.poll(() => document.activeElement === one.key()).toBe(true);
        await expect
          .poll(() => one.term.typed.some((line) => line.includes('"type":"input"')))
          .toBe(true);
        expect(one.open).toHaveBeenCalledTimes(1);
      } finally {
        await one.close();
      }
    },
  );

  test(
    "terminal link checks the displayed host before opening, and refuses other schemes at " + width,
    async () => {
      const one = await linkView(width);
      try {
        const label = "https://other.example.org/" + "b".repeat(81);
        await one.draw(osc(label));
        const row = width === 390 ? 2 : 0;
        await one.tap(6, row);
        expect(one.ask).toHaveBeenCalledWith(expect.stringContaining(linkText));
        expect(one.open).not.toHaveBeenCalled();

        one.ask.mockReturnValue(true);
        await one.tap(6, row);
        expect(one.open).toHaveBeenCalledWith(linkText, "_blank", "noopener,noreferrer");

        await one.draw(osc("example.org/docs"));
        await one.tap(4);
        expect(one.open).toHaveBeenCalledTimes(2);
        await one.draw(osc("Sign in to CLI 2.1.0"));
        await one.tap(3);
        expect(one.open).toHaveBeenCalledTimes(3);

        await one.draw(osc("https://example.org", "file:///not-a-page"));
        await one.tap(4);
        await one.draw("javascript:void(0)");
        await one.tap(3);
        expect(one.open).toHaveBeenCalledTimes(3);
        expect(one.ask).toHaveBeenCalledTimes(2);
      } finally {
        await one.close();
      }
    },
  );

  test("terminal link checks a bare localhost label at " + width, async () => {
    const one = await linkView(width);
    try {
      for (const label of ["localhost:5173", "localhost", "localhost:5173/start"]) {
        await one.draw(osc(label));
        await one.tap(3);
        expect(one.ask).toHaveBeenCalledWith(expect.stringContaining(linkText));
        expect(one.open).not.toHaveBeenCalled();
        one.ask.mockClear();
      }

      const local = "http://localhost:5173/start";
      await one.draw(osc("localhost:5173", local));
      await one.tap(3);
      expect(one.ask).not.toHaveBeenCalled();
      expect(one.open).toHaveBeenCalledWith(local, "_blank", "noopener,noreferrer");
    } finally {
      await one.close();
    }
  });

  test(
    "terminal link mouse drag or touch hold selects instead of opening at " + width,
    async () => {
      const one = await linkView(width);
      const selection = () => one.screen.querySelectorAll(".xterm-selection > div").length;
      try {
        await one.draw(osc(linkText));
        await one.select();
        await expect.poll(selection).toBeGreaterThan(width === 390 ? 1 : 0);

        expect(one.ask).not.toHaveBeenCalled();
        expect(one.open).not.toHaveBeenCalled();
      } finally {
        await one.close();
      }
    },
  );
}
