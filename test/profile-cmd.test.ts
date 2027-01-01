// "mission profile add|remove" (mission/new-feature, leg profiles): the operator writes the Paseo entry of a builder
// profile and the row of its mission's doer. Every other entry stays as it was, and agents may not run it.
import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { cleanUp, ID, KEY, MODEL, PROVIDER, type World, world } from "./profile-world.ts";

afterEach(cleanUp);

const ADD = (w: World, more: string[] = []) => ["profile", "add", KEY, "trial", MODEL, "--launcher", w.launcher, ...more];
const REMOVE = ["profile", "remove", "trial"];
const OTHERS = { "my-claude": { extends: "claude", label: "Mine", env: { A: "1" }, models: [{ id: "m", label: "M" }] }, codex: { enabled: false } };
const unassigned = (config?: Record<string, unknown>) => world({ config: { roleStarts: {}, ...config } });
const sets = (w: World) => w.get().providerSets ?? {};
const patches = (w: World) => w.get().calls.filter((c) => c.op === "providers-patch");

test("add writes the kit's entry and the doer's row, and leaves each other entry and row as it was", async () => {
  const keep = { lead: { model: "codex/lead-model" }, reviewer: { model: "codex/rev" } };
  const w = unassigned({ roleStarts: { machine: { doer: { model: "codex/m" } }, missions: { [KEY]: keep, "proj/two": { doer: { model: "codex/two" } } } } });
  w.set((s) => { s.providerSets = structuredClone(OTHERS); });
  const before = w.config();
  const r = await w.cli(ADD(w, ["--effort", "high"]));
  expect({ code: r.code, err: r.err, out: r.out }).toEqual({ code: 0, err: "", out: `${ID}: added. The doer of ${KEY} is assigned to it: model ${MODEL}, effort high. The kit says now: ready\n` });
  expect(sets(w)).toEqual({ ...OTHERS, [ID]: w.entry });
  expect(w.config()).toEqual({ ...before, roleStarts: { ...before.roleStarts, missions: { ...before.roleStarts.missions, [KEY]: { ...keep, doer: { model: PROVIDER, effort: "high" } } } } });
  // and the row it wrote is the one a start reads
  expect((await w.cli(["doer", "start", KEY, "brief"])).code).toBe(0);
  expect(w.runs()[0]).toMatchObject({ provider: PROVIDER, thinking: "high" });
});

test("remove takes out that entry and that row only, also with entries added in between", async () => {
  const w = unassigned();
  w.set((s) => { s.providerSets = structuredClone(OTHERS); });
  const before = w.config();
  expect((await w.cli(ADD(w))).code).toBe(0);
  w.set((s) => { s.providerSets!.later = { extends: "codex", label: "Added later" }; });
  w.write((c) => { c.roleStarts.missions["proj/two"] = { doer: { model: "codex/two" } }; c.note = "added later"; });
  const r = await w.cli(REMOVE);
  expect({ code: r.code, out: r.out }).toEqual({ code: 0, out: `${ID}: removed. The next doer of ${KEY} starts on the usual settings\n` });
  expect(sets(w)).toEqual({ ...OTHERS, later: { extends: "codex", label: "Added later" } });
  expect(w.config()).toEqual({ ...before, note: "added later", roleStarts: { missions: { "proj/two": { doer: { model: "codex/two" } } } } });
});

test("add again says it is there and writes no second entry; it names the model it takes the place of", async () => {
  const w = unassigned();
  expect((await w.cli(ADD(w))).code).toBe(0);
  expect((await w.cli(ADD(w))).out).toBe(`${ID}: already there. The doer of ${KEY} is assigned to it: model ${MODEL}. The kit says now: ready\n`);
  expect(patches(w)).toHaveLength(1);
  w.write((c) => { c.roleStarts.missions[KEY].doer = { model: "codex/old" }; });
  expect((await w.cli(ADD(w))).out).toContain(", in place of codex/old. ");
});

