import { act } from "react";
import { afterEach, expect, test } from "vite-plus/test";
import { page as browser, userEvent } from "vite-plus/test/browser/context";

import { leg, mission, openMission } from "./mission-screen";

// Q84 B: open doers live among the chats of their project, newest first. A doer row keeps its mission key above the
// short work title, then its own state, age and linked host. Only "Waiting for you" is red; several idle doers of one
// mission fold to one "2 idle" row and open to the choice. All fixtures here are synthetic.

const menuSel = "nav[aria-label='Chats menu']";

/** The ignored, private folder under the worktree where the proof captures go; a fresh run names its own. */
const shotDir = import.meta.env.VITE_DOERS_SHOTS ?? "../../.tinker/doers-in-list/shots";

const chat = (
  id: string,
  title: string,
  project: string,
  at = "2026-12-29T20:00:00Z",
) => ({
  agent: {
    id,
    title,
    status: "idle",
    provider: "claude",
    workspaceId: "w1",
    cwd: "/repo",
    createdAt: at,
    updatedAt: at,
    labels: {},
  },
  project: { projectName: project },
});

const says = (text: string) => [
  { seqStart: 1, timestamp: "2026-12-29T20:00:00Z", item: { type: "assistant_message", text } },
];

const links = (element: ParentNode) =>
  [...element.querySelectorAll<HTMLAnchorElement>(`${menuSel} a[data-doer]`)];

const doerRow = (element: ParentNode, id: string, server = "") =>
  element.querySelector<HTMLAnchorElement>(
    `${menuSel} [data-doer='${id}'][data-doer-server='${server}']`,
  );

afterEach(() => browser.viewport(414, 896));

test("doers mix newest first with the project's ordinary chats and open their own chat, here or on a linked host", async () => {
  await browser.viewport(1440, 900);
  const { element, router, close } = await openMission("/chats", {
    missions: [
      mission("app", [leg("build", "now", "Build the doers list")]),
      mission("far", [leg("review", "now", "Review linked work")]),
    ],
    reporters: [
      chat("chat-new", "Fix the docs", "mission", "2026-12-29T22:00:00Z"),
      chat("chat-old", "Old notes", "mission", "2026-12-29T20:00:00Z"),
      chat("create-one", "Try the cards", "create", "2026-12-29T21:00:00Z"),
    ],
    assigned: [
      { slug: "app", id: "local-doer", status: "running", created: "2026-12-29T21:00:00Z" },
      // A closed copy left here by a move is not a second row and does not take the linked host's chat.
      { slug: "far", id: "far-doer", status: "closed", created: "2026-12-29T19:00:00Z" },
    ],
    farAssigned: [
      { slug: "far", id: "far-doer", status: "idle", created: "2026-12-29T23:00:00Z" },
    ],
    timelines: { "local-doer": says("Local doer chat") },
    farTimelines: { "far-doer": says("Far doer chat") },
  });
  try {
    await expect.poll(() => links(element).length, { timeout: 10_000 }).toBe(2);

    // Within mission: far-doer 23:00, chat-new 22:00, local-doer 21:00, chat-old 20:00; create keeps its own group.
    const mixed = [
      ...element.querySelectorAll(
        `${menuSel} section[aria-label='mission'] [data-chat], ${menuSel} section[aria-label='mission'] [data-doer]`,
      ),
    ].map((one) => one.getAttribute("data-chat") ?? one.getAttribute("data-doer"));
    expect(mixed).toEqual(["far-doer", "chat-new", "local-doer", "chat-old"]);
    expect(
      [...element.querySelectorAll(`${menuSel} section[aria-label='create'] [data-chat]`)].map(
        (one) => one.getAttribute("data-chat"),
      ),
    ).toEqual(["create-one"]);

    const local = doerRow(element, "local-doer");
    const far = doerRow(element, "far-doer", "srv-far");
    if (!local || !far) throw new Error("missing doer rows");
    expect(local.getAttribute("href")).toBe("/chats/local-doer");
    expect(local.textContent).toContain("mission/app");
    expect(local.textContent).toContain("Build the doers list");
    expect(local.textContent).toContain("Working");
    expect(local.querySelector("time")).toBeTruthy();
    expect(far.getAttribute("href")).toBe("/hosts/srv-far/a/far-doer");
    expect(far.textContent).toContain("mission/far");
    expect(far.textContent).toContain("Review linked work");
    expect(far.textContent).toContain("Waiting for the lead");
    expect(far.querySelector("[data-doer-host]")?.textContent).toContain("far");
    expect(far.textContent).not.toContain("Waiting for you");
    expect(element.querySelectorAll(`${menuSel} [data-doer='far-doer']`)).toHaveLength(1);

    await userEvent.click(far);
    await expect.poll(() => router.state.location.pathname).toBe("/hosts/srv-far/a/far-doer");
    await expect
      .poll(() => element.querySelector("[data-chat-agent='far-doer']")?.textContent ?? "")
      .toContain("Far doer chat");

    await router.navigate({ to: "/chats" });
    await expect.poll(() => links(element).length).toBe(2);
    const again = doerRow(element, "local-doer");
    if (!again) throw new Error("local doer row gone");
    await userEvent.click(again);
    await expect.poll(() => router.state.location.pathname).toBe("/chats/local-doer");
    await expect
      .poll(() => element.querySelector("[data-chat-agent='local-doer']")?.textContent ?? "")
      .toContain("Local doer chat");
  } finally {
    await close();
  }
});

