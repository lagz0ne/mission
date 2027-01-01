// A mission's doer that is assigned to a profile of the login layer starts there or not at all (mission/new-feature,
// leg profiles). The rotation, its fallback, the config's doer and the lead's account could all take it, and none does.
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";

import { loadConfig } from "../server/core/config.ts";
import { selectRole } from "../server/start-role.ts";
import { startPlugin } from "../server/plugin.ts";
import { startGate } from "../shared/start-gate.ts";
import { layerFault } from "../shared/profile.ts";
import { cleanUp, ID, KEY, MODEL, NOW, PROVIDER, READY, type World, world } from "./profile-world.ts";
import { writeFileSync } from "node:fs";

afterEach(cleanUp);

const REFUSED = (why: string) => `mission: ${ID} takes no doer of ${KEY} now: ${why}. No doer was started\n`;
const refuses = async (w: World, argv: string[], says: string) => {
  const before = w.made(), places = w.places();
  const r = await w.cli(argv);
  expect({ code: r.code, err: r.err }).toEqual({ code: 1, err: says });
  expect(w.made()).toEqual(before);
  expect(w.places()).toEqual(places);
};
const START = ["doer", "start", KEY, "brief"];
const until = "2026-12-31T15:00:00.000Z";

const REASONS: [string, (w: World) => void, string][] = [
  ["Paseo has no entry", (w) => w.set((s) => { delete s.providerSets![ID]; }), "Paseo has no profile " + ID],
  ["the entry is off", (w) => w.entered({ ...w.entry, enabled: false }), "the Paseo profile is turned off"],
  ["the entry is another one", (w) => w.entered({ extends: "codex" }), "the Paseo profile is not the builder entry of the login kit"],
  ["the grant ended", (w) => w.says("The grant for trial has ended. Ask the operator for a new one."), "The grant for trial has ended. Ask the operator for a new one"],
  ["the layer does not answer", (w) => w.says("Cannot reach the login layer. Ask the operator to check the service and its certificate."), "Cannot reach the login layer. Ask the operator to check the service and its certificate"],
  ["the name was used again for another mission", (w) => w.says({ mission: "two" }), "it is assigned to the doer of proj/two"],
  ["the route is for another role", (w) => w.says({ role: "reviewer" }), "it is assigned to the reviewer of proj/one"],
  ["the model is not allowed", (w) => w.says({ models: ["gpt-other"] }), "its assignment does not allow the model " + MODEL],
  ["no login", (w) => w.says({ state: "no-route" }), "its assignment has no login"],
  ["blocked", (w) => w.says({ state: "blocked" }), "its login is blocked"],
  ["in doubt", (w) => w.says({ state: "unknown" }), "the login layer cannot tell whether its login is blocked or full"],
  ["full", (w) => w.says({ state: "full", until }), "its login is full until " + until],
  ["an answer that is no state", (w) => w.says({ state: "fine" }), "the login kit's launcher gave no state"],
  ["its workspace is on another host", (w) => { w.over.workspaceHost = async () => "srv"; w.set((s) => { s.workspaces.push({ id: "w1", name: "one", dir: w.proj, createdAt: "2026-12-31T00:00:00Z", metadata: { mission: { key: KEY, project: "proj", slug: "one" } }, background: false, archivedAt: null }); }); }, "its workspace is on host srv"],
  ["a Paseo that gives no birth tag", (w) => { w.over.startsOnce = async () => false; }, "this Paseo cannot give a doer its birth tag at the start: update it"],
  ["Paseo's settings do not read", (w) => { w.over.providerEntries = async () => { throw new Error("no answer"); }; }, "Paseo's provider settings do not read"],
  ["a broken row", (w) => w.write((c) => { c.roleStarts.missions[KEY].doer.effort = "very high"; }), "its config row is not valid: invalid effort"],
];

// the keeper reads its lead's own host, not the workspace's: a far lead is in first-doer-keeper.test.ts
const LEADS_OWN = "its workspace is on another host";

for (const [name, fault, why] of REASONS) {
  test("doer start refuses: " + name, async () => {
    const w = world();
    w.entered();
    fault(w);
    await refuses(w, START, REFUSED(why));
  });
  if (name !== LEADS_OWN) test("the first doer is not started: " + name, async () => {
    // a lead that mission new made, on the account the doer would otherwise take
    const w = world();
    w.entered();
    const made = await w.cli(["new", KEY, "goal", "--first-doer", "v1"]);
    expect(made.code).toBe(0);
    fault(w);
    const before = w.made(), places = w.places();
    await w.keeper().look();
    const status = JSON.parse((await w.cli(["doer", "status", KEY, "--json"])).out);
    expect(w.made()).toEqual(before);
    expect(w.places()).toEqual(places);
    expect(status.reason).toEqual({ code: "account_out", message: REFUSED(why).slice("mission: ".length, -1) });
    expect(status.state).toBe("blocked");
  });
}