test("a different entry of the same name stays, and no row is written or taken", async () => {
  const other = { extends: "codex", label: "Somebody's own" };
  const w = unassigned();
  w.entered(other);
  const file = readFileSync(w.file, "utf8");
  expect((await w.cli(ADD(w))).err).toBe(`mission: Paseo has another profile ${ID}: it stays. Take it out first\n`);
  expect((await w.cli(REMOVE)).err).toBe(`mission: Paseo's profile ${ID} is not the builder entry of the login kit: it stays\n`);
  expect(sets(w)).toEqual({ [ID]: other });
  expect(readFileSync(w.file, "utf8")).toBe(file);
});

test("a write that Paseo does not show when read back is reported, and the config follows only what is true", async () => {
  const w = unassigned();
  w.over.patchProviders = async () => {};
  const file = readFileSync(w.file, "utf8");
  expect((await w.cli(ADD(w))).err).toBe(`mission: Paseo's settings do not show ${ID} as written. No row was written: look at them, then run the same command again\n`);
  expect(readFileSync(w.file, "utf8")).toBe(file);
  delete w.over.patchProviders;
  expect((await w.cli(ADD(w))).code).toBe(0);
  w.over.patchProviders = async () => {};
  const assigned = readFileSync(w.file, "utf8");
  expect((await w.cli(REMOVE)).err).toBe(`mission: ${ID} is still in Paseo's settings. The config row stays: look at them, then run the same command again\n`);
  expect(readFileSync(w.file, "utf8")).toBe(assigned);
});

test("add takes no profile that the kit gives to another mission, another role or another model", async () => {
  const w = unassigned(), file = readFileSync(w.file, "utf8");
  const no = async (says: Record<string, unknown> | string, why: string) => {
    w.says(says);
    expect((await w.cli(ADD(w))).err).toBe(`mission: ${ID} is not added: ${why}\n`);
  };
  await no({ mission: "two" }, "it is assigned to the doer of proj/two, not to the doer of proj/one");
  await no({ role: "lead" }, "it is assigned to the lead of proj/one, not to the doer of proj/one");
  await no({ models: [] }, "its assignment does not allow the model " + MODEL);
  await no("The grant for trial has ended. Ask the operator for a new one.", "The grant for trial has ended. Ask the operator for a new one");
  expect([patches(w), readFileSync(w.file, "utf8")]).toEqual([[], file]);
});

test("a name used again for another mission refuses the old mission's doer", async () => {
  const w = unassigned();
  expect((await w.cli(ADD(w))).code).toBe(0);
  w.says({ mission: "two" });
  const r = await w.cli(["doer", "start", KEY, "brief"]);
  expect(r.err).toBe(`mission: ${ID} takes no doer of ${KEY} now: it is assigned to the doer of proj/two. No doer was started\n`);
  expect(w.made()).toEqual([]);
});

test("remove stays while an agent is on the profile", async () => {
  const w = unassigned();
  expect((await w.cli(ADD(w))).code).toBe(0);
  expect((await w.cli(["doer", "start", KEY, "brief"])).code).toBe(0);
  // Paseo lists the agent with the provider it runs on
  w.set((s) => { s.agents[0]!.provider = ID; });
  const id = w.get().agents[0]!.id, file = readFileSync(w.file, "utf8");
  expect((await w.cli(REMOVE)).err).toBe(`mission: ${ID} is not removed: agent ${id.slice(0, 7)} is on it. Stop it or move it off first\n`);
  expect(sets(w)).toEqual({ [ID]: w.entry });
  expect(readFileSync(w.file, "utf8")).toBe(file);
});

test("remove of a name that is nowhere says so", async () => {
  const w = unassigned();
  expect((await w.cli(REMOVE)).err).toBe(`mission: there is no profile ${ID}: nothing to remove\n`);
});

test("an agent may not run it, nor a call with no terminal: they are shown no such command", async () => {
  const w = unassigned(), file = readFileSync(w.file, "utf8");
  for (const [id, tty] of [["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", true], ["", false]] as const)
    for (const argv of [ADD(w), REMOVE]) {
      const r = await w.cli(argv, id, tty);
      expect(r.code).not.toBe(0);
      expect(r.err).not.toContain("mission profile");
    }
  expect([patches(w), readFileSync(w.file, "utf8")]).toEqual([[], file]);
});
