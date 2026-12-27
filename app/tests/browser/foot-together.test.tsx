import { expect, test } from "vite-plus/test";
import { cdp, page } from "vite-plus/test/browser";
import type {} from "vite-plus/test/browser-playwright";

import { lines } from "@/paseo/feed";

import { chatPage } from "./chat-page";
import { leg, mission, openMission } from "./mission-screen";

const agent = "lead-design";
const time = "2026-12-27T09:10:00Z";
const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

const reply = (text: string, messageId?: string) => ({
  type: "assistant_message" as const,
  text,
  messageId,
});

async function open(width: number, where: "here" | "linked" | "idle" = "here", mid = false) {
  const id = where === "linked" ? "far-design" : agent;
  await page.viewport(width, 844);
  const chat = await openMission("/m/mission/design", {
    missions: [mission("design", [leg("preview", "now")])],
    ...(where === "linked"
      ? { farLeads: { design: "running" } }
      : { leads: { design: where === "idle" ? "idle" : "running" } }),
    fill: true,
    timelines: {
      [id]: [
        { seqStart: 1, timestamp: time, item: reply("Earlier.", "old") },
        {
          seqStart: 2,
          timestamp: time,
          item: { type: "user_message", text: "What changed?", messageId: "ask" },
        },
        ...(mid
          ? [{ seqStart: 3, timestamp: time, turnId: "turn", item: reply("The first ", "answer") }]
          : []),
      ],
    },
  });
  await chatPage(chat.element);

  const row = (at: number) => chat.element.querySelector<HTMLElement>(`[data-at="${at}"]`)!;
  let seq = mid ? 3 : 2;

  const send = async (item?: object | "start", outside = false) => {
    const event = {
      type: item === "start" ? "turn_started" : item ? "timeline" : "turn_completed",
      provider: outside ? "codex" : "claude",
      turnId: outside ? undefined : "turn",
      item: item === "start" ? undefined : item,
    };
    chat.stream.get(id)?.(
      JSON.parse(
        JSON.stringify({
          type: "agent_stream",
          payload: { agentId: id, event, seq: ++seq, epoch: "e1", timestamp: time },
        }),
      ),
    );
    await frame();
    await frame();
    await frame();
  };

  return { ...chat, row, send };
}

const visible = (row: HTMLElement) =>
  [
    ...row.querySelectorAll(
      '[data-chat-time], [aria-label^="Copy "], [aria-label="Fork from here"], [aria-label^="Rewind"]',
    ),
  ].filter((el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true })).length;

const foot = (row: HTMLElement) => row.querySelector("[data-chat-time]")!.parentElement!;

for (const width of [390, 1400]) {
  test(`the whole reply foot appears together and keeps its height at ${width}`, async () => {
    const { row, send, close } = await open(width);
    try {
      await send(reply("The first ", "answer"));
      const actions = foot(row(3));
      const height = actions.getBoundingClientRect().height;
      expect(height).toBe(width === 390 ? 36 : 24);
      expect(visible(row(3))).toBe(0);
      await send(reply("page loads faster.", "answer"));
      expect(visible(row(3))).toBe(0);

      const counts = new Set<number>();
      const fades = new Set<Animation>();
      const sample = () => {
        actions.getAnimations({ subtree: true }).forEach((one) => fades.add(one));
        counts.add(visible(row(3)));
        if (!counts.has(3)) next = requestAnimationFrame(sample);
      };
      let next = requestAnimationFrame(sample);
      try {
        await send();
        await expect.poll(() => counts.has(3)).toBe(true);
        expect([...counts]).toEqual([0, 3]);
        expect([...fades].map((one) => one.effect?.getTiming().duration)).toEqual([150]);
        expect(foot(row(3)).getBoundingClientRect().height).toBe(height);
      } finally {
        cancelAnimationFrame(next);
      }
    } finally {
      await close();
    }
  });

  test(`history needs neither a fade nor a hover at ${width}`, async () => {
    const { row, close } = await open(width);
    try {
      for (const at of [1, 2]) {
        expect(visible(row(at))).toBe(3);
        expect(foot(row(at)).getAnimations({ subtree: true })).toHaveLength(0);
      }
    } finally {
      await close();
    }
  });
}

test("a step ends an unforkable reply and a later id joins the next reply before it appears", async () => {
  const { row, send, tab, close } = await open(390);
  try {
    await send(reply("I will look."));
    expect(visible(row(3))).toBe(0);
    await send({ type: "reasoning", text: "Reading" });
    await expect.poll(() => visible(row(3))).toBe(2);
    expect(row(3).querySelector('[aria-label="Fork from here"]')).toBeNull();

    await send(reply("Found it."));
    const write = tab.controller(lines);
    const line = { agent, id: "5", at: 5, time, item: reply("Found it.", "late") };
    expect(visible(row(5))).toBe(0);

    write.set({ ...line, phase: "streaming" });
    await frame();
    await frame();
    expect(visible(row(5))).toBe(0);

    write.set({ ...line, phase: "complete" });
    await expect.poll(() => visible(row(5))).toBe(3);
  } finally {
    await close();
  }
});

