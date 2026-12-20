import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { readEngines } from "@/paseo/engines";
import { DefaultsSection } from "@/paseo/engines-defaults";
import { ModelsSection } from "@/paseo/engines-models";
import { cli } from "@/paseo/profile-cli.server";
import { ProfilesSection } from "@/paseo/profiles-screen";

import "@/style.css";

import { fakeLink, joined } from "./paseo-side";

// Engines > Models: two Claude accounts serve the same model, so it shows once with both.

const answers: Record<string, unknown> = {
  getProvidersSnapshot: {
    entries: [
      {
        provider: "claude",
        label: "Claude",
        status: "ready",
        enabled: true,
        source: "builtin",
        models: [
          { id: "opus", label: "Opus" },
          { id: "haiku", label: "Haiku" },
        ],
      },
      {
        provider: "work",
        label: "Claude (work)",
        status: "ready",
        enabled: true,
        source: "custom",
        models: [{ id: "opus", label: "Opus" }],
      },
    ],
  },
  getDaemonConfig: {
    config: {
      providers: { work: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/p/work" } } },
      agentProfiles: [
        { id: "mission-work", provider: "work", name: "Mission · work", model: "opus" },
      ],
    },
  },
  listHosts: { hosts: [] },
  getLastServerInfoMessage: { serverId: "home" },
  fetchAgents: { entries: [], pageInfo: { nextCursor: null } },
  listProviderUsage: { providers: [] },
};

test("a model served by two accounts is one row that names both", async () => {
  const fake = fakeLink([], false, { call: async (method) => answers[method] ?? null });
  const run = async () => ({ code: 0, out: '{"loggedIn":true}' });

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
          <ModelsSection />
          <ProfilesSection />
        </ScopeProvider>,
      ),
    );

    const accounts = (model: string) =>
      [...host.querySelectorAll(`[data-model='${model}'] [data-model-account]`)].map(
        (one) => one.textContent,
      );
    await expect.poll(() => accounts("opus")).toEqual(["Claude", "★ Claude (work)"]);
    expect(accounts("haiku")).toEqual(["Claude"]);
    expect(host.querySelectorAll("[data-model]")).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("Defaults and Rolling show the mission config, with each account's room", async () => {
  const fake = fakeLink([], false, {
    call: async (method) =>
      method === "listProviderUsage"
        ? {
            providers: [
              {
                providerId: "claude",
                displayName: "Claude",
                status: "available",
                planLabel: "Max",
                windows: [
                  { id: "weekly", label: "Weekly", usedPct: 97, resetsAt: "2026-12-21T07:00:00Z" },
                ],
              },
            ],
          }
        : (answers[method] ?? null),
  });
  const run = async () => ({ code: 0, out: '{"loggedIn":true}' });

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
          <DefaultsSection />
          <ProfilesSection />
        </ScopeProvider>,
      ),
    );
    await live.run(readEngines, { input: {} });

    await expect
      .poll(() => host.querySelector("[data-defaults]")?.textContent)
      .toContain("opus on Claude");
    expect(host.querySelector("[data-defaults]")?.textContent).toContain("400k tokens");
    await expect
      .poll(() => host.querySelector("[data-roll='claude']")?.textContent)
      .toContain("out: weekly full until");
    expect(host.querySelector("[data-roll='work']")?.textContent).toContain(
      "Claude (work)60% room",
    );
    expect(host.querySelector("[data-next]")?.textContent).toBe("Claude (work)");
    expect(host.querySelector("[data-rolling]")?.textContent).toContain("95% used");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
