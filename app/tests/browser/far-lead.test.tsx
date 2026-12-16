import { expect, test } from "vite-plus/test";

import { leg, mission, openMission } from "./mission-screen";

// A lead that runs on a linked host (`mission start --host`; make-mission-works-cross-hosts, Done when 4): the home
// daemon does not list it, so the board took the mission for one with no lead. The server watches the linked hosts'
// leads (far.ts); the board's key shows such a lead as it shows one here.

test("the board shows a lead on a linked host as one here: its state, not no lead", async () => {
  const screen = await openMission("/m/mission/idle-one", {
    missions: [mission("zero-issues", [leg("build", "now")]), mission("idle-one", [leg("build", "now")])],
    farLeads: { "zero-issues": "running" },
  });

  const said = (slug: string) => document.querySelector(`[data-lead-of='${slug}']`)?.textContent;
  await expect.poll(() => said("zero-issues")).toBe("zero-issues, lead running");
  expect(said("idle-one")).toBe("idle-one, no lead");
  await screen.close();
});

test("a far lead's mission page: the foot says how the lead is and on which host, opens its chat there, and offers no second lead", async () => {
  const screen = await openMission("/m/mission/zero-issues", {
    missions: [mission("zero-issues", [leg("build", "now")])],
    farLeads: { "zero-issues": "running" },
  });

  const foot = () => document.querySelector("[data-admin='mission/zero-issues'] [data-far-lead]");
  await expect.poll(() => foot()?.querySelector("[data-lead-word]")?.textContent).toBe("The lead works on far");
  expect(foot()?.getAttribute("data-far-lead")).toBe("srv-far");
  expect(foot()?.querySelector("a")?.getAttribute("href")).toBe("/hosts/srv-far/a/far-zero-issues");
  expect(foot()?.querySelector("a")?.textContent).toBe("Open its chat");

  // no Actions menu, so no Start a lead: the mission has its lead, there
  expect(document.querySelector("[data-admin='mission/zero-issues']")?.textContent).not.toContain("Actions");
  await screen.close();
});
