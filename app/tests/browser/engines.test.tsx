import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { readEngines, saveEngines } from "@/paseo/engines";
import { ChangeEngines } from "@/paseo/engines-change";
import { DefaultsSection } from "@/paseo/engines-defaults";
import { ModelsSection } from "@/paseo/engines-models";
import { cli } from "@/paseo/profile-cli.server";
import { ProfilesSection } from "@/paseo/profiles-screen";

import "@/style.css";

import { enginesChanges, enginesDown, fakeLink, joined } from "./paseo-side";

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

test("on a phone, a linked host's models fold, and a provider it cannot run folds away", async () => {
  const snapshot = {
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
        provider: "gemini",
        label: "Gemini",
        status: "unavailable",
        enabled: true,
        source: "builtin",
      },
      {
        provider: "opencode",
        label: "OpenCode",
        status: "ready",
        enabled: false,
        source: "builtin",
      },
    ],
  };
  const fake = fakeLink([], false, {
    call: async (method, _args, server) =>
      method === "listHosts"
        ? { hosts: [{ serverId: "srv_box", label: "box", status: "online", enabled: true }] }
        : method === "getLastServerInfoMessage"
          ? { serverId: server ?? "home" }
          : method === "getProvidersSnapshot"
            ? snapshot
            : method === "listProviderUsage"
              ? {
                  providers: [
                    {
                      providerId: "claude",
                      displayName: "Claude",
                      status: "unavailable",
                      planLabel: null,
                      windows: [],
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
          <ModelsSection />
          <ProfilesSection />
        </ScopeProvider>,
      ),
    );

    await expect.poll(() => host.querySelector("details[data-models='srv_box']")).not.toBeNull();
    const fold = (id: string) =>
      host.querySelector<HTMLDetailsElement>(`details[data-models='${id}']`)?.open;
    expect(fold("home")).toBe(true);
    expect(fold("srv_box")).toBe(false);
    expect(host.querySelector("[data-models='srv_box'] summary")?.textContent).toBe("box2 models");

    // grouped by account: box's rows sit inside each account, in the one list
    const far = "[data-profiles]";
    await expect
      .poll(() => host.querySelector(`${far} details[data-inactive]`)?.textContent ?? "")
      .toContain("Off or unavailable (2)");
    expect(
      host.querySelector(`${far} details[data-inactive] [data-host-account='gemini']`),
    ).not.toBeNull();
    expect(
      host.querySelector(`${far} details[data-inactive] [data-host-account='claude']`),
    ).toBeNull();
    // a provider turned off on the host waits in its fold, to be turned on again
    expect(
      host.querySelector(`${far} details[data-inactive] [data-host-account='opencode']`),
    ).not.toBeNull();
    // the daemon's own "unavailable" is the same tag, not a red line
    await expect
      .poll(() => host.querySelector("[data-profile='claude'] [data-usage]")?.textContent)
      .toBe("no usage");
    // an account with no usage read is one tag, and its border has no bar
    expect(
      host.querySelector(`${far} [data-host-account='claude'] [data-usage]`)?.textContent,
    ).toBe("no usage");
    expect(host.querySelector(`${far} [data-host-account='claude'] [data-usage-edge]`)).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test.each([
  ["a read that fails", "Could not read the models: Paseo is down"],
  [
    "a model list that does not come back",
    "The model list did not come back. Refresh to try again.",
  ],
])("the Models tab with nothing to list says why: %s", async (kind, said) => {
  const fake = fakeLink([], false, {
    call: async (method) => {
      if (kind === "a read that fails") throw new Error("Paseo is down");
      // no server id: the server drops the model list (the book) and keeps the profiles
      return method === "getLastServerInfoMessage" ? null : (answers[method] ?? null);
    },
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
          <ModelsSection />
          <ProfilesSection />
        </ScopeProvider>,
      ),
    );

    await expect.poll(() => host.querySelector("[data-models-none]")?.textContent).toBe(said);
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

/** A field the test needs: missing fails the test. */
function need<T>(found: T | null): T {
  if (found === null) throw new Error("Missing a field");
  return found;
}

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

    const lead = need(form.querySelector<HTMLSelectElement>("select[name=lead]"));
    const work = need(form.querySelector<HTMLInputElement>("input[name='roll:work']"));
    const claude = need(form.querySelector<HTMLInputElement>("input[name='roll:claude']"));

    expect(lead.value).toBe("claude/opus");
    expect([claude.value, work.value]).toEqual(["1", "2"]);
    const details = need(host.querySelector<HTMLDetailsElement>("details[data-change]"));
    const fall = need(form.querySelector<HTMLInputElement>("input[name='fall:claude']"));

    details.open = true;
    lead.value = "work/opus";
    claude.value = "";
    work.value = "1";
    fall.checked = true;
    await act(async () => form.requestSubmit());

    await expect.poll(() => host.querySelector("[role=status]")?.textContent).toContain("Saved.");
    expect(enginesChanges.at(-1)).toEqual({
      lead: { provider: "work", model: "opus" },
      mode: "auto",
      thinking: "high",
      rotation: { accounts: ["work"], switchAt: 95, fallback: ["claude"] },
    });

    // the save reads the file again: the fields show it, and the fold and its word stay
    await expect
      .poll(() => host.querySelector<HTMLSelectElement>("select[name=lead]")?.value)
      .toBe("work/opus");
    expect(host.querySelector("[data-fallback]")?.textContent).toBe("Claude");
    expect(details.isConnected && details.open).toBe(true);
    expect(host.querySelector("[role=status]")?.textContent).toContain("Saved.");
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
      fallback: [],
      rooms: [{ id: "gone", out: false, room: null, back: "", why: "" }],
      next: { account: "gone", why: "" },
    },
  } as const;

  try {
    await act(async () =>
      root.render(
        <ScopeProvider scope={live}>
          <ChangeEngines
            got={{
              ...got,
              rotation: { ...got.rotation, fallback: [], rooms: [...got.rotation.rooms] },
            }}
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

test("a config file that does not read says why; a change the server refuses says why and is not kept", async () => {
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
  enginesDown.now = true;
  const kept = enginesChanges.length;

  try {
    await act(async () =>
      root.render(
        <ScopeProvider scope={live}>
          <DefaultsSection />
        </ScopeProvider>,
      ),
    );
    expect(await live.run(readEngines, { input: {} })).toEqual({
      kind: "failed",
      error: "config.json does not read",
    });
    await expect
      .poll(() => host.querySelector("[role=alert]")?.textContent)
      .toBe("Could not read the defaults: config.json does not read");

    const refused = await live.run(saveEngines, {
      input: {
        lead: { provider: "nobody", model: "" },
        mode: "auto",
        thinking: "high",
        rotation: null,
      },
    });
    expect(refused).toEqual({ kind: "refused", why: "nobody is no account that is on here" });
    expect(enginesChanges).toHaveLength(kept);
  } finally {
    enginesDown.now = false;
    await act(async () => root.unmount());
    host.remove();
  }
});
