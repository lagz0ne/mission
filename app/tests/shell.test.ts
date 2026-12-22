import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { shell } from "@/shell";

test("pick shows one project, then all again", async () => {
  const frame = shell();
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), frame] })
    .ready;
  expect(live.resolve(frame.project).get()).toBe("all");

  expect(await live.run(frame.pick, { input: "alpha" })).toBe("alpha");
  expect(live.resolve(frame.project).get()).toBe("alpha");

  expect(await live.run(frame.pick, { input: "all" })).toBe("all");
  expect(live.resolve(frame.project).get()).toBe("all");

  await live.close();
});

test("the theme starts dark and flips each time", async () => {
  const frame = shell();
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), frame] })
    .ready;
  expect(live.resolve(frame.dark).get()).toBe(true);

  expect(await live.run(frame.toggleTheme)).toBe(false);
  expect(live.resolve(frame.dark).get()).toBe(false);

  expect(await live.run(frame.toggleTheme)).toBe(true);

  await live.close();
});

test("the tab keeps the theme: a light one comes back light at the next start", async () => {
  const kept = new Map<string, string>();
  const store = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
  const first = shell({ store });
  const tab = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), first] })
    .ready;
  expect(tab.resolve(first.dark).get()).toBe(true);
  expect(await tab.run(first.toggleTheme)).toBe(false);
  expect(kept.get("mission.theme")).toBe("light");
  await tab.close();

  const again = shell({ store });
  const next = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), again] })
    .ready;
  expect(next.resolve(again.dark).get()).toBe(false);
  expect(await next.run(again.keptTheme)).toBe(false);
  expect(await next.run(again.toggleTheme)).toBe(true);
  expect(kept.get("mission.theme")).toBe("dark");
  await next.close();
});

test("a mission is active for 7 days unless the tab kept another; older ones show at a tap", async () => {
  const kept = new Map<string, string>();
  const store = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
  const first = shell({ store });
  const tab = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), first] })
    .ready;
  expect(tab.resolve(first.activeDays).get()).toBe(7);
  expect(await tab.run(first.setActiveDays, { input: 14 })).toBe(14);
  expect(kept.get("mission.activeDays")).toBe("14");
  expect(await tab.run(first.setOlder, { input: true })).toBe(true);
  expect(tab.resolve(first.older).get()).toBe(true);
  await tab.close();

  // the next start reads 14 back; a kept value that is no whole 1 to 365 counts as 7
  const again = shell({ store });
  const next = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), again] })
    .ready;
  expect(next.resolve(again.activeDays).get()).toBe(14);
  expect(next.resolve(again.older).get()).toBe(false);
  kept.set("mission.activeDays", "soon");
  expect(await next.run(again.keptActiveDays)).toBe(7);
  await next.close();
});

test("the palette opens, shuts, and flips on its key", async () => {
  const frame = shell();
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), frame] })
    .ready;
  expect(live.resolve(frame.palette).get()).toBe(false);

  expect(await live.run(frame.setPalette, { input: true })).toBe(true);
  expect(live.resolve(frame.palette).get()).toBe(true);

  expect(await live.run(frame.flipPalette)).toBe(false);
  expect(live.resolve(frame.palette).get()).toBe(false);

  expect(await live.run(frame.flipPalette)).toBe(true);
  expect(await live.run(frame.setPalette, { input: false })).toBe(false);

  await live.close();
});

test("a face for the text and one for code: each loads, shows and is kept; a kept face no longer offered is the default", async () => {
  const kept = new Map<string, string>();
  const store = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
  const first = shell({ store });
  const tab = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), first] })
    .ready;
  expect(tab.resolve(first.textFace).get()).toBe("geist");
  expect(await tab.run(first.keptFaces)).toEqual({ text: "geist", code: "geist-mono" });

  for (const face of ["inter", "plex", "serif", "system", "geist"] as const) {
    expect(await tab.run(first.setTextFace, { input: face })).toBe(face);
  }
  for (const face of ["jetbrains", "fira", "system-mono", "geist-mono"] as const) {
    expect(await tab.run(first.setCodeFace, { input: face })).toBe(face);
  }
  await tab.run(first.setTextFace, { input: "serif" });
  await tab.run(first.setCodeFace, { input: "fira" });
  expect(kept.get("mission.font")).toBe("serif");
  expect(kept.get("mission.mono")).toBe("fira");
  await tab.close();

  const again = shell({ store });
  const next = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), again] })
    .ready;
  expect(await next.run(again.keptFaces)).toEqual({ text: "serif", code: "fira" });
  expect(next.resolve(again.textFace).get()).toBe("serif");
  expect(next.resolve(again.codeFace).get()).toBe("fira");

  kept.set("mission.font", "comic");
  expect(await next.run(again.keptFaces)).toEqual({ text: "geist", code: "fira" });
  await next.close();
});

