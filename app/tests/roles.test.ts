import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";

import { writeWatchedConfig } from "@repo/server/config-write.ts";
import { loadConfig } from "@repo/server/core/config.ts";
import { tryFlock } from "@repo/server/core/lock.ts";
import { disk } from "@repo/server/disk.ts";
import { configLock } from "@repo/shared/config-lock.ts";
import { effortHolds } from "@repo/shared/role-defaults.ts";
import { pickAccount, startAccount } from "@repo/src/mission/accounts.ts";
import { cfg, hostOf } from "@repo/src/mission/deps.ts";
import { exits } from "@tinkered/cli/test";
import { capsule, createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test, onTestFinished } from "vite-plus/test";

import { missionPage } from "@/board/page.server";
import { link, paseoServer } from "@/paseo/bridge.server";
import { startAccounts, roleOptions } from "@/paseo/role-options";
import type { Patch, RoleRow, Role } from "@/paseo/roles-contract";
import { rolesRead, rolesSet } from "@/paseo/roles.server";

import { fakeLink } from "./browser/paseo-side";
import { portOn } from "./start-port.mjs";

const fileText =
  '{"lead":"mia/opus","doer":"codex/gpt","other":{"count":9007199254740993,"ratio":1.234567890123456789e-8},"thinking":"high","doerModes":["auto-review"]}';

const catalogue = ["mia", "codex"].map((provider) => ({
  provider,
  status: "ready",
  modes: ["auto", "plan", "auto-review", "full"].map((id) => ({ id })),
  models: (provider === "mia" ? ["opus", "sonnet", "quick"] : ["gpt", "mini"]).map((id) => ({
    id,
    thinkingOptions: (id === "quick" ? ["medium"] : ["high", "medium"]).map((id) => ({ id })),
  })),
}));

async function world(
  env: Record<string, string> = {},
  agentProfiles: unknown[] = [],
  entries: unknown[] = catalogue,
) {
  const root = mkdtempSync(tmpdir() + "/role-");
  const file = root + "/settings";
  writeFileSync(file, fileText, { mode: 0o600 });
  const dir = root + "/.local/share/mission";
  mkdirSync(dir, { recursive: true });
  const support = (roleDefaults: string[]) =>
    writeFileSync(dir + "/.lead-mcp.json", JSON.stringify({ roleDefaults }));
  const config = { providers: { mia: { extends: "claude" } }, agentProfiles };
  const fake = fakeLink([], false, {
    call: async (method) => (method === "getProvidersSnapshot" ? { entries } : { config }),
  });
  const scope = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      paseoServer({ url: "ws://test/ws" }),
      missionPage({
        env: { HOME: root, MISSION_CONFIG: file, ...env },
        ledgers: dir,
        host: hostOf({ backend: disk }),
      }),
    ],
    presets: [preset(link, async () => fake.link)],
  }).ready;
  onTestFinished(async () => {
    await scope.close();
    rmSync(root, { recursive: true, force: true });
  });

  const read = () => scope.run(rolesRead, { input: {} });
  const row = async (role: Role) => {
    const found = (await read())?.rows.find((r) => r.role === role);
    if (!found) throw Error("no row for " + role);
    return found;
  };
  const save = ({ role, was }: RoleRow, patch: Patch) =>
    scope.run(rolesSet, { input: { role, was, patch } });
  return {
    file,
    add: () => scope.run(missionPage.add, { input: { name: "toy", dir: root } }),
    support,
    row,
    save,
    read,
    starts: scope.resolve(startAccounts),
    options: scope.resolve(roleOptions),
    text: () => readFileSync(file, "utf8"),
  };
}

test("a held config lock asks both save paths to try again and leaves the file alone", async () => {
  const w = await world();
  const lead = await w.row("lead");
  const release = await tryFlock(configLock(w.file), 0);
  if (release === "busy") throw Error("Expected to hold the config lock");

  try {
    const why = "Somebody else is saving, try again";
    const [role, project] = await Promise.all([w.save(lead, { model: "sonnet" }), w.add()]);
    expect(role).toEqual({ kind: "refused", why });
    expect(project).toEqual({ kind: "failed", why });
    expect(w.text()).toBe(fileText);
  } finally {
    await release();
  }
  expect(await w.save(lead, { model: "sonnet" })).toEqual({ kind: "saved" });
}, 35_000);

