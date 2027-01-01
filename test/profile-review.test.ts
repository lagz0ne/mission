// What the review of leg profiles found (mission/new-feature): ways round the assignment. The fake Paseo and launcher of
// test/profile-world.ts; the races are made by changing the file or an entry from inside a call that the start makes.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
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
const registered = (w: World) => (existsSync(join(w.ledgers, ".profile-doers")) ? readdirSync(join(w.ledgers, ".profile-doers")) : []);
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

/** The entry is turned off by the time its nth read comes: 1 before the checks, 2 in them, 3 before the place is booked,
 *  4 before the run call. */
const offAt = (w: World, n: number) => {
  let reads = 0;
  w.over.providerEntries = async () => (++reads >= n ? { [ID]: { ...w.entry, enabled: false } } : w.get().providerSets ?? {});
};
for (const [when, n] of [["before its place is booked", 3], ["before the run call", 4]] as const)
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
      expect(registered(w)).toEqual([]);
    });

test("a worktree made for a doer whose profile changed before the run call is taken away with its new branch", async () => {
  const w = world({ config: { worktrees: { proj: true } } });
  for (const a of [["init", "-q", "-b", "main"], ["add", "."], ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "start"], ["clone", "-q", "--bare", ".", "../origin.git"], ["remote", "add", "origin", "../origin.git"], ["fetch", "-q", "origin"]])
    expect(Bun.spawnSync(["git", ...a], { cwd: w.proj }).exitCode).toBe(0);
  w.entered();
  expect((await w.cli(["start", KEY])).code).toBe(0);
  expect((await w.cli(START)).code).toBe(0);
  const trees = () => Bun.spawnSync(["git", "worktree", "list", "--porcelain"], { cwd: w.proj }).stdout.toString();
  const branches = () => Bun.spawnSync(["git", "branch", "--list", "--format=%(refname:short)"], { cwd: w.proj }).stdout.toString();
  const before = [trees(), branches(), w.places()] as const;
  const make = w.port().createWorktree;
  w.over.createWorktree = async (x) => { const made = await make(x); w.entered({ ...w.entry, enabled: false }); return made; };
  const r = await w.cli([...START, "--second", "the API part"]);
  expect(r.code).toBe(1);
  expect(r.err).toBe(REFUSED(UNDER_WAY));
  expect(doers(w)).toHaveLength(1);
  expect([trees(), branches(), w.places()]).toEqual([...before]);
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

/** The open hook of the plugin, on this world's config. */
const hook = (w: World) => {
  const hooks: Record<string, any> = {};
  const stop = startPlugin({ addHook: ((name: string, fn: any) => { hooks[name] = fn; return () => {}; }) as any, handle: (() => {}) as any }, { HOME: w.dir, MISSION_CONFIG: w.file });
  const open = (agentId: string, provider: string, labels: Record<string, string> = { role: "doer" }, metadata?: unknown) =>
    hooks["agent.open.before"]({ request: { agentId, provider, labels, metadata, cwd: w.dir, purpose: "interactive" } }, {});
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
  return { id: run.birth.agentId as string, labels: run.labels, metadata: run.birth.metadata };
};

for (const path of ["the command", "the first doer"] as const)
  test(`the hook lets in the agent that Mission registered and no copy of it: ${path}`, async () => {
    const w = world(), doer = await started(w, path), h = hook(w);
    await expect(h.open(doer.id, ID, doer.labels, doer.metadata)).resolves.toBeUndefined();
    await expect(h.open("11111111-2222-4333-8444-555555555555", ID, doer.labels, doer.metadata)).rejects.toThrow(NO("other doer"));
    await expect(h.open(doer.id, ID, { role: "lead" })).rejects.toThrow(NO("lead"));
    await expect(h.open("another", ID, {})).rejects.toThrow(NO("other agent"));
    await expect(h.open("another", "codex", doer.labels, doer.metadata)).resolves.toBeUndefined();
    h.stop();
  });

test("a doer that was moved off its profile does not go back", async () => {
  const w = world(), doer = await started(w), h = hook(w);
  await expect(h.open(doer.id, "codex", doer.labels, doer.metadata)).resolves.toBeUndefined();
  await expect(h.open(doer.id, ID, doer.labels, doer.metadata)).rejects.toThrow(NO("other doer"));
  h.stop();
});

test("the registered agent opens only while its mission still has that assignment", async () => {
  const w = world(), doer = await started(w), h = hook(w);
  row(w, "layer-other/" + MODEL);
  await expect(h.open(doer.id, ID, doer.labels, doer.metadata)).rejects.toThrow(NO("other doer"));
  w.write((c) => { delete c.roleStarts; });
  await expect(h.open(doer.id, ID, doer.labels, doer.metadata)).rejects.toThrow(NO("other doer"));
  w.write((c) => { c.roleStarts = { missions: { [KEY]: { doer: { model: PROVIDER } } } }; });
  await expect(h.open(doer.id, ID, doer.labels, doer.metadata)).resolves.toBeUndefined();
  h.stop();
});

test("a doer that --model put on a profile, with no row, opens while no row names another", async () => {
  const w = world({ config: { roleStarts: {} } });
  w.entered();
  expect((await w.cli([...START, "--model", PROVIDER])).code).toBe(0);
  const run = w.runs()[0]!, h = hook(w);
  await expect(h.open(run.birth.agentId, ID, run.labels)).resolves.toBeUndefined();
  w.write((c) => { c.roleStarts = { missions: { [KEY]: { doer: { model: "layer-other/" + MODEL } } } }; });
  await expect(h.open(run.birth.agentId, ID, run.labels)).rejects.toThrow(NO("other doer"));
  h.stop();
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