test("wide, the missions menu is auto at first; open and shut are kept for the next start, auto is not", async () => {
  const kept = new Map<string, string>();
  const store = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
  const first = shell({ store });
  const tab = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), first] })
    .ready;
  expect(tab.resolve(first.menu).get()).toBe("auto");
  expect(await tab.run(first.setMenu, { input: "shut" })).toBe("shut");
  expect(tab.resolve(first.menu).get()).toBe("shut");
  expect(kept.get("mission.menu")).toBe("shut");
  await tab.close();

  const again = shell({ store });
  const next = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), again] })
    .ready;
  expect(next.resolve(again.menu).get()).toBe("shut");
  expect(await next.run(again.setMenu, { input: "open" })).toBe("open");
  expect(kept.get("mission.menu")).toBe("open");
  expect(await next.run(again.keptMenu)).toBe("open");
  expect(next.resolve(again.menu).get()).toBe("open");
  // auto gives the fold back for now; the tab keeps what the person chose
  expect(await next.run(again.setMenu, { input: "auto" })).toBe("auto");
  expect(kept.get("mission.menu")).toBe("open");
  // over (shown just now, over the chat below lg) is kept as open
  expect(await next.run(again.setMenu, { input: "over" })).toBe("over");
  expect(kept.get("mission.menu")).toBe("open");
  // another mission shown: over goes to open
  const shown = { project: "demo", slug: "a", path: "/m/demo/a" };
  expect(await next.run(again.showMission, { input: shown })).toEqual([
    { project: "demo", slug: "a" },
  ]);
  expect(next.resolve(again.menu).get()).toBe("open");
  kept.set("mission.menu", "odd");
  expect(await next.run(again.keptMenu)).toBe("auto");
  await next.close();
});

test("a lead's brief, wide, is folded at first (slice 3); open is kept for the next start", async () => {
  const kept = new Map<string, string>();
  const store = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
  const first = shell({ store });
  const tab = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), first] })
    .ready;
  expect(tab.resolve(first.briefOpen).get()).toBe(false);
  expect(await tab.run(first.keptBrief)).toBe(false);
  expect(await tab.run(first.setBrief, { input: true })).toBe(true);
  expect(kept.get("mission.brief")).toBe("open");
  await tab.close();

  const again = shell({ store });
  const next = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), again] })
    .ready;
  expect(next.resolve(again.briefOpen).get()).toBe(true);
  expect(await next.run(again.setBrief, { input: false })).toBe(false);
  expect(kept.get("mission.brief")).toBe("folded");
  expect(await next.run(again.keptBrief)).toBe(false);
  await next.close();
});

test("a tip shows by its control, and goes", async () => {
  const frame = shell();
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), frame] })
    .ready;

  expect(live.resolve(frame.tip).get()).toBe(null);

  const box = { left: 6, top: 60, right: 42, bottom: 96, width: 36, height: 36 };
  const one = { label: "Settings", keys: "settings", side: "right", instant: false, box };
  expect(await live.run(frame.setTip, { input: one })).toEqual(one);
  expect(live.resolve(frame.tip).get()).toEqual(one);

  expect(await live.run(frame.setTip, { input: null })).toBe(null);
  expect(live.resolve(frame.tip).get()).toBe(null);

  await live.close();
});

test("a pane's width stays between its least and its most; the tab keeps both, and they come back", async () => {
  const kept = new Map<string, string>();
  const store = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
  const frame = shell({ store });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), frame] })
    .ready;

  expect(live.resolve(frame.panes).get()).toEqual({ menu: 320, brief: 448 });
  expect(await live.run(frame.keptPanes)).toEqual({ menu: 320, brief: 448 });

  expect(await live.run(frame.setPane, { input: { pane: "brief", width: 600.4 } })).toEqual({ menu: 320, brief: 600 });
  expect(await live.run(frame.setPane, { input: { pane: "menu", width: 100 } })).toEqual({ menu: 256, brief: 600 });
  expect(await live.run(frame.setPane, { input: { pane: "menu", width: 999 } })).toEqual({ menu: 384, brief: 600 });
  expect(kept.get("mission.panes")).toBe("384 600");

  kept.set("mission.panes", "300 9000");
  expect(await live.run(frame.keptPanes)).toEqual({ menu: 300, brief: 1200 });
  kept.set("mission.panes", "wide");
  expect(await live.run(frame.keptPanes)).toEqual({ menu: 320, brief: 448 });

  await live.close();
});

test("the sheet of all keys opens and shuts", async () => {
  const frame = shell();
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), frame] })
    .ready;

  expect(live.resolve(frame.keySheet).get()).toBe(false);

  expect(await live.run(frame.setKeySheet, { input: true })).toBe(true);
  expect(live.resolve(frame.keySheet).get()).toBe(true);

  await live.close();
});
