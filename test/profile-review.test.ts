// What the review of leg profiles found (mission/new-feature): ways round the assignment. The fake Paseo and launcher of
// test/profile-world.ts; the races are made by changing the file or an entry from inside a call that the start makes.
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { startPlugin } from "../server/plugin.ts";
import { cleanUp, ID, KEY, MODEL, PROVIDER, type World, world } from "./profile-world.ts";

afterEach(cleanUp);

const START = ["doer", "start", KEY, "brief"], FIRST = ["new", KEY, "goal", "--first-doer", "v1"];
const REFUSED = (why: string) => `mission: ${ID} takes no doer of ${KEY} now: ${why}. No doer was started\n`;
const LEAVE = `mission: the doer of ${KEY} is assigned to ${ID}: leave --model out, or change the assignment\n`;
const UNDER_WAY = "its assignment or its Paseo profile changed while the start was under way";
const add = (w: World) => w.cli(["profile", "add", KEY, "trial", MODEL, "--launcher", w.launcher]);
const doers = (w: World) => w.runs().filter((r) => r.labels.role === "doer").map((r) => r.provider);
const status = async (w: World) => JSON.parse((await w.cli(["doer", "status", KEY, "--json"])).out);
const row = (w: World, model: string) => w.write((c) => { c.roleStarts.missions[KEY].doer = { model }; });

test("a first doer that names a provider for doers only is refused while a profile is assigned", async () => {
  const w = world({ config: { doerOnly: { pi: { effort: "high", models: ["m"] } } } });
  w.over.providers = async () => ["codex", "pi", ID];
  const old = w.port().moveModels!;
  w.over.moveModels = async (id, cwd) => (id === "pi" ? [{ id: "m", names: [], efforts: [] }] : old(id, cwd));
  w.over.providerModels = async () => [{ id: "m", label: "in Mission's box" }];
  expect((await w.cli([...FIRST, "--doer-model", "pi/m"])).code).toBe(0);
  await w.keeper().look();
  expect(doers(w)).toEqual([]);
  expect((await status(w)).reason).toEqual({ code: "permission_refused", message: LEAVE.slice("mission: ".length, -1) });
});

test("the first profile add while the first doer's look runs is seen", async () => {
  const w = world({ config: { roleStarts: undefined } }), keeper = w.keeper();
  expect((await w.cli(FIRST)).code).toBe(0);
  w.says({ state: "blocked" });
  let added = -1;
  const agents = w.port().agents;
  w.over.agents = async (view) => { if (added === -1) { added = 1; added = (await add(w)).code; } return agents(view); };
  await keeper.look();
  expect(added).toBe(0);
  expect(doers(w)).toEqual([]);
});

test("a config file that goes or breaks under a start refuses it, when a profile was assigned", async () => {
  const gone = world();
  expect((await gone.cli(FIRST)).code).toBe(0);
  const agents = gone.port().agents;
  gone.over.agents = async (view) => { if (existsSync(gone.file)) unlinkSync(gone.file); return agents(view); };
  await gone.keeper().look();
  expect(doers(gone)).toEqual([]);

  const broken = world();
  broken.entered();
  const list = broken.port().agents;
  broken.over.agents = async (view) => { writeFileSync(broken.file, "{"); return list(view); };
  const r = await broken.cli(START);
  expect([r.code, r.err]).toEqual([1, REFUSED("the role settings do not read")]);
  expect(broken.made()).toEqual([]);
});

test("with no profile named, a config file that goes under a start changes nothing", async () => {
  const w = world({ config: { roleStarts: {} } });
  const agents = w.port().agents;
  w.over.agents = async (view) => { if (existsSync(w.file)) unlinkSync(w.file); return agents(view); };
  expect((await w.cli(START)).code).toBe(0);
  expect(doers(w)).toEqual(["codex/doer-model"]);
});

for (const path of ["the command", "the first doer"] as const)
  test(`a row that is replaced while the launcher checks starts nothing: ${path}`, async () => {
    const w: World = world({ exec: async () => {
      row(w, "layer-other/" + MODEL);
      return { code: 0, out: JSON.stringify({ project: "proj", mission: "one", role: "doer", state: "ready", models: [MODEL] }), err: "" };
    } });
    w.entered();
    if (path === "the command") expect((await w.cli(START)).err).toBe(REFUSED(UNDER_WAY));
    else { expect((await w.cli(FIRST)).code).toBe(0); await w.keeper().look(); expect((await status(w)).state).toBe("blocked"); }
    expect(doers(w)).toEqual([]);
    expect(w.places()).toEqual([]);
  });