test("an edit alongside the watch preserves roleStarts and the winner's change", async () => {
  const w = await world();
  const roleStarts = { machine: { reviewer: { model: "mia/opus" } } };
  const was = JSON.stringify({ ...JSON.parse(w.text()), roleStarts });
  writeFileSync(w.file, was);
  const lead = await w.row("lead");

  const [saved, watched] = await Promise.all([
    w.save(lead, { model: "sonnet" }),
    writeWatchedConfig(w.file, was, JSON.stringify({ ...JSON.parse(was), watch: true })).then(
      () => true,
      (error: unknown) => {
        expect(String(error)).toContain("changed during the look");
        return false;
      },
    ),
  ]);
  expect(saved).toEqual({ kind: "saved" });
  expect(JSON.parse(w.text())).toMatchObject({
    roleStarts,
    lead: "mia/sonnet",
    ...(watched ? { watch: true } : {}),
  });
});

test("one role saves atomically, keeps exact numbers and refuses a stale edit", async () => {
  const w = await world();
  const lead = await w.row("lead");
  const old = statSync(w.file);
  expect(await w.save(lead, { model: "sonnet", effort: "medium" })).toEqual({ kind: "saved" });
  expect(statSync(w.file).ino).not.toBe(old.ino);
  expect(statSync(w.file).mode).toBe(old.mode);
  expect(w.text()).toContain("9007199254740993");
  expect(w.text()).toContain("1.234567890123456789e-8");

  expect(JSON.parse(w.text())).toEqual({
    ...JSON.parse(fileText),
    lead: "mia/sonnet",
    thinking: "medium",
  });
  expect(await w.save(lead, { mode: "plan" })).toMatchObject({ kind: "refused", changed: true });
  expect(await w.row("reporter")).toMatchObject({ model: "sonnet", effort: "high" });
});

test("with nothing in the config file, the lead is the one Mission starts", async () => {
  const w = await world();
  writeFileSync(w.file, "{}");
  const own = loadConfig({ HOME: "/fake" }, w.file);

  const lead = await w.row("lead");
  expect(lead).toMatchObject({ effort: own.thinking, mode: own.mode });
  expect(`${lead.provider}/${lead.model}`).toBe(own.lead);
  expect(await w.row("reporter")).toMatchObject({
    model: lead.model,
    effort: own.reporterThinking,
  });
});

test("an older controller uses real inheritance and cannot save unsupported fields", async () => {
  const w = await world();
  const project = await w.row("reporter");
  const doer = await w.row("doer");
  expect(project).toMatchObject({
    model: "opus",
    mode: "auto",
    fixed: { model: "From mission lead", mode: "From mission lead" },
  });
  expect(doer).toMatchObject({
    model: "gpt",
    effort: "high",
    mode: "auto-review",
    fixed: { effort: "From mission lead" },
  });
  expect((await w.save(doer, { mode: "auto-review" })).kind).toBe("refused");
  expect((await w.save(project, { model: "sonnet" })).kind).toBe("refused");
  expect((await w.save(doer, { effort: "medium" })).kind).toBe("refused");
  expect(w.text()).toBe(fileText);

  expect((await w.save(project, { effort: "medium" })).kind).toBe("saved");
  expect((await w.save(doer, { model: "mini" })).kind).toBe("saved");
  expect(JSON.parse(w.text())).toEqual({
    ...JSON.parse(fileText),
    reporterThinking: "medium",
    doer: "codex/mini",
  });
});

