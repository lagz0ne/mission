import { act } from "react";
import { expect, onTestFinished, test } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser/context";

import { leg, mission, openMission } from "./mission-screen";

// A mission's brief draws in place on a phone (the sweep, run 26, brief-commits on a phone: 0.15; mission-row-shift at
// 390x844: the Lead foot and the Mission page fold 72 px down as the brief drew). The tab starts from the page's first
// data, as the app's, and the socket's answer on the workspaces comes late: the brief's first frame has its workspace
// and its road, and from there to settled no part of it moves, none is drawn then gone. Away and back, it draws at once.

/** Two frames: what a change drew is on the page. */
const frames = () =>
  new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

/** A workspace the mission's lead works in, as the daemon lists it: its key in its metadata. */
const space = (slug: string) =>
  JSON.parse(
    JSON.stringify({
      id: "w1",
      projectId: "p1",
      projectDisplayName: "mission",
      projectRootPath: "/repo",
      workspaceDirectory: `/repo/m-${slug}`,
      projectKind: "git",
      workspaceKind: "worktree",
      name: `m-${slug}`,
      title: `m: mission/${slug}`,
      status: "idle",
      branch: `m-${slug}`,
      createdAt: "2026-12-13T08:00:00Z",
      updatedAt: "2026-12-13T09:00:00Z",
      metadata: { mission: { key: `mission/${slug}` } },
    }),
  );

const legs = [
  leg("use", "now"),
  leg("groups", "next"),
  leg("traces", "next"),
  leg("watch", "next"),
  leg("a", "done"),
  leg("b", "done"),
  leg("env", "done"),
  leg("panels", "done"),
  leg("look", "done"),
];

/** The brief's sections, as drawn now. */
const sections = () =>
  [...document.querySelectorAll("[data-brief] > div > section[aria-label]")].map(
    (one) => one.getAttribute("aria-label") ?? "",
  );

/** A node's name in the brief: its label, or its tag and data mark. */
const nameOf = (node: unknown) => {
  if (!(node instanceof Element)) return "";
  const named = node.closest("[aria-label]");
  return `${node.tagName.toLowerCase()} in ${named?.getAttribute("aria-label") ?? "?"}`;
};

test.each([
  ["phone", 414, 896, true],
  ["phone", 390, 844, true],
  ["phone", 390, 844, false],
])(
  "on a %s (%i x %i, a workspace: %s) the brief draws in place: no layout shift in it from its first frame to settled",
  async (_view, width, height, withSpace) => {
    await browser.viewport(width, height);
    // the frame at its new size before anything is watched
    await frames();
    await frames();
    const seen: { value: number; nodes: string[]; moves: string[] }[] = [];
    const keep = (entries: PerformanceEntryList) => {
      for (const one of entries) {
        const sources: unknown = Reflect.get(one, "sources");
        const list: unknown[] = Array.isArray(sources) ? sources : [];
        const inBrief = list.filter((source: unknown) => {
          const node: unknown = Reflect.get(Object(source), "node");
          return node instanceof Element && node.closest("[data-brief-pane]") !== null;
        });
        if (!inBrief.length) continue;
        seen.push({
          value: Number(Reflect.get(one, "value")),
          nodes: inBrief.map((source) => nameOf(Reflect.get(Object(source), "node"))),
          moves: inBrief.map((source) => {
            const was: unknown = Reflect.get(Object(source), "previousRect");
            const now: unknown = Reflect.get(Object(source), "currentRect");
            const at = (rect: unknown) =>
              rect instanceof DOMRectReadOnly
                ? `${Math.round(rect.y)}+${Math.round(rect.height)}`
                : "";
            return `${at(was)} -> ${at(now)}`;
          }),
        });
      }
    };
    const watch = new PerformanceObserver((list) => keep(list.getEntries()));
    watch.observe({ type: "layout-shift" });

    // each section the brief drew, however briefly: one drawn, then gone, is a flash; and what its first frame had
    const drawn = new Set<string>();
    const look = { on: true, first: [""] };
    const each = () => {
      if (!look.on) return;
      if (look.first[0] === "" && document.querySelector("[data-brief]")) look.first = sections();
      for (const one of sections()) drawn.add(one);
      requestAnimationFrame(each);
    };
    requestAnimationFrame(each);

    const slug = "system";
    const spaces = Promise.withResolvers<void>();
    const { element, router, told, close } = await openMission(`/m/mission/${slug}`, {
      missions: [mission(slug, legs), mission("other", legs)],
      spaces: withSpace ? [space(slug)] : [],
      first: true,
      // the socket's answer on the workspaces comes after the brief's first frames, as over a phone's link
      spacesReply: spaces.promise,
      fill: true,
    });
    onTestFinished(close);
    // the facts (how it runs, and the workspace with one) come with the mission: drawn either way (ux-detail)
    const settled = ["Facts", "Road", "Where it works"];
    await expect.poll(sections, { timeout: 10_000 }).toEqual(settled);
    // the late answer came, and lands while the brief is watched
    await expect.poll(() => told.late, { timeout: 10_000 }).toBeGreaterThan(0);
    await frames();
    expect(told.came).toBe(0);
    spaces.resolve();
    await expect.poll(() => told.came).toBeGreaterThan(0);
    // the worktree's row, read with the page
    await expect
      .poll(() => element.querySelector("[aria-label='Where it works']")?.textContent ?? "", {
        timeout: 10_000,
      })
      .toContain("Worktree");
    await frames();
    await frames();
    await act(async () => frames());
    look.on = false;
    keep(watch.takeRecords());
    watch.disconnect();
    const total = seen.reduce((sum, one) => sum + one.value, 0);

    console.info(
      "brief-shift",
      width,
      height,
      withSpace,
      JSON.stringify({ total, seen, drawn: [...drawn], first: look.first, told }),
    );
    expect({
      shift: total < 0.001,
      // a pixel as a face settles is no move
      seen: seen.filter((one) => one.value >= 0.001),
      drawn: [...drawn].sort(),
      // the page read may come a frame later: Where it works lands whole under the road
      first: look.first.filter((one) => one !== "Where it works"),
    }).toEqual({
      shift: true,
      seen: [],
      drawn: [...settled].sort(),
      first: settled.filter((one) => one !== "Where it works"),
    });

    // the workspaces' answer in, another mission's brief draws on its first frame: no wait for them again
    await act(async () =>
      router.navigate({ to: "/m/$project/$slug", params: { project: "mission", slug: "other" } }),
    );
    await frames();
    expect(sections()).toEqual(["Facts", "Road", "Where it works"]);
    // and this one again, its workspace with it
    await act(async () =>
      router.navigate({ to: "/m/$project/$slug", params: { project: "mission", slug } }),
    );
    await frames();
    expect(sections().slice(0, 2)).toEqual(
      ["Facts", "Road"],
    );

    // another screen (the brief gone), then this brief again: drawn at once, the workspaces still held
    await act(async () => router.navigate({ to: "/" }));
    await frames();
    expect(element.querySelector("[data-brief]")).toBeNull();
    await act(async () =>
      router.navigate({ to: "/m/$project/$slug", params: { project: "mission", slug } }),
    );
    await frames();
    expect(sections().slice(0, 2)).toEqual(
      ["Facts", "Road"],
    );
  },
);

