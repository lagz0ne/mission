import { expect, test } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser/context";

import "@/style.css";

import { leg, mission, openMission } from "./mission-screen";

const startedAt = "2026-12-17T10:00:00Z";

const helper = {
  id: "scan",
  parentAgentId: "lead-app",
  parentSubagentId: null,
  provider: "claude",
  title: "Scan the workspace",
  description: "Look for changes",
  status: "completed",
  createdAt: startedAt,
  updatedAt: startedAt,
  toolCallId: "inspect",
  cwd: "/wt/app",
  subtitle: null,
};

const call = (seqStart: number, name: string, callId: string, detail: object) => ({
  seqStart,
  timestamp: startedAt,
  item: { type: "tool_call", name, callId, detail, status: "completed", error: null },
});

const view = () =>
  openMission("/m/mission/app", {
    missions: [mission("app", [leg("plan", "now")])],
    leads: { app: "running" },
    subagents: [helper],
    calls: {
      listAgentBackgroundWork: () => [
        {
          id: "job",
          kind: "shell",
          description: "Build",
          startedAt,
          canStop: true,
          stopToken: "stop",
        },
      ],
    },
    timelines: {
      "lead-app": [
        call(1, "Bash", "run", { type: "shell", command: "ls", output: "app" }),
        call(2, "Agent", "inspect", { type: "sub_agent", description: "Look for changes" }),
      ],
    },
  });

async function row(host: HTMLElement, selector: string) {
  const find = () => host.querySelector<HTMLElement>(selector);
  await expect.poll(find, { timeout: 5000 }).not.toBeNull();
  const target = find();
  if (!target) throw new Error("Missing " + selector);
  return target;
}

/** The worktree row arrives with the mission page after the facts and can still move the chat. */
async function settled(host: HTMLElement) {
  await row(host, '[data-worktree="mission/app"]');
}

async function highlight(target: HTMLElement, focus = target) {
  // An expanding fold can bring another control under the pointer.
  await userEvent.unhover(target);
  focus.blur();

  const fill = () => getComputedStyle(target).backgroundColor;
  const bounds = () => target.getBoundingClientRect().toJSON();
  const before = bounds();
  const idle = fill();

  await userEvent.hover(target);
  expect.soft(fill()).not.toBe(idle);
  expect(bounds()).toEqual(before);
  await userEvent.unhover(target);
  expect(fill()).toBe(idle);

  await userEvent.keyboard("{Shift}");
  focus.focus();
  expect(focus.matches(":focus-visible")).toBe(true);
  expect.soft(fill()).not.toBe(idle);
  expect(bounds()).toEqual(before);
  focus.blur();
}

test("hover and keyboard focus distinguish the step, tool and sub-agent without moving them", async () => {
  await page.viewport(1024, 900);
  const { element, close } = await view();
  try {
    await settled(element);
    const card = await row(element, "[data-subagent] > summary");
    const steps = await row(element, "[data-steps] > summary");
    await highlight(steps);
    await highlight(card);

    await userEvent.click(steps);
    const tool = await row(element, "[data-steps] details > summary");
    await highlight(tool);
  } finally {
    await close();
  }
});

test("the work summary, sub-agent and job highlight individually over the composer", async () => {
  await page.viewport(480, 900);
  const { element, close } = await view();
  try {
    await settled(element);
    const summary = await row(element, "[data-subagents] > summary");
    await highlight(summary);
    await userEvent.click(summary);
    const panel = await row(element, "[data-subagents] > div");
    await Promise.all(panel.getAnimations().map((animation) => animation.finished));

    await userEvent.click(await row(element, "[data-subagent-history]"));
    const entry = await row(element, "[data-subagents] [data-entry]");
    const job = await row(element, "[data-job]");
    await highlight(entry);
    await highlight(job, await row(job, "button"));
    expect(getComputedStyle(job).cursor).not.toBe("pointer");
  } finally {
    await close();
  }
});