/** The entry is turned off by the time its nth read comes: 1 in the checks, 2 before the place is booked, 3 before the run
 *  call. */
const offAt = (w: World, n: number) => {
  let reads = 0;
  w.over.providerEntries = async () => (++reads >= n ? { [ID]: { ...w.entry, enabled: false } } : w.get().providerSets ?? {});
};
for (const [when, n] of [["before its place is booked", 2], ["before the run call", 3]] as const)
  for (const path of ["the command", "the first doer"] as const)
    test(`an entry that is turned off ${when} starts nothing and keeps no place: ${path}`, async () => {
      const w = world();
      w.entered();
      if (path === "the first doer") expect((await w.cli(FIRST)).code).toBe(0);
      const before = w.runs().length;
      offAt(w, n);
      if (path === "the command") expect((await w.cli(START)).err).toBe(REFUSED(UNDER_WAY));
      else { await w.keeper().look(); expect((await status(w)).reason.message).toBe(REFUSED(UNDER_WAY).slice("mission: ".length, -1)); }
      expect(w.runs()).toHaveLength(before);
      expect(w.places()).toEqual([]);
    });

// off, ready, off, off reached the run call: what was judged must be what the later reads are held against
for (const [what, bad] of [["off", "off"], ["another", "another"], ["unreadable", "unreadable"]] as const)
  for (const path of ["the command", "the first doer"] as const)
    test(`an entry that is ${what} at each read but the second starts nothing: ${path}`, async () => {
      const w = world();
      w.entered();
      if (path === "the first doer") expect((await w.cli(FIRST)).code).toBe(0);
      let reads = 0;
      w.over.providerEntries = async () => {
        if (++reads === 2) return w.get().providerSets ?? {};
        if (bad === "unreadable") throw new Error("no config");
        return { [ID]: bad === "off" ? { ...w.entry, enabled: false } : { extends: "claude" } };
      };
      if (path === "the command") expect((await w.cli(START)).code).toBe(1);
      else { await w.keeper().look(); expect((await status(w)).state).toBe("blocked"); }
      expect(doers(w)).toEqual([]);
      expect(w.places()).toEqual([]);
    });

test("a late refusal leaves the new worktree with its uncommitted file, names it, and the start run again works", async () => {
  const w = world({ config: { worktrees: { proj: true } } });
  for (const a of [["init", "-q", "-b", "main"], ["add", "."], ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "start"], ["clone", "-q", "--bare", ".", "../origin.git"], ["remote", "add", "origin", "../origin.git"], ["fetch", "-q", "origin"]])
    expect(Bun.spawnSync(["git", ...a], { cwd: w.proj }).exitCode).toBe(0);
  w.entered();
  expect((await w.cli(["start", KEY])).code).toBe(0);
  expect((await w.cli(START)).code).toBe(0);
  const places = w.places(), make = w.port().createWorktree;
  let tree = "";
  w.over.createWorktree = async (x) => {
    const made = await make(x);
    tree = made.dir;
    writeFileSync(join(tree, "scratch.txt"), "not committed\n");
    w.entered({ ...w.entry, enabled: false });
    return made;
  };
  const second = [...START, "--second", "the API part"];
  const r = await w.cli(second);
  expect([r.code, r.err]).toEqual([1, REFUSED(UNDER_WAY).slice(0, -1) + `. Its worktree stays: ${tree} on m-one-d2\n`]);
  expect(readFileSync(join(tree, "scratch.txt"), "utf8")).toBe("not committed\n");
  expect(doers(w)).toHaveLength(1);
  expect(w.places()).toEqual(places);
  expect(w.get().calls.filter((c) => c.op === "ws-archive")).toEqual([]);

  delete w.over.createWorktree;
  w.entered();
  const again = await w.cli(second);
  expect(again.code).toBe(0);
  expect(again.out).toContain(`its worktree: ${tree} on m-one-d2 (there already)`);
  expect(doers(w)).toHaveLength(2);
});

