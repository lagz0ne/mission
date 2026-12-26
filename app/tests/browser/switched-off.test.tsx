import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { Scope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import { farReach } from "@/paseo/far";
import { HostScreen } from "@/paseo/host-screen";
import { loadHosts } from "@/paseo/hosts";
import { HostsSection } from "@/paseo/hosts-screen";
import { ServerField } from "@/paseo/server-field";
import { loadAll } from "@/terms/terms";

import { leg, mission, openMission } from "./mission-screen";

// A linked server that was switched off for good (the config's host entry says the day): its missions, its chats and
// its own page say so in one sentence, and nothing asks it for anything. Its missions stay in the lists, and wait on
// nobody. The server's half, which refuses each call to it: tests/switched-off.test.ts.

const sentence = "This server was switched off on Jan 31, 2027.";

/** The host as the server lists it, switched off, and one that is on. */
const listed = [
  { serverId: "srv-far", label: "far", status: "disabled", enabled: false },
  { serverId: "srv-two", label: "two", status: "online", enabled: true },
].map((one) => ({
  ...one,
  registrationId: one.serverId,
  source: { id: "owner", key: "k" },
  metadata: {},
  targetDescription: `ssh://${one.label}`,
  lastOnlineAt: null,
  nextRetryAt: null,
  error: null,
  version: "0.21.0",
}));

const said = (element: ParentNode) =>
  [...element.querySelectorAll("[data-switched-off]")].map((one) => one.textContent);

/** A mission whose ledger names the linked host as its lead's. */
const onFar = (slug: string, legs: Parameters<typeof mission>[1]) => ({
  ...mission(slug, legs),
  host: "far",
});

/** A tab with that host switched off, and one mission on it that asks; one more asks here. */
const open = async (path: string, off = "2027-01-31") => {
  const opened = await openMission(path, {
    missions: [
      onFar("gone", [leg("logo", "ask", "Which logo?")]),
      mission("app", [leg("name", "ask", "Which name?")]),
    ],
    leads: { app: "idle" },
    farLeads: {},
    ...(off ? { farOff: off } : {}),
    onHosts: { "srv-far": { spaces: [], entries: [] } },
    calls: { listHosts: () => ({ self: { serverId: "srv-self", label: "home" }, hosts: listed }) },
  });
  onTestFinished(() => opened.close());
  return opened;
};

/** One screen of its own, on the tab's scope. */
const draw = async (scope: Scope.Handle, screen: ReactNode) => {
  const element = document.createElement("div");
  document.body.append(element);

  const view = createRoot(element);
  const router = createRouter({
    routeTree: createRootRoute({ component: () => screen }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await act(async () =>
    view.render(
      <ScopeProvider scope={scope}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );

  onTestFinished(async () => {
    await act(async () => view.unmount());
    element.remove();
  });
  return element;
};

test("its mission says it was switched off, once, and keeps its road and its question", async () => {
  const { element, follows, watches } = await open("/m/mission/gone");

  await expect.poll(() => said(element), { timeout: 10_000 }).toEqual([sentence]);
  expect(element.querySelector("[data-ask='logo']")?.textContent).toContain("Which logo?");
  // it waits for its next lead, not on the human
  expect(element.querySelector("[data-ask-leg]")?.className).not.toContain("text-signal-text");
  // the header has no word of its own on a lead that is not known
  expect(element.querySelector("[data-admin-lead]")?.textContent).not.toContain("not known");
  expect([...follows, ...watches].filter((one) => one.includes("srv-far"))).toEqual([]);
});

test("on a phone the sentence lies under the mission's actions, not behind them", async () => {
  await page.viewport(390, 844);
  const { element } = await open("/m/mission/gone");
  const at = (selector: string) => element.querySelector(selector)?.getBoundingClientRect();
  await expect.poll(() => at("[data-switched-off]"), { timeout: 10_000 }).toBeDefined();
  await expect.poll(() => at("[data-admin-lead] button")).toBeDefined();

  const actions = at("[data-admin-lead] button");
  expect(at("[data-switched-off]")?.top).toBeGreaterThanOrEqual(actions?.bottom ?? Infinity);
});

test("its mission's menu says it in place of a lead that is not known, and starts none", async () => {
  const { element } = await open("/m/mission/gone");
  const actions = () => element.querySelector<HTMLElement>("[data-admin-lead] button");

  await expect.poll(actions, { timeout: 10_000 }).not.toBeNull();
  await act(async () => actions()?.click());
  await expect.poll(() => document.querySelector("[data-admin-word]")?.textContent).toBe(sentence);
  const items = [...document.querySelectorAll("[role='menuitem']")].map((one) => one.textContent);
  expect(items).not.toContain("Start a lead");
});

test("its mission stays in the list, calm: it is in no number, and its row names the server as off", async () => {
  const { element } = await open("/m/mission/app");

  const row = (slug: string) => element.querySelector(`[data-mission='mission/${slug}']`);
  const waiting = () =>
    element.querySelector("[data-group-of='mission'] [data-count='waiting'] > span")?.textContent;
  await expect
    .poll(() => row("gone")?.querySelector("[data-lead-host]")?.textContent, { timeout: 10_000 })
    .toBe("lead on far · off");

  // the one that asks here still counts
  await expect.poll(waiting).toBe("1");
  expect(row("app")?.textContent).toContain("waits on you");
  expect(row("gone")?.textContent).not.toContain("waits on you");
  expect(row("gone")?.querySelector(".text-signal-text")).toBeNull();

  // its question's dot on the road is not red either
  const dot = (slug: string) => {
    const icon = row(slug)?.querySelector("[data-leg-icon='ask']");
    return icon ? getComputedStyle(icon).backgroundColor : "none";
  };
  expect(dot("gone")).not.toBe(dot("app"));
});

test("the same mission waits on the human while its server is only out of reach", async () => {
  const { element } = await open("/m/mission/app", "");
  const waiting = () =>
    element.querySelector("[data-group-of='mission'] [data-count='waiting'] > span")?.textContent;
  await expect.poll(waiting, { timeout: 10_000 }).toBe("2");
  expect(said(element)).toEqual([]);
});

test("an old link to a chat there opens and says it: no lines, no box, and nothing is read", async () => {
  const { element, follows, watches, timelineReads } = await open("/hosts/srv-far/a/ra1");
  await expect.poll(() => said(element), { timeout: 10_000 }).toEqual([sentence]);
  expect(element.querySelector("textarea")).toBeNull();
  expect(element.querySelector("[data-chat-scroll]")).toBeNull();
  expect([follows, watches, timelineReads]).toEqual([[], [], []]);
});

test("a chat that is open when the word comes gives way to it: no box to send from", async () => {
  const { element, server } = await open("/hosts/srv-far/a/ra1", "");
  await expect.poll(() => element.querySelector("textarea"), { timeout: 10_000 }).not.toBeNull();
  expect(said(element)).toEqual([]);

  const hosts = server.controller(farReach);
  await act(async () =>
    hosts.set({ far: { server: "srv-far", listed: true, reach: "out", off: "2027-01-31" } }),
  );
  await expect.poll(() => said(element)).toEqual([sentence]);
  expect(element.querySelector("textarea")).toBeNull();
});

test("the terminals are read from the servers that are on", async () => {
  const { tab, routed } = await open("/");
  await tab.run(loadHosts, { input: {} });
  await tab.run(loadAll, { input: {} });
  expect(routed.filter((one) => one.startsWith("listTerminals")).sort()).toEqual([
    "listTerminals home",
    "listTerminals srv-two",
  ]);
});

test("its own page says it, with no list and no watch", async () => {
  const { tab, watches } = await open("/");
  await tab.run(loadHosts, { input: {} });

  const drawn = await draw(tab, <HostScreen server="srv-far" />);
  await expect.poll(() => said(drawn), { timeout: 10_000 }).toEqual([sentence]);
  expect(drawn.textContent).toContain("far");
  expect(drawn.querySelector("[data-host-agents], [role='alert']")).toBeNull();
  expect(watches).toEqual([]);
});

test("Settings says it on the server's row, and the switch cannot connect it again", async () => {
  const { tab } = await open("/");
  await tab.run(loadHosts, { input: {} });

  const drawn = await draw(tab, <HostsSection />);
  await expect
    .poll(() => drawn.querySelector("[data-host='srv-far'] [data-host-status]")?.textContent)
    .toContain("Off");
  expect(drawn.querySelector("[data-host] [role=switch]")).toBeNull();
  const detail = await draw(tab, <HostScreen server="srv-far" />);
  expect(detail.textContent).toContain(sentence);
  const turn = detail.querySelector("[aria-label='Connect to far']");
  expect(turn).not.toBeNull();
  expect(turn?.getAttribute("aria-disabled") ?? turn?.getAttribute("disabled")).not.toBeNull();

  const other = await draw(tab, <HostScreen server="srv-two" />);
  expect(other.querySelector("[aria-label='Connect to two']")?.hasAttribute("aria-disabled")).toBe(
    false,
  );
});

test("a new mission or terminal does not offer it", async () => {
  const { tab } = await open("/");
  await tab.run(loadHosts, { input: {} });
  const drawn = await draw(tab, <ServerField initial="" />);
  await expect.poll(() => drawn.querySelector("option")).not.toBeNull();
  await expect
    .poll(() => [...drawn.querySelectorAll("option")].map((one) => one.value))
    .toEqual(["", "srv-two"]);
});
