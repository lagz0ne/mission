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
    .toBe("silver-pelican");

  const rail = inside(element, "[data-chat-items]");
  const ask = inside<HTMLButtonElement>(rail, "[data-ask] button");
  const term = inside<HTMLAnchorElement>(rail, "[data-owned-term]");
  const doer = inside(rail, "[data-work-row]");
  expect(inside(ask, "[data-ask-leg] svg").checkVisibility()).toBe(true);
  expect(inside(term, "svg.lucide-square-terminal").checkVisibility()).toBe(true);
  expect(inside(doer, "svg.lucide-user-round").checkVisibility()).toBe(true);
  expect(getComputedStyle(rail).columnGap).toBe("4px");
  expect(getComputedStyle(ask).paddingInlineStart).toBe("6px");
  expect(getComputedStyle(term).columnGap).toBe("4px");

  expect(term.getAttribute("href")).toBe("/terminals/t3?space=w1");
  expect(getComputedStyle(rail).scrollbarWidth).toBe("none");
  expect(getComputedStyle(rail, "::-webkit-scrollbar").display).toBe("none");
  expect(rail.scrollHeight).toBe(rail.clientHeight);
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

  // Chromium can keep pointer:none after another test turns off touch emulation.
  // Check the chips against the mouse scrollbar rules in a fresh window, as in desktop.test.
  const desktop = window.open("about:blank", "_blank");
  if (!desktop) throw new Error("no desktop window");
  try {
    for (const sheet of document.head.querySelectorAll("style")) {
      desktop.document.head.append(sheet.cloneNode(true));
    }

    const chips = desktop.document.importNode(rail, true);
    desktop.document.body.append(chips);
    expect(desktop.matchMedia("(pointer: fine)").matches).toBe(true);
    expect(desktop.getComputedStyle(chips).scrollbarWidth).toBe("none");
    expect(desktop.getComputedStyle(chips, "::-webkit-scrollbar").display).toBe("none");
  } finally {
    desktop.close();
  }
});

test("touch chips fit the work line on tablets and wide screens, keeping commands in the popup", async () => {
  const input = cdp();
  await input.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  onTestFinished(async () => {
    await input.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  });

  const { element, close } = await openMission("/m/mission/app", {
    missions: [mission("app", [leg("release", "ask", "Approve faster release?")])],
    leads: { app: "running" },
    doers: { app: "running" },
    fill: true,
    store: memoryStore(),
    calls: {
      listAgentBackgroundWork: () => [
        {
          id: "build",
          kind: "shell",
          description: null,
          command: "sample-private-option",
          startedAt: new Date().toISOString(),
        },
      ],
    },
  });
  onTestFinished(close);
  await expect
    .poll(() => element.querySelector("[data-job=build]")?.textContent)
    .toContain("Shell task");
  const rail = inside(element, "[data-work-line]");
  const job = inside(rail, "[data-job=build]");
  expect(rail.innerHTML).not.toContain("sample-private-option");
  const status = inside(rail, "[role=status][data-working]");
  const pacman = inside(status, ".working-pacman");
  expect(pacman.checkVisibility()).toBe(true);
  expect(getComputedStyle(pacman).width).toBe("36px");
  expect(getComputedStyle(pacman).height).toBe("16px");
  expect(inside(job, "svg.lucide-square-terminal").checkVisibility()).toBe(true);
  expect(status.tabIndex).toBe(-1);
  expect(getComputedStyle(status).backgroundColor).toBe(getComputedStyle(job).backgroundColor);

  for (const width of [320, 768, 1220]) {
    await browser.viewport(width, 800);
    await expect.poll(() => rail.clientHeight).toBe(40);
    expect(rail.scrollHeight).toBe(rail.clientHeight);
    const band = rail.getBoundingClientRect();

    for (const control of rail.querySelectorAll("button,a,[data-working]")) {
      const box = control.getBoundingClientRect();
      expect(box.height).toBeGreaterThanOrEqual(36);
      expect(box.top).toBeGreaterThanOrEqual(band.top + 2);
      expect(box.bottom).toBeLessThanOrEqual(band.bottom - 2);
    }
    expect(getComputedStyle(inside(element, "[data-chat-column]")).paddingBottom).toBe("44px");
  }

  job.focus();
  await userEvent.keyboard("{Enter}");
  const popup = () => document.querySelector("[data-job-detail=build]");
  await expect.poll(() => popup()?.textContent).toContain("sample-private-option");
  expect(rail.contains(popup())).toBe(false);
  await userEvent.keyboard("{Escape}");
  await expect.poll(popup).toBeNull();
  expect(document.activeElement).toBe(job);
  expect(getComputedStyle(job).outlineWidth).toBe("2px");
});
