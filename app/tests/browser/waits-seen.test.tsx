import { act } from "react";
import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import { answeredAt, leg, mission, openMission } from "./mission-screen";

// What waits on the human shows on the row that leads to it, and in the number of its list (the human, 12-25: "remove
// the screen, keep the numbers on the projects"): an open question of a mission that is not retired, and each agent
// that waits on a permission, whatever kind it is. A doer here and one on a linked host: ask-bar.test.tsx.

const retiredAt = "2026-12-12T10:00:00Z";

const permission = {
  id: "p1",
  provider: "claude",
  name: "Bash",
  kind: "tool",
  title: "Run a command",
  detail: { type: "shell", command: "bun run build" },
};

/** An agent as the daemon lists it. One that waits on a permission has no attention flag, as in Paseo. */
const agent = (id: string, labels: Record<string, string>, waits: boolean) => ({
  agent: {
    id,
    title: `The ${id}`,
    status: "running",
    provider: "claude",
    workspaceId: "w1",
    cwd: "/repo",
    createdAt: "2026-12-11T10:00:00Z",
    updatedAt: "2026-12-11T12:00:00Z",
    requiresAttention: false,
    labels,
    pendingPermissions: waits ? [permission] : [],
  },
  project: { projectName: "mission" },
});

const text = (element: ParentNode, selector: string) =>
  element.querySelector(selector)?.textContent ?? null;

/** The waiting number on the project's head in the missions menu. */
const waiting = (element: ParentNode) =>
  text(element, "[data-group-of='mission'] [data-count='waiting'] > span");

test("a project counts the open questions of its missions: none of a retired one, none answered; a parked one counts", async () => {
  const old = { ...mission("old", [leg("logo", "ask", "Which logo?")]), retired: retiredAt };
  const { element, write, close } = await openMission("/m/mission/app", {
    missions: [
      mission("app", [leg("build", "now")]),
      old,
      // parked: no lead runs, and nothing retired it
      mission("parked", [leg("name", "ask", "Which name?")]),
      mission("calm", [leg("tone", "ask", "Which tone?", { answered: answeredAt })]),
    ],
    leads: { app: "idle" },
  });
  await expect.poll(() => waiting(element), { timeout: 10_000 }).toBe("1");
  const row = (slug: string) => element.querySelector(`[data-mission='mission/${slug}']`);
  expect(row("parked")?.textContent).toContain("waits on you");
  expect(row("calm")?.textContent).not.toContain("waits on you");
  expect(row("old")).toBeNull();

  // a new lead's first line ends the retire: its question waits on the human again
  await act(async () => write.set({ ...old, retired: "" }));
  await expect.poll(() => waiting(element)).toBe("2");

  await act(async () =>
    write.set(mission("parked", [leg("name", "ask", "Which name?", { answered: answeredAt })])),
  );
  await expect.poll(() => waiting(element)).toBe("1");

  await close();
});

test("a retired mission's own page keeps its question to read, and nothing there says it waits on you", async () => {
  const { element, close } = await openMission("/m/mission/old", {
    missions: [
      { ...mission("old", [leg("logo", "ask", "Which logo?")]), retired: retiredAt },
      mission("app", [leg("build", "now")]),
    ],
    leads: { old: "idle", app: "idle" },
    brief: "first",
  });
  const blocker = () => element.querySelector("section[aria-label='Blockers'] [data-ask='logo']");
  await expect.poll(() => blocker()?.textContent, { timeout: 10_000 }).toContain("Which logo?");
  expect(blocker()?.querySelector("[data-ask-leg]")?.className).not.toContain("text-signal-text");

  // over the composer: the question is there to open, not in red; the folded brief counts none
  const chip = element.querySelector("[data-ask-bar] [data-ask='logo'] button");
  expect(chip?.textContent).toContain("logo");
  expect(chip?.textContent).not.toContain("waits on you");
  expect(chip?.querySelector("[data-ask-leg]")?.className).not.toContain("text-signal-text");
  expect(element.querySelector("[data-brief-strip]")).not.toBeNull();
  expect(element.querySelector("[data-strip-asks]")).toBeNull();

  await close();
});