test("a ready profile takes its doer, in auto-review, with the tag that lets it open there", async () => {
  const w = world();
  w.entered();
  const r = await w.cli(START);
  expect({ code: r.code, err: r.err }).toEqual({ code: 0, err: expect.stringContaining("doer: Starting on " + PROVIDER) });
  expect(w.runs()).toHaveLength(1);
  expect(w.runs()[0]).toMatchObject({ provider: PROVIDER, mode: "auto-review", thinking: "high" });
  expect(w.runs()[0]!.birth.metadata.mission.profile).toBe(ID);
});

test("the first doer starts on its ready profile, with the same tag", async () => {
  const w = world();
  w.entered();
  expect((await w.cli(["new", KEY, "goal", "--first-doer", "v1"])).code).toBe(0);
  await w.keeper().look();
  const run = w.runs().at(-1)!;
  expect([run.provider, run.mode, run.labels.role, run.birth.metadata.mission.profile]).toEqual([PROVIDER, "auto-review", "doer", ID]);
});

test("--model of another provider is refused while the row names a profile; another model of the profile is judged by its assignment", async () => {
  const w = world();
  w.entered();
  await refuses(w, [...START, "--model", "codex/doer-model"], `mission: the doer of ${KEY} is assigned to ${ID}: leave --model out, or change the assignment\n`);
  await refuses(w, [...START, "--model", ID + "/gpt-other"], REFUSED("its assignment does not allow the model gpt-other"));
});

test("--model of a profile that is not assigned to this mission is refused", async () => {
  const w = world({ config: { roleStarts: {} } });
  w.entered();
  w.says({ mission: "two" });
  await refuses(w, [...START, "--model", PROVIDER], REFUSED("it is assigned to the doer of proj/two"));
});

test("a second doer takes the same profile, and gets no worktree when it is full", async () => {
  const w = world();
  w.entered();
  expect((await w.cli(START)).code).toBe(0);
  w.says({ state: "full", until });
  await refuses(w, [...START, "--second", "the API part"], REFUSED("its login is full until " + until));
});

/** A start that Paseo was asked for and did not answer: its place stays. */
const unfinished = async (w: World) => {
  const real = w.port().run;
  w.over.run = async () => { throw new Error("the connection closed"); };
  const r = await w.cli(START);
  expect(r.err).toContain("did not say whether");
  w.over.run = real;
  delete w.over.run;
  expect(w.places()).toHaveLength(1);
};

test("an unfinished start that is run again is judged again", async () => {
  const w = world();
  w.entered();
  await unfinished(w);
  w.says({ state: "full", until });
  await refuses(w, START, REFUSED("its login is full until " + until));
});

test("an unfinished start from before the assignment does not go on with the other account", async () => {
  const w = world({ config: { roleStarts: {} } });
  await unfinished(w);
  w.entered();
  w.write((c) => { c.roleStarts = { missions: { [KEY]: { doer: { model: PROVIDER } } } }; });
  const r = await w.cli(START);
  expect(r.code).toBe(1);
  expect(r.err).toContain(REFUSED("this start would run on codex in place of it").slice(0, -1) + ". An earlier start on codex is not finished: give its place back: mission doer stop " + KEY + " --id ");
  expect(w.runs()).toHaveLength(0);
});

test("a lead, a reviewer and a doer of a mission with no row start as they did before", async () => {
  // worktrees on: a reviewer works beside the mission's branch
  const plain = world({ config: { roleStarts: {}, worktrees: { proj: true } } }), w = world({ config: { worktrees: { proj: true } } });
  w.entered();
  const pick = (x: World) => x.runs().map((r) => [r.provider, r.mode ?? null, r.thinking ?? null, r.labels.role, r.birth?.metadata.mission?.profile ?? null]);
  for (const x of [plain, w]) {
    for (const a of [["init", "-q", "-b", "main"], ["add", "."], ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "start"], ["clone", "-q", "--bare", ".", "../origin.git"], ["remote", "add", "origin", "../origin.git"], ["fetch", "-q", "origin"]])
      expect(Bun.spawnSync(["git", ...a], { cwd: x.proj }).exitCode).toBe(0);
    for (const argv of [["start", KEY], [...START, "--reviewer"], ["doer", "start", "proj/two", "brief", "--model", "claude/claude-opus-5-6"]])
      expect(await x.cli(argv)).toMatchObject({ code: 0 });
  }
  expect(pick(w)).toEqual(pick(plain));
  expect(pick(w).map((p) => [p[3], p[4]])).toEqual([["lead", null], ["reviewer", null], ["doer", null]]);
});

