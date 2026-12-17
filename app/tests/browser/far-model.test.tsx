import { expect, test } from "vite-plus/test";

import { leg, mission, openMission } from "./mission-screen";

test("the model, profiles, and the next message use the far chat's server", async () => {
  const switches: unknown[] = [];
  const screen = await openMission("/m/mission/design", {
    missions: [mission("design", [leg("build", "now")])],
    farLeads: { design: "running" },
    calls: {
      listAvailableProviders: () => ({
        providers: ["claude", "codex", "codex-work"].map((provider) => ({
          provider,
          available: true,
        })),
      }),
      listProviderModels: ([provider]) => ({
        models: [{ id: "m1", label: provider === "codex-work" ? "Work model" : "Claude model" }],
      }),
      switchAgentProvider: (args) => {
        switches.push(args);
        return {};
      },
    },
  });
  try {
    const chip = () => document.querySelector<HTMLElement>("[data-controls] summary");
    await expect.poll(() => chip()?.textContent).toContain("claude");
    chip()?.click();
    const click = async (name: string) => {
      const button = () =>
        document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
      await expect.poll(button).toBeTruthy();
      button()?.click();
    };
    await click("Profile");
    await click("codex-work");
    await click("Model");
    await click("Work model");
    await expect.poll(() => chip()?.textContent).toContain("Work model");
    expect(switches).toEqual([]);
    const box = document.querySelector<HTMLTextAreaElement>("[data-composer] textarea");
    if (!box?.form) throw new Error("Missing composer");
    box.value = "Continue here";
    box.form.requestSubmit();
    await expect
      .poll(() => switches)
      .toEqual([
        [
          "far-design",
          expect.objectContaining({
            provider: "codex-work",
            model: "m1",
            text: "Continue here",
            activeTurnBehavior: "queue",
          }),
        ],
      ]);
    expect(screen.routed).toContain("listAvailableProviders srv-far");
    expect(screen.routed).toContain("listProviderModels srv-far");
    expect(screen.routed).toContain("switchAgentProvider srv-far");
    expect(screen.routed).not.toContain("listProviderModels home");
    expect(screen.sends).toEqual([]);
  } finally {
    await screen.close();
  }
});
