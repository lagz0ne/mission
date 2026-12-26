import { expect, onTestFinished, test } from "vite-plus/test";

import { formerNames } from "@/board/contract";

import { leg, memoryStore, mission, openMission } from "./mission-screen";

import "@/style.css";

// An old name of a mission (names.json) opens the mission it leads to: from a link, and in a tab that was open on it. A
// mission merged into another keeps its old road, with one line to where it went. Made-up missions of a made-up project.

const former = (slug: string, own: boolean) => ({
  project: "mission",
  slug,
  to: { project: "mission", slug: "throughput" },
  own,
});

const open = async (path: string) => {
  const screen = await openMission(path, {
    missions: [mission("throughput", [leg("plan", "now")]), mission("gym", [leg("lift", "done")])],
    store: memoryStore(),
  });
  onTestFinished(screen.close);
  return screen;
};

test("a link with an old name opens the mission it leads to, and Back does not come to the old name again", async () => {
  const { router, server, element } = await open("/m/mission/gym");
  server.controller(formerNames).set(former("readiness", false));

  await router.navigate({
    to: "/m/$project/$slug",
    params: { project: "mission", slug: "readiness" },
  });
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/throughput");
  await expect.poll(() => element.querySelector("h1")?.textContent).toBe("mission/throughput");
  await expect.poll(() => element.querySelector("[data-leg='plan']")).not.toBeNull();

  router.history.back();
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/gym");
});

test("a tab open on a name goes on when the name starts to lead elsewhere", async () => {
  const { router, server, element } = await open("/m/mission/readiness");
  await expect.poll(() => element.querySelector("h1")?.textContent).toBe("mission/readiness");

  server.controller(formerNames).set(former("readiness", false));
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/throughput");
  await expect.poll(() => element.querySelector("h1")?.textContent).toBe("mission/throughput");
});

test("a merged mission keeps its old road to read, with a link to the mission it is now", async () => {
  const { router, server, element } = await open("/m/mission/gym");
  server.controller(formerNames).set(former("gym", true));

  const line = () => element.querySelector<HTMLElement>("[data-merged]");
  await expect.poll(() => line()?.textContent).toBe("Merged into mission/throughput");
  expect(router.state.location.pathname).toBe("/m/mission/gym");
  expect(element.querySelector("[data-leg='lift']")).not.toBeNull();

  line()?.querySelector("a")?.click();
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/throughput");
  await expect.poll(line).toBeNull();
});