test("a chat with no mission and a scratch chat that wait on a permission: red in the Chats menu, a number on their groups", async () => {
  const rows = (waits: boolean) => [
    agent("plain", {}, waits),
    agent("throwaway", { purpose: "scratch" }, waits),
    agent("quiet", {}, false),
  ];
  const { element, reportersNow, close } = await openMission("/chats", {
    missions: [mission("app", [leg("build", "now")])],
    reporters: rows(true),
  });
  const chat = (id: string) => element.querySelector(`[data-chat='${id}'] [data-agent-state]`);
  await expect
    .poll(() => chat("plain")?.textContent, { timeout: 10_000 })
    .toContain("waits on you");
  expect(chat("plain")?.className).toContain("text-signal-text");
  expect(chat("throwaway")?.textContent).toContain("waits on you");
  expect(chat("quiet")?.textContent).not.toContain("waits on you");
  expect(text(element, "section[aria-label='mission'] [data-wait-count]")).toBe("1waiting");
  expect(text(element, "[data-scratch] [data-wait-count]")).toBe("1waiting");
  // each has its row: no group of others
  expect(element.querySelector("[data-strays]")).toBeNull();

  // answered: the marks go
  await act(async () => reportersNow(rows(false)));
  await expect.poll(() => chat("plain")?.textContent).not.toContain("waits on you");
  expect(element.querySelector("[data-wait-count]")).toBeNull();

  await close();
});

test("a waiting agent with no row of its own has one in Chats while it waits: a sub-agent, a retired mission's doer, a linked host's", async () => {
  const far = { slug: "gone", id: "far-doer", status: "running", created: "2026-12-10T00:00:00Z" };
  const doer = { role: "doer", project: "mission", "paseo.parent-agent-id": "lead-app" };
  const rows = (waits: boolean) => [
    agent("child", { "paseo.parent-agent-id": "plain" }, waits),
    agent("old-doer", { ...doer, mission: "old" }, waits),
    // its mission's row marks it
    agent("app-doer", { ...doer, mission: "app" }, waits),
  ];
  const { element, reportersNow, farAssignedNow, close } = await openMission("/chats", {
    missions: [
      mission("app", [leg("build", "now")]),
      { ...mission("old", [leg("build", "now")]), retired: retiredAt },
    ],
    reporters: rows(true),
    farAssigned: [{ ...far, waits: true }],
  });
  const links = () =>
    [...element.querySelectorAll("[data-strays] a")].map((one) => one.getAttribute("href"));
  await expect
    .poll(links, { timeout: 10_000 })
    .toEqual(["/chats/child", "/chats/old-doer", "/hosts/srv-far/a/far-doer"]);
  expect(text(element, "[data-strays] [data-wait-count]")).toBe("3waiting");

  await act(async () => {
    reportersNow(rows(false));
    farAssignedNow([far]);
  });
  await expect.poll(() => element.querySelector("[data-strays]")).toBeNull();

  await close();
});

test("before Chats is open, its icon on the rail and on the phone's dock says how many wait there, and stays in its place", async () => {
  const far = { slug: "gone", id: "far-doer", status: "running", created: "2026-12-10T00:00:00Z" };
  const doer = { role: "doer", project: "mission", "paseo.parent-agent-id": "lead-app" };
  // one in each kind of group in Chats: a project's (a chat and a doer row), Scratch, Other agents
  const rows = (waits: boolean) => [
    agent("plain", {}, waits),
    agent("throwaway", { purpose: "scratch" }, waits),
    agent("child", { "paseo.parent-agent-id": "plain" }, waits),
    // an active mission's open doer has its own row in its project group now
    agent("app-doer", { ...doer, mission: "app" }, waits),
    agent("reporter", { role: "lead", project: "mission", mission: "reporter" }, waits),
  ];
  const { element, router, reportersNow, farAssignedNow, close } = await openMission("/", {
    missions: [mission("app", [leg("build", "now")])],
    reporters: rows(true),
    farAssigned: [{ ...far, waits: true }],
    fill: true,
    places: true,
  });

  const rail = "nav[aria-label='Places']";
  const dock = "[data-phone-dock]";
  const chats = (at: string) => element.querySelector(`${at} a[href='/chats']`);
  const icon = (at: string) =>
    JSON.stringify(chats(at)?.querySelector("svg")?.getBoundingClientRect());
  const said = () => [rail, dock].map((at) => chats(at)?.getAttribute("aria-label"));
  const marks = () =>
    [...element.querySelectorAll("[data-place-waits]")].map((one) => one.closest("a")?.pathname);

  try {
    await expect.poll(said, { timeout: 10_000 }).toEqual(["Chats, 5 waiting", "Chats, 5 waiting"]);
    expect(marks()).toEqual(["/chats", "/chats"]);

    const seen = async (at: string, width: number) => {
      await page.viewport(width, 800);

      const mark = chats(at)?.querySelector("[data-place-waits]")?.getBoundingClientRect();
      expect(mark?.width).toBe(6);
      return icon(at);
    };
    const onRail = await seen(rail, 1280);
    const onDock = await seen(dock, 390);

    // answered: the marks go, and the icons have not moved
    await act(async () => {
      reportersNow(rows(false));
      farAssignedNow([far]);
    });
    await expect.poll(said).toEqual(["Chats", "Chats"]);
    expect(marks()).toEqual([]);
    expect(icon(dock)).toBe(onDock);
    await page.viewport(1280, 800);
    expect(icon(rail)).toBe(onRail);

    // the number is that of the groups in Chats
    await act(async () => {
      reportersNow(rows(true));
      farAssignedNow([{ ...far, waits: true }]);
    });
    await act(async () => router.history.push("/chats"));
    const counts = () =>
      [...element.querySelectorAll("[data-wait-count] > span")].map((one) =>
        Number(one.textContent),
      );
    await expect.poll(counts, { timeout: 10_000 }).toEqual([1, 2, 2]);
    expect(said()).toEqual(["Chats, 5 waiting", "Chats, 5 waiting"]);
  } finally {
    await close();
    await page.viewport(1024, 768);
  }
});

