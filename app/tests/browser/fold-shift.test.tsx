import { act } from "react";
import { expect, onTestFinished, test } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser/context";

import { setChat } from "@/shell/state";

import { openDetail } from "./detail-screen";

// The brief keeps its place while a fold's list loads (the lead, live sweep run 36, a phone at 390 px: Road moved down
// 224 px and Where it works re-laid as the Commits came in, a layout shift of 0.15). An open Commits or Changes list
// takes its whole box at once, Reading… in it, and its rows fill that box: nothing above or below it moves. A long
// subject truncates and a wide diff line scrolls in its own box: the list never grows wider than the brief.

/** A subject of about a hundred characters, and a diff line far wider than a phone. */
const long =
  "a commit whose subject runs on and on, well past the width of any phone held upright, to one hundred";

const wide = `const line = "${"x".repeat(240)}";`;

const commit = (at: number) => ({
  sha: `c${at}000000000`,
  shortSha: `c${at}`,
  subject: at === 0 ? long : `commit ${at}`,
  authorName: "Ada",
  authorDate: "2026-12-14T10:00:00Z",
  isOnRemote: true,
  isOnBase: false,
  files: [],
});

const file = (at: number) => ({
  path: `src/f${at}.ts`,
  additions: 1,
  deletions: 1,
  isNew: false,
  isDeleted: false,
  hunks: at === 0 ? [{ lines: [{ type: "add", content: wide }] }] : [],
});

/** Where each part of the brief is, to the pixel: its top and its height. */
const places = (root: HTMLElement) =>
  [
    "[aria-label='Facts'] dl",
    "[aria-label='Road']",
    "[aria-label='Where it works']",
    "[data-brief-foot]",
  ].map((sel) => {
    const rect = root.querySelector(sel)?.getBoundingClientRect();
    return `${sel}: ${Math.round(rect?.top ?? -1)}+${Math.round(rect?.height ?? -1)}`;
  });

test.each([
  ["Commits", "listCheckoutCommits"],
  ["Changes", "getCheckoutDiff"],
])("on a phone, the %s list loading moves nothing in the brief", async (fold, method) => {
  await browser.viewport(390, 844);
  const gate = Promise.withResolvers<void>();
  const answers: Record<string, (args: readonly unknown[]) => unknown> = {
    listCheckoutCommits: async () => {
      await gate.promise;
      return { baseRef: "main", commits: Array.from({ length: 8 }, (_, at) => commit(at)) };
    },
    getCheckoutDiff: async () => {
      await gate.promise;
      return { files: Array.from({ length: 8 }, (_, at) => file(at)) };
    },
  };
  const screen = await openDetail("/m/mission/long", { [method]: answers[method] ?? (() => null) });
  onTestFinished(async () => {
    await screen.close();
    await browser.viewport(414, 896);
  });
  await act(() => screen.tab.run(setChat, { input: false }));
  const at = (sel: string) => screen.element.querySelector<HTMLElement>(sel);

  await expect.poll(() => at("[aria-label='Where it works']"), { timeout: 10_000 }).not.toBeNull();
  const summary = [...screen.element.querySelectorAll<HTMLElement>("[data-facts] summary")].find(
    (one) => one.textContent === fold,
  );
  await act(async () => summary?.click());
  await expect.poll(() => at("[data-facts] details[open]")?.textContent).toContain("Reading…");
  const before = places(screen.element);

  await act(async () => gate.resolve());
  await expect.poll(() => at("[data-facts] details[open]")?.textContent).not.toContain("Reading…");
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  expect(places(screen.element)).toEqual(before);
});

/** A box's drawn width, its inner width and its scroll width; none there: a value that fails the check. */
const widthOf = (one: Element | null | undefined) => one?.getBoundingClientRect().width ?? 999;
const innerOf = (one: Element | null | undefined) => one?.clientWidth ?? 0;
const scrollOf = (one: Element | null | undefined) => one?.scrollWidth ?? 999;

/** A fold's open list keeps to the brief's width: the open details within its parent, nothing scrolls sideways. */
const fits = (root: HTMLElement) => {
  const open = root.querySelector("[data-facts] details[open]");
  const brief = root.querySelector("[data-brief]");
  return {
    details: widthOf(open) <= innerOf(open?.parentElement),
    brief: scrollOf(brief) <= innerOf(brief),
    page: document.documentElement.scrollWidth <= innerWidth,
  };
};

test.each([
  ["Commits", 390],
  ["Changes", 390],
  ["Commits", 1440],
  ["Changes", 1440],
])("a long %s line keeps the list to the brief's width (%i px)", async (fold, width) => {
  await browser.viewport(width, 900);
  const screen = await openDetail("/m/mission/long", {
    listCheckoutCommits: () => ({ baseRef: "main", commits: [commit(0), commit(1)] }),
    getCheckoutDiff: () => ({ files: [file(0), file(1)] }),
  });
  onTestFinished(async () => {
    await screen.close();
    await browser.viewport(414, 896);
  });
  await act(() => screen.tab.run(setChat, { input: false }));
  const at = (sel: string) => screen.element.querySelector<HTMLElement>(sel);

  await expect.poll(() => at("[aria-label='Where it works']"), { timeout: 10_000 }).not.toBeNull();
  const summary = [...screen.element.querySelectorAll<HTMLElement>("[data-facts] summary")].find(
    (one) => one.textContent === fold,
  );
  await act(async () => summary?.click());
  await expect.poll(() => at("[data-commit='c0'], [data-file='src/f0.ts']")).not.toBeNull();
  // the wide diff line open too
  if (fold === "Changes") await act(async () => at("[data-file='src/f0.ts'] button")?.click());
  await expect.poll(() => fold === "Commits" || at("[data-line]") !== null).toBe(true);

  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  expect(fits(screen.element)).toEqual({ details: true, brief: true, page: true });
});