test("a capable controller still requires catalogue choices and the doer cap", async () => {
  const w = await world();
  w.support(["reporter", "reporterMode", "doerThinking", "doerMode"]);
  const doer = await w.row("doer");
  for (const patch of [{ mode: "full" }, { model: "elsewhere" }, { effort: "max" }]) {
    expect((await w.save(doer, patch)).kind).toBe("refused");
  }
  expect(w.text()).toBe(fileText);
  expect((await w.save(doer, { effort: "medium" })).kind).toBe("saved");
  const reporter = await w.row("reporter");
  expect((await w.save(reporter, { model: "sonnet", mode: "plan" })).kind).toBe("saved");
  expect(JSON.parse(w.text())).toEqual({
    ...JSON.parse(fileText),
    doerThinking: "medium",
    reporter: "mia/sonnet",
    reporterMode: "plan",
  });

  w.support([]);
  expect((await w.save(await w.row("doer"), { effort: "high" })).kind).toBe("refused");
});

test("effective environment and profile values cannot be overwritten from the page", async () => {
  const w = await world({
    MISSION_LEAD: "codex/mini",
    MISSION_THINKING: "medium",
    MISSION_MODE: "auto",
    MISSION_REPORTER_THINKING: "medium",
  });
  const lead = await w.row("lead");
  expect(lead).toMatchObject({
    provider: "codex",
    model: "mini",
    effort: "medium",
    mode: "auto-review",
    fixed: {
      model: "Set by environment",
      effort: "Set by environment",
      mode: "Set by environment",
    },
  });
  expect((await w.save(lead, { model: "gpt" })).kind).toBe("refused");
  expect((await w.save(await w.row("reporter"), { effort: "high" })).kind).toBe("refused");
  expect(w.text()).toBe(fileText);

  const other = await world({}, [
    { provider: "mia", id: "mission-mia", model: "opus", thinkingOptionId: "medium" },
  ]);
  expect((await other.save(await other.row("lead"), { effort: "high" })).kind).toBe("refused");
});

test("no write when the role file is unreadable or missing", async () => {
  const w = await world();
  const lead = await w.row("lead");
  writeFileSync(w.file, "{");
  expect(await w.read()).toBeNull();
  expect((await w.save(lead, { mode: "plan" })).kind).toBe("refused");
  expect(w.text()).toBe("{");

  rmSync(w.file);
  expect((await w.save(lead, { mode: "plan" })).kind).toBe("refused");
  expect(() => w.text()).toThrow();
});

test("a model with different effort levels needs a compatible choice in the same save", async () => {
  const w = await world();
  const lead = await w.row("lead");
  expect((await w.save(lead, { model: "quick" })).kind).toBe("refused");
  expect(w.text()).toBe(fileText);

  writeFileSync(w.file, fileText.replace("{", '{"reporterThinking":"medium",'));
  expect((await w.save(await w.row("lead"), { model: "quick", effort: "medium" })).kind).toBe(
    "saved",
  );
});

test("changing a lead preserves the inherited doer engine and refuses an incompatible project manager", async () => {
  const w = await world();
  const before = JSON.stringify({ lead: "mia/opus", thinking: "high" });
  writeFileSync(w.file, before);
  const lead = await w.row("lead");
  expect(await w.save(lead, { model: "quick", effort: "medium" })).toMatchObject({
    kind: "refused",
    why: expect.stringContaining("Project manager"),
  });
  expect(w.text()).toBe(before);

  expect((await w.save(lead, { model: "sonnet" })).kind).toBe("saved");
  expect(JSON.parse(w.text())).toEqual({ lead: "mia/sonnet", thinking: "high", doer: "mia/opus" });
});

test("a model change writes the doer's old engine even when the lead was provider-only", async () => {
  const w = await world();
  writeFileSync(w.file, JSON.stringify({ lead: "mia" }));
  expect((await w.save(await w.row("lead"), { model: "sonnet" })).kind).toBe("saved");
  expect(JSON.parse(w.text()).doer).toBe("mia");
});

test("a shared effort cannot leave the doer unable to start", async () => {
  const w = await world();
  const before = JSON.stringify({ lead: "mia/opus", doer: "mia/quick", thinking: "medium" });
  writeFileSync(w.file, before);
  expect(await w.save(await w.row("lead"), { effort: "high" })).toMatchObject({
    kind: "refused",
    why: expect.stringContaining("Doer"),
  });
  expect(w.text()).toBe(before);
});