test("reduced motion shows all reply actions immediately on completion", async () => {
  const device = cdp();
  await device.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  try {
    const { row, send, close } = await open(390);
    try {
      await send(reply("Done.", "answer"));
      expect(visible(row(3))).toBe(0);
      await send();
      expect(visible(row(3))).toBe(3);
      expect(foot(row(3)).getAnimations({ subtree: true })).toHaveLength(0);
    } finally {
      await close();
    }
  } finally {
    await device.send("Emulation.setEmulatedMedia", { features: [] });
  }
});

test("a reply finished below the reader has no fade when scrolled into view", async () => {
  const { row, send, close } = await open(390);
  try {
    await send(reply("A long paragraph. ".repeat(300), "long"));
    row(1).scrollIntoView();
    await frame();
    const actions = foot(row(3));
    expect(actions.getBoundingClientRect().top).toBeGreaterThan(innerHeight);
    await send();

    actions.scrollIntoView();
    await frame();
    expect(actions.getAnimations()).toHaveLength(0);
    expect(visible(row(3))).toBe(3);
  } finally {
    await close();
  }
});

test("a Codex /goal answer outside a turn has time and copy without a turn end", async () => {
  const { send, row, close } = await open(390, "idle");
  try {
    await send(reply("No current goal."), true);
    await expect.poll(() => visible(row(3))).toBe(2);
  } finally {
    await close();
  }
});

for (const [why, status] of [
  ["stop", "idle"],
  ["failure", "error"],
] as const) {
  test(`the agent's ${why} finishes a partial reply even without the turn event`, async () => {
    const { send, row, leadsNow, close } = await open(390);
    try {
      await send(reply("So far"));
      expect(visible(row(3))).toBe(0);
      leadsNow({ design: status });
      await expect.poll(() => visible(row(3))).toBe(2);

      // A final chunk already on the wire can draw after the list update.
      await send(reply("..."));
      await expect.poll(() => visible(row(3))).toBe(2);
    } finally {
      await close();
    }
  });
}

test("a linked chat returns idle after the connection broke mid-reply, before the timeline is back", async () => {
  const { send, row, dropRoute, farNow, timelineFails, follows, close } = await open(390, "linked");
  try {
    await send(reply("Almost done", "answer"));
    expect(visible(row(3))).toBe(0);

    timelineFails.add("far-design");
    dropRoute("far-design");
    await expect.poll(() => follows.length).toBeGreaterThan(1);
    expect(visible(row(3))).toBe(0);

    farNow({ design: "idle" });
    await expect.poll(() => visible(row(3))).toBe(3);
  } finally {
    await close();
  }
});

for (const where of ["here", "linked"] as const) {
  test(`opening mid-reply ${where} keeps the actions hidden until the end`, async () => {
    const { send, row, close } = await open(390, where, true);
    try {
      expect(visible(row(1))).toBe(3);
      expect(visible(row(3))).toBe(0);
      await send(reply("page.", "answer"));
      expect(row(3).textContent).toContain("The first page.");
      expect(visible(row(3))).toBe(0);

      await send();
      await expect.poll(() => visible(row(3))).toBe(3);
    } finally {
      await close();
    }
  });
}

test("turn_started beats the old idle list until the agent speaks again", async () => {
  const { send, row, leadsNow, element, dropRoute, timelineReads, close } = await open(390);
  try {
    expect(element.querySelector("[data-working]")).not.toBeNull();
    leadsNow({ design: "idle" });
    await expect.poll(() => element.querySelector("[data-working]")).toBeNull();

    await send("start");
    await send(reply("First ", "answer"));
    expect(visible(row(4))).toBe(0);

    // The cursor read has no agent snapshot. It must not revive the same old idle row.
    const reads = timelineReads.length;
    dropRoute(agent);
    await expect.poll(() => timelineReads.length).toBeGreaterThan(reads);
    await frame();
    await frame();
    expect(visible(row(4))).toBe(0);

    leadsNow({ design: "running" });
    await send(reply("page.", "answer"));
    expect(visible(row(4))).toBe(0);
    leadsNow({ design: "idle" });
    await expect.poll(() => visible(row(4))).toBe(3);
  } finally {
    await close();
  }
});

test("catching up after a dropped chat route keeps an unfinished reply hidden", async () => {
  const { send, row, dropRoute, timelineReads, close } = await open(390, "linked");
  try {
    await send(reply("First ", "answer"));
    expect(visible(row(3))).toBe(0);
    const reads = timelineReads.length;
    dropRoute("far-design");
    await expect.poll(() => timelineReads.length).toBeGreaterThan(reads);
    await frame();
    await frame();
    expect(visible(row(3))).toBe(0);

    await send(reply("page.", "answer"));
    expect(visible(row(3))).toBe(0);
    await send();
    await expect.poll(() => visible(row(3))).toBe(3);
  } finally {
    await close();
  }
});