const reporter = (waits: boolean) => [
  agent("reporter", { role: "lead", project: "mission", mission: "reporter" }, waits),
];

test("a Project chat that waits on a permission: its project's name in red, and one more in the number", async () => {
  const { element, reportersNow, close } = await openMission("/m/mission/app", {
    missions: [mission("app", [leg("build", "now")])],
    leads: { app: "idle" },
    reporters: reporter(true),
  });
  const head = () => element.querySelector("[data-project-chat='mission']");
  await expect.poll(() => waiting(element), { timeout: 10_000 }).toBe("1");
  expect(head()?.getAttribute("aria-label")).toContain("Project chat waits on you");
  expect(head()?.querySelector("[data-chat-waits]")?.className).toContain("text-signal-text");

  await act(async () => reportersNow(reporter(false)));
  await expect.poll(() => waiting(element)).toBe("0");
  expect(head()?.querySelector("[data-chat-waits]")).toBeNull();

  await close();
});

test("folded, the older missions' row says how many of them wait on the human", async () => {
  const quiet = (slug: string, legs: Parameters<typeof mission>[1]) => ({
    ...mission(slug, legs),
    last: "2026-10-01T00:00:00Z",
  });
  const { element, write, close } = await openMission("/m/mission/app", {
    missions: [
      mission("app", [leg("build", "now")]),
      quiet("parked", [leg("name", "ask", "Which name?")]),
      quiet("done", [leg("ship", "done")]),
    ],
    leads: { app: "idle" },
    reporters: reporter(true),
  });
  const older = () => element.querySelector<HTMLElement>("button[aria-label^='Older missions']");
  await expect
    .poll(() => older()?.getAttribute("aria-label"), { timeout: 10_000 })
    .toBe("Older missions, 1 waits on you");
  expect(older()?.querySelector("[data-wait-count]")?.textContent).toBe("1waiting");

  // shown, the project's head under it counts the wait; the row, and the Project chat, are not counted a second time
  const heads = () =>
    [...element.querySelectorAll("[data-project-chat='mission']")].map((head) => [
      /\d+ waits? on you$/.exec(head.getAttribute("aria-label") ?? "")?.[0],
      head.querySelector("[data-chat-waits]") !== null,
    ]);
  expect(heads()).toEqual([["1 waits on you", true]]);
  await act(async () => older()?.click());
  await expect.poll(heads).toEqual([
    ["1 waits on you", true],
    ["1 waits on you", false],
  ]);
  const hide = element.querySelector<HTMLElement>("button[aria-label^='Hide older missions']");
  expect(hide?.getAttribute("aria-label")).toBe("Hide older missions");
  await act(async () => hide?.click());

  await act(async () => write.set(quiet("parked", [leg("name", "done")])));
  await expect.poll(() => older()?.getAttribute("aria-label")).toBe("Older missions");

  await close();
});
