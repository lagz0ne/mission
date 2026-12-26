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
import { userEvent } from "vite-plus/test/browser/context";

import { paseo } from "@/paseo";
import type { Told } from "@/paseo/bridge.server";
import type { Daemon } from "@/paseo/daemon";
import { chatOnHost } from "@/paseo/far-homes";
import { attach, say } from "@/paseo/feed";
import { HostChat } from "@/paseo/host-chat";
import { HostScreen } from "@/paseo/host-screen";
import { loadHosts, readHost } from "@/paseo/hosts";

import { fakeLink, joined } from "./paseo-side";

import "@/style.css";

// A chat with an agent on another host: its row on the host's page opens it; its lines are read and followed, the
// human's message sent and its permits answered, through Mission's daemon routed to that host (each call names the
// host's server id). The host's watch keeps its agents live while a page of it shows.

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

const host = (
  id: string,
  label: string | null,
  target: string,
  status: string,
  enabled: boolean,
) => ({
  registrationId: id,
  serverId: `srv-${id}`,
  label,
  source: { id: "owner", key: "k" },
  metadata: {},
  enabled,
  status,
  targetDescription: target,
  lastOnlineAt: null,
  nextRetryAt: null,
  error: null,
  version: "0.21.0",
});

/** What host "srv-h1" has: one workspace and one agent, as its daemon lists them. */
const onHost = JSON.parse(
  JSON.stringify({
    spaces: [
      {
        id: "rw1",
        projectDisplayName: "site",
        name: "site",
        title: null,
        workspaceKind: "directory",
        workspaceDirectory: "/srv/site",
        projectRootPath: "/srv/site",
        status: "idle",
        branch: "main",
        labels: [],
        metadata: {},
        createdAt: "2026-12-14T08:00:00Z",
        updatedAt: "2026-12-14T08:00:00Z",
      },
    ],
    entries: [
      {
        agent: {
          id: "ra1",
          title: "deploy check",
          status: "running",
          provider: "claude",
          workspaceId: "rw1",
          cwd: "/srv/site",
          createdAt: "2026-12-14T08:00:00Z",
          updatedAt: "2026-12-14T08:00:00Z",
          requiresAttention: false,
          labels: {},
          pendingPermissions: [],
        },
        project: { projectName: "site" },
      },
    ],
  }),
);

/** The agent's newest items, as its host's daemon gives them. */
const page = JSON.parse(
  JSON.stringify({
    entries: [
      {
        seqStart: 1,
        timestamp: "2025-01-02T01:00:00+03:00",
        item: { type: "user_message", text: "Check it", messageId: "u1" },
      },
      {
        seqStart: 2,
        timestamp: "2025-01-02T01:01:00+03:00",
        item: { type: "assistant_message", text: "All green." },
      },
    ],
    endCursor: { epoch: "e1", seq: 2 },
    hasOlder: false,
  }),
);

/** A permission the host's agent waits on. */
const ask = {
  id: "p1",
  provider: "claude",
  name: "Bash",
  kind: "tool",
  title: "Run a command",
  detail: { type: "shell", command: "make deploy" },
};

