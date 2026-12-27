import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { leg, mission, openMission } from "./mission-screen";

import "@/style.css";

const button = (label: string) =>
  document.querySelector<HTMLButtonElement>(`[data-controls] button[aria-label="${label}"]`);

async function pick(from: string, mode: string, target: string, modes: string[] | null) {
  const sent: unknown[] = [];
  const screen = await openMission("/m/mission/design", {
    fill: true,
    missions: [mission("design", [leg("build", "now")])],
    leads: { design: "idle" },
    timelines: {
      "lead-design": [
        {
          seqStart: 1,
          timestamp: "2026-12-17T00:00:00Z",
          item: {
            type: "assistant_message",
            text: "The first draft is ready. Which page should I work on next?",
          },
        },
      ],
    },
    leadProvider: from,
    leadMode: mode,
    calls: {
      getDaemonConfig: () => ({ config: { providers: { violet: { extends: "claude" } } } }),
      listAvailableProviders: () => ({ providers: [{ provider: target, available: true }] }),
      listProviderModels: () => ({ models: [] }),
      listProviderModes: ([provider]) => {
        if (!modes || provider !== target) throw Error("No modes");
        return {
          modes: modes.map((id) => ({ id, label: id === "full-access" ? "Full access" : id })),
        };
      },
      switchAgentProvider: ([, options]) => {
        sent.push(options);
        return {};
      },
    },
  });
  try {
    const chip = () => document.querySelector<HTMLElement>("[data-controls] summary");
    await expect.poll(chip).toBeTruthy();
    chip()?.click();
    button("Profile")?.click();

    await expect.poll(() => button(target)).toBeTruthy();

    const disabled = button(target)?.disabled;
    button(target)?.click();
    return { screen, sent, disabled, chip };
  } catch (error) {
    await screen.close();
    throw error;
  }
}

function send() {
  const box = document.querySelector<HTMLTextAreaElement>("[data-composer] textarea");
  if (!box?.form) throw Error("Missing composer");
  box.value = "Continue";
  box.form.requestSubmit();
}

for (const [from, mode, target, listed, want] of [
  ["violet", "auto", "codex", ["auto", "auto-review"], "auto-review"],
  ["codex", "auto-review", "claude", ["default", "auto"], "auto"],
  ["claude", "plan", "codex", ["full-access", "auto"], "auto"],
  ["codex", "auto", "violet", ["auto", "default"], "default"],
  ["claude", "auto", "codex", ["auto"], "auto"],
  ["claude", "plan", "violet", null, "plan"],
] as const) {
  test(`${from} ${mode} to ${target} with ${listed?.join(", ") ?? "no list"}: the switch sends ${want}`, async () => {
    const { screen, sent } = await pick(from, mode, target, listed && [...listed]);
    try {
      if (want === "default" || (target === "codex" && want === "auto")) {
        const hint = document.querySelector("[data-composer] [role=status]");
        expect(hint?.textContent).toContain(
          want === "default" ? "Always ask" : "Ask outside workspace",
        );
      }

      send();
      await expect.poll(() => sent.length).toBe(1);
      expect(sent[0]).toMatchObject({ provider: target, modeId: want });
    } finally {
      await screen.close();
    }
  });
}

for (const modes of [null, ["full-access"]]) {
  test(`no asking or matching mode (${modes?.join(", ") ?? "missing"}): no switch`, async () => {
    const { screen, disabled, sent } = await pick("claude", "auto", "codex", modes);
    try {
      expect(disabled).toBe(true);
      expect(document.querySelector("[data-controls]")?.textContent).toContain(
        "No safe permission",
      );
      expect(sent).toEqual([]);
    } finally {
      await screen.close();
    }
  });
}

test("choosing a mode by hand changes only the next message", async () => {
  const { screen, sent } = await pick("claude", "auto", "codex", ["auto-review", "full-access"]);
  try {
    const full = () =>
      [...document.querySelectorAll<HTMLButtonElement>("[data-controls] button")].find(
        (b) => b.textContent === "Full access",
      );
    await expect.poll(full).toBeTruthy();
    full()?.click();
    expect(screen.routed.join(" ")).not.toContain("setAgentMode");

    send();
    await expect.poll(() => sent).toMatchObject([{ modeId: "full-access" }]);
  } finally {
    await screen.close();
  }
});

for (const width of [390, 1400]) {
  test(`the permission stays visible above the composer at ${width}`, async () => {
    await page.viewport(width, width === 390 ? 844 : 900);
    const { screen, chip } = await pick("claude", "auto", "codex", ["auto", "auto-review"]);
    const dark = document.documentElement.classList.contains("dark");
    try {
      chip()?.click();
      const hint = () => document.querySelector("[data-composer] [role=status]");
      await expect
        .poll(() => hint()?.textContent)
        .toContain("Next message · Codex · permission: Auto review");
      expect(hint()?.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        document.querySelector("[data-composer] textarea")!.getBoundingClientRect().top,
      );
      await expect
        .poll(() => document.querySelector("[data-chat-pane]")?.textContent)
        .toContain("The first draft");

      if (import.meta.env.VITE_SHOT) {
        document.documentElement.classList.toggle("dark", width === 390);
        await page.screenshot({ path: `../../.shots/mode-${width}.png` });
      }
    } finally {
      document.documentElement.classList.toggle("dark", dark);
      await screen.close();
    }
  });
}
