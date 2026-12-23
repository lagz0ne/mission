import { expect, onTestFinished, test } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser";

import { click, memoryStore, mission, openMission } from "./mission-screen";

const reporter = (project: string, id: string, more: object = {}) => ({
  agent: {
    id,
    title: "Untrusted title",
    status: "idle",
    provider: "claude",
    workspaceId: "w1",
    cwd: "/repo",
    createdAt: "2026-12-11T10:00:00Z",
    updatedAt: "2026-12-11T12:00:00Z",
    labels: { role: "lead", project, mission: "reporter" },
    metadata: { mission: { key: project + "/reporter" } },
    pendingPermissions: [],
    requiresAttention: true,
    ...more,
  },
  project: { projectName: project },
});

const base = {
  missions: [
    mission("app", []),
    { ...mission("demo", []), project: "create" },
    mission("reporter", []),
  ],
  leads: { app: "idle" },
  fill: true,
  timelines: {
    "full-id": [
      {
        seqStart: 1,
        timestamp: "2026-12-11T11:00:00Z",
        item: { type: "assistant_message", text: "Latest **project** update" },
      },
    ],
  },
};

const chat = (element: HTMLElement) =>
  element.querySelector("[data-chat-agent]")?.getAttribute("data-chat-agent");

const row = (element: HTMLElement, project: string) =>
  element.querySelector<HTMLElement>(`[data-project-chat="${project}"] a`);

for (const width of [390, 1280]) {
  test(`Project chat at ${width} launches only on click, keeps the project through a late tag and reuses it`, async () => {
    await browser.viewport(width, 844);
    const screen = await openMission("/m/mission/app#missions", {
      ...base,
      store: memoryStore(),
      reporterRun: async () => ({ code: 0, out: "reporter: lead bogus-id", err: "" }),
    });
    onTestFinished(screen.close);
    const { element, asked, reportersNow, router } = screen;
    await expect.poll(() => row(element, "create")).toBeTruthy();
    expect(asked).toEqual([]);
    expect(element.querySelector('[data-mission="mission/reporter"]')).toBeNull();
    const link = row(element, "create");
    expect(link?.closest("li")?.previousElementSibling).toBeNull();
    await click(link);
    await expect.poll(() => asked).toEqual(["reporter create/reporter"]);
    await expect.poll(() => router.state.location.pathname).toBe("/m/create/reporter");

    await click(row(element, "create"));
    reportersNow([reporter("create", "full-id", { metadata: {} })]);
    await expect.poll(() => element.textContent).toContain("Opening Project chat");
    expect(chat(element)).toBeUndefined();
    reportersNow([reporter("create", "full-id"), reporter("mission", "other")]);
    await expect.poll(() => chat(element)).toBe("full-id");
    expect(row(element, "create")?.getAttribute("aria-current")).toBe("page");
    await expect.poll(() => row(element, "create")?.textContent).toContain("Latest project update");
    expect(row(element, "create")?.querySelector("time")).toBeTruthy();
    await expect
      .poll(() => row(element, "create")?.querySelector('[aria-label="Unread"]'))
      .toBeNull();
    expect(row(element, "mission")?.querySelector('[aria-label="Unread"]')).toBeTruthy();

    await click(row(element, "mission"));
    await expect.poll(() => chat(element)).toBe("other");
    await click(row(element, "create"));
    await expect.poll(() => chat(element)).toBe("full-id");
    expect(asked).toEqual(["reporter create/reporter"]);
  });
}

test("a direct Project chat link only reuses a unique verified lead, never an ambiguous or invalid identity", async () => {
  const one = reporter("create", "full-id", { status: "closed" });
  const screen = await openMission("/m/create/reporter", {
    ...base,
    store: memoryStore(),
    reporters: [one, reporter("create", "old", { archivedAt: "2026-12-12" })],
  });
  onTestFinished(screen.close);
  const { element, asked, reportersNow, follows } = screen;
  await expect.poll(() => chat(element)).toBe("full-id");
  reportersNow([one, reporter("create", "duplicate")]);
  await expect.poll(() => element.textContent).toContain("More than one Project chat");
  expect(chat(element)).toBeUndefined();
  await click(row(element, "create"));

  for (const more of [
    { metadata: { mission: { key: "other/reporter" } } },
    { metadata: { mission: { key: "create/reporter", role: "worker" } } },
    { archivingAt: "now" },
  ]) {
    reportersNow([one]);
    await expect.poll(() => chat(element)).toBe("full-id");

    reportersNow([reporter("create", "wrong", more)]);
    await expect.poll(() => element.textContent).toContain("could not be verified");
    await click(row(element, "create"));
    expect(chat(element)).toBeUndefined();
    expect(element.textContent).toContain("could not be verified");
  }
  reportersNow([reporter("create", "full-id", { metadata: {} })]);
  await expect.poll(() => element.textContent).toContain("Waiting for Project chat metadata");
  await click(row(element, "create"));
  await expect.poll(() => element.textContent).toContain("Opening Project chat");
  reportersNow([one]);
  await expect.poll(() => chat(element)).toBe("full-id");
  expect(asked).toEqual([]);
  expect(follows.some((item) => item.startsWith("wrong "))).toBe(false);
});

