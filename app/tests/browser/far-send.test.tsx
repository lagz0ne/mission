import { expect, test } from "vite-plus/test";

import { agents } from "@/paseo/chat";
import { say } from "@/paseo/feed";
import { homes } from "@/paseo/homes";
import { hostViews } from "@/paseo/hosts";

import { leg, mission, openMission } from "./mission-screen";

// mission/bugee S1: a plain message to a working far lead went with no behaviour, and its host's daemon then
// interrupts the turn (a sender that is no agent defaults to interrupt). A lead here that works gets steer. A far lead
// must get the same: its far row says how it is; when nothing says, the message steers, it never interrupts.

const open = () => {
  // each message that goes through Paseo's own call: its host and its options
  const messages: string[] = [];
  const screen = openMission("/m/mission/zero-issues", {
    missions: [
      mission("zero-issues", [leg("build", "now")]),
      mission("idle-one", [leg("build", "now")]),
      mission("home-one", [leg("build", "now")]),
    ],
    leads: { "home-one": "running" },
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

test("a message to an idle far lead goes plain, with no behaviour, to its host", async () => {
  const { screen: opening, messages } = open();
  const screen = await opening;
  await expect.poll(() => screen.tab.controller(homes).get()["far-idle-one"]).toBe("srv-far");

  expect(await screen.tab.run(say, { input: { agent: "far-idle-one", text: "Start" } })).toEqual({
    kind: "sent",
  });
  expect(messages).toEqual([]);
  expect(screen.routed).not.toContain("sendAgentMessage srv-far");
  await screen.close();
});

test("an agent on a host's page, not a lead: its host's view says how it is; idle goes plain, working steers", async () => {
  const { screen: opening, messages } = open();
  const screen = await opening;
  await expect
    .poll(() => screen.tab.controller(agents).get().find((one) => one.id === "lead-home-one"))
    .toBeDefined();
  const like = screen.tab.controller(agents).get().find((one) => one.id === "lead-home-one");
  if (!like) throw new Error("no lead here");
  const now = screen.tab.controller(homes).get();
  screen.tab.controller(homes).set({ ...now, "host-idle": "srv-far", "host-busy": "srv-far" });
  screen.tab.controller(hostViews).set({
    "srv-far": {
      state: "done",
      read: true,
      out: false,
      workspaces: [],
      agents: [
        { ...like, id: "host-idle", status: "idle" },
        { ...like, id: "host-busy", status: "running" },
      ],
      error: "",
    },
  });

  expect(await screen.tab.run(say, { input: { agent: "host-idle", text: "Go" } })).toEqual({ kind: "sent" });
  expect(messages).toEqual([]);
  expect(await screen.tab.run(say, { input: { agent: "host-busy", text: "Wait" } })).toEqual({ kind: "sent" });
  expect(messages).toEqual(['["host-busy","Wait",{"images":[],"activeTurnBehavior":"steer"}]']);
  await screen.close();
});

test("a far lead with no row to say how it is: the message steers, it never interrupts", async () => {
  const { screen: opening, messages } = open();
  const screen = await opening;
  await expect.poll(() => screen.tab.controller(homes).get()["far-zero-issues"]).toBe("srv-far");
  // an agent once far stays in homes; its host no longer lists it
  const now = screen.tab.controller(homes).get();
  screen.tab.controller(homes).set({ ...now, "far-gone": "srv-far" });

  expect(await screen.tab.run(say, { input: { agent: "far-gone", text: "Still there?" } })).toEqual({
    kind: "sent",
  });
  expect(messages).toEqual(['["far-gone","Still there?",{"images":[],"activeTurnBehavior":"steer"}]']);
  await screen.close();
});