test("doer states change live: only Waiting for you is red, Waiting for the lead is distinct, and routes stay by server and id", async () => {
  await browser.viewport(1280, 800);
  const created = { wait: "2026-12-29T22:00:00Z", idle: "2026-12-29T21:00:00Z" };
  const rows = (wait: { status: string; waits?: boolean } = { status: "running", waits: true }) => [
    { slug: "app", id: "wait-one", status: wait.status, created: created.wait, waits: wait.waits },
    { slug: "app", id: "idle-one", status: "idle", created: created.idle },
  ];
  const { element, assignedNow, close } = await openMission("/chats", {
    missions: [mission("app", [leg("build", "now", "Ship the doer list")])],
    assigned: rows(),
  });
  try {
    await expect.poll(() => links(element).length, { timeout: 10_000 }).toBe(2);
    const waitingRow = doerRow(element, "wait-one");
    const idleRow = doerRow(element, "idle-one");
    if (!waitingRow || !idleRow) throw new Error("missing doer rows");
    const waitingState = waitingRow.querySelector<HTMLElement>("[data-doer-state-label]");
    const idleState = idleRow.querySelector<HTMLElement>("[data-doer-state-label]");
    if (!waitingState || !idleState) throw new Error("missing states");

    expect(waitingState.textContent).toBe("Waiting for you");
    expect(waitingState.className).toContain("text-signal-text");
    expect(idleState.textContent).toBe("Waiting for the lead");
    expect(idleState.className).toContain("text-muted-foreground");
    expect(idleState.className).not.toContain("text-signal-text");
    expect(getComputedStyle(waitingState).color).not.toBe(getComputedStyle(idleState).color);
    expect(waitingRow.getAttribute("href")).toBe("/chats/wait-one");
    expect(idleRow.getAttribute("href")).toBe("/chats/idle-one");

    // No permission now: at work, amber, not red.
    await act(async () => assignedNow(rows({ status: "running" })));
    await expect.poll(() => waitingRow.querySelector("[data-doer-state-label]")?.textContent).toBe("Working");
    const working = waitingRow.querySelector<HTMLElement>("[data-doer-state-label]")!;
    expect(working.className).toContain("text-working");
    expect(working.className).not.toContain("text-signal-text");

    // An error is marked by its icon and word, not the red reserved for Waiting for you.
    await act(async () => assignedNow(rows({ status: "error" })));
    await expect.poll(() => waitingRow.querySelector("[data-doer-state-label]")?.textContent).toBe("Error");
    expect(
      waitingRow.querySelector<HTMLElement>("[data-doer-state-label]")!.className,
    ).not.toContain("text-signal-text");

    // Back to a permission; the list order changes, but both rows keep their own destinations and no duplicate.
    await act(async () =>
      assignedNow([
        { slug: "app", id: "idle-one", status: "idle", created: "2026-12-29T23:00:00Z" },
        { slug: "app", id: "wait-one", status: "running", created: created.wait, waits: true },
      ]),
    );
    await expect.poll(() => waitingRow.querySelector("[data-doer-state-label]")?.textContent).toBe("Waiting for you");
    expect(links(element).map((one) => one.getAttribute("href"))).toEqual([
      "/chats/idle-one",
      "/chats/wait-one",
    ]);
    expect(doerRow(element, "wait-one")?.getAttribute("href")).toBe("/chats/wait-one");
    expect(doerRow(element, "idle-one")?.getAttribute("href")).toBe("/chats/idle-one");
    expect(element.querySelectorAll(`${menuSel} [data-doer]`)).toHaveLength(2);
  } finally {
    await close();
  }
});

