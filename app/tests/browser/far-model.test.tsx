import { expect, test } from "vite-plus/test";

import { say } from "@/paseo/feed";
import { chatProfiles, nextProfiles, planProfile } from "@/paseo/tune";

import { leg, mission, openMission } from "./mission-screen";

test("the model, profiles, and the next message use the far chat's server", async () => {
  const switches: unknown[] = [];
  const screen = await openMission("/m/mission/design", {
    missions: [mission("design", [leg("build", "now")])],
    farLeads: { design: "running" },
    leadMode: "auto",
    calls: {
      getDaemonConfig: () => ({ config: { providers: { "codex-work": { extends: "codex" } } } }),
      listProviderModes: ([provider]) => ({
        modes: provider === "codex-work" ? [{ id: "auto-review", label: "Auto review" }] : [],
      }),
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
      await expect.poll(() => button()?.disabled).toBe(false);
      button()?.click();
    };

    await click("Profile");
    await click("codex-work");
    await click("Model");
    await click("Work model");
    await expect.poll(() => chip()?.textContent).toContain("Work model");
    expect(chip()?.textContent).toContain("codex-work");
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
            modeId: "auto-review",
            text: "Continue here",
            activeTurnBehavior: "queue",
          }),
        ],
      ]);
    expect(screen.routed).toContain("listProviderModes srv-far");
    expect(screen.routed).toContain("listAvailableProviders srv-far");
    expect(screen.routed).toContain("listProviderModels srv-far");
    expect(screen.routed).toContain("switchAgentProvider srv-far");
    expect(screen.routed).not.toContain("listProviderModels home");
    await expect.poll(() => screen.tab.controller(nextProfiles).get()).toEqual({});
    expect(screen.sends).toEqual([]);
  } finally {
    await screen.close();
  }
});

test("bad profile results and an unreachable server leave an error in the picker", async () => {
  let down = false;
  const screen = await openMission("/m/mission/design", {
    missions: [mission("design", [leg("build", "now")])],
    farLeads: { design: "running" },
    calls: {
      listAvailableProviders: () => {
        if (down) throw new Error("host unavailable");
        return { providers: null };
      },
    },
  });
  try {
    const read = () =>
      screen.tab.run(chatProfiles, {
        input: { agent: "far-design", from: "claude" },
      });
    expect(await read()).toMatchObject({
      kind: "failed",
      error: expect.stringContaining("profile list"),
    });
    down = true;
    expect(await read()).toMatchObject({
      kind: "failed",
      error: expect.stringContaining("host unavailable"),
    });

    const agent = "far-design";
    screen.tab.run(planProfile, {
      input: {
        agent,
        choice: {
          provider: "codex",
          source: { provider: "claude", mode: null },
          mode: "auto-review",
          modes: [{ id: "auto-review", label: "Auto review" }],
        },
      },
    });
    const refused = await screen.tab.run(say, {
      input: { agent, text: "Keep the choice", composer: true },
    });
    expect(refused.kind).toBe("failed");
    expect(screen.tab.controller(nextProfiles).get()[agent]?.provider).toBe("codex");
    expect(screen.sends).toEqual([]);
  } finally {
    await screen.close();
  }
});
