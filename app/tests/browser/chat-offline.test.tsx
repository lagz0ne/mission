import { expect, onTestFinished, test } from "vite-plus/test";

import { daemonReach } from "@/paseo/contract";

import { memoryStore, mission, openMission } from "./mission-screen";

test("an offline chat waits for a successful empty timeline before inviting the first message", async () => {
  const { element, timelineFails, server, close } = await openMission("/m/mission/pair", {
    missions: [mission("pair", [])],
    leads: { pair: "idle" },
    timelines: { "lead-pair": [] },
    timelineFails: ["lead-pair"],
    store: memoryStore(),
    fill: true,
  });
  onTestFinished(close);

  const chat = () => element.querySelector("[data-chat-agent='lead-pair'] [data-chat-column]");
  const text = () => chat()?.textContent;
  await expect.poll(() => chat()?.querySelector("[role=alert]")).toBeTruthy();
  expect(text()).not.toContain("No messages yet");
  expect(text()).not.toContain("Write the first one below");
  expect(chat()?.querySelector("[data-slot=alert-title]")?.textContent).toBe(
    "This chat can't load.",
  );
  expect(chat()?.querySelector("[data-slot=alert-description]")?.textContent).toBe(
    "Error: agent.timeline: failed",
  );
  expect(text()).not.toContain("when the connection is back");

  server.controller(daemonReach).set("out");
  await expect.poll(text).toContain("This chat can’t load right now.");
  expect(text()).not.toContain("No messages yet");
  expect(text()).not.toContain("Write the first one below");
  expect(text()).toContain("It will load when the connection is back.");

  server.controller(daemonReach).set("on");
  timelineFails.delete("lead-pair");
  await expect.poll(text, { timeout: 10_000 }).toContain("No messages yet");
  expect(text()).toContain("Write the first one below");
  expect(chat()?.querySelector("[role=alert]")).toBeNull();
});

test("a linked chat uses the reach of its own host when the local daemon is up", async () => {
  const { element, farOut, close } = await openMission("/m/mission/pair", {
    missions: [mission("pair", [])],
    farLeads: { pair: "idle" },
    timelines: { "far-pair": [] },
    timelineFails: ["far-pair"],
    store: memoryStore(),
    fill: true,
  });
  onTestFinished(close);

  const chat = () => element.querySelector("[data-chat-agent='far-pair'] [data-chat-column]");
  await expect.poll(() => chat()?.textContent).toContain("Error: agent.timeline: failed");
  farOut();
  await expect.poll(() => chat()?.textContent).toContain("when the connection is back");
  expect(chat()?.textContent).not.toContain("No messages yet");
});

test("a linked chat keeps its lines while its server is away, says so at the newest end, and goes on by itself", async () => {
  const line = (seqStart: number, text: string) => ({
    ...{ seqStart, timestamp: "2026-12-25T00:00:00Z" },
    item: { type: "assistant_message", text },
  });
  const lines = { "far-pair": [line(1, "Before the drop.")] };
  const { element, farOut, dropRoute, timelineFails, close } = await openMission(
    "/m/mission/pair",
    {
      missions: [mission("pair", [])],
      farLeads: { pair: "idle" },
      timelines: lines,
      store: memoryStore(),
      fill: true,
    },
  );
  onTestFinished(close);

  const chat = () => element.querySelector("[data-chat-agent='far-pair'] [data-chat-column]");
  const text = () => chat()?.textContent ?? "";
  await expect.poll(text).toContain("Before the drop.");
  expect(chat()?.querySelector("[data-far-out]")).toBeNull();

  timelineFails.add("far-pair");
  farOut();
  dropRoute("far-pair");
  const out = () => chat()?.querySelector("[data-far-out]");
  await expect
    .poll(() => out()?.textContent)
    .toBe("far does not answer. New messages show when it is back.");
  expect(text()).toContain("Before the drop.");
  expect(text()).not.toContain("Error:");
  // under the newest line, where the human looks
  const newest = [...(chat()?.querySelectorAll("[data-item]") ?? [])].at(-1);
  expect(newest?.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    out()?.getBoundingClientRect().top ?? 0,
  );

  lines["far-pair"].push(line(2, "Written while it was away."));
  timelineFails.delete("far-pair");
  await expect.poll(text, { timeout: 8_000 }).toContain("Written while it was away.");
  await expect.poll(out).toBeFalsy();
  for (const each of ["Before the drop.", "Written while it was away."]) {
    expect(text().split(each).length).toBe(2);
  }
});

test("a linked chat whose first read takes over a second says which server it waits for", async () => {
  const { element, close } = await openMission("/m/mission/pair", {
    missions: [mission("pair", [])],
    farLeads: { pair: "idle" },
    timelines: { "far-pair": [] },
    timelineLate: 4_000,
    store: memoryStore(),
    fill: true,
  });
  onTestFinished(close);

  const waiting = () => element.querySelector("[data-far-waiting]");
  await expect.poll(() => waiting()?.textContent).toBe("Waiting for far…");
  const seen = () => Number(getComputedStyle(waiting() ?? element).opacity);
  expect(seen()).toBeLessThan(1);
  await expect.poll(seen, { timeout: 3_000 }).toBe(1);
  await expect.poll(waiting, { timeout: 8_000 }).toBeNull();
});

test("a lost browser link overrides stale daemon reach on a failed chat", async () => {
  const { element, server, close } = await openMission("/m/mission/pair", {
    missions: [mission("pair", [])],
    leads: { pair: "idle" },
    timelines: { "lead-pair": [] },
    timelineFails: ["lead-pair"],
    store: memoryStore(),
    fill: true,
  });
  onTestFinished(close);

  const text = () =>
    element.querySelector("[data-chat-agent='lead-pair'] [data-chat-column]")?.textContent;
  await expect.poll(text).toContain("Error: agent.timeline: failed");
  await server.close();
  await expect.poll(text).toContain("It will load when the connection is back.");
  expect(text()).not.toContain("Error: agent.timeline");
  expect(text()).not.toContain("No messages yet");
});
