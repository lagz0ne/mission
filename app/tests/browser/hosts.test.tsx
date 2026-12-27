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
import { plainRefused } from "@/paseo/host-rule";
import { HostScreen } from "@/paseo/host-screen";
import { addHost, hostList, hostSaw, loadHosts, readHost } from "@/paseo/hosts";
import { HostsSection } from "@/paseo/hosts-screen";

import { fakeLink, joined } from "./paseo-side";

import "@/style.css";

// Settings > Hosts: the daemon's hosts, its own first; one added by its connection shows as it connects; a switch lets
// one go (and connects it again); remove forgets it. Each call that fails says why where it was asked.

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

const setUp = async (answer?: Promise<void>, pending = false) => {
  const calls: string[] = [];
  const down = new Set<string>();
  const replies = new Map<string, Promise<unknown>>();

  const fake = fakeLink([], false, {
    call: async (method, args) => {
      calls.push(`${method} ${JSON.stringify(args)}`);

      if (down.has(method)) {
        throw new Error(method === "addHost" ? "Cannot reach host." : "Paseo is down");
      }

      const answers: Record<string, unknown> = {
        listHosts: {
          self: { serverId: "srv-self", label: "home" },
          hosts: [
            {
              ...host("h1", "studio", "ssh://studio", "online", true),
              serverId: pending ? null : "srv-h1",
            },
          ],
        },
        addHost: host("h2", null, "ssh://box.example", "connecting", true),
        updateHost: host("h1", "studio", "ssh://studio", "disabled", false),
      };
      return replies.get(method) ?? answers[method];
    },
    host: async (server) => {
      calls.push(`host ${server}`);
      if (down.has("host")) throw new Error("Host srv-h1 is offline");

      await answer;
      return onHost;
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
  const settings = createRoute({ getParentRoute: () => root, path: "/", component: HostsSection });
  const hostPage = createRoute({
    getParentRoute: () => root,
    path: "/hosts/$server",
    validateSearch: (search: Record<string, unknown>) =>
      typeof search.registration === "string" ? { registration: search.registration } : {},
    component: () => <HostScreen {...hostPage.useParams()} {...hostPage.useSearch()} />,
  });
  const back = createRoute({
    getParentRoute: () => root,
    path: "/settings",
    component: HostsSection,
  });
  const accounts = createRoute({
    getParentRoute: () => root,
    path: "/accounts",
    component: () => <h1>Accounts</h1>,
  });
  const router = createRouter({
    routeTree: root.addChildren([settings, hostPage, back, accounts]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const page = createRoot(element);
  await act(async () =>
    page.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );

  return {
    calls,
    replies,
    down,
    live,
    element,
    router,
    close: async () => {
      await act(async () => page.unmount());
      element.remove();
      await live.close();
    },
  };
};

const rows = (element: HTMLElement) =>
  [...element.querySelectorAll("[data-host]")].map(
    (one) =>
      `${one.getAttribute("data-host")} ${one.querySelector("[data-host-status]")?.getAttribute("data-host-status")}`,
  );

async function openForm(element: HTMLElement) {
  const summary = element.querySelector("[data-add=host] summary");
  if (!summary) throw new Error("missing Add a server");
  await userEvent.click(summary);
}

test("a linked name shared with home says so in the server list", async () => {
  const { live, element, close } = await setUp();
  try {
    await live.run(loadHosts, { input: {} });
    await expect.poll(() => rows(element)).toEqual(["h1 online"]);
    const list = live.controller(hostList);
    await act(async () => list.set({ ...list.get(), self: "studio" }));
    expect(element.querySelector("[data-host='h1']")?.textContent).toContain(
      "Linked server · Online",
    );
  } finally {
    await close();
  }
});

test("the hosts: this Paseo first, then each host with how it is; one added by its connection, turned off, removed", async () => {
  const { calls, live, element, close } = await setUp();

  await live.run(loadHosts, { input: {} });
  await expect.poll(() => rows(element)).toEqual(["h1 online"]);
  expect(element.textContent).toContain("homeThis server");
  expect(element.querySelector("[data-host='h1']")?.textContent).toContain("Online · Paseo 0.21.0");

  // The server running Mission can be opened, never disconnected or removed.
  const local = element.querySelector<HTMLAnchorElement>("a[href='/hosts/srv-self']")!;
  local.focus();
  await userEvent.keyboard("{Shift>}{F10}{/Shift}");
  await expect
    .poll(() => [...document.querySelectorAll("[role=menuitem]")].map((item) => item.textContent))
    .toEqual(["Open"]);
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => document.querySelector("[role=menu]")).toBeNull();

  // An unnamed host appears while connecting and the form empties.
  await openForm(element);
  const connection = element.querySelector("input[name='connection']");
  if (!(connection instanceof HTMLInputElement)) throw new Error("no connection box");
  await userEvent.fill(connection, " ssh://box.example ");
  await userEvent.click(element.querySelector("button[type='submit']") ?? element);
  await expect.poll(() => rows(element)).toEqual(["h1 online", "h2 connecting"]);
  expect(calls.filter((one) => one.startsWith("addHost"))).toEqual([
    'addHost [{"connection":"ssh://box.example"}]',
  ]);
  expect(connection.value).toBe("");

  const first = element.querySelector<HTMLAnchorElement>("[aria-label='Open studio']");
  expect(first?.getAttribute("aria-keyshortcuts")).toBe("Shift+F10");
  first?.focus();
  await userEvent.keyboard("{Shift>}{F10}{/Shift}");
  const menu = () => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")];
  await expect
    .poll(() => menu().map((item) => item.textContent))
    .toEqual(["Open", "Turn off", "Remove"]);
  await userEvent.click(menu()[1]!);
  // the switch lets one go: it stays listed, off

  await expect.poll(() => rows(element)).toEqual(["h1 disabled", "h2 connecting"]);
  expect(calls.filter((one) => one.startsWith("updateHost"))).toEqual([
    'updateHost ["h1",{"enabled":false}]',
  ]);

  // remove asks first, then forgets it
  const second = element.querySelector<HTMLElement>("[data-host=h2] a")!;
  await act(async () => {
    second.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  });
  await expect.poll(() => menu().at(-1)?.textContent).toBe("Remove");
  await userEvent.click(menu().at(-1)!);
  const yes = [...document.querySelectorAll("[role='alertdialog'] button")].find(
    (one) => one.textContent === "Remove",
  );
  if (!(yes instanceof HTMLElement)) throw new Error("no Remove");
  expect(yes.offsetHeight).toBeGreaterThanOrEqual(44);
  await userEvent.click(yes);
  await expect.poll(() => rows(element)).toEqual(["h1 disabled"]);
  expect(calls.filter((one) => one.startsWith("removeHost"))).toEqual(['removeHost ["h2"]']);

  await close();
});

test("a hosts call that fails says why where it was asked", async () => {
  const { router, calls, down, live, element, close } = await setUp();

  await live.run(loadHosts, { input: {} });
  await expect.poll(() => rows(element)).toEqual(["h1 online"]);

  // a plain address proves nothing: the server refuses it, and the daemon never sees it
  await openForm(element);
  const connection = element.querySelector("input[name='connection']");
  if (!(connection instanceof HTMLInputElement)) throw new Error("no connection box");
  for (const plain of ["box.example:6767", "tcp://box.example:6767", "ws://box.example:6767/ws"]) {
    await userEvent.fill(connection, plain);
    await userEvent.click(element.querySelector("button[type='submit']") ?? element);
    await expect
      .poll(() => element.querySelector("form [role='alert']")?.textContent)
      .toBe(plainRefused);
    expect(connection.value).toBe(plain);
  }
  expect(calls.filter((one) => one.startsWith("addHost"))).toEqual([]);

  down.add("addHost");
  await userEvent.fill(connection, "ssh://box.example");
  await userEvent.click(element.querySelector("button[type='submit']") ?? element);
  await expect
    .poll(() => element.querySelector("form [role='alert']")?.textContent)
    .toBe("Cannot reach the server.");
  expect(connection.value).toBe("ssh://box.example");

  await userEvent.click(element.querySelector("[aria-label='Open studio']")!);
  await expect.poll(() => element.querySelector("[data-host-page]")).toBeTruthy();
  down.add("updateHost");
  await userEvent.click(element.querySelector("[aria-label='Connect to studio']") ?? element);
  await expect
    .poll(() => element.querySelector("[data-host-page]")?.textContent)
    .toContain("Paseo is down");

  down.add("removeHost");
  down.delete("updateHost");
  await userEvent.click(element.querySelector("[aria-label='Remove studio']") ?? element);
  const yes = [...document.querySelectorAll("[role='alertdialog'] button")].find(
    (one) => one.textContent === "Remove",
  );
  if (!(yes instanceof HTMLElement)) throw new Error("no Remove");
  expect(yes.offsetHeight).toBeGreaterThanOrEqual(44);
  await userEvent.click(yes);
  await expect
    .poll(() => element.querySelector("[data-host-page]")?.textContent)
    .toContain("Paseo is down");
  await act(async () => {
    await router.navigate({ to: "/" });
  });
  await expect.poll(() => rows(element)).toEqual(["h1 online"]);

  down.add("listHosts");
  await live.run(loadHosts, { input: {} });
  await expect
    .poll(() => element.querySelector(":scope > section > [role='alert']")?.textContent)
    .toBe("Could not read the servers: Paseo is down");

  await close();
});

test("an online host opens whole: its workspaces and agents, read through the daemon; a host not reached says why", async () => {
  const answer = Promise.withResolvers<void>();
  const { calls, down, live, element, router, close } = await setUp(answer.promise);

  await live.run(loadHosts, { input: {} });
  await expect.poll(() => element.querySelector("[aria-label='Open studio']")).not.toBeNull();
  await userEvent.click(element.querySelector("[aria-label='Open studio']") ?? element);
  await expect.poll(() => router.state.location.pathname).toBe("/hosts/srv-h1");

  await expect.poll(() => calls.includes("host srv-h1")).toBe(true);

  // The watch can answer first. Keep the outlines and do not show zero counts before the read.
  expect(element.querySelector("[data-host-page] [data-loading-row]")).not.toBeNull();
  expect(
    await live.run(hostSaw, { input: { server: "srv-h1", seen: { kind: "all", agents: [] } } }),
  ).toEqual({ kind: "all", agents: 0 });
  expect(element.querySelector("[data-host-workspaces], [data-host-agents]")).toBeNull();

  answer.resolve();
  await expect
    .poll(() => element.querySelector("[data-host-workspaces] li")?.textContent)
    .toBe("sitemain");
  expect(element.querySelector("[data-host-agents] li")?.textContent).toBe("deploy checkrunning");
  expect(element.querySelector("[data-host-page] [data-loading-row]")).toBeNull();
  expect(element.querySelector("h1")?.textContent).toBe("studio");
  expect(element.textContent).toContain("ssh://studio");
  expect(element.querySelector("[aria-label='Connect to studio']")).toBeTruthy();
  expect(element.querySelector("[aria-label='Remove studio']")).toBeTruthy();

  // not reached: it says why, and what it read before stays
  down.add("host");
  expect(await live.run(readHost, { input: { server: "srv-h1" } })).toEqual({
    kind: "failed",
    error: "Host srv-h1 is offline",
  });
  await expect
    .poll(() => element.querySelector("[role=alert]")?.textContent)
    .toBe("Server srv-h1 is offline");
  expect(element.querySelector("[data-host-agents] li")?.textContent).toBe("deploy checkrunning");

  // read again: a host with no agents says so in words; out of reach it says so, and in reach again it does not
  down.delete("host");
  expect(await live.run(readHost, { input: { server: "srv-h1" } })).toEqual({
    kind: "read",
    workspaces: 1,
    agents: 1,
  });
  expect(
    await live.run(hostSaw, { input: { server: "srv-h1", seen: { kind: "all", agents: [] } } }),
  ).toEqual({ kind: "all", agents: 0 });
  await expect
    .poll(() => element.querySelector("[data-host-agents] p")?.textContent)
    .toBe("No agents on this server.");
  expect(element.querySelector("[data-host-agents] ul")?.checkVisibility()).toBe(false);
  expect(await live.run(hostSaw, { input: { server: "srv-h1", seen: { kind: "out" } } })).toEqual({
    kind: "out",
  });
  await expect
    .poll(() => element.querySelector("[role=alert]")?.textContent)
    .toBe("The server is out of reach. This is what it said last.");
  expect(
    await live.run(hostSaw, { input: { server: "srv-h1", seen: { kind: "all", agents: [] } } }),
  ).toEqual({ kind: "all", agents: 0 });
  await expect.poll(() => element.querySelector("[role=alert]")).toBeNull();

  await close();
});

const studioPage = async (pending = false) => {
  const world = await setUp(undefined, pending);
  const { live, element } = world;
  await live.run(loadHosts, { input: {} });
  await expect.poll(() => element.querySelector("[aria-label='Open studio']")).toBeTruthy();

  await userEvent.click(element.querySelector("[aria-label='Open studio']")!);
  await expect.poll(() => element.querySelector("[aria-label='Remove studio']")).toBeTruthy();
  return world;
};

for (const surface of ["menu", "question"]) {
  test.each([false, true])(
    "changing the server behind a registration closes its " + surface + " (pending %s)",
    async (pending) => {
      const { live, element, calls, replies, close } =
        surface === "question" ? await studioPage(pending) : await setUp(undefined, pending);
      try {
        const popup = surface === "question" ? "[role=alertdialog]" : "[role=menu]";
        if (surface === "question") {
          await userEvent.click(element.querySelector("[aria-label='Remove studio']")!);
        } else {
          await live.run(loadHosts, { input: {} });
          await expect.poll(() => element.querySelector("[aria-label='Open studio']")).toBeTruthy();
          element.querySelector<HTMLElement>("[aria-label='Open studio']")!.focus();
          await userEvent.keyboard("{Shift>}{F10}{/Shift}");
        }
        await expect.poll(() => document.querySelector(popup)).toBeTruthy();

        const replacement = {
          ...host("h1", "Garden", "ssh://garden", "online", true),
          serverId: pending ? null : "srv-garden",
        };
        replies.set(
          "listHosts",
          Promise.resolve({ self: { label: "home" }, hosts: [replacement] }),
        );
        await live.run(loadHosts, { input: {} });
        await expect.poll(() => element.textContent).toContain("Garden");
        expect(document.querySelector(popup)).toBeNull();
        expect(calls.some((x) => x.startsWith("removeHost"))).toBe(false);
      } finally {
        await close();
      }
    },
  );
}

test("a server switched off stays off when an older list arrives", async () => {
  const { live, element, calls, replies, close } = await studioPage();
  const answer = Promise.withResolvers<unknown>();
  try {
    replies.set("listHosts", answer.promise);
    const loading = live.run(loadHosts, { input: {} });
    await expect.poll(() => calls.filter((x) => x.startsWith("listHosts")).length).toBe(2);
    const toggle = () => element.querySelector("[aria-label='Connect to studio']");
    await userEvent.click(toggle()!);
    await expect.poll(() => toggle()?.getAttribute("aria-checked")).toBe("false");

    answer.resolve({
      self: { label: "home" },
      hosts: [host("h1", "studio", "ssh://studio", "online", true)],
    });
    await loading;
    expect(live.resolve(hostList).hosts[0]?.enabled).toBe(false);
    expect(live.resolve(hostList).state).toBe("done");
    expect(toggle()?.getAttribute("aria-checked")).toBe("false");
  } finally {
    await close();
  }
});

for (const leave of [true, false]) {
  test(
    "a late removal only returns to Settings from its own server page, leave=" + leave,
    async () => {
      const { live, element, calls, replies, router, close } = await studioPage();
      const answer = Promise.withResolvers<void>();
      try {
        replies.set("removeHost", answer.promise);
        await userEvent.click(element.querySelector("[aria-label='Remove studio']")!);
        const buttons = document.querySelectorAll("[role=alertdialog] button");
        await userEvent.click([...buttons].find((one) => one.textContent === "Remove")!);
        await expect.poll(() => calls.some((one) => one.startsWith("removeHost"))).toBe(true);

        if (leave) await router.navigate({ to: "/accounts" });
        answer.resolve();
        await expect.poll(() => live.resolve(hostList).hosts).toHaveLength(0);
        await expect.poll(() => router.state.status).toBe("idle");
        expect(router.state.location.pathname).toBe(leave ? "/accounts" : "/settings");
      } finally {
        await close();
      }
    },
  );
}

test("adding during the first read keeps this server, the rest of the list and the new server", async () => {
  const { live, replies, calls, close } = await setUp();
  const answer = Promise.withResolvers<unknown>();
  try {
    replies.set("listHosts", answer.promise);
    const loading = live.run(loadHosts, { input: {} });
    await expect.poll(() => calls.some((call) => call.startsWith("listHosts"))).toBe(true);
    await live.run(addHost, { input: { connection: "ssh://box.example", label: "" } });
    expect.soft(live.resolve(hostList).state).not.toBe("done");

    const studio = host("h1", "studio", "ssh://studio", "online", true);
    const added = host("h2", null, "ssh://box.example", "connecting", true);
    const self = { serverId: "srv-self", label: "home" };
    replies.set("listHosts", Promise.resolve({ self, hosts: [studio, added] }));
    answer.resolve({ self, hosts: [studio] });
    await loading;

    const list = live.resolve(hostList);
    expect(list.state).toBe("done");
    expect.soft(list.self).toBe("home");
    expect(list.hosts.map((h) => h.registrationId).sort()).toEqual(["h1", "h2"]);
  } finally {
    await close();
  }
});