const requireOne = <T extends Element>(one: T | null, what: string): T => {
  if (!one) throw new Error(`missing ${what}`);

  return one;
};

const checkFolded = (
  element: ParentNode,
  group: HTMLElement,
  toggle: HTMLButtonElement,
) => {
  expect(links(element)).toHaveLength(0);

  expect(group.textContent).toContain("mission/app");
  expect(group.textContent).toContain("Build the doer list");
  expect(group.textContent).toContain("2 idle");
  expect(group.textContent?.match(/2 idle/g)).toHaveLength(1);
  expect(group.textContent).not.toMatch(/\bIdle\b/);
  expect(group.textContent).not.toContain("Waiting for the lead");

  expect(group.querySelector("[data-doer-host]")?.textContent).toContain("far");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
};

test("several idle doers of one mission fold to one 2 idle row and expand to choose one", async () => {
  await browser.viewport(1280, 800);
  const { element, router, close } = await openMission("/chats", {
    missions: [mission("app", [leg("build", "now", "Build the doer list")])],
    reporters: [chat("notes", "Old notes", "mission", "2026-12-29T19:30:00Z")],
    farAssigned: [
      { slug: "app", id: "idle-a", status: "idle", created: "2026-12-29T21:00:00Z" },
      { slug: "app", id: "idle-b", status: "idle", created: "2026-12-29T22:00:00Z" },
    ],
    timelines: {},
    farTimelines: { "idle-a": says("Idle A chat"), "idle-b": says("Idle B chat") },
  });
  try {
    const group = () =>
      element.querySelector<HTMLElement>(`${menuSel} [data-doer-group='mission/app']`);
    await expect.poll(() => group(), { timeout: 10_000 }).toBeTruthy();
    const folded = requireOne(group(), "folded idle group");
    const toggle = requireOne(
      folded.querySelector<HTMLButtonElement>("[data-doer-toggle]"),
      "idle group toggle",
    );
    checkFolded(element, folded, toggle);

    await userEvent.click(toggle);
    await expect.poll(() => links(element).length).toBe(2);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const a = requireOne(doerRow(element, "idle-a", "srv-far"), "idle-a");
    const b = requireOne(doerRow(element, "idle-b", "srv-far"), "idle-b");
    expect(a.getAttribute("href")).toBe("/hosts/srv-far/a/idle-a");
    expect(b.getAttribute("href")).toBe("/hosts/srv-far/a/idle-b");
    for (const row of [a, b]) {
      expect(row.textContent).toContain("Waiting for the lead");
      expect(row.textContent).not.toContain("Waiting for you");
      expect(row.querySelector("[data-doer-host]")?.textContent).toContain("far");
    }

    await userEvent.click(b);
    await expect.poll(() => router.state.location.pathname).toBe("/hosts/srv-far/a/idle-b");
    await expect
      .poll(() => element.querySelector("[data-chat-agent='idle-b']")?.textContent ?? "")
      .toContain("Idle B chat");
  } finally {
    await close();
  }
});

test("an open idle group follows live reorder and removal by server and id, with no duplicate or misrouted row", async () => {
  await browser.viewport(1280, 800);
  const { element, router, farAssignedNow, close } = await openMission("/chats", {
    missions: [mission("app", [leg("build", "now", "Build the doer list")])],
    farAssigned: [
      { slug: "app", id: "idle-a", status: "idle", created: "2026-12-29T21:00:00Z" },
      { slug: "app", id: "idle-b", status: "idle", created: "2026-12-29T22:00:00Z" },
    ],
    timelines: {},
    farTimelines: { "idle-a": says("Idle A chat") },
  });
  try {
    const group = () => element.querySelector<HTMLElement>(`${menuSel} [data-doer-group='mission/app']`);
    await expect.poll(() => group(), { timeout: 10_000 }).toBeTruthy();
    await userEvent.click(group()!.querySelector<HTMLButtonElement>("[data-doer-toggle]")!);
    await expect.poll(() => links(element).length).toBe(2);

    // Their order changes while open: still two distinct identities, same links, no duplicates.
    await act(async () =>
      farAssignedNow([
        { slug: "app", id: "idle-b", status: "idle", created: "2026-12-29T23:00:00Z" },
        { slug: "app", id: "idle-a", status: "idle", created: "2026-12-29T21:00:00Z" },
      ]),
    );
    await expect.poll(() => links(element).length).toBe(2);
    expect(links(element).map((one) => one.getAttribute("href"))).toEqual([
      "/hosts/srv-far/a/idle-b",
      "/hosts/srv-far/a/idle-a",
    ]);

    // One is removed: the group becomes a single direct row, the remaining chat still opens on its host.
    await act(async () =>
      farAssignedNow([
        { slug: "app", id: "idle-a", status: "idle", created: "2026-12-29T21:00:00Z" },
      ]),
    );
    await expect.poll(() => group()).toBeNull();
    await expect.poll(() => links(element).length).toBe(1);
    const left = doerRow(element, "idle-a", "srv-far");
    if (!left) throw new Error("remaining doer missing");
    expect(left.getAttribute("href")).toBe("/hosts/srv-far/a/idle-a");
    expect(element.querySelectorAll(`${menuSel} [data-doer='idle-a']`)).toHaveLength(1);
    await userEvent.click(left);
    await expect.poll(() => router.state.location.pathname).toBe("/hosts/srv-far/a/idle-a");
    await expect
      .poll(() => element.querySelector("[data-chat-agent='idle-a']")?.textContent ?? "")
      .toContain("Idle A chat");
  } finally {
    await close();
  }
});