test("no lead and no reviewer runs on a profile: not by their row, not by --model", async () => {
  const row = { model: PROVIDER };
  const w = world({ config: { roleStarts: { missions: { [KEY]: { lead: row, reviewer: row, doer: row } } } } });
  w.entered();
  await refuses(w, [...START, "--reviewer"], `mission: ${ID} is for its assigned doer only: no reviewer runs there\n`);
  await refuses(w, [...START, "--reviewer", "--model", PROVIDER], `mission: ${ID} is for its assigned doer only: no reviewer runs there\n`);
  const r = await w.cli(["start", KEY]);
  expect({ code: r.code, last: r.err.trim().split("\n").at(-1) }).toEqual({ code: 1, last: `mission: ${ID} is for its assigned doer only: no lead runs there` });
  expect(w.runs()).toHaveLength(0);
});

test("the start gate takes a profile for a doer only", async () => {
  for (const role of ["lead", "project chat", "reviewer"] as const)
    expect(await startGate({ role, wanted: { provider: PROVIDER }, run: { provider: PROVIDER }, on: {}, workspace: "", dir: "" }))
      .toBe(`${ID} is for its assigned doer only: no ${role === "reviewer" ? "reviewer" : "lead"} runs there`);
});

test("the config names no profile as lead, reporter, reviewer or in the rotation", () => {
  const says = (word: string) => `"${word}" names ${ID}, and ${ID} is for its assigned doer only`;
  expect(layerFault({ lead: PROVIDER })).toBe(says("lead"));
  expect(layerFault({ reporter: PROVIDER })).toBe(says("reporter"));
  expect(layerFault({ reviewer: { model: PROVIDER } })).toBe(says("reviewer"));
  expect(layerFault({ rotation: { accounts: [ID] } })).toBe(says("rotation.accounts"));
  expect(layerFault({ rotation: { accounts: ["codex"], fallback: [ID] } })).toBe(says("rotation.fallback"));
  expect(layerFault({ doer: PROVIDER, roleStarts: { machine: { doer: { model: PROVIDER } } } })).toBe("");
  const w = world({ config: { lead: PROVIDER } });
  expect(() => loadConfig({ HOME: w.dir, MISSION_CONFIG: w.file })).toThrow(`config file ${w.file}: ${says("lead")}`);
  expect(() => loadConfig({ HOME: w.dir, MISSION_CONFIG: join(w.dir, "none"), MISSION_LEAD: PROVIDER })).toThrow(says("lead"));
});

test("a row that names a profile picks nothing else, also when no login has room", async () => {
  const w = world();
  const got = await selectRole(loadConfig({ HOME: w.dir, MISSION_CONFIG: w.file }), { key: KEY, role: "doer", port: { ...w.port(), providers: async () => ["codex", "claude"] }, dir: w.proj, now: NOW });
  expect(got?.start).toEqual({ provider: PROVIDER, thinking: "high", mode: "auto-review" });
});

test("Paseo opens an agent on a profile only as the doer that was born there; a move off it stays open", async () => {
  const w = world();
  const hooks: Record<string, any> = {};
  const stop = startPlugin({ addHook: ((name: string, fn: any) => { hooks[name] = fn; return () => {}; }) as any, handle: (() => {}) as any }, { HOME: w.dir, MISSION_CONFIG: w.file });
  const open = (provider: string, labels: Record<string, string>, metadata?: unknown) =>
    hooks["agent.open.before"]({ request: { agentId: "a1", provider, labels, metadata, cwd: w.dir, purpose: "interactive" } }, {});
  const born = { mission: { role: "doer", profile: ID } };
  await expect(open(ID, { role: "doer" }, born)).resolves.toBeUndefined();
  await expect(open(ID, { role: "doer" })).rejects.toThrow(`mission: ${ID} is for its assigned doer only: no other doer runs there`);
  await expect(open(ID, { role: "doer" }, { mission: { profile: "layer-other" } })).rejects.toThrow("assigned doer only");
  await expect(open(ID, { role: "lead" }, born)).rejects.toThrow("no lead runs there");
  await expect(open(ID, {})).rejects.toThrow("no other agent runs there");
  await expect(open("codex", { role: "doer" }, born)).resolves.toBeUndefined();
  stop();
});
