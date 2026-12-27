import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { agents } from "@/paseo/chat";
import { say } from "@/paseo/feed";
import { nextProfiles, picks } from "@/paseo/tune";

import { leg, mission, openMission } from "./mission-screen";

import "@/style.css";

const button = (label: string) =>
  document.querySelector<HTMLButtonElement>(`[data-controls] button[aria-label="${label}"]`);

async function pick(
  from: string,
  mode: string | null,
  target: string,
  modes: string[] | null,
  before?: (screen: Awaited<ReturnType<typeof openMission>>) => Promise<void>,
  slow?: Promise<unknown>,
) {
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
    leadMode: mode ?? undefined,
    calls: {
      getDaemonConfig: () => ({
        config: {
          providers: {
            violet: { extends: "claude" },
            blue: { extends: "codex" },
            slow: { extends: "codex" },
          },
        },
      }),
      listAvailableProviders: () => ({
        providers: [target, ...(slow ? ["slow"] : [])].map((provider) => ({
          provider,
          available: true,
        })),
      }),
      listProviderModels: () => ({ models: [] }),
      listProviderModes: ([provider]) => {
        if (provider === "slow") return slow;
        if (!modes || provider !== target) throw Error("No modes");
        return {
          modes: modes.map((id) => ({
            id,
            label:
              id === "full-access" ? "Full access" : id === "auto" ? "Default Permissions" : id,
          })),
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

    if (before) await before(screen);
    await expect.poll(() => button(target)?.getAttribute("aria-busy")).not.toBe("true");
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
  ["claude", "plan", "codex", ["full-access", "auto", "read-only"], "read-only"],
  ["codex", "read-only", "violet", ["auto", "default", "plan"], "plan"],
  ["claude", "default", "codex", ["auto", "read-only"], "read-only"],
  ["claude", "plan", "violet", null, "plan"],
] as const) {
  test(`${from} ${mode} to ${target} with ${listed?.join(", ") ?? "no list"}: the switch sends ${want}`, async () => {
    const { screen, sent } = await pick(from, mode, target, listed && [...listed]);
    try {
      send();
      await expect.poll(() => sent.length).toBe(1);
      expect(sent[0]).toMatchObject({ provider: target, modeId: want });
    } finally {
      await screen.close();
    }
  });
}

for (const modes of [null, []]) {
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

const change = (
  screen: Awaited<ReturnType<typeof openMission>>,
  provider: string,
  mode: string | null,
) => {
  const list = screen.tab.controller(agents);
  list.set(list.get().map((row) => ({ ...row, provider, mode })));
};

test("a list opened with Full Access uses the live mode when a same-tool account is picked", async () => {
  const { screen, sent } = await pick("codex", "full-access", "blue", null, async (open) => {
    change(open, "codex", "auto");
    await new Promise((done) => requestAnimationFrame(done));
  });
  try {
    send();
    await expect.poll(() => sent).toMatchObject([{ provider: "blue", modeId: "auto" }]);
  } finally {
    await screen.close();
  }
});

for (const [provider, mode] of [
  ["claude", "plan"],
  ["codex", "auto"],
] as const) {
  test(`a queued choice made before a change to ${provider} ${mode} can't switch`, async () => {
    const { screen, sent } = await pick(
      "codex",
      provider === "claude" ? null : "full-access",
      "blue",
      null,
    );
    try {
      const agent = "lead-design";
      const profile = screen.tab.controller(nextProfiles).get()[agent];
      expect(profile?.provider).toBe("blue");
      change(screen, provider, mode);

      const answer = await screen.tab.run(say, {
        input: { agent, text: "Continue", profile, composer: true },
      });
      expect(sent).toEqual([]);
      expect(answer).toMatchObject({ kind: "failed", unsent: true });
      await expect
        .poll(() => document.querySelector("[data-composer] [role=status]")?.textContent)
        .toContain("choose the profile again");
    } finally {
      await screen.close();
    }
  });
}

for (const mode of ["plan", "default", "auto"]) {
  test(`Claude ${mode} never silently becomes workspace-write`, async () => {
    await page.viewport(390, 844);
    const { screen, sent, chip } = await pick("claude", mode, "codex", ["auto", "full-access"]);
    const dark = document.documentElement.classList.contains("dark");
    try {
      const field = document.querySelector<HTMLTextAreaElement>("[data-composer] textarea");
      const hint = () => document.querySelector("[data-composer] [role=status]")?.textContent;
      await expect.poll(hint).toContain("Next message · Codex · choose a permission");
      const pickMode = () =>
        [...document.querySelectorAll<HTMLButtonElement>("[data-controls] button")].find(
          (b) => b.textContent === "Default Permissions",
        );
      expect(pickMode()?.getAttribute("aria-pressed")).toBe("false");
      expect(document.querySelector<HTMLButtonElement>('button[aria-label="Send"]')?.disabled).toBe(
        true,
      );

      send();
      expect(field?.value).toBe("Continue");
      expect(sent).toEqual([]);
      if (import.meta.env.VITE_SHOT && mode === "plan") {
        document.documentElement.classList.add("dark");
        chip()!.click();
        await page.screenshot({ path: "../../.shots/choose-mode-390.png" });
        chip()!.click();
      }

      pickMode()?.click();
      await expect.poll(hint).toContain("Default Permissions");
      send();
      await expect.poll(() => sent).toMatchObject([{ provider: "codex", modeId: "auto" }]);
    } finally {
      document.documentElement.classList.toggle("dark", dark);
      await screen.close();
    }
  });
}

test("a silent profile leaves other choices usable and times out alone", async () => {
  const slow = Promise.withResolvers<unknown>();
  try {
    const { screen } = await pick(
      "claude",
      "auto",
      "codex",
      ["auto-review"],
      async () => {
        expect(button("slow")?.disabled).toBe(true);
        await expect.poll(() => button("codex")?.disabled).toBe(false);
        expect(button("slow")?.textContent).toContain("Checking");
        await expect
          .poll(() => button("slow")?.textContent, { timeout: 6000 })
          .toContain("No safe permission");
      },
      slow.promise,
    );
    slow.resolve({ modes: [] });
    await screen.close();
  } finally {
    slow.resolve({ modes: [] });
  }
});

test("a queued Full Access switch cannot overtake a permission change before its live echo", async () => {
  const { screen, sent } = await pick("codex", "full-access", "blue", null);
  try {
    const agent = "lead-design";
    const profile = screen.tab.controller(nextProfiles).get()[agent];
    screen.tab.controller(picks).set({ [agent]: { mode: { value: "auto", turn: 1, done: true } } });

    const answer = await screen.tab.run(say, {
      input: { agent, text: "Continue", profile, composer: true },
    });
    expect(sent).toEqual([]);
    expect(answer).toMatchObject({ kind: "failed", unsent: true });
  } finally {
    await screen.close();
  }
});
