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

async function open(width: number) {
  await page.viewport(width, 844);
  const chat = await openMission("/m/mission/design", {
    missions: [mission("design", [leg("preview", "now")])],
    leads: { design: "idle" },
    fill: true,
    timelines: {
      [agent]: [
        { seqStart: 1, timestamp: time, item: reply("Earlier.", "old") },
        {
          seqStart: 2,
          timestamp: time,
          item: { type: "user_message", text: "What changed?", messageId: "ask" },
        },
      ],
    },
  });
  await chatPage(chat.element);

  const row = (at: number) => chat.element.querySelector<HTMLElement>(`[data-at="${at}"]`)!;
  let seq = 2;

  const send = async (item?: object) => {
    const event = {
      type: item ? "timeline" : "turn_completed",
      provider: "claude",
      turnId: "turn",
      item,
    };
    chat.stream.get(agent)?.(
      JSON.parse(
        JSON.stringify({
          type: "agent_stream",
          payload: { agentId: agent, event, seq: ++seq, epoch: "e1", timestamp: time },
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
