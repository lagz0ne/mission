import { expect, test } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser/context";

import { seen } from "@/paseo/suggest";

import { leg, mission, openMission } from "./mission-screen";

test("file suggestions stay with the far folder, including while waiting or offline", async () => {
  const gate = Promise.withResolvers<void>();
  let offline = false;
  const screen = await openMission("/m/mission/design", {
    missions: [mission("design", [leg("build", "now")])],
    farLeads: { design: "running" },
    onHosts: { "srv-far": { spaces: [], entries: [{ agent: { cwd: "/repo" } }] } },
    calls: {
      getDirectorySuggestions: async () => {
        if (offline) throw new Error("host offline");
        await gate.promise;
        return { entries: [{ path: "src/far.ts", kind: "file" }], error: null };
      },
    },
  });
  try {
    screen.tab
      .controller(seen)
      .set({ "/repo\nsrc": [{ key: "home", text: "home", about: "", insert: "home" }] });
    await expect.poll(() => document.querySelector("[data-composer] textarea")).toBeTruthy();
    const box = document.querySelector<HTMLTextAreaElement>("[data-composer] textarea");
    if (!box) throw new Error("Missing composer");
    const hint = () => document.querySelector("[data-hint]")?.textContent;
    await userEvent.fill(box, "see @src");
    await expect.poll(() => screen.routed).toContain("getDirectorySuggestions srv-far");
    expect(hint()).toBeFalsy();
    gate.resolve();
    await expect.poll(hint).toBe("src/far.ts");

    offline = true;
    await userEvent.fill(box, "see ");
    await userEvent.fill(box, "see @src");
    await expect
      .poll(() => document.querySelector("[role=listbox]")?.textContent)
      .toContain("Stale");
    expect(hint()).toBe("src/far.ts");
  } finally {
    gate.resolve();
    await screen.close();
  }
});
