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
import { loadHosts } from "@/paseo/hosts";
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

const setUp = async () => {
  const calls: string[] = [];
  const down = new Set<string>();

  const fake = fakeLink([], false, {
    call: async (method, args) => {
      calls.push(`${method} ${JSON.stringify(args)}`);

      if (down.has(method)) throw new Error("Paseo is down");

      const answers: Record<string, unknown> = {
        listHosts: {
          self: { serverId: "srv-self", label: "home" },
          hosts: [host("h1", "studio", "ssh://studio", "online", true)],
        },
        addHost: host("h2", null, "ssh://box.example", "connecting", true),
        updateHost: host("h1", "studio", "ssh://studio", "disabled", false),
      };
      return answers[method];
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
  const page = createRoot(element);
  await act(async () =>
    page.render(
      <ScopeProvider scope={live}>
        <HostsSection />
      </ScopeProvider>,
    ),
  );

  return {
    calls,
    down,
    live,
    element,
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
      `${one.getAttribute("data-host")} ${one.querySelector("[data-host-status]")?.textContent}`,
  );

test("the hosts: this Paseo first, then each host with how it is; one added by its connection, turned off, removed", async () => {
  const { calls, live, element, close } = await setUp();

  await live.run(loadHosts, { input: {} });
  await expect.poll(() => rows(element)).toEqual(["h1 online"]);
  expect(element.textContent).toContain("homeThis Paseo");
  expect(element.querySelector("[data-host='h1']")?.textContent).toContain(
    "ssh://studio · Paseo 0.21.0",
  );

  // a host by its connection, no name: it shows as it connects, by where it is; the form empties
  const connection = element.querySelector("input[name='connection']");
  if (!(connection instanceof HTMLInputElement)) throw new Error("no connection box");
  await userEvent.fill(connection, " ssh://box.example ");
  await userEvent.click(element.querySelector("button[type='submit']") ?? element);
  await expect.poll(() => rows(element)).toEqual(["h1 online", "h2 connecting"]);
  expect(calls.filter((one) => one.startsWith("addHost"))).toEqual([
    'addHost [{"connection":"ssh://box.example"}]',
  ]);
  expect(connection.value).toBe("");

  // the switch lets one go: it stays listed, off
  await userEvent.click(element.querySelector("[aria-label='Connect to studio']") ?? element);
  await expect.poll(() => rows(element)).toEqual(["h1 disabled", "h2 connecting"]);
  expect(calls.filter((one) => one.startsWith("updateHost"))).toEqual([
    'updateHost ["h1",{"enabled":false}]',
  ]);

  // remove asks first, then forgets it
  await userEvent.click(
    element.querySelector("[aria-label='Remove ssh://box.example']") ?? element,
  );
  const yes = [...document.querySelectorAll("[role='alertdialog'] button")].find(
    (one) => one.textContent === "Remove",
  );
  if (!(yes instanceof HTMLElement)) throw new Error("no Remove");
  await userEvent.click(yes);
  await expect.poll(() => rows(element)).toEqual(["h1 disabled"]);
  expect(calls.filter((one) => one.startsWith("removeHost"))).toEqual(['removeHost ["h2"]']);

  await close();
});

test("a hosts call that fails says why where it was asked", async () => {
  const { calls, down, live, element, close } = await setUp();

  await live.run(loadHosts, { input: {} });
  await expect.poll(() => rows(element)).toEqual(["h1 online"]);

  // a plain address proves nothing: the server refuses it, and the daemon never sees it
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
    .toBe("Paseo is down");
  expect(connection.value).toBe("ssh://box.example");

  down.add("updateHost");
  await userEvent.click(element.querySelector("[aria-label='Connect to studio']") ?? element);
  await expect
    .poll(() => element.querySelector("[data-host='h1']")?.textContent)
    .toContain("Paseo is down");

  down.add("removeHost");
  down.delete("updateHost");
  await userEvent.click(element.querySelector("[aria-label='Remove studio']") ?? element);
  const yes = [...document.querySelectorAll("[role='alertdialog'] button")].find(
    (one) => one.textContent === "Remove",
  );
  if (!(yes instanceof HTMLElement)) throw new Error("no Remove");
  await userEvent.click(yes);
  await expect
    .poll(() => element.querySelector("[data-host='h1']")?.textContent)
    .toContain("Paseo is down");
  expect(rows(element)).toEqual(["h1 online"]);

  down.add("listHosts");
  await live.run(loadHosts, { input: {} });
  await expect
    .poll(() => element.querySelector(":scope > section > [role='alert']")?.textContent)
    .toBe("Could not read the hosts: Paseo is down");

  await close();
});