const CHANGED = REFUSED(UNDER_WAY);
const brokenRow = (w: World) => w.write((c) => { c.roleStarts = { missions: { [KEY]: { doer: {} } } }; });
// no row and a broken row read the same, so the doer was run and the hook then denied it
for (const when of ["while the launcher checks", "between the place and the run call"] as const)
  for (const path of ["the command", "the first doer"] as const)
    test(`a broken row that comes ${when} starts nothing and keeps no place: ${path}`, async () => {
      const early = when === "while the launcher checks";
      const w: World = world({ config: { roleStarts: {} }, ...(early ? { exec: async () => {
        brokenRow(w);
        return { code: 0, out: JSON.stringify({ project: "proj", mission: "one", role: "doer", state: "ready", models: [MODEL] }), err: "" };
      } } : {}) });
      w.entered();
      if (path === "the first doer") expect((await w.cli([...FIRST, "--doer-model", PROVIDER])).code).toBe(0);
      // the second read of the entry is the one before the place is booked
      let reads = 0;
      if (!early) w.over.providerEntries = async () => { if (++reads === 2) brokenRow(w); return w.get().providerSets ?? {}; };
      if (path === "the command") expect((await w.cli([...START, "--model", PROVIDER])).err).toBe(CHANGED);
      else { await w.keeper().look(); expect((await status(w)).reason.message).toBe(CHANGED.slice("mission: ".length, -1)); }
      expect(doers(w)).toEqual([]);
      expect(w.places()).toEqual([]);
    });

test("with no profile, a broken row that comes during a start changes nothing", async () => {
  const w = world({ config: { roleStarts: {} } });
  const agents = w.port().agents;
  w.over.agents = async (view) => { brokenRow(w); return agents(view); };
  expect((await w.cli(START)).code).toBe(0);
  expect(doers(w)).toEqual(["codex/doer-model"]);
});

/** A mission with its worktree and one doer, then a second; once its worktree is made something goes wrong. */
const secondAfter = async (wrong: (w: World, made: () => boolean) => void) => {
  const w = world({ config: { worktrees: { proj: true } } });
  for (const a of [["init", "-q", "-b", "main"], ["add", "."], ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "start"], ["clone", "-q", "--bare", ".", "../origin.git"], ["remote", "add", "origin", "../origin.git"], ["fetch", "-q", "origin"]])
    expect(Bun.spawnSync(["git", ...a], { cwd: w.proj }).exitCode).toBe(0);
  w.entered();
  expect((await w.cli(["start", KEY])).code).toBe(0);
  expect((await w.cli(START)).code).toBe(0);
  const places = w.places(), make = w.port().createWorktree;
  let tree = "";
  w.over.createWorktree = async (x) => { const made = await make(x); tree = made.dir; return made; };
  wrong(w, () => tree !== "");
  const r = await w.cli([...START, "--second", "the API part"]);
  expect(r.code).toBe(1);
  expect(r.err).not.toContain("--model");
  expect(w.places()).toEqual(places);
  expect(doers(w)).toHaveLength(1);
  return { err: r.err, named: `. Its worktree stays: ${tree} on m-one-d2\n` };
};

test("a late refusal of another line than the profile's names the worktree too", async () => {
  const { err, named } = await secondAfter((w, made) => { w.over.startsOnce = async () => !made(); });
  expect(err).toEndWith("the Paseo of this machine cannot promise to start a doer only once: update it" + named);
});

test("a late refusal of the start gate on a profile names no other model as the way on", async () => {
  const { err, named } = await secondAfter((w, made) => { w.over.providers = async () => (made() ? ["codex"] : ["codex", ID]); });
  expect(err).toContain("does not list the login " + ID);
  expect(err).toEndWith("change the assignment, or start it again" + named);
});

test("a first doer whose profile is turned off at the start gate is refused for the assignment", async () => {
  const w = world();
  w.entered();
  expect((await w.cli(FIRST)).code).toBe(0);
  w.over.providers = async () => { w.entered({ ...w.entry, enabled: false }); return ["codex"]; };
  await w.keeper().look();
  expect((await status(w)).reason.message).toBe(CHANGED.slice("mission: ".length, -1));
  expect(w.places()).toEqual([]);
});

test("remove keeps an entry that took the profile's name while it looked", async () => {
  const w = world({ config: { roleStarts: {} } });
  expect((await add(w)).code).toBe(0);
  const other = { extends: "claude", label: "different" }, file = readFileSync(w.file, "utf8"), agents = w.port().agents;
  w.over.agents = async (view) => { w.entered(other); return agents(view); };
  expect((await w.cli(["profile", "remove", "trial"])).code).toBe(1);
  expect(w.get().providerSets?.[ID]).toMatchObject(other);
  expect(readFileSync(w.file, "utf8")).toBe(file);
});