test("a stale lead form cannot change a role that began inheriting meanwhile", async () => {
  const w = await world();
  w.support(["reporterMode"]);
  const lead = await w.row("lead");

  w.support([]);
  expect(await w.save(lead, { mode: "plan" })).toMatchObject({ kind: "refused", changed: true });
  expect(w.text()).toBe(fileText);
});

test("a rolling profile that pins effort prevents a silently ignored edit", async () => {
  const w = await world({}, [
    { provider: "mia", id: "mission-mia", model: "opus" },
    { provider: "codex", id: "mission-codex", model: "gpt", thinkingOptionId: "high" },
  ]);
  const before = JSON.stringify({ lead: "mia", rotation: { accounts: ["codex"] } });
  writeFileSync(w.file, before);
  expect((await w.save(await w.row("lead"), { effort: "medium" })).kind).toBe("refused");
  expect(w.text()).toBe(before);
});

test("rolling starts use only the accounts that can be picked", async () => {
  const w = await world({}, [
    { provider: "mia", id: "mission-mia", model: "opus" },
    { provider: "codex", id: "mission-codex", model: "gpt" },
  ]);
  writeFileSync(w.file, JSON.stringify({ lead: "mia", rotation: { accounts: ["codex"] } }));
  const lead = await w.row("lead");
  expect((await w.save(lead, { model: "mini" })).kind).toBe("saved");
  expect(JSON.parse(w.text()).lead).toBe("mia/mini");
});

test("a controller with separate fields keeps the other starts unchanged", async () => {
  const w = await world();
  w.support(["reporter", "reporterMode", "doerThinking"]);
  writeFileSync(w.file, JSON.stringify({ lead: "codex/gpt", mode: "auto" }));
  const lead = await w.row("lead");

  expect((await w.save(lead, { model: "mini", mode: "full", effort: "medium" })).kind).toBe(
    "saved",
  );
  expect(JSON.parse(w.text())).toMatchObject({
    reporter: "codex/gpt",
    reporterMode: "auto",
    doer: "codex/gpt",
    doerThinking: "high",
  });
  expect(await w.row("reporter")).toMatchObject({ model: "gpt", mode: "auto-review" });
});

test("a rolling pin on just one account still prevents saving shared effort", async () => {
  const w = await world({}, [
    { provider: "mia", id: "mission-mia", model: "opus" },
    { provider: "codex", id: "mission-codex", model: "gpt", thinkingOptionId: "high" },
  ]);
  const before = JSON.stringify({ lead: "mia", rotation: { accounts: ["mia", "codex"] } });
  writeFileSync(w.file, before);

  expect((await w.save(await w.row("lead"), { effort: "medium" })).kind).toBe("refused");
  expect(w.text()).toBe(before);
});

const command = capsule({
  label: "role-picker",
  config: { cfg },
  exports: { pickAccount, startAccount },
});

// Give each account the most room once. All are available, so the union is the
// set that can start with this role's settings. Fallback starts use their own.
async function commandStarts(file: string, accounts: string[]) {
  const config = loadConfig({ HOME: "/fake" }, file);
  const picker = command({ cfg: { ...config, cacheDir: config.home } });
  const live = await createScope({ capsules: [picker] }).ready;
  const picked = new Set<string>();
  try {
    for (const most of ["mia", ...accounts]) {
      const usage = accounts.map((id) => ({
        id,
        status: "available",
        error: "",
        windows: [{ id: "5h", usedPct: id === most ? 5 : 50, resetsAt: "" }],
      }));
      const input = { lead: config.lead, usage, now: 1000, bases: { mia: "claude" } };
      const result = live.run(picker.pickAccount, { input });
      if (!result.fallback) picked.add(result.provider);
    }
    return picked;
  } finally {
    await live.close();
  }
}

