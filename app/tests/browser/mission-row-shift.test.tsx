import { act } from "react";
import { expect, test } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser/context";

import type { Mission } from "@/board/contract";

import { leg, mission, openMission } from "./mission-screen";

// The missions menu draws in place (mission/bugee, 12-15: on a phone a row not drawn yet held 81 px, a drawn one 65). A
// row is drawn only near the view (content-visibility), and holds a guessed height until then; a guess taller than the
// row moves every row under it as the rows draw. So every row the menu can draw is the guess's height: a lead at work,
// one that waits, none; the marks of a long run and the main checkout; an ask with more waiting; a long slug; no focus;
// a long road; a long line; on a phone and on a desktop, before and after the last row scrolls into view.

/** A mission with this focus: its leg, its line, how many more wait. */
const focused = (one: Mission, leg: string, text: string, more = 0): Mission => ({
  ...one,
  focus: { leg, text, more },
});

/** The row's shape, by its place: what its mission is (its lead comes from `leads`). */
const shapeOf = (at: number, slug: string): Mission =>
  [
    focused(mission(slug, [leg("build", "now")]), "build", "works on the build"),
    focused(mission(slug, [leg("build", "now")]), "build", "waits for its turn"),
    focused(mission(slug, [leg("build", "done")]), "build", "built"),
    {
      ...focused(mission(slug, [leg("build", "now")]), "build", "a long run"),
      long: true,
      main: true,
    },
    focused(
      mission(slug, [leg("build", "done"), leg("check", "ask", "which way?")]),
      "check",
      "which way?",
      3,
    ),
    focused(
      mission(`${slug}-a-mission-slug-long-enough-to-run-past-the-room-a-menu-line-has-for-it`, [
        leg("build", "now"),
      ]),
      "build",
      "works",
    ),
    focused(mission(slug, [leg("build", "now")]), "", ""),
    focused(mission(slug, [leg("build", "now")]), "build", ""),
    focused(
      mission(
        slug,
        Array.from({ length: 20 }, (_, at) =>
          leg(`leg${at}`, at < 15 ? "done" : at === 15 ? "now" : "next"),
        ),
      ),
      "leg15",
      "a long road",
    ),
    focused(
      mission(slug, [leg("build", "now")]),
      "a-long-leg-name",
      "a focus line long enough to run past the room the menu gives it, and on, and on, and on",
    ),
  ][at % 10] ?? mission(slug, []);

/** Four of each shape, in turn; each first one's lead at work, each second's waiting. */
const missions = Array.from({ length: 40 }, (_, at) => shapeOf(at, `m${at}`));

const leads = Object.fromEntries(
  missions.flatMap((one, at) =>
    at % 10 === 0 ? [[one.slug, "running"]] : at % 10 === 1 ? [[one.slug, "idle"]] : [],
  ),
);

/** Two frames: what a change drew is on the page. */
const frames = () =>
  new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

/**
 * The menu at rest: no line coming, going or moving (auto-animate's fades and glides, menu-groups.tsx), only the
 * leads' turning rings (infinite). A line on its way out stays in the list as a copy, out of flow, with the height it
 * read on its way in (under its group's entering scale(0.98)): read then, a row is a copy a pixel or more short.
 */
const still = (menu: Element | null) =>
  (menu?.getAnimations({ subtree: true }) ?? []).filter(
    (one) => one.playState !== "finished" && one.effect?.getComputedTiming().endTime !== Infinity,
  ).length;

/** A row's height but the line under it, as laid out (a phone's menu is drawn scaled as it slides). */
const heightOf = (one: Element) =>
  one instanceof HTMLElement
    ? one.offsetHeight - Number.parseFloat(getComputedStyle(one).borderBottomWidth)
    : -1;

