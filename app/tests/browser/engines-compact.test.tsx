import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { compactRows, readCompact, saveCompact } from "@/paseo/engines";
import { CompactSection } from "@/paseo/engines-compact";
import { cli } from "@/paseo/profile-cli.server";

import { fakeLink, joined } from "./paseo-side";

// Engines > Auto compacting in a page: each Claude account says when it compacts, and Set writes the window and %.

const config = {
  providers: { work: { extends: "claude", label: "Work", env: {} as Record<string, string> } },
};

const answers: Record<string, unknown> = {
  getProvidersSnapshot: {
    entries: [
      {
        provider: "work",
        status: "ready",
        enabled: true,
        models: [{ id: "opus", label: "Opus", contextWindowMaxTokens: 1_000_000 }],
      },
    ],
  },
  getDaemonConfig: { config },
};

test("an account on Claude Code's default; Set writes the window and %, and the page says it", async () => {
  const fake = fakeLink([], false, {
    call: async (method, args) => {
      if (method === "patchDaemonConfig") {
        Object.assign(config.providers.work.env, Object(args[0]).providers.work.env);
        return { config };
      }

      return answers[method] ?? null;
    },
  });
  const run = async () => ({ code: 0, out: "{}" });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
    server: [
      preset(cli, async () => ({ run, exec: run, feed: run, where: async (name: string) => name })),
    ],
  });
  const host = document.createElement("div");

  document.body.append(host);
  const root = createRoot(host);

  try {
    await act(async () =>
      root.render(
        <ScopeProvider scope={live}>
          <CompactSection />
        </ScopeProvider>,
      ),
    );
    await live.run(readCompact, { input: {} });
    await expect
      .poll(() => host.querySelector("[data-compact-row=work]")?.textContent)
      .toContain("Claude Code's own default");
    expect(host.textContent).toContain("1 model, windows up to 1000k");

    const form = host.querySelector<HTMLFormElement>("form[aria-label='Compacting of work']");
    const window = form?.querySelector<HTMLInputElement>("input[name=window]");
    const pct = form?.querySelector<HTMLInputElement>("input[name=pct]");
    if (!form || !window || !pct) throw new Error("Missing the form");

    expect(window.value).toBe("1000");
    window.value = "400";
    pct.value = "80";
    await act(async () => form.requestSubmit());

    await expect.poll(() => host.querySelector("[role=status]")?.textContent).toContain("Set.");
    expect(config.providers.work.env).toEqual({
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: "400000",
      CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "80",
    });
    expect(host.querySelector("[data-compact-row=work]")?.textContent).toContain(
      "at 80% of 400k tokens",
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("a read that fails says why; a change the daemon does not keep says so", async () => {
  let gone = true;
  const fake = fakeLink([], false, {
    call: async (method) => {
      if (gone) throw new Error("daemon gone");
      // the daemon drops the patch: nothing changes
      return method === "patchDaemonConfig" ? { config } : (answers[method] ?? null);
    },
  });
  const run = async () => ({ code: 0, out: "{}" });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
    server: [
      preset(cli, async () => ({ run, exec: run, feed: run, where: async (name: string) => name })),
    ],
  });
  const host = document.createElement("div");

  document.body.append(host);
  const root = createRoot(host);

  try {
    await act(async () =>
      root.render(
        <ScopeProvider scope={live}>
          <CompactSection />
        </ScopeProvider>,
      ),
    );
    await live.run(readCompact, { input: {} });
    await expect
      .poll(() => host.querySelector("[role=alert]")?.textContent)
      .toContain("daemon gone");

    gone = false;
    await live.run(readCompact, { input: {} });
    const form = await expect
      .poll(() => host.querySelector<HTMLFormElement>("form[aria-label='Compacting of work']"))
      .not.toBeNull()
      .then(() => host.querySelector<HTMLFormElement>("form[aria-label='Compacting of work']"));
    const pct = form?.querySelector<HTMLInputElement>("input[name=pct]");
    if (!form || !pct) throw new Error("Missing the form");

    pct.value = "50";
    await act(async () => form.requestSubmit());
    await expect
      .poll(() => host.querySelector("[role=alert]")?.textContent)
      .toContain("did not keep");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("a window in an account's --settings (Paseo's extraArgs.settings) shows, also inherited, and Set writes it there and in the env", async () => {
  const patches: Record<string, { env?: object; options?: { extraArgs: { settings: string } } }>[] =
    [];
  const flagged: { providers: Record<string, Record<string, unknown>> } = {
    providers: {
      claude: {
        env: {},
        options: {
          extraArgs: {
            settings: JSON.stringify({
              // a value that is no text (Claude Code reads it as its digits) is kept as it is
              env: {
                CLAUDE_CODE_AUTO_COMPACT_WINDOW: "400000",
                CLAUDE_CODE_SUBAGENT_MODEL: "haiku",
                CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: 2,
              },
              model: "kept",
            }),
          },
        },
      },
      // a profile on Claude with no options of its own: it runs with Claude's --settings
      work: { extends: "claude", env: {} },
      // another harness's options of another shape: the config still reads
      other: { options: { extraArgs: ["--flag"] } },
      // a --settings text that does not read: the env alone
      odd: {
        extends: "claude",
        env: { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "70" },
        options: { extraArgs: { settings: "not json" } },
      },
    },
  };
  const fake = fakeLink([], false, {
    call: async (method, args) => {
      if (method === "patchDaemonConfig") {
        // the daemon keeps each change: env key by key, options as given
        const patch = Object(args[0]).providers;
        patches.push(patch);
        for (const [id, set] of Object.entries<{ env?: object; options?: object }>(patch)) {
          const was = flagged.providers[id] ?? {};
          flagged.providers[id] = {
            ...was,
            env: { ...Object(was.env), ...set.env },
            ...(set.options ? { options: set.options } : {}),
          };
        }
        return { config: flagged };
      }
      if (method === "getDaemonConfig") return { config: flagged };

      return method === "getProvidersSnapshot"
        ? {
            entries: ["claude", "work", "odd"].map((provider) => ({
              provider,
              status: "ready",
              enabled: true,
              models: [],
            })),
          }
        : null;
    },
  });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
  });
  const flag = (id: string) =>
    JSON.parse(Object(flagged.providers[id]?.options).extraArgs.settings);

  try {
    await live.run(readCompact, { input: {} });
    const rows = live.resolve(compactRows);
    if (rows.kind !== "read") throw new Error("no read");
    expect(rows.rows.map((row) => [row.id, row.window, row.pct])).toEqual([
      ["claude", 400_000, null],
      ["work", 400_000, null],
      ["odd", null, 70],
    ]);

    const save = (id: string, window: number, pct: number) =>
      live.run(saveCompact, { input: { id, window, pct } });
    expect(await save("claude", 500_000, 80)).toEqual({ kind: "saved" });
    expect(patches[0]?.claude?.env).toEqual({
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: "500000",
      CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "80",
    });
    // only the key its --settings held changes there: the % is in its env (a profile's own % stays its own)
    expect(flag("claude")).toEqual({
      env: {
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: "500000",
        CLAUDE_CODE_SUBAGENT_MODEL: "haiku",
        CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: 2,
      },
      model: "kept",
    });

    // the profile gets its own copy of Claude's options, with its keys; Claude's stay as they were
    expect(await save("work", 300_000, 60)).toEqual({ kind: "saved" });
    expect(flag("work")).toEqual({
      env: {
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: "300000",
        CLAUDE_CODE_SUBAGENT_MODEL: "haiku",
        CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: 2,
      },
      model: "kept",
    });
    expect(flag("claude").env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe("500000");

    // no window in its --settings: its env only
    expect(await save("odd", 200_000, 50)).toEqual({ kind: "saved" });
    expect(patches[2]?.odd?.options).toBeUndefined();
  } finally {
    await live.close();
  }
});
