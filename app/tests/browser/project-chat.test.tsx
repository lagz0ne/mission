import { expect, onTestFinished, test } from "vite-plus/test";
import { page as browser, userEvent } from "vite-plus/test/browser";

import { setMenu, setPane } from "@/shell/state";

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
  element.querySelector<HTMLElement>(`a[data-project-chat="${project}"]`);

/** The project's name starts where its missions' names do, 16 px in, and sits level with its +. */
/** A project head's name and the line of its counts, as text. */
function headText(link: Element | null | undefined) {
  return [
    link?.querySelector("span span")?.textContent,
    link?.querySelector("[data-project-counts]")?.textContent,
  ];
}

function expectAligned(link: HTMLElement, header: Element, line: Element, plus: Element) {
  const name = link.firstElementChild?.getBoundingClientRect();
  const counts = link.querySelector("[data-project-counts]")?.getBoundingClientRect();
  const slug = line.querySelector("a")?.getBoundingClientRect();
  if (!name || !counts || !slug) throw new Error("missing project name, counts or mission name");

  const button = plus.getBoundingClientRect();
  expect(name.left - header.getBoundingClientRect().left).toBe(16);
  expect(name.left).toBe(slug.left);
  // its name over its counts, the two in the middle of the row, as its + is
  expect((name.top + counts.bottom) / 2).toBe(button.top + button.height / 2);
}

function expectFits(link: HTMLElement) {
  const header = link.closest("h3");
  if (!header) throw new Error("missing header");
  const plus = header.querySelector("button");
  const line = header.closest("li")?.querySelector("[data-mission]");
  if (!plus || !line) throw new Error("missing header controls or mission line");

  const box = link.getBoundingClientRect();
  // as tall as a mission's line (each without the line under it: a group's last draws none); its name fills it, its
  // line under it too, up to its +
  expect(header.clientHeight).toBe(line.clientHeight);
  expect(box.height).toBe(header.getBoundingClientRect().height);
  expect(box.top).toBe(header.getBoundingClientRect().top);
  expect(box.bottom).toBe(header.getBoundingClientRect().bottom);
  expect(box.right).toBe(plus.getBoundingClientRect().left);

  expectAligned(link, header, line, plus);
}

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
    if (!link) throw new Error("missing category");
    expect(link.closest("[data-project-head]")).toBeTruthy();
    // its name, then its counts under it; no running mark while its chat does not run
    expect(link.querySelector("span span")?.textContent).toBe("create");
    expect(link.querySelector("[data-project-counts]")?.textContent).toBe(
      "1mission0running0waiting",
    );
    expect(link.querySelector("svg")).toBeNull();
    expect(link.getAttribute("aria-label")).toBe(
      "Project chat for create, Project chat is idle, 1 mission",
    );
    expect(element.querySelector("ul [data-project-chat]")).toBeNull();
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
    expect(getComputedStyle(row(element, "create") ?? element).textDecorationLine).toBe("none");
    expect(headText(row(element, "create"))[0]).toBe("create");
    expect(row(element, "create")?.querySelector("time")).toBeNull();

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
  await pending.promise;
  expect(chat(element)).toBe("other");
  expect(router.state.location.pathname).toBe("/m/mission/reporter");
  await click(row(element, "create"));
  await expect.poll(() => chat(element)).toBe("full-id");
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

test("the category keeps its tint and the selected mission color in both themes", async () => {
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
  const pinned = '[data-group-of="create"] [data-project-head]';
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

for (const width of [390, 1280]) {
  test(`Project header at ${width} reserves hold and drag for their own actions, Enter opens the folded project`, async () => {
    await browser.viewport(width, 844);
    const screen = await openMission("/m/mission/app#missions", {
      ...base,
      store: memoryStore(),
      reporterRun: async () => ({ code: 1, out: "", err: "test refusal" }),
    });
    onTestFinished(screen.close);
    const { element, asked, router } = screen;
    await expect.poll(() => row(element, "create")).toBeTruthy();
    const link = row(element, "create");
    if (!link) throw new Error("missing project");

    screen.tab.run(setMenu, { input: "open" });
    await expect.poll(() => link.checkVisibility()).toBe(true);
    await expect.poll(() => link.getBoundingClientRect().height).toBe(65);
    expectFits(link);
    if (width === 1280) {
      await userEvent.hover(link);
      expect(link.matches(":hover")).toBe(true);
      expect(getComputedStyle(link).textDecorationLine).toBe("none");
    }

    const transfer = new DataTransfer();
    link.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }));
    expect(transfer.getData("application/x-mission-project")).toBe("create");
    link.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: transfer }));
    await click(link);
    expect(router.state.location.pathname).toBe("/m/mission/app");
    expect(asked).toEqual([]);

    const touch = new Touch({ identifier: 1, target: link, clientX: 50, clientY: 120 });
    link.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
    if (width === 390) {
      link.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [touch] }));
    } else {
      link.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 50,
          clientY: 120,
        }),
      );
    }
    const action = () =>
      document.querySelector<HTMLElement>('[role="menu"][aria-label="create"] [role="menuitem"]');
    await expect.poll(() => action()?.textContent).toBe("Collapse");
    if (width === 390) {
      link.dispatchEvent(new TouchEvent("touchend", { bubbles: true, changedTouches: [touch] }));
    }
    await click(link);
    await click(action());
    await expect.poll(() => link.getAttribute("aria-expanded")).toBe("false");
    await expect.poll(action).toBeNull();
    expect(link.querySelector("[data-count='missions'] span")?.textContent).toBe("1");
    expect(asked).toEqual([]);
    expect(router.state.location.pathname).toBe("/m/mission/app");

    link.focus();
    expect(document.activeElement).toBe(link);
    expect(getComputedStyle(link).textDecorationLine).toBe("none");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => asked).toEqual(["reporter create/reporter"]);
    await expect.poll(() => router.state.location.pathname).toBe("/m/create/reporter");
    expect(row(element, "create")?.getAttribute("aria-expanded")).toBe("false");
  });
}