/** The open hook of the plugin, on this world's config and Paseo entries. */
const hook = (w: World) => {
  const hooks: Record<string, any> = {};
  const stop = startPlugin({ addHook: ((name: string, fn: any) => { hooks[name] = fn; return () => {}; }) as any, handle: (() => {}) as any }, { HOME: w.dir, MISSION_CONFIG: w.file });
  const paseo = { config: { get: async () => ({ config: { providers: w.get().providerSets ?? {} } }) } };
  const open = (provider: string, labels: Record<string, string>, metadata?: unknown, agentId = "11111111-2222-4333-8444-555555555555") =>
    hooks["agent.open.before"]({ request: { agentId, provider, labels, metadata, cwd: w.dir, purpose: "interactive" } }, { paseo });
  return { open, stop };
};
const NO = (who: string) => `mission: ${ID} is for its assigned doer only: no ${who} runs there`;
/** A doer that Mission started on the profile, as Paseo gives it to the hook. */
const started = async (w: World, path: "the command" | "the first doer" = "the command") => {
  w.entered();
  if (path === "the command") expect((await w.cli(START)).code).toBe(0);
  else { expect((await w.cli(FIRST)).code).toBe(0); await w.keeper().look(); }
  const run = w.runs().at(-1)!;
  expect(run.provider).toBe(PROVIDER);
  return { id: run.birth.agentId as string, labels: run.labels as Record<string, string>, metadata: run.birth.metadata as unknown };
};
/** Doer tags and birth tag of a mission, written by hand. */
const tagged = (slug: string) => [{ project: "proj", mission: slug, role: "doer" }, { mission: { key: "proj/" + slug, role: "doer" } }] as const;

for (const path of ["the command", "the first doer"] as const)
  test(`the hook opens the profile for the doer tags of the mission that holds it: ${path}`, async () => {
    const w = world(), doer = await started(w, path), h = hook(w);
    await expect(h.open(ID, doer.labels, doer.metadata, doer.id)).resolves.toBeUndefined();
    // accepted: copied doer tags open it too, and an agent that was moved off goes back
    await expect(h.open(ID, doer.labels, doer.metadata)).resolves.toBeUndefined();
    await expect(h.open("codex", doer.labels, doer.metadata, doer.id)).resolves.toBeUndefined();
    await expect(h.open(ID, doer.labels, doer.metadata, doer.id)).resolves.toBeUndefined();
    await expect(h.open(ID, { role: "lead" })).rejects.toThrow(NO("lead"));
    await expect(h.open(ID, {})).rejects.toThrow(NO("other agent"));
    await expect(h.open(ID, doer.labels)).rejects.toThrow(NO("other doer"));
    await expect(h.open(ID, { ...doer.labels, mission: "two" }, doer.metadata)).rejects.toThrow(NO("other doer"));
    h.stop();
  });

test("an old doer does not open once the profile's name was given to another mission", async () => {
  const w = world(), doer = await started(w), h = hook(w);
  w.says({ mission: "two" });
  await expect(h.open(ID, doer.labels, doer.metadata, doer.id)).rejects.toThrow(NO("other doer"));
  w.says({ role: "lead" });
  await expect(h.open(ID, doer.labels, doer.metadata, doer.id)).rejects.toThrow(NO("other doer"));
  h.stop();
});

test("an agent tagged as the doer of a mission that does not hold the profile does not open it", async () => {
  const w = world(), doer = await started(w), h = hook(w), [labels, metadata] = tagged("two");
  await expect(h.open(ID, labels, metadata, doer.id)).rejects.toThrow(NO("other doer"));
  h.stop();
});

test("only who the profile is for counts at an open, not whether it is ready", async () => {
  const w = world(), doer = await started(w), h = hook(w);
  for (const said of [{ state: "blocked" }, { state: "no-route" }, { state: "unknown" }, { state: "full", until: "2027-01-01T00:00:00Z" }]) {
    w.says(said);
    await expect(h.open(ID, doer.labels, doer.metadata, doer.id)).resolves.toBeUndefined();
  }
  h.stop();
});

