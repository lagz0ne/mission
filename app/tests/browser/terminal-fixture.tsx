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

import { paseo } from "@/paseo";
import { PRIVATE_LOGIN } from "@/paseo/account-contract";
import type { TermInput, TermSeen } from "@/paseo/contract";
import type { Daemon } from "@/paseo/daemon";
import { Permits } from "@/paseo/permits";
import { TerminalScreen, TerminalsScreen } from "@/paseo/terminal-screen";
import { terminalList } from "@/paseo/terminals";
import { termsKit } from "@/terms/terms";

import { fakeLink, joined } from "./paseo-side";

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

export async function setUp(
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