test("the older section opens the same verified project, including projects only in older missions", async () => {
  const older = { ...mission("old", []), last: "2024-01-01T00:00:00Z" };
  const screen = await openMission("/m/mission/app#missions", {
    ...base,
    store: memoryStore(),
    missions: [...base.missions, older, { ...older, project: "past" }],
    reporters: [reporter("mission", "other"), reporter("past", "full-id")],
  });
  onTestFinished(screen.close);
  const { element, asked } = screen;
  const more = () => element.querySelector<HTMLElement>('[aria-label="Older missions"]');
  await expect.poll(more).toBeTruthy();
  await click(more());
  await expect.poll(() => row(element, "past")).toBeTruthy();
  await click(row(element, "past"));
  await expect.poll(() => chat(element)).toBe("full-id");

  const links = element.querySelectorAll<HTMLElement>('a[data-project-chat="mission"]');
  expect(links.length).toBe(2);
  await click(links[1]);
  await expect.poll(() => chat(element)).toBe("other");
  expect(asked).toEqual([]);
});

for (const width of [320, 1400]) {
  test(`the waiting count fits a narrow menu at ${width}px`, async () => {
    await browser.viewport(width, 844);
    const project = "a-project-with-a-very-long-name-which-will-truncate";
    const waiting = Array.from({ length: 12 }, (_, i) => ({
      ...mission("demo" + i, []),
      project,
      state: "ask" as const,
    }));

    const screen = await openMission("/m/mission/app#missions", {
      ...base,
      store: memoryStore(),
      missions: [...base.missions, ...waiting],
      reporters: [reporter(project, "full-id", { status: "running" })],
    });
    onTestFinished(screen.close);

    screen.tab.run(setMenu, { input: "open" });
    if (width === 1400) screen.tab.run(setPane, { input: { pane: "menu", width: 256 } });

    const link = () => row(screen.element, project);
    await expect
      .poll(() => link()?.closest("nav")?.getBoundingClientRect().width)
      .toBe(width === 320 ? 264 : 256);

    const anchor = link();
    const counts = anchor?.querySelector("[data-project-counts]");
    const mark = anchor?.querySelector("[data-chat-dot]");
    if (!anchor || !counts || !mark) throw new Error("missing project row");

    await expect.poll(() => counts.textContent).toBe("12missions0running12waiting");
    expect(counts.scrollWidth).toBeLessThanOrEqual(counts.clientWidth);

    await expect.poll(() => anchor.getBoundingClientRect().height).toBe(65);
    expect(mark.getBoundingClientRect().width).toBe(20);
    expect(screen.asked).toEqual([]);
  });
}

test.each(["/m/create/reporter", "/m/mission/app"])(
  "a slow first timeline at %s waits at the foot of its column",
  async (path) => {
    const reply = Promise.withResolvers<void>();
    const screen = await openMission(path, {
      ...base,
      store: memoryStore(),
      reporters: [reporter("create", "full-id")],
      timelines: { ...base.timelines, "lead-app": base.timelines["full-id"] },
      timelineLate: reply.promise,
    });
    onTestFinished(async () => {
      reply.resolve();
      await screen.close();
    });

    // The route may still be importing the chat. Start observing the wait at its first read.
    await expect.poll(() => screen.timelineReads.length).toBeGreaterThan(0);
    const column = () => screen.element.querySelector("[data-chat-column]");
    const shapes = () => column()?.querySelector('[data-loading="chat"]');
    await expect.poll(() => shapes()?.checkVisibility({ visibilityProperty: true })).toBe(true);
    expect(column()?.querySelectorAll("[role=status]")).toHaveLength(1);

    const box = column();
    const shape = shapes();
    if (!box || !shape) throw Error("missing chat");
    expect(box.getBoundingClientRect().bottom - shape.getBoundingClientRect().bottom).toBeLessThan(
      46,
    );

    reply.resolve();
    await expect.poll(() => column()?.textContent).toContain("Latest project update");
    expect(shapes()).toBeNull();
  },
);