for (const fallback of [undefined, "configured", "same-family-first", "same-family-only"]) {
  for (const accounts of [["claude", "mia", "codex"], ["codex"], []]) {
    test(
      "role starts match pickAccount for " +
        (fallback ?? "default") +
        " on " +
        (accounts.join(",") || "empty"),
      async () => {
        // the daemon lists every login the config names: a start picks no other
        const w = await world({}, [], [...catalogue, { ...catalogue[0], provider: "claude" }]);
        writeFileSync(
          w.file,
          JSON.stringify({ lead: "mia", rotation: { accounts }, rotationStrategy: { fallback } }),
        );
        const book = await w.read();
        const expected = await commandStarts(w.file, accounts);

        for (const role of ["lead", "reporter"] as const) {
          expect(new Set(w.starts(book!, await w.row(role)))).toEqual(expected);
        }
        expect(w.starts(book!, await w.row("doer"))).toEqual(["mia"]);
      },
    );
  }
}

test("same family only keeps the original tool and rejects another tool's model", async () => {
  const w = await world({}, [
    { provider: "mia", id: "mission-mia", model: "opus", thinkingOptionId: "medium" },
    { provider: "codex", id: "mission-codex", model: "gpt", thinkingOptionId: "high" },
  ]);
  const before = JSON.stringify({
    lead: "mia",
    rotation: { accounts: ["codex"] },
    rotationStrategy: { fallback: "same-family-only" },
  });
  writeFileSync(w.file, before);
  const lead = await w.row("lead");

  expect((await w.save(lead, { model: "mini" })).kind).toBe("refused");
  expect(w.text()).toBe(before);
  expect(w.options((await w.read())!, lead, {})).toMatchObject({
    model: { value: "opus" },
    effort: { value: "medium" },
    mode: { value: "auto" },
  });
});

for (const change of [
  { rotationStrategy: { fallback: "same-family-only" } },
  { rotationStrategy: { running: "interrupt" } },
  { rotation: { accounts: ["mia"], fallback: ["codex"] } },
]) {
  test("stale role form after " + JSON.stringify(change), async () => {
    const w = await world();
    const initial = { lead: "mia/opus", rotation: { accounts: ["mia"] } };
    writeFileSync(w.file, JSON.stringify(initial));
    const lead = await w.row("lead");

    const next = JSON.stringify({ ...initial, ...change });
    writeFileSync(w.file, next);
    expect(await w.save(lead, { model: "sonnet" })).toMatchObject({
      kind: "refused",
      changed: true,
    });
    expect(w.text()).toBe(next);
  });
}

test("a strategy this app does not understand is read only", async () => {
  const w = await world();
  const before = JSON.stringify({ lead: "mia/opus", rotationStrategy: { fallback: "future" } });
  writeFileSync(w.file, before);

  expect((await w.save(await w.row("lead"), { model: "sonnet" })).kind).toBe("refused");
  expect(w.text()).toBe(before);
});

test("the lead preview names exactly the missing engines the save will write", async () => {
  const w = await world();
  writeFileSync(w.file, JSON.stringify({ lead: "mia/opus" }));
  expect((await w.row("lead")).keep).toEqual(["doer"]);
  w.support(["reporter"]);
  const lead = await w.row("lead");
  expect(lead.keep).toEqual(["reporter", "doer"]);

  writeFileSync(w.file, JSON.stringify({ lead: "mia/opus", reporter: "mia/opus" }));
  expect(await w.save(lead, { model: "sonnet" })).toMatchObject({ kind: "refused", changed: true });
  const current = await w.row("lead");
  expect(current.keep).toEqual(["doer"]);
  expect((await w.save(current, { model: "sonnet" })).kind).toBe("saved");
  expect((await w.row("lead")).keep).toEqual([]);
});

test("the command reads the role edit and unrelated file values survive exactly", async () => {
  const w = await world();
  const unknown = '"futureSetting": "leave this field alone"';
  const large = '"count": 900719925474099312345';
  writeFileSync(
    w.file,
    "{" +
      unknown +
      "," +
      large +
      ',"lead":"mia/opus","doer":"codex/gpt","mode":"plan","thinking":"high"}',
  );
  const read = () => loadConfig({ HOME: "/fake" }, w.file);
  const before = read();

  expect(await w.save(await w.row("lead"), { model: "sonnet", effort: "medium" })).toEqual({
    kind: "saved",
  });
  expect(read()).toEqual({ ...before, lead: "mia/sonnet", thinking: "medium" });
  expect(w.text()).toContain(large);
  expect(w.text()).toContain(unknown);
});

