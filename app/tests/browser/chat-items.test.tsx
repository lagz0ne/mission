import { expect, onTestFinished, test } from "vite-plus/test";
import { cdp, page as browser, userEvent } from "vite-plus/test/browser";
import type {} from "vite-plus/test/browser-playwright";

import { termOwners } from "@/terms/contract";

import { leg, memoryStore, mission, openMission } from "./mission-screen";

const inside = <T extends HTMLElement = HTMLElement>(within: ParentNode, selector: string) => {
  const node = within.querySelector<T>(selector);
  if (!node) throw new Error("missing " + selector);
  return node;
};

test("touch scrolls the mission chips alone, and a keyboard can open an ask without moving the answer", async () => {
  await browser.viewport(390, 844);
  const { element, close, server } = await openMission("/m/mission/app", {
    missions: [
      mission("app", [
        leg("release", "ask", "Approve faster release?"),
        leg("design", "ask", "Approve design?"),
      ]),
    ],
    leads: { app: "idle" },
    doers: { app: "running" },
    fill: true,
    store: memoryStore(),
    calls: {
      listTerminals: () => ({
        terminals: [{ id: "t3", name: "Terminal 3", workspaceId: "w1" }],
        requestId: "r",
      }),
    },
  });
  onTestFinished(close);
  server.controller(termOwners).set({
    id: "t3",
    owner: "mission/app",
    name: "Terminal 3",
    made: true,
    handedTo: "",
    t: "2026-12-23T13:22:00Z",
  });
  await expect
    .poll(() => element.querySelector("[data-owned-term]")?.textContent)
    .toBe("Terminal 3");

  const rail = inside(element, "[data-chat-items]");
  const ask = inside<HTMLButtonElement>(rail, "[data-ask] button");
  const term = inside<HTMLAnchorElement>(rail, "[data-owned-term]");
  const doer = inside(rail, "[data-work-row]");
  expect(term.getAttribute("href")).toBe("/terminals/t3?space=w1");
  expect(rail.scrollWidth).toBeGreaterThan(rail.clientWidth);
  expect(document.documentElement.scrollWidth).toBe(innerWidth);

  ask.focus();
  await userEvent.keyboard("{Enter}");
  const answer = inside(element, "[data-ask-panel='release']");
  expect(ask.getAttribute("aria-expanded")).toBe("true");
  expect(answer.checkVisibility()).toBe(true);
  expect(rail.contains(answer)).toBe(false);
  const left = answer.getBoundingClientRect().left;

  const y = Math.round(ask.getBoundingClientRect().top + 16);
  const input = cdp();
  await input.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: 325, y }],
  });
  for (const x of [300, 250, 180, 120, 50]) {
    await input.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
  }
  await input.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });

  await expect.poll(() => rail.scrollLeft).toBeGreaterThan(0);
  expect(element.querySelector("[data-chat-pane]")?.hasAttribute("data-aside")).toBe(false);
  expect(element.querySelector("[data-swipe][data-menu]")).toBeNull();
  expect(answer.getBoundingClientRect().left).toBe(left);
  expect(window.scrollX).toBe(0);
  expect(term.getBoundingClientRect().top).toBe(doer.getBoundingClientRect().top);
  expect(doer.getBoundingClientRect().top).toBe(ask.getBoundingClientRect().top);
});