test("a brief whose workspaces cannot be read still draws: no blank brief", async () => {
  await browser.viewport(390, 844);
  const { told, close } = await openMission("/m/mission/system", {
    missions: [mission("system", legs)],
    spaces: [space("system")],
    spacesRefused: true,
    fill: true,
  });
  onTestFinished(close);
  await expect.poll(sections, { timeout: 10_000 }).toEqual(["Facts", "Road", "Where it works"]);
  // the read was refused, not just slow
  expect(told.refused).toBeGreaterThan(0);
});

test("another mission's brief never shows the last one's worktree while its own page is read", async () => {
  await browser.viewport(390, 844);
  const gate = { held: Promise.resolve() };
  const { element, router, close } = await openMission("/m/mission/a", {
    missions: [mission("a", legs), mission("b", legs)],
    made: { b: "m-b" },
    pageGate: gate,
    first: true,
    fill: true,
  });
  onTestFinished(close);
  const worktree = () => element.querySelector("[data-worktree]");
  await expect.poll(() => worktree()?.getAttribute("data-worktree")).toBe("mission/a");

  // b's page read waits; each frame from the move on: whose worktree row, and what it says
  const opened = Promise.withResolvers<void>();
  gate.held = opened.promise;
  const rows: string[] = [];
  const look = { on: true };
  const each = () => {
    if (!look.on) return;
    const row = worktree();
    rows.push(row ? `${row.getAttribute("data-worktree")}: ${row.textContent}` : "");
    requestAnimationFrame(each);
  };
  await act(async () =>
    router.navigate({ to: "/m/$project/$slug", params: { project: "mission", slug: "b" } }),
  );
  requestAnimationFrame(each);
  await frames();
  await new Promise((done) => setTimeout(done, 300));
  opened.resolve();
  await expect.poll(() => worktree()?.textContent ?? "").toContain("Made, on m-b");
  look.on = false;

  // nothing of a's (none made: its button) under b: no row, then b's own
  const shown = [...new Set(rows)];
  console.info("brief-shift worktree", JSON.stringify(shown));
  expect(shown.filter((one) => one !== "")).toEqual([
    "mission/b: WorktreeMade, on m-b: the next lead starts there.",
  ]);
});
