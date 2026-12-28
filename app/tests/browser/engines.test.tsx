import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { DefaultsForm } from "@/paseo/account-controls";
import { readEngines, saveEngines } from "@/paseo/engines";
import { ChangeEngines } from "@/paseo/engines-change";
import { DefaultsSection } from "@/paseo/engines-defaults";
import { cli } from "@/paseo/profile-cli.server";
import { readProfiles } from "@/paseo/profiles";

import "@/style.css";

import { enginesChanges, enginesDown, fakeLink, joined } from "./paseo-side";

// Engines: the new-lead defaults and the rolling in a page (the sheet of Accounts holds them).

const answers: Record<string, unknown> = {
  getProvidersSnapshot: {
    entries: [
      {
        provider: "claude",
        label: "Claude",
        modes: [{ id: "auto" }, { id: "plan" }],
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
        modes: [{ id: "auto" }, { id: "plan" }],
        status: "ready",
        enabled: true,
        source: "custom",
        models: [{ id: "opus", label: "Opus" }],
      },
      {
        provider: "codex",
        enabled: true,
        status: "ready",
        label: "Codex",
        modes: [{ id: "auto-review" }, { id: "read-only" }],
        models: [{ id: "gpt" }],
      },
      { provider: "pi", label: "Pi", enabled: true, status: "ready", models: [], modes: [] },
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
        </ScopeProvider>,
      ),
    );
    await live.run(readProfiles, { input: {} });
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
    expect(host.textContent).toContain("the lead normally moves after its turn");
    expect(host.textContent).toContain(
      "If Mission can’t match its permission on the other account, the lead stays where it is.",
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
        </ScopeProvider>,
      ),
    );
    await live.run(readProfiles, { input: {} });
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
    const mode = need(form.querySelector<HTMLSelectElement>("select[name=mode]"));
    const choose = async (field: HTMLSelectElement, value: string) =>
      act(async () => {
        field.value = value;
        field.dispatchEvent(new Event("change", { bubbles: true }));
      });
    await choose(mode, "plan");
    await choose(lead, "work/opus");
    expect(mode.value).toBe("plan");
    await choose(lead, "codex/gpt");
    expect(mode.value).toBe("read-only");
    await choose(lead, "pi/");
    expect(form.textContent).toContain("Plan won’t apply");

    await choose(lead, "claude/opus");
    const back = need(form.querySelector<HTMLSelectElement>("select[name=mode]"));
    expect(back.value).toBe("plan");
    await choose(back, "auto");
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
      // what the form showed before: a file that says other words now refuses the change
      was: {
        lead: { provider: "claude", model: "opus" },
        mode: "auto",
        thinking: "high",
        rotation: { accounts: ["claude", "work"], switchAt: 95, fallback: [] },
      },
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
    doerModes: ["auto"],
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
        </ScopeProvider>,
      ),
    );
    await live.run(readProfiles, { input: {} });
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

test("a provider for doers only is in no list of the form", async () => {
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
    doerOnly: ["pi"],
    mode: "auto",
    thinking: "high",
    ctxMax: 400_000,
    doerModes: ["auto"],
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
        </ScopeProvider>,
      ),
    );
    await live.run(readProfiles, { input: {} });
    await expect.poll(() => host.querySelector("select[name=lead]")).not.toBeNull();

    const lead = host.querySelector("select[name=lead]");
    if (!(lead instanceof HTMLSelectElement)) throw new Error("Missing the lead field");

    expect([...lead.options].map((one) => one.value.split("/")[0])).toEqual(
      expect.arrayContaining(["gone", "claude", "work", "codex"]),
    );
    expect([...lead.options].some((one) => one.value.startsWith("pi/"))).toBe(false);
    const names = [...host.querySelectorAll("input")].map((one) => one.name);
    expect(names.filter((one) => /^(roll|fall):/.test(one))).toEqual([
      ...["roll:claude", "roll:work", "roll:codex", "roll:gone"],
      ...["fall:claude", "fall:work", "fall:codex"],
    ]);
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

test("account permission is Auto review on Codex and a model change preserves a restriction", async () => {
  const fake = fakeLink([], false, { call: async (method) => answers[method] ?? null });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);

  const entry = {
    id: "codex",
    label: "Codex",
    base: "codex",
    status: "ready",
    enabled: true,
    leads: [],
    shared: [],
    models: [{ id: "gpt" }],
    modes: [
      { id: "read-only", label: "Read only" },
      { id: "auto-review", label: "Review" },
    ],
  };
  const book = { server: "home", models: [], entries: [entry] };
  try {
    await act(async () =>
      root.render(
        <ScopeProvider scope={live}>
          <div className="max-w-md mx-auto px-4 pt-6">
            <h2 className="mb-4">Defaults</h2>
            <DefaultsForm book={book} entry={entry} />
          </div>
        </ScopeProvider>,
      ),
    );
    const permission = need(host.querySelector<HTMLSelectElement>("select[name=mode]"));
    expect(permission.selectedOptions[0]!.textContent).toBe("Auto review");

    permission.value = "read-only";
    const model = need(host.querySelector<HTMLSelectElement>("select[name=model]"));
    model.value = "gpt";
    model.dispatchEvent(new Event("change", { bubbles: true }));
    expect(permission.value).toBe("read-only");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    await live.close();
  }
});
