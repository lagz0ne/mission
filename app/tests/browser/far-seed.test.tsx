import { expect, test } from "vite-plus/test";

import { leg, mission, openMission } from "./mission-screen";

// A far mission's first paint (the page's first data, src/first.server.ts and cmds/browser.tsx): its ledger names a
// linked host that is on, and that host has no lead for it. With only the far leads in the first data, the tab had no
// host's reach till the socket brought farReach: the mission waited on it, or read "The lead is not known now". With
// farReach in the first data, it says its lead at once. (An open far lead is known from farLeads alone: leadOf.)

test("from the page's first data, a far mission whose host is on says its lead before the socket brings farReach, never not known", async () => {
  // each lead word drawn
  const drawn: string[] = [];
  const look = new MutationObserver(() => {
    for (const one of document.querySelectorAll("[data-lead-word]")) {
      drawn.push(one.getAttribute("data-lead-word") ?? "");
    }
    if (document.body.textContent?.includes("The lead is not known now")) drawn.push("not known");
  });
  look.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
  });
  const reach = Promise.withResolvers<void>();
  const screen = await openMission("/m/mission/moved", {
    missions: [{ ...mission("moved", [leg("build", "now")]), host: "far" }],
    farLeads: {},
    first: true,
    // the socket's farReach comes late, as on a slow phone: only the page's first data can say the host is on
    farReply: reach.promise,
  });

  const word = () =>
    document
      .querySelector("[data-admin='mission/moved'] [data-admin-lead] [data-lead-word]")
      ?.getAttribute("data-lead-word");
  await expect.poll(word).toBe("none");
  // said before any of the socket's farReach answers came (it held one back): from the first data
  await expect.poll(() => screen.told.late).toBeGreaterThan(0);
  expect(screen.told.came).toBe(0);
  look.disconnect();
  expect(drawn.filter((one) => one !== "none")).toEqual([]);
  reach.resolve();
  await expect.poll(() => screen.told.came).toBeGreaterThan(0);
  await screen.close();
});