test.each([
  ["phone", 390, 844],
  ["desktop below lg", 1024, 768],
  ["desktop", 1440, 900],
])(
  "on a %s the missions menu draws in place: no layout shift as its rows draw; every row the height a row not drawn yet holds, before and after it scrolls into view",
  async (view, width, height) => {
    await browser.viewport(width, height);
    // a line's held menu (row-menu.tsx) is lazy: loaded late (on a loaded box its chunk can come after the leads' dots,
    // full checks 12-16), each line draws anew and the old one fades out as a copy, which "held" then read (61 to 63)
    await import("@/board/row-menu");
    // what moved, from before the menu's first frame
    const seen: number[] = [];
    const keep = (entries: PerformanceEntryList) => {
      for (const one of entries) {
        // the menu's own: a shift elsewhere on the screen (the brief) is not its rows'
        const sources: unknown = Reflect.get(one, "sources");
        const menu = Array.isArray(sources)
          ? sources.some((source: unknown) => {
              const node: unknown = Reflect.get(Object(source), "node");
              return (
                node instanceof Element && node.closest("[aria-label='Missions menu']") !== null
              );
            })
          : false;
        if (menu) seen.push(Number(Reflect.get(one, "value")));
      }
    };
    const watch = new PerformanceObserver((list) => keep(list.getEntries()));
    watch.observe({ type: "layout-shift" });

    // a mission with no lead open: the menu is a column beside its chat on a desktop. The tab keeps its state in its
    // own store: the files a worker runs one after another share localStorage, and one that leaves the menu kept shut
    // (keys-typing folds it with Ctrl+B) folds this one away on a desktop, each row 0 px tall (full checks 12-16: held
    // -1, drawn -1)
    const own = new Map<string, string>();
    const store = {
      getItem: (key: string) => own.get(key) ?? null,
      setItem: (key: string, value: string) => void own.set(key, value),
    };
    const { element, close } = await openMission("/m/mission/m2", { missions, leads, store });
    const rows = () => [
      ...element.querySelectorAll("[aria-label='Missions menu'] li[data-mission]"),
    ];
    await expect.poll(() => rows().length, { timeout: 10_000 }).toBe(40);
    // the leads at work (their key's tone, mission-row.tsx LeadName)
    await expect
      .poll(() => element.querySelectorAll("[data-lead='running']").length, {
        timeout: 10_000,
      })
      .toBe(4);
    await frames();
    await frames();
    const menu = element.querySelector("[aria-label='Missions menu']");
    const compact = menu?.querySelector("[data-mission='mission/m8'] [data-progress]");
    expect(compact?.textContent).toBe("15/20");
    expect(compact?.checkVisibility()).toBe(view === "phone");
    const fold = menu?.getAttribute("data-fold");
    await expect.poll(() => [still(menu), rows().length], { timeout: 5_000 }).toEqual([0, 40]);

    // the last row is far below the view, not drawn: the height a row holds until it draws
    const last = () => rows().at(-1) ?? element;
    const held = heightOf(last());
    // read again each time: a line's held menu, once loaded, draws its line anew
    const off = () =>
      rows()
        .map((one) => [one.getAttribute("data-mission") ?? "", heightOf(one)] as const)
        .filter(([, one]) => one !== held);
    const before = off();

    // scrolled into view, the last draws; it and every row are still that height
    await act(async () => last().scrollIntoView());
    await frames();
    await frames();
    // (a phone's menu slides open as its line comes into view: read once it is still)
    await expect.poll(off, { timeout: 5_000 }).toEqual([]);
    await expect.poll(() => [still(menu), rows().length], { timeout: 5_000 }).toEqual([0, 40]);
    const drawn = heightOf(last());
    const after = off();
    // the shift through the first frames and the scroll (one by the scroll itself is no shift)
    keep(watch.takeRecords());
    watch.disconnect();
    const total = seen.reduce((sum, one) => sum + one, 0);

    // a leg with no line sits where a leg with a line does: as high as the age beside it
    const middle = (one: Element | null | undefined) => {
      const box = one?.getBoundingClientRect();
      return box ? box.top + box.height / 2 : 0;
    };
    // read where it is drawn, once the menu is still: a row far from the view is skipped (content-visibility), and a line
    // drawn anew in it while skipped (the held menu's late chunk on a loaded box) read 0 (full checks 12-21: said 1757);
    // a row or a line not there reads nothing, never a pass
    const leg = async (slug: string) => {
      const row = () =>
        element.querySelector(`[aria-label='Missions menu'] li[data-mission='mission/${slug}']`);
      const read = () => {
        const line = row()?.querySelector(".font-mono.text-xs");
        const age = row()?.querySelector("time");
        const drawn = [line, age].every((one) => (one?.getBoundingClientRect().height ?? 0) > 0);
        return drawn ? Math.round((middle(line) - middle(age)) * 2) / 2 : null;
      };
      await act(async () => row()?.scrollIntoView({ block: "center" }));
      await expect
        .poll(() => [still(menu), read() !== null], { timeout: 5_000 })
        .toEqual([0, true]);
      return read() ?? Number.NaN;
    };
    // (a leg beside its line sits on that line's baseline: a pixel either way of the age is the same place)
    const legs = { said: await leg("m0"), alone: await leg("m7") };
    const alike = Math.abs(legs.alone - legs.said) <= 1;

    console.info(
      "mission-row-shift",
      view,
      JSON.stringify({ total, held, drawn, before, after, legs }),
    );
    expect({ fold, shift: total < 0.001, held, drawn, before, after, alike }).toEqual({
      // no lead: a column on a desktop, a menu under the chat on a phone
      fold: "narrow",
      shift: true,
      // two lines of 20 px, 4 between, and the row's padding
      held: 64,
      drawn: 64,
      before: [],
      after: [],
      alike: true,
    });
    await close();
  },
);