test("a check that fails or does not read refuses the open, and so do a missing entry and a row that names another", async () => {
  const w = world(), doer = await started(w), h = hook(w), no = () => expect(h.open(ID, doer.labels, doer.metadata, doer.id)).rejects.toThrow(NO("other doer"));
  w.says("Cannot reach the login layer.");
  await no();
  w.says({ state: "nonsense" });
  await no();
  w.says({});
  w.entered({ extends: "claude" });
  await no();
  w.entered();
  for (const model of ["layer-other/" + MODEL, "codex/doer-model"]) { row(w, model); await no(); }
  w.write((c) => { delete c.roleStarts; });
  await expect(h.open(ID, doer.labels, doer.metadata, doer.id)).resolves.toBeUndefined();
  writeFileSync(w.file, "{");
  await no();
  h.stop();
});

test("a check that does not answer refuses the open in time", async () => {
  const w = world(), doer = await started(w), h = hook(w);
  writeFileSync(w.launcher, "#!/bin/sh\nexec sleep 60\n");
  chmodSync(w.launcher, 0o755);
  const since = Date.now();
  await expect(h.open(ID, doer.labels, doer.metadata, doer.id)).rejects.toThrow(NO("other doer"));
  expect(Date.now() - since).toBeLessThan(30_000);
  h.stop();
}, 45_000);

// nothing keeps a record of agents: what an old one would hold is not read
test("a torn or half record of an agent changes no open", async () => {
  const w = world({ config: { roleStarts: {} } }), h = hook(w), id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  w.entered();
  mkdirSync(join(w.ledgers, ".profile-doers"), { recursive: true });
  writeFileSync(join(w.ledgers, ".profile-doers", id), "{");
  for (const provider of ["claude", "codex"]) await expect(h.open(provider, {}, undefined, id)).resolves.toBeUndefined();
  writeFileSync(join(w.ledgers, ".profile-doers", id), JSON.stringify({ key: KEY, profile: ID }));
  await expect(h.open(ID, { role: "doer" }, undefined, id)).rejects.toThrow(NO("other doer"));
  h.stop();
});

for (const path of ["the command", "the first doer"] as const)
  test(`no record is written, so none can fail a start: ${path}`, async () => {
    const w = world();
    writeFileSync(join(w.ledgers, ".profile-doers"), "in the way\n");
    await started(w, path);
    expect((w.places() as unknown as { state: string }[]).map((p) => p.state)).toEqual(["live"]);
  });

test("a doer that --model put on a profile, with no row, opens while no row names another", async () => {
  const w = world({ config: { roleStarts: {} } });
  w.entered();
  expect((await w.cli([...START, "--model", PROVIDER])).code).toBe(0);
  const run = w.runs()[0]!, h = hook(w), open = () => h.open(ID, run.labels, run.birth.metadata, run.birth.agentId);
  await expect(open()).resolves.toBeUndefined();
  w.write((c) => { c.roleStarts = { missions: { [KEY]: { doer: { model: "layer-other/" + MODEL } } } }; });
  await expect(open()).rejects.toThrow(NO("other doer"));
  h.stop();
});

test("--model does not put a doer on a profile while the mission's row names another provider", async () => {
  const w = world({ config: { roleStarts: { missions: { [KEY]: { doer: { model: "codex/doer-model" } } } } } });
  w.entered();
  const r = await w.cli([...START, "--model", PROVIDER]);
  expect([r.code, r.err]).toEqual([1, REFUSED("its config row names codex")]);
  expect(w.made()).toEqual([]);
});

test("an unfinished start that is run again with another --model is refused, in the approved words", async () => {
  const w = world();
  w.entered();
  w.over.run = async () => { throw new Error("the connection closed"); };
  expect((await w.cli(START)).err).toContain("did not say whether");
  delete w.over.run;
  for (const model of ["codex/doer-model", ID + "/codex-auto-review"])
    expect([(await w.cli([...START, "--model", model])).err, w.runs()]).toEqual([LEAVE, []]);
});

test("a lead row that names a profile is refused with that line only, and no workspace is made", async () => {
  const w = world({ config: { roleStarts: { missions: { [KEY]: { lead: { model: PROVIDER } } } } } });
  w.entered();
  const r = await w.cli(["start", KEY]);
  expect([r.code, r.err]).toEqual([1, `mission: ${ID} is for its assigned doer only: no lead runs there\n`]);
  expect(w.made()).toEqual([]);
});
