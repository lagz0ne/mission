import { expect, onTestFinished, test } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser";

import { leg, memoryStore, mission, openMission } from "./mission-screen";

// pair.3 (mission/mediator-2; the human, 12-21 14:40: "make this model first class"): a mission's row shows its doer's
// state beside its lead's, by the same rules (no dot: colour and weight), and a reader hears both.

const row = (element: HTMLElement, slug: string) =>
  element.querySelector(`li[data-mission="mission/${slug}"]`);

/** What a reader hears of a row (its text, the said parts with it). */
const heard = (element: HTMLElement, slug: string) => row(element, slug)?.textContent ?? "";

/** A row's doer: its state, its ink, and whether it has a mark (failed) or a dot (never). */
const doerOf = (element: HTMLElement, slug: string) => {
  const doer = row(element, slug)?.querySelector("[data-doer]");
  return {
    state: doer?.getAttribute("data-doer") ?? "",
    ink: doer?.className ?? "",
    mark: Boolean(doer?.querySelector("svg")),
    dot: Boolean(doer?.querySelector(".rounded-full")),
  };
};

test("a pair's row shows and says its doer beside its lead; a solo row shows none", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await openMission("/m/mission/pair", {
    missions: [mission("pair", [leg("build", "now")]), mission("solo", [leg("build", "now")])],
    leads: { pair: "running", solo: "idle" },
    doers: { pair: "running" },
    store: memoryStore(),
  });
  onTestFinished(close);

  // at work: the doer in the foreground, semibold, with no dot; heard as at work beside the lead
  await expect.poll(() => doerOf(element, "pair").state, { timeout: 10_000 }).toBe("running");
  expect(doerOf(element, "pair").ink).toContain("font-semibold");
  expect(doerOf(element, "pair").ink).toContain("text-foreground");
  expect(doerOf(element, "pair").dot).toBe(false);
  expect(heard(element, "pair")).toContain(", lead running");
  expect(heard(element, "pair")).toContain(", doer running");
  // a solo mission's row has no doer
  expect(doerOf(element, "solo").state).toBe("");
  expect(heard(element, "solo")).not.toContain("doer");
});

test("a pair at rest is muted and said; a failed doer is red with its mark", async () => {
  await browser.viewport(1440, 900);
  const { element, pairNow, close } = await openMission("/m/mission/pair", {
    missions: [mission("pair", [leg("build", "now")])],
    leads: { pair: "idle" },
    doers: { pair: "idle" },
    store: memoryStore(),
  });
  onTestFinished(close);

  // both at rest: muted, normal weight, and both said (a lead at rest is said too in a pair)
  await expect.poll(() => doerOf(element, "pair").state, { timeout: 10_000 }).toBe("idle");
  expect(doerOf(element, "pair").ink).toContain("text-muted-foreground");
  expect(doerOf(element, "pair").ink).toContain("font-normal");
  expect(heard(element, "pair")).toContain(", lead at rest");
  expect(heard(element, "pair")).toContain(", doer at rest");

  // failed: the red as text, with its mark
  pairNow({ pair: "idle" }, { pair: { status: "error", at: "2026-12-11T12:40:00Z" } });
  await expect.poll(() => doerOf(element, "pair").state).toBe("error");
  expect(doerOf(element, "pair").ink).toContain("text-signal-text");
  expect(doerOf(element, "pair").mark).toBe(true);
  expect(heard(element, "pair")).toContain(", doer error");
});
