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
import type { Daemon } from "@/paseo/daemon";
import { say } from "@/paseo/feed";
import { HostChat } from "@/paseo/host-chat";
import { HostScreen } from "@/paseo/host-screen";
import { chatOnHost, loadHosts, readHost } from "@/paseo/hosts";

import { fakeLink, joined } from "./paseo-side";

import "@/style.css";

// A chat with an agent on another host: its row on the host's page opens it; its lines are read and followed, and the
// human's message sent, through Mission's daemon routed to that host (each call names the host's server id).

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
      { seqStart: 1, timestamp: "t1", item: { type: "user_message", text: "Check it", messageId: "u1" } },
      { seqStart: 2, timestamp: "t2", item: { type: "assistant_message", text: "All green." } },
    ],
    endCursor: { epoch: "e1", seq: 2 },
    hasOlder: false,
  }),
);

test("a host's agent opens as a chat: its lines and its stream come from that host, and a message goes there", async () => {
  // each call the link got, with the host it named (none: this daemon)
  const calls: string[] = [];
  const fake = fakeLink([], false, {
    call: async (method) => {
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
    history: createMemoryHistory({ initialEntries: ["/hosts/srv-h1"] }),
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
  await live.run(readHost, { input: { server: "srv-h1" } });

  // the agent's row opens its chat, under the host's name
  await expect.poll(() => element.querySelector("[data-host-agents] a")).not.toBeNull();
  await userEvent.click(element.querySelector("[data-host-agents] a") ?? element);
  await expect.poll(() => router.state.location.pathname).toBe("/hosts/srv-h1/a/ra1");
  await expect.poll(() => element.textContent).toContain("studiodeploy check");

  // its lines, read and followed on the host
  await expect.poll(() => element.textContent).toContain("All green.");
  expect(calls).toContain("timeline ra1 srv-h1");
  await expect.poll(() => calls).toContain("follow ra1 srv-h1");

  // the human's message goes to the host
  expect(await live.run(say, { input: { agent: "ra1", text: "Ship it" } })).toEqual({ kind: "sent" });
  expect(calls).toContain("send ra1 srv-h1: Ship it");

  await act(async () => view.unmount());
  element.remove();
  await live.close();
});
