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