const setUp = async (direct = false) => {
  // each call the link got, with the host it named (none: this daemon)
  const calls: string[] = [];
  // the host's watch, while a page of it shows
  const watching: ((told: Told) => void)[] = [];
  const fake = fakeLink([], false, {
    call: async (method, args, server) => {
      if (server !== undefined) {
        calls.push(`${method} ${server} ${args.length}`);
        // a message through Paseo's own call: what it does to a running turn
        const options = args[2];
        if (method === "sendAgentMessage" && typeof options === "object" && options !== null) {
          const behavior =
            "activeTurnBehavior" in options ? String(options.activeTurnBehavior) : "none";
          calls.push(`message ${String(args[0])} ${server} ${behavior}: ${String(args[1])}`);
        }
        return undefined;
      }

      calls.push(method);
      return {
        self: { serverId: "srv-self", label: "home" },
        hosts: [host("h1", "studio", "ssh://studio", "online", true)],
      };
    },
    host: async () => onHost,
    timeline: async (agent, _limit, _after, _before, server) => {
      calls.push(`timeline ${agent} ${server}`);
      return page;
    },
    follow: (agent, _listener, server) => {
      calls.push(`follow ${agent} ${server}`);
      return () => undefined;
    },
    send: async (agent, text, server) => {
      calls.push(`send ${agent} ${server}: ${text}`);
    },
    permit: async (agent, request, answer, server) => {
      calls.push(`permit ${agent} ${server} ${request} ${JSON.stringify(answer)}`);
    },
    watchHost: (server, listener) => {
      calls.push(`watch ${server}`);
      watching.push(listener);
      return () => void watching.splice(watching.indexOf(listener) >>> 0, 1);
    },
  });
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });

  const element = document.createElement("div");
  document.body.append(element);
  const root = createRootRoute();
  const hostPage = createRoute({
    getParentRoute: () => root,
    path: "/hosts/$server",
    component: () => <HostScreen {...hostPage.useParams()} />,
  });
  const hostChat = createRoute({
    getParentRoute: () => root,
    path: "/hosts/$server/a/$agent",
    // the route's loader (src/routes.tsx): the host is set for the agent before its chat reads
    loader: ({ params }) => live.run(chatOnHost, { input: params }),
    component: () => <HostChat {...hostChat.useParams()} />,
  });
  const router = createRouter({
    routeTree: root.addChildren([hostPage, hostChat]),
    history: createMemoryHistory({
      initialEntries: [direct ? "/hosts/srv-h1/a/ra1" : "/hosts/srv-h1"],
    }),
  });
  const view = createRoot(element);
  await act(async () =>
    view.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );
  await live.run(loadHosts, { input: {} });
  if (!direct) await live.run(readHost, { input: { server: "srv-h1" } });

  return {
    calls,
    live,
    element,
    router,
    tell: (told: Told) => watching.forEach((listener) => listener(told)),
    close: async () => {
      await act(async () => view.unmount());
      element.remove();
      await live.close();
    },
  };
};

/** The host's agent as its watch tells it, with what it waits on. */
const agentWith = (status: string, pendingPermissions: object[]) => ({
  ...onHost.entries[0],
  agent: { ...onHost.entries[0].agent, status, pendingPermissions },
});

test("a host's agent opens as a chat: its lines and its stream come from that host, and a message goes there", async () => {
  const { calls, live, element, router, close } = await setUp();

  // the agent's row opens its chat, under the host's name
  await expect.poll(() => element.querySelector("[data-host-agents] a")).not.toBeNull();
  await userEvent.click(element.querySelector("[data-host-agents] a") ?? element);
  await expect.poll(() => router.state.location.pathname).toBe("/hosts/srv-h1/a/ra1");
  await expect.poll(() => element.textContent).toContain("studiodeploy check");

  // its lines, read and followed on the host
  await expect.poll(() => element.textContent).toContain("All green.");
  expect(element.querySelector("[data-chat-time]")?.textContent).toBe(
    new Intl.DateTimeFormat([], { timeStyle: "short" }).format(new Date("2025-01-01T22:00:00Z")),
  );
  expect(calls).toContain("timeline ra1 srv-h1");
  await expect.poll(() => calls).toContain("follow ra1 srv-h1");

  // the human's message goes to the host; the agent runs there, so it steers its turn (a plain send interrupts it)
  expect(await live.run(say, { input: { agent: "ra1", text: "Ship it" } })).toEqual({
    kind: "sent",
  });
  expect(calls).toContain("message ra1 srv-h1 steer: Ship it");
  expect(calls).not.toContain("send ra1 srv-h1: Ship it");

  // with a picture, Paseo's own call takes it: that call goes to the host too
  await live.run(attach, {
    input: {
      agent: "ra1",
      files: [new File([new Uint8Array([1, 2])], "a.png", { type: "image/png" })],
    },
  });
  expect(await live.run(say, { input: { agent: "ra1", text: "This one" } })).toEqual({
    kind: "sent",
  });
  expect(calls).toContain("sendAgentMessage srv-h1 3");

  await close();
});