test("a provider for doers only is offered for no role; a file that names it says so and takes no save", async () => {
  const w = await world();
  const doerOnly = { codex: { models: ["gpt"], effort: "high" } };
  expect((await w.read())?.profiles.map((one) => one.id)).toEqual(["mia", "codex"]);
  writeFileSync(w.file, JSON.stringify({ lead: "mia/opus", doerOnly }));
  const book = await w.read();
  expect(book?.profiles.map((one) => one.id)).toEqual(["mia"]);
  expect(book).not.toHaveProperty("wrong");
  expect((await w.save(await w.row("lead"), { effort: "medium" })).kind).toBe("saved");

  const wrong = JSON.stringify({ lead: "mia/opus", reporter: "codex/gpt", doerOnly });
  writeFileSync(w.file, wrong);
  expect(await w.read()).toMatchObject({
    wrong:
      "The settings file names Codex as project manager. Codex is for doers only. Change it there.",
  });
  expect(await w.save(await w.row("lead"), { effort: "medium" })).toEqual({
    kind: "refused",
    why: "Codex is for doers only",
  });
  expect(w.text()).toBe(wrong);
});

// The chat's own start on one fake daemon: account.start, effortHolds and the daemon port, as the command runs them.
type Models = { id: string; aliases?: string[]; isSelectable?: boolean; levels: string[] }[];

const listed = (models: Models) =>
  models.map(({ levels, ...model }) => ({
    ...model,
    thinkingOptions: levels.map((id) => ({ id })),
  }));

type Daemon = {
  profiles: unknown[];
  codex: Models;
  env?: Record<string, string>;
  /** The logins that are switched on; none said: all. */
  have?: string[];
};

async function chatStarts(file: string, daemon: Daemon) {
  const config = loadConfig({ HOME: "/fake", ...daemon.env }, file);
  const bases = { mia: "claude" };
  const starter = command({ cfg: { ...config, cacheDir: config.home } });
  const live = await createScope({ capsules: [starter] }).ready;
  // Codex has the most room: a pick that does not keep its kind goes there.
  const windows = [{ id: "5h", usedPct: 5, resetsAt: "" }];
  const usage = [{ id: "codex", status: "available", error: "", windows }];
  const input = { slug: "reporter", usage, now: 1000, bases, have: daemon.have };
  const start = live.run(starter.startAccount, { input });
  await live.close();

  const asked: { thinkingOptionId?: string }[] = [];
  const port = portOn({
    fetchWorkspaces: async () => ({ entries: [{ id: "w", workspaceDirectory: "/project" }] }),
    createAgent: async (request: { thinkingOptionId?: string }) => {
      asked.push(request);
      return { id: "chat" };
    },
    getDaemonConfig: async () => ({ config: { providers: {}, agentProfiles: daemon.profiles } }),
    listProviderModels: async () => ({ models: listed(daemon.codex) }),
  });
  await port.run({
    ...effortHolds(config, "reporter", start, false),
    workspace: "w",
    title: "chat",
    labels: { role: "lead" },
    mode: "auto",
    prompt: "start",
    provider: start.provider,
    thinking: start.thinking,
  });
  return asked[0]?.thinkingOptionId ?? "";
}

const astra = { id: "astra", levels: ["medium", "high", "xhigh"] };
const named = { reporter: "codex/astra", reporterThinking: "high" };
const medium = { model: "astra", thinkingOptionId: "medium" };

