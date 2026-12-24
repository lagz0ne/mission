import { expect, onTestFinished, test } from "vite-plus/test";

import { memoryStore, mission, openMission } from "./mission-screen";

test("an offline chat waits for a successful empty timeline before inviting the first message", async () => {
  const { element, timelineFails, close } = await openMission("/m/mission/pair", {
    missions: [mission("pair", [])],
    leads: { pair: "idle" },
    timelines: { "lead-pair": [] },
    timelineFails: ["lead-pair"],
    store: memoryStore(),
    fill: true,
  });
  onTestFinished(close);

  const chat = () => element.querySelector("[data-chat-agent='lead-pair'] [data-chat-column]");
  await expect.poll(() => chat()?.querySelector("[role=alert]")).toBeTruthy();
  expect(chat()?.textContent).not.toContain("No messages yet");
  expect(chat()?.textContent).not.toContain("Write the first one below");
  expect(chat()?.textContent).toContain("This chat can’t load right now.");
  expect(chat()?.textContent).toContain("It will load when the connection is back.");

  timelineFails.delete("lead-pair");
  await expect.poll(() => chat()?.textContent, { timeout: 10_000 }).toContain("No messages yet");
  expect(chat()?.textContent).toContain("Write the first one below");
  expect(chat()?.querySelector("[role=alert]")).toBeNull();
});
