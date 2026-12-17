import { expect, test } from "vite-plus/test";

import { agents } from "@/paseo/chat";
import { say } from "@/paseo/feed";
import { homes } from "@/paseo/homes";

import { leg, mission, openMission } from "./mission-screen";

// mission/bugee S1: a plain message to a working far lead went with no behaviour, and its host's daemon then
// interrupts the turn (a sender that is no agent defaults to interrupt). A lead here that works gets steer. A far lead
// must never be interrupted: no row read here is sure to be live, so a message to any agent on another host steers
// (Paseo 0.21 starts a turn when it steers an idle agent), unless the human chose to queue it.

const open = () => {
  // each message that goes through Paseo's own call: its host and its options
  const messages: string[] = [];
  const screen = openMission("/m/mission/zero-issues", {
    missions: [
      mission("zero-issues", [leg("build", "now")]),
      mission("idle-one", [leg("build", "now")]),
      mission("home-one", [leg("build", "now")]),
    ],
    leads: { "home-one": "running", "home-idle": "idle" },
    farLeads: { "zero-issues": "running", "idle-one": "idle" },
    calls: {
      sendAgentMessage: (args) => {
        messages.push(JSON.stringify(args));
        return undefined;
      },
    },
  });
  return { screen, messages };
};

test("a message to a working far lead steers its turn on its host, as one to a working lead here does", async () => {
  const { screen: opening, messages } = open();
  const screen = await opening;
  await expect.poll(() => screen.tab.controller(homes).get()["far-zero-issues"]).toBe("srv-far");
  await expect
    .poll(() => screen.tab.controller(agents).get().some((one) => one.id === "lead-home-one"))
    .toBe(true);

  // the far lead works: steer, on its host
  expect(await screen.tab.run(say, { input: { agent: "far-zero-issues", text: "Look here" } })).toEqual({
    kind: "sent",
  });
  expect(messages).toContain('["far-zero-issues","Look here",{"images":[],"activeTurnBehavior":"steer"}]');
  expect(screen.routed).toContain("sendAgentMessage srv-far");

  // the lead here works: steer, here, as before
  expect(await screen.tab.run(say, { input: { agent: "lead-home-one", text: "And here" } })).toEqual({
    kind: "sent",
  });
  expect(messages).toContain('["lead-home-one","And here",{"images":[],"activeTurnBehavior":"steer"}]');
  expect(screen.routed).toContain("sendAgentMessage home");
  await screen.close();
});

test("a message to an idle far lead steers too, on its host: no row read here is sure to be live, and an idle agent starts a turn", async () => {
  const { screen: opening, messages } = open();
  const screen = await opening;
  await expect.poll(() => screen.tab.controller(homes).get()["far-idle-one"]).toBe("srv-far");
  await expect
    .poll(() => screen.tab.controller(agents).get().some((one) => one.id === "lead-home-idle"))
    .toBe(true);

  expect(await screen.tab.run(say, { input: { agent: "far-idle-one", text: "Start" } })).toEqual({
    kind: "sent",
  });
  expect(messages).toEqual(['["far-idle-one","Start",{"images":[],"activeTurnBehavior":"steer"}]']);
  expect(screen.routed).toContain("sendAgentMessage srv-far");

  // the human chose to wait for the turn: queue, on its host
  expect(
    await screen.tab.run(say, { input: { agent: "far-idle-one", text: "After", queue: true } }),
  ).toEqual({ kind: "sent" });
  expect(messages).toContain('["far-idle-one","After",{"images":[],"activeTurnBehavior":"queue"}]');

  // an idle lead here: a plain send, as before (no call of Paseo's own)
  expect(await screen.tab.run(say, { input: { agent: "lead-home-idle", text: "Hi" } })).toEqual({
    kind: "sent",
  });
  expect(screen.routed).not.toContain("sendAgentMessage home");
  expect(messages).toHaveLength(2);
  await screen.close();
});

test("an agent on another host with no lead row (a host page's agent, or a lead its host no longer lists): it steers", async () => {
  const { screen: opening, messages } = open();
  const screen = await opening;
  await expect.poll(() => screen.tab.controller(homes).get()["far-zero-issues"]).toBe("srv-far");
  const now = screen.tab.controller(homes).get();
  screen.tab.controller(homes).set({ ...now, "far-gone": "srv-far" });

  expect(await screen.tab.run(say, { input: { agent: "far-gone", text: "Still there?" } })).toEqual({
    kind: "sent",
  });
  expect(messages).toEqual(['["far-gone","Still there?",{"images":[],"activeTurnBehavior":"steer"}]']);
  expect(screen.routed).toContain("sendAgentMessage srv-far");
  await screen.close();
});