test("real Chats rows fit at 320, 390 and desktop in both themes, and capture the folded and expanded idle choice", async () => {
  const { element, close } = await openMission("/chats", {
    missions: [
      mission("app", [leg("build", "now", "Build the doers list")]),
      mission("beta", [leg("check", "now", "Check the phone layout")]),
      mission("gamma", [leg("review", "now", "Review linked work")]),
    ],
    reporters: [
      chat("note", "What changed today", "mission", "2026-12-29T23:05:00Z"),
      chat("create-one", "Try the cards", "create", "2026-12-29T23:04:00Z"),
    ],
    assigned: [
      { slug: "beta", id: "beta-idle", status: "idle", created: "2026-12-29T23:10:00Z" },
    ],
    farAssigned: [
      {
        slug: "app",
        id: "app-wait",
        status: "running",
        created: "2026-12-29T23:20:00Z",
        waits: true,
      },
      { slug: "gamma", id: "gamma-a", status: "idle", created: "2026-12-29T23:15:00Z" },
      { slug: "gamma", id: "gamma-b", status: "idle", created: "2026-12-29T23:12:00Z" },
    ],
  });
  try {
    await expect.poll(() => links(element).length, { timeout: 10_000 }).toBe(2);
    const group = () =>
      element.querySelector<HTMLElement>(`${menuSel} [data-doer-group='mission/gamma']`);
    await expect.poll(() => group()).toBeTruthy();

    const check = (width: number) => {
      const menu = element.querySelector<HTMLElement>(menuSel);
      if (!menu) throw new Error("missing chats menu");

      expect(menu.getBoundingClientRect().right).toBeLessThanOrEqual(width + 0.5);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
      for (const row of element.querySelectorAll<HTMLElement>(
        `${menuSel} [data-doer], ${menuSel} [data-doer-toggle]`,
      )) {
        const rect = row.getBoundingClientRect();
        expect(rect.left).toBeGreaterThanOrEqual(0);
        expect(rect.right).toBeLessThanOrEqual(width + 0.5);
        expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1);
      }

      for (const state of element.querySelectorAll<HTMLElement>("[data-doer-state-label]")) {
        expect(state.scrollWidth).toBeLessThanOrEqual(state.clientWidth + 1);
      }
    };

    for (const theme of ["light", "dark"] as const) {
      document.documentElement.classList.toggle("dark", theme === "dark");
      for (const [width, height, label] of [
        [320, 800, "phone"],
        [390, 844, "phone"],
        [1440, 900, "desktop"],
      ] as const) {
        await browser.viewport(width, height);
        check(width);
        if (import.meta.env.VITE_SHOT) {
          await browser.screenshot({
            path: `${shotDir}/${label}-${width}-${theme}-folded.png`,
          });
        }
      }
    }

    // The folded idle group opens to its two choices; both rows still fit, and the buttons stay usable.
    await userEvent.click(group()!.querySelector<HTMLButtonElement>("[data-doer-toggle]")!);
    await expect.poll(() => links(element).length).toBe(4);
    for (const theme of ["light", "dark"] as const) {
      document.documentElement.classList.toggle("dark", theme === "dark");
      for (const [width, height, label] of [
        [320, 800, "phone"],
        [390, 844, "phone"],
        [1440, 900, "desktop"],
      ] as const) {
        await browser.viewport(width, height);
        check(width);
        if (import.meta.env.VITE_SHOT) {
          await browser.screenshot({
            path: `${shotDir}/${label}-${width}-${theme}-expanded.png`,
          });
        }
      }
    }
  } finally {
    document.documentElement.classList.remove("dark");
    await close();
  }
});
