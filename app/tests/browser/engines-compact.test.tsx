import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { readCompact } from "@/paseo/engines";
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