test("a linked chat tracks the turn, queues on that host and clears Working without moving the box", async () => {
  const { calls, element, router, tell, close } = await setUp();
  try {
    await router.navigate({
      to: "/hosts/$server/a/$agent",
      params: { server: "srv-h1", agent: "ra1" },
    });
    await expect.poll(() => element.textContent).toContain("All green.");
    const startedAt = new Date(Date.now() - 75_000).toISOString();
    const current = agentWith("running", []);

    current.agent.activeTurn = { turnId: "t1", startedAt };
    tell({ kind: "upsert", entry: current });
    const progress = () => element.querySelector("[data-working]");
    await expect.poll(() => progress()?.textContent).toMatch(/^Working1m /);

    const field = element.querySelector("textarea");
    const queue = element.querySelector<HTMLButtonElement>('button[name="queue"]');
    if (!field || !queue) throw new Error("Missing chat controls");
    field.value = "Next step";
    await act(async () => field.form?.requestSubmit(queue));
    await expect.poll(() => calls).toContain("message ra1 srv-h1 queue: Next step");

    await expect.poll(() => element.querySelector('[aria-label="Stop"]')).toBeTruthy();
    const top = field.getBoundingClientRect().top;
    tell({ kind: "upsert", entry: agentWith("idle", []) });
    await expect.poll(progress).toBeNull();
    expect(element.querySelector('[aria-label="Stop"]')).toBeNull();
    expect(field.getBoundingClientRect().top).toBe(top);

    tell({ kind: "upsert", entry: current });
    await expect.poll(progress).toBeTruthy();
    tell({ kind: "reach", reach: "out" });
    await expect.poll(progress).toBeNull();
    expect(element.querySelector('[aria-label="Stop"]')).toBeNull();
  } finally {
    await close();
  }
});

test("a host's agent's permits show in its chat as the host's watch tells them, and the answer goes to that host", async () => {
  const { calls, element, router, tell, close } = await setUp();

  // the host's page watches its agents: a change shows in its list
  await expect.poll(() => calls).toContain("watch srv-h1");
  tell({ kind: "reach", reach: "on" });
  tell({ kind: "upsert", entry: agentWith("idle", []) });
  await expect
    .poll(() => element.querySelector("[data-host-agents] li")?.textContent)
    .toBe("deploy checkidle");

  await router.navigate({
    to: "/hosts/$server/a/$agent",
    params: { server: "srv-h1", agent: "ra1" },
  });
  await expect.poll(() => element.textContent).toContain("All green.");

  // it asks: the permit shows, and Allow goes to the host
  tell({ kind: "all", entries: [agentWith("running", [ask])] });
  await expect.poll(() => element.querySelector("[data-permit='p1']")).not.toBeNull();
  await userEvent.click(
    [...element.querySelectorAll("[data-permit='p1'] button")].find(
      (one) => one.textContent === "Allow",
    ) ?? element,
  );
  await expect.poll(() => calls).toContain('permit ra1 srv-h1 p1 {"behavior":"allow"}');

  // on the host's page its row says so while it waits
  await router.navigate({ to: "/hosts/$server", params: { server: "srv-h1" } });
  const listed = () => element.querySelector("[data-host-agents] li")?.textContent;
  await expect.poll(listed).toBe("deploy checkwaits on you");
  tell({ kind: "upsert", entry: agentWith("running", []) });
  await expect.poll(listed).toBe("deploy checkrunning");
  await router.navigate({
    to: "/hosts/$server/a/$agent",
    params: { server: "srv-h1", agent: "ra1" },
  });

  // answered: it waits on nothing; then it goes; out of reach, the page says so and keeps what it had
  tell({ kind: "upsert", entry: agentWith("running", []) });
  await expect.poll(() => element.querySelector("[data-permit='p1']")).toBeNull();
  tell({ kind: "remove", id: "ra1" });
  await router.navigate({ to: "/hosts/$server", params: { server: "srv-h1" } });
  await expect.poll(() => element.querySelectorAll("[data-host-agents] li").length).toBe(0);
  tell({ kind: "reach", reach: "out" });
  await expect
    .poll(() => element.querySelector("[role=alert]")?.textContent)
    .toBe("The server is out of reach. This is what it said last.");

  await close();
});

test("a Host page whose host goes out of reach watches it again after a pause", async () => {
  // bugee xr2 item 21: the Host page watched once; a route that dropped left it on its last word
  const { calls, tell, close } = await setUp();

  const watched = () => calls.filter((one) => one === "watch srv-h1").length;
  await expect.poll(watched).toBe(1);
  act(() => tell({ kind: "reach", reach: "out" }));
  await expect.poll(watched, { timeout: 5_000 }).toBe(2);
  await close();
});

test("a direct chat opens on its host before the workspace arrives without a conflict warning", async () => {
  const { calls, live, element, close } = await setUp(true);
  try {
    await expect.poll(() => element.textContent).toContain("All green.");
    expect(calls).toContain("timeline ra1 srv-h1");
    expect(element.textContent).not.toContain("Another server uses this agent ID");

    await live.run(readHost, { input: { server: "srv-h1" } });
    await expect.poll(() => element.textContent).toContain("studiodeploy check");
    expect(element.textContent).not.toContain("Another server uses this agent ID");
  } finally {
    await close();
  }
});
