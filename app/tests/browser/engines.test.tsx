import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { readEngines } from "@/paseo/engines";
import { ChangeEngines } from "@/paseo/engines-change";
import { DefaultsSection } from "@/paseo/engines-defaults";
import { ModelsSection } from "@/paseo/engines-models";
import { cli } from "@/paseo/profile-cli.server";
import { ProfilesSection } from "@/paseo/profiles-screen";

import "@/style.css";

import { enginesChanges, fakeLink, joined } from "./paseo-side";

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

test("the change form saves the lead and the rolling order, and says so", async () => {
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
          <DefaultsSection />
          <ProfilesSection />
        </ScopeProvider>,
      ),
    );
    await live.run(readEngines, { input: {} });
    await expect.poll(() => host.querySelector("[data-change]")).not.toBeNull();

    const form = host.querySelector("form[aria-label='Change defaults and rolling']");
    if (!(form instanceof HTMLFormElement)) throw new Error("Missing the change form");

    const lead = form.querySelector("select[name=lead]");
    const work = form.querySelector("input[name='roll:work']");
    const claude = form.querySelector("input[name='roll:claude']");
    if (
      !(
        lead instanceof HTMLSelectElement &&
        work instanceof HTMLInputElement &&
        claude instanceof HTMLInputElement
      )
    ) {
      throw new Error("Missing a field");
    }

    expect(lead.value).toBe("claude/opus");
    expect([claude.value, work.value]).toEqual(["1", "2"]);
    lead.value = "work/opus";
    claude.value = "";
    work.value = "1";
    await act(async () => form.requestSubmit());

    await expect.poll(() => host.querySelector("[role=status]")?.textContent).toContain("Saved.");
    expect(enginesChanges.at(-1)).toEqual({
      lead: { provider: "work", model: "opus" },
      mode: "auto",
      thinking: "high",
      rotation: { accounts: ["work"], switchAt: 95 },
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("a lead model or rolling account the server does not offer now stays in the form until it is changed", async () => {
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
  const got = {
    kind: "read",
    lead: { provider: "gone", model: "opus" },
    mode: "auto",
    thinking: "high",
    ctxMax: 400_000,
    rotation: {
      switchAt: 95,
      rooms: [{ id: "gone", out: false, room: null, back: "", why: "" }],
      next: { account: "gone", why: "" },
    },
  } as const;

  try {
    await act(async () =>
      root.render(
        <ScopeProvider scope={live}>
          <ChangeEngines
            got={{ ...got, rotation: { ...got.rotation, rooms: [...got.rotation.rooms] } }}
          />
          <ProfilesSection />
        </ScopeProvider>,
      ),
    );
    await expect.poll(() => host.querySelector("select[name=lead]")).not.toBeNull();

    const lead = host.querySelector("select[name=lead]");
    if (!(lead instanceof HTMLSelectElement)) throw new Error("Missing the lead field");

    expect(lead.value).toBe("gone/opus");
    expect(lead.selectedOptions[0]?.textContent).toContain("not offered here now");
    expect(host.querySelector<HTMLInputElement>("input[name='roll:gone']")?.value).toBe("1");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