test("a passive open never starts a missing chat and an explicit failed launch can retry", async () => {
  const screen = await openMission("/m/create/reporter", {
    ...base,
    store: memoryStore(),
    reporterRun: async () => ({ code: 1, out: "", err: "Reporter refused" }),
  });
  onTestFinished(screen.close);
  const { element, asked } = screen;
  await expect.poll(() => element.textContent).toContain("Open a Project chat");
  expect(asked).toEqual([]);

  await click(row(element, "create"));
  await expect.poll(() => element.textContent).toContain("Reporter refused");
  expect(asked).toEqual(["reporter create/reporter"]);
  expect(chat(element)).toBeUndefined();
});

test("a delayed launch never takes selection back from another project", async () => {
  const pending = Promise.withResolvers<{ code: number; out: string; err: string }>();
  const other = reporter("mission", "other");
  const screen = await openMission("/m/mission/app#missions", {
    ...base,
    store: memoryStore(),
    reporters: [other],
    reporterRun: () => pending.promise,
  });
  onTestFinished(screen.close);
  const { element, asked, reportersNow, router } = screen;
  await expect.poll(() => row(element, "create")).toBeTruthy();
  await click(row(element, "create"));
  await expect.poll(() => asked).toEqual(["reporter create/reporter"]);
  await click(row(element, "mission"));
  await expect.poll(() => chat(element)).toBe("other");

  pending.resolve({ code: 0, out: "other", err: "" });
  reportersNow([other, reporter("create", "full-id")]);
  await expect.poll(() => row(element, "create")?.textContent).toContain("Latest project update");
  expect(chat(element)).toBe("other");
  expect(router.state.location.pathname).toBe("/m/mission/reporter");
  expect(asked).toEqual(["reporter create/reporter"]);
});

test("an archiving workspace blocks its Project chat", async () => {
  const screen = await openMission("/m/create/reporter", {
    ...base,
    store: memoryStore(),
    reporters: [reporter("create", "full-id")],
    spaces: [
      {
        activityAt: "2026-12-11T11:00:00Z",
        scripts: [],
        projectId: "p1",
        projectDisplayName: "create",
        projectKind: "git",
        statusEnteredAt: "2026-12-11T11:00:00Z",
        createdAt: "2026-12-11T11:00:00Z",
        updatedAt: "2026-12-11T11:00:00Z",
        id: "w1",
        name: "reporter",
        projectRootPath: "/repo",
        workspaceDirectory: "/repo",
        workspaceKind: "worktree",
        status: "done",
        archivingAt: "2026-12-12",
      },
    ],
  });
  onTestFinished(screen.close);
  const { element, asked } = screen;

  await expect.poll(() => element.textContent).toContain("could not be verified");
  await click(row(element, "create"));
  expect(chat(element)).toBeUndefined();
  expect(asked).toEqual([]);
});

test("Project chat uses a subtle tint without an icon and keeps the selected mission color in both themes", async () => {
  await browser.viewport(1280, 844);
  const screen = await openMission("/m/mission/app#missions", {
    ...base,
    store: memoryStore(),
    reporters: [reporter("create", "full-id")],
  });
  onTestFinished(screen.close);
  const { element } = screen;
  await expect.poll(() => row(element, "create")).toBeTruthy();

  const background = (selector: string) => {
    const item = element.querySelector(selector);
    if (!item) throw new Error("missing row " + selector);
    return getComputedStyle(item).backgroundColor;
  };
  const pinned = '[data-project-chat="create"]';
  expect(element.querySelector(pinned + " svg")).toBeNull();
  expect(element.querySelector(pinned)?.classList.contains("hover:bg-muted/60")).toBe(true);

  const accent = [];
  for (const dark of [false, true]) {
    element.classList.toggle("dark", dark);
    const active = background('[data-mission="mission/app"]');
    expect(background(pinned)).not.toBe(background('[data-mission="create/demo"]'));
    expect(background(pinned)).not.toBe(active);
    accent.push(active);
  }

  await click(row(element, "create"));
  await expect.poll(() => chat(element)).toBe("full-id");
  for (const dark of [false, true]) {
    element.classList.toggle("dark", dark);
    expect(background(pinned)).toBe(accent[Number(dark)]);
  }
});
