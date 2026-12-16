import { act } from "react";
import { expect, onTestFinished, test } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser/context";

import { setChat } from "@/shell/state";

import { openDetail } from "./detail-screen";

// The brief, refined (ux-detail, the human 12-16): the facts in one quiet inline group, no card; a compact foot button;
// the progress number on the bar, on a see-through backing; the long run's own icon; state by colour and type, no dots.

const open = async (width: number, slug = "long") => {
  await browser.viewport(width, 1100);
  const screen = await openDetail(`/m/mission/${slug}`);
  onTestFinished(async () => {
    await screen.close();
    await browser.viewport(414, 896);
  });

  await act(() => screen.tab.run(setChat, { input: false }));
  const at = (sel: string) => screen.element.querySelector<HTMLElement>(sel);
  await expect
    .poll(() => at("[data-brief-foot]")?.textContent, { timeout: 10_000 })
    .toMatch(/lead/i);
  return { ...screen, at };
};

const texts = (all: Iterable<Element>) => [...all].map((one) => one.textContent?.trim());

test("the facts are one inline group of small muted labels and foreground values, no card", async () => {
  const { at } = await open(1440);
  await expect
    .poll(() => texts(at("[data-facts]")?.querySelectorAll("dt") ?? []))
    .toEqual(["Type", "Where", "Branch", "Changes", "Labels"]);
  const facts = at("[data-facts]");
  if (!facts) throw new Error("no facts");

  expect(texts(facts.querySelectorAll("dd"))).toEqual([
    "Long run",
    "Worktree",
    "m-long",
    "+12 −3",
    "ui",
  ]);
  // flat: no border, no card
  expect(getComputedStyle(facts).borderTopWidth).toBe("0px");
  expect(facts.querySelector(".rounded-lg")).toBeNull();
  // one or two lines, in the brief's column beside the chat
  expect(facts.querySelector("dl")?.getBoundingClientRect().height ?? 99).toBeLessThanOrEqual(52);

  const label = facts.querySelector("dt");
  const value = facts.querySelector("dd");
  expect(label && value && getComputedStyle(label).color !== getComputedStyle(value).color).toBe(
    true,
  );
  // how it runs is said once, in the facts: not again under the road
  expect(at("[aria-label='Where it works'] [data-how]")).toBeNull();
});

test("a main checkout says so in the facts", async () => {
  const { at } = await open(1440, "solo");
  await expect
    .poll(() => texts(at("[data-facts]")?.querySelectorAll("dd") ?? []))
    .toEqual(["Long run", "Main checkout"]);
});

test("the foot's action button is compact: its content's width, 32 px tall on a computer", async () => {
  const { at } = await open(1440);
  const box = at("[data-brief-foot] button[aria-haspopup='menu']")?.getBoundingClientRect();
  expect(box?.height).toBe(32);
  expect(box?.width ?? 999).toBeLessThan(110);
});

test("the progress number sits on the bar, on a see-through backing", async () => {
  const { at } = await open(1440);
  const track = at("[data-head] [role='progressbar'] [data-track]");
  const count = at("[data-head] [data-count]");
  if (!track || !count) throw new Error("no bar or count");

  expect(count.textContent).toBe("25 of 34");
  const bar = track.getBoundingClientRect();
  const middle = bar.top + bar.height / 2;
  const rect = count.getBoundingClientRect();
  expect(rect.top).toBeLessThan(middle);
  expect(rect.bottom).toBeGreaterThan(middle);

  const style = getComputedStyle(count);
  expect(style.backgroundColor).toMatch(/\/ 0\.\d+\)|, 0\.\d+\)/);
  expect(style.backdropFilter).not.toBe("none");
});

test("a long run shows its own icon in the facts, the same one the header marks", async () => {
  const { at } = await open(1440);
  await expect.poll(() => at("[data-facts] [data-icon='long-run']")).not.toBeNull();
  expect(at("h1 [data-mark='long']")?.getAttribute("data-icon")).toBe("long-run");
});

test("the lead's state is in the colour and weight of its words, no dot", async () => {
  const { at } = await open(1440);
  expect(at("[data-admin-lead]")?.querySelector(".rounded-full")).toBeNull();
  const word = at("[data-lead-word]");
  expect(word?.getAttribute("data-lead-word")).toBe("running");
  expect(word ? getComputedStyle(word).fontWeight : "").toBe("560");
});

test("with no lead, its words are muted, as the facts' labels", async () => {
  const { at } = await open(1440, "solo");
  const word = at("[data-lead-word]");
  const muted = at("[data-facts] dt");
  if (!word || !muted) throw new Error("no word or label");

  expect(getComputedStyle(word).color).toBe(getComputedStyle(muted).color);
});

test("the workspace's labels are words in the facts, no dots", async () => {
  const { at } = await open(1440);
  await expect.poll(() => at("[data-facts]")?.textContent).toContain("Labelsui");
  expect(at("[data-facts]")?.querySelector(".rounded-full")).toBeNull();
});