const starts: [string, object, { model: string; thinkingOptionId?: string }, Models, string][] = [
  ["a named effort over the profile's", named, medium, [astra], "high"],
  [
    "another kind picked for the chat's words",
    { reporter: "mia/opus", reporterThinking: "xhigh" },
    medium,
    [astra],
    "medium",
  ],
  ["another kind picked for the lead's words", { lead: "mia/opus" }, medium, [astra], "medium"],
  [
    "the chat's words picked elsewhere keep a level that every kind knows",
    { reporter: "mia/opus", reporterThinking: "high" },
    medium,
    [astra],
    "high",
  ],
  [
    "a profile that names the model by an alias",
    { reporter: "codex", reporterThinking: "high" },
    { model: "best", thinkingOptionId: "medium" },
    [{ ...astra, aliases: ["best"] }],
    "high",
  ],
  [
    "a profile model that may not be picked",
    { reporterThinking: "high" },
    medium,
    [{ ...astra, isSelectable: false }],
    "medium",
  ],
  ["a profile with no effort", named, { model: "astra" }, [astra], "high"],
  ["no effort in the profile, another kind", { lead: "mia/opus" }, { model: "astra" }, [astra], ""],
];

for (const [what, words, profile, codex, effort] of starts) {
  test("the page shows the effort a new project chat starts on: " + what, async () => {
    const profiles = [{ provider: "codex", id: "mission-codex", ...profile }];
    const opus = {
      provider: "mia",
      status: "ready",
      models: listed([{ id: "opus", levels: ["high"] }]),
    };
    const entries = [opus, { provider: "codex", status: "ready", models: listed(codex) }];
    const w = await world(
      {},
      profiles,
      entries.map((one) => ({ ...one, modes: [{ id: "auto" }] })),
    );
    w.support(["reporter", "reporterMode"]);
    const config = { lead: "codex/astra", rotation: { accounts: ["codex"] }, ...words };
    writeFileSync(w.file, JSON.stringify(config));

    const page = w.options((await w.read())!, await w.row("reporter"), {}).effort;
    const asked = await chatStarts(w.file, { profiles, codex });
    expect({ page: page.value, start: asked }).toEqual({ page: effort, start: effort });
  });
}

// The page picks as the start does: it keeps its kind where the start does, and passes by a login that is switched off.
type Pick = {
  words: object;
  rotation: string[];
  profile: { provider: string; model: string; thinkingOptionId?: string };
  env?: Record<string, string>;
  off?: "codex";
  effort: string;
};

const picks: [string, Pick][] = [
  [
    "a Claude plan chat with only Codex rolling",
    {
      words: { reporter: "mia/opus", reporterMode: "plan" },
      rotation: ["codex"],
      profile: { provider: "codex", ...medium },
      effort: "high",
    },
  ],
  [
    "both rolling and a lead named by the environment",
    {
      words: { reporterThinking: "medium" },
      rotation: ["mia", "codex"],
      profile: { provider: "codex", model: "astra" },
      env: { MISSION_LEAD: "mia/opus" },
      effort: "medium",
    },
  ],
  [
    "a switched-off Codex as the only rolling login",
    {
      words: { reporter: "mia/opus" },
      rotation: ["codex"],
      profile: { provider: "mia", model: "opus", thinkingOptionId: "medium" },
      off: "codex",
      effort: "medium",
    },
  ],
];

for (const [what, { words, rotation, profile, env, off, effort }] of picks) {
  test("the page picks the chat's account as its start does: " + what, async () => {
    const profiles = [{ id: "mission-" + profile.provider, ...profile }];
    const claude = listed([{ id: "opus", levels: ["medium", "high"] }]);
    const entries = (["mia", "codex"] as const).map((provider) => ({
      provider,
      status: "ready",
      enabled: provider !== off,
      modes: [{ id: "auto" }],
      models: provider === "codex" ? listed([astra]) : claude,
    }));
    const w = await world(env, profiles, entries);
    w.support(["reporter", "reporterMode"]);
    writeFileSync(
      w.file,
      JSON.stringify({ lead: "codex/astra", rotation: { accounts: rotation }, ...words }),
    );

    const page = w.options((await w.read())!, await w.row("reporter"), {}).effort;
    const have = entries.filter((one) => one.enabled).map((one) => one.provider);
    const asked = await chatStarts(w.file, { profiles, codex: [astra], env, have });
    expect({ page: page.value, start: asked }).toEqual({ page: effort, start: effort });
  });
}
