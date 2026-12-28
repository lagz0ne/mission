// names.json (mission/mediator-2 leg rename, 12-23): a shown name leads to its key, a merged name follows for mail
// and notes, reads its old road and ledger, and is refused by every other command. Both cores: the bin (server/core)
// and cmds/mission.ts (src/mission).
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { maybeThere, missionCheck, nameStep, parseNames } from "../shared/names.ts";

const ROOT = join(import.meta.dir, "..");
const j = (o: Record<string, unknown>) => JSON.stringify(o);
const leg = (t: string, l: string, state: string, text: string) => j({ t, by: "human", kind: "leg", leg: l, state, text });
const NAMES = { "create/production-readiness": { key: "create/throughput", show: true }, "create/agent-talk": { key: "create/tool-max", show: true }, "create/gym": { key: "create/tool-max" } };

const world = (names: unknown = NAMES) => {
  const home = mkdtempSync(join(tmpdir(), "names-")), led = join(home, "ledgers");
  mkdirSync(join(led, "create"), { recursive: true });
  writeFileSync(join(led, "create", "throughput.jsonl"), leg("2026-12-20T01:00:00Z", "t1", "now", "throughput work") + "\n");
  writeFileSync(join(led, "create", "tool-max.jsonl"), [leg("2026-12-20T01:00:00Z", "tm1", "now", "tool-max work"), leg("2026-12-20T01:01:00Z", "gym.g1", "next", "moved from gym")].join("\n") + "\n");
  writeFileSync(join(led, "create", "gym.jsonl"), [leg("2026-12-20T01:00:00Z", "g1", "next", "gym work"), leg("2026-12-20T02:00:00Z", "g1", "cut", "moved to create/tool-max gym.g1")].join("\n") + "\n");
  if (names !== null) writeFileSync(join(led, "names.json"), typeof names === "string" ? names : JSON.stringify(names));
  writeFileSync(join(home, "config.json"), j({ ledgerDir: led, projects: { create: home }, socket: "off" }));
  return { home, led };
};
const env = (home: string) => ({ PATH: process.env.PATH ?? "", HOME: home, MISSION_CONFIG: join(home, "config.json"), MISSION_SOCKET: "off", MISSION_NOW: "1766458800", ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}) });
const CORES: [string, string[]][] = [["the bin (server/core)", [join(ROOT, "bin", "mission")]], ["cmds/mission.ts (src/mission)", ["bun", join(ROOT, "cmds", "mission.ts")]]];
const run = (cmd: string[], w: { home: string }, ...args: string[]) => runAs(cmd, w, {}, ...args);
const runAs = (cmd: string[], w: { home: string }, more: Record<string, string>, ...args: string[]) => {
  const [exe = "", ...pre] = cmd, r = spawnSync(exe, [...pre, ...args], { cwd: w.home, env: { ...env(w.home), ...more }, encoding: "utf8" });
  return { out: r.stdout, err: r.stderr, code: r.status };
};

describe("names.json, read", () => {
  test("a file that is not right is refused, not guessed", () => {
    expect(parseNames(null)).toEqual({});
    expect(() => parseNames("{")).toThrow("names.json is not JSON");
    expect(() => parseNames(j({ "create/x": { key: "nope" } }))).toThrow("create/x needs");
    expect(() => parseNames(j({ "create/a": { key: "create/k", show: true }, "create/b": { key: "create/k", show: true } }))).toThrow("two shown names");
    expect(() => parseNames(j({ "create/a": { key: "create/b" }, "create/b": { key: "create/k" } }))).toThrow("which is a name too");
  });
  test("one step: a shown name runs as its key; a merged one follows, reads its old ledger or is refused", () => {
    const n = parseNames(j(NAMES)), has = (k: string) => k === "create/gym";
    expect(nameStep(["road", "create/production-readiness"], n, has)).toEqual({ argv: ["road", "create/throughput"] });
    expect(nameStep(["migrate", "create/production-readiness", "--host", "c"], n, has)).toEqual({ argv: ["migrate", "create/throughput", "--host", "c"] });
    expect(nameStep(["migrate", "create/gym", "--host", "c"], n, has).refuse).toContain("create/gym is merged into create/agent-talk");
    expect(nameStep(["send", "create/gym", "hi"], n, has)).toEqual({ argv: ["send", "create/tool-max", "hi"] });
    expect(nameStep(["road", "create/gym"], n, has).line).toBe("create/gym is merged into create/agent-talk (create/tool-max): this is its old road. The new one: mission road create/agent-talk");
    expect(nameStep(["retire", "create/gym"], n, has).refuse).toBe("create/gym is merged into create/agent-talk. Use: mission retire create/agent-talk");
    expect(nameStep(["leg", "show", "create/gym", "g1"], n, has).refuse).toBe("create/gym is merged into create/agent-talk. Use: mission leg show create/agent-talk");
    expect(nameStep(["new", "create/agent-talk", "x"], n, has).refuse).toBe("create/agent-talk is a name of create/tool-max (names.json). Pick another name.");
    expect(nameStep(["road", "create/tool-max"], n, has)).toEqual({ argv: ["road", "create/tool-max"] });
  });
  test("only the mission argument is looked at; another spelling of a mission is refused", () => {
    const n = parseNames(j(NAMES)), has = (k: string) => k === "create/gym";
    expect(nameStep(["term", "--", "cat", "create/agent-talk"], n, has)).toEqual({ argv: ["term", "--", "cat", "create/agent-talk"] });
    expect(nameStep(["who", "create/gym"], n, has)).toEqual({ argv: ["who", "create/gym"] });
    expect(nameStep(["send", "create/throughput", "see create/gym"], n, has)).toEqual({ argv: ["send", "create/throughput", "see create/gym"] });
    expect(nameStep(["doer", "stop", "create/production-readiness"], n, has)).toEqual({ argv: ["doer", "stop", "create/throughput"] });
    expect(nameStep(["leg", "create/./gym", "g1", "next"], n, has).refuse).toBe("create/./gym: give <project>/<slug>, such as create/film-to-markets");
    expect(nameStep(["leg", "create//gym", "g1", "next"], n, has).refuse).toBe("create//gym: give <project>/<slug>, such as create/film-to-markets");
    expect(nameStep(["ledger", "create/gym", "--verify"], n, has).refuse).toBe("create/gym is merged into create/agent-talk; --verify runs checks and writes their results. Use: mission ledger create/agent-talk --verify");
  });
  test("an agent gives the key: a name only is refused; a merged key with its own ledger runs as before", () => {
    const n = parseNames(j(NAMES)), has = (k: string) => k === "create/gym", a = { agent: true };
    expect(nameStep(["send", "create/agent-talk", "hi"], n, has, a).refuse).toBe("create/agent-talk is a name of create/tool-max; an agent gives the key: mission send create/tool-max");
    expect(nameStep(["send", "create/gym", "hi"], n, has, a)).toEqual({ argv: ["send", "create/gym", "hi"] });
    expect(nameStep(["retire", "create/gym"], n, has, a)).toEqual({ argv: ["retire", "create/gym"] });
  });
  test("a stdio tool call with no agent id gives the key, and gets no old-ledger key either", () => {
    const n = parseNames(j(NAMES)), has = (k: string) => k === "create/gym", t = { agent: false, keysOnly: true };
    expect(nameStep(["retire", "create/gym"], n, has, t).refuse).toBe("create/gym is merged into create/agent-talk. Use: mission retire create/tool-max");
    expect(nameStep(["send", "create/gym", "hi"], n, has, t).refuse).toBe("create/gym is a name of create/tool-max; a tool call gives the key: mission send create/tool-max");
    expect(nameStep(["road", "create/agent-talk"], n, has, t).refuse).toBe("create/agent-talk is a name of create/tool-max; a tool call gives the key: mission road create/tool-max");
    expect(nameStep(["road", "create/gym"], n, has, t).line).toBe("create/gym is merged into create/agent-talk (create/tool-max): this is its old road. The new one: mission road create/tool-max");
    expect(nameStep(["ledger", "create/gym", "--verify"], n, has, t).refuse).toBe("create/gym is merged into create/agent-talk; --verify runs checks and writes their results. Use: mission ledger create/tool-max --verify");
    expect(nameStep(["road", "create/tool-max"], n, has, t)).toEqual({ argv: ["road", "create/tool-max"] });
  });
  test("a shown name that is a mission already refuses every command; a reporter name is refused", () => {
    const n = parseNames(j({ "create/gym": { key: "create/tool-max", show: true } })), has = (k: string) => k === "create/gym";
    const msg = "names.json: create/gym is a mission already, so it cannot be a shown name of create/tool-max. Mend names.json.";
    expect(nameStep(["retire", "create/gym"], n, has).refuse).toBe(msg);
    expect(nameStep(["road", "create/tool-max"], n, has).refuse).toBe(msg);
    expect(nameStep(["status"], n, has).refuse).toBe(msg);
    // a mission with only its handoff file counts too
    const h = parseNames(j({ "create/film": { key: "create/tool-max", show: true } })), none = () => false;
    expect(nameStep(["road", "create/tool-max"], h, none, { agent: false, isMission: (k) => k === "create/film" }).refuse).toBe("names.json: create/film is a mission already, so it cannot be a shown name of create/tool-max. Mend names.json.");
    expect(nameStep(["road", "create/tool-max"], h, none)).toEqual({ argv: ["road", "create/tool-max"] });
    // a folder on the way that cannot be listed cannot rule a mission out: it counts (codex round 4)
    const fs: Record<string, string[] | null> = { "/": ["p", "led"], "/p": ["docs"], "/p/docs": null, "/led": ["create"], "/led/create": ["tool-max.jsonl"] };
    const look = { exists: (p: string) => p in fs || p === "/led/create/tool-max.jsonl", list: (p: string) => fs[p] ?? null };
    const isM = missionCheck(look, "/led", { create: "/p" });
    // /p/docs cannot be listed: no handoff there can be ruled out
    expect([isM("create/film"), isM("create/tool-max"), isM("create/gym")]).toEqual([true, true, true]);
    const open = missionCheck({ ...look, list: (p: string) => (p === "/p/docs" ? ["other"] : fs[p] ?? null) }, "/led", { create: "/p" });
    expect([open("create/film"), open("create/tool-max")]).toEqual([false, true]);
    expect(maybeThere(look, "/none/x")).toBe(false);
    // a project folder whose parent cannot be gone into: exists says no, so the listing from the root decides
    const shut = { exists: (p: string) => p === "/", list: (p: string) => (p === "/" ? ["home"] : null) };
    expect(maybeThere(shut, "/home/p/docs/handoff/film.md")).toBe(true);
    // a file system that ignores case: Gym.jsonl is found as gym.jsonl, though the listing has Gym.jsonl
    const ci = { exists: (p: string) => p.toLowerCase() === "/led/create/gym.jsonl", list: (p: string) => ({ "/": ["led"], "/led": ["create"], "/led/create": ["Gym.jsonl"] })[p] ?? null };
    expect(maybeThere(ci, "/led/create/gym.jsonl")).toBe(true);
    const hidden = { exists: (p: string) => ["/projects", "/projects/create", "/projects/create/docs", "./../create", "./../create/docs"].includes(p),
      list: (p: string) => ({ "/": ["Projects"], ".": ["other"] })[p] ?? null };
    expect(maybeThere(hidden, "../create/docs/handoff/gym.md")).toBe(true);
    expect(maybeThere(hidden, "/projects/create/docs/handoff/gym.md")).toBe(true);
    expect(() => parseNames(j({ "create/reporter": { key: "create/x" } }))).toThrow("a reporter has no other name");
    expect(() => parseNames(j({ "create/x": { key: "create/reporter" } }))).toThrow("a reporter has no other name");
  });
  test("leg show finds its mission after --all; a key the names do not know keeps its spelling", () => {
    const n = parseNames(j(NAMES)), has = (k: string) => k === "create/gym";
    expect(nameStep(["leg", "show", "--all", "create/gym", "g1"], n, has).refuse).toBe("create/gym is merged into create/agent-talk. Use: mission leg show --all create/agent-talk");
    expect(nameStep(["leg", "show", "--all", "create/production-readiness", "t1"], n, has)).toEqual({ argv: ["leg", "show", "--all", "create/throughput", "t1"] });
    expect(nameStep(["road", "create/QA"], n, has)).toEqual({ argv: ["road", "create/QA"] });
  });
  test("shown and followed names cannot write through a link to a merged ledger", () => {
    const n = parseNames(j(NAMES)), opts = { agent: false, ledgerId: (k: string) => ["create/gym", "create/tool-max"].includes(k) ? "1:2" : undefined };
    const has = (k: string) => opts.ledgerId(k) !== undefined;
    expect(nameStep(["ledger", "create/agent-talk", "--verify"], n, has, opts).refuse).toContain("create/gym");
    expect(nameStep(["note", "create/gym"], n, has, opts).refuse).toContain("create/gym");
    expect(nameStep(["road", "create/gym"], n, has, { ...opts, agent: true }).refuse).toBeUndefined();
  });
  test("an empty names.json is refused, not read as none", () => {
    expect(() => parseNames("")).toThrow("names.json is empty");
  });
});

for (const [core, cmd] of CORES) {
  test(core + " refuses open outside the project even without names.json", () => {
    const w = world(null);
    const r = runAs(cmd, w, { MISSION_HUMAN: "1" }, "open", "create/../x", "s", "work");
    expect([r.code, existsSync(join(w.led, "x.jsonl"))]).toEqual([1, false]);
    expect(r.err).toContain("give <project>/<slug>");
  });
  describe(`names.json through ${core}`, () => {
    test("a missing directory before .. cannot redirect ledger access", () => {
      const w = world();
      const r = runAs(cmd, w, { MISSION_LEDGER_DIR: `${w.led}/missing/..` }, "road", "create/gym");
      expect(r.err).toContain("ledger folder");
    });
    test("parent traversal follows a symlink to the ledger directory", () => {
      const w = world();
      mkdirSync(join(w.home, "other"));
      symlinkSync(join(w.led, "create"), join(w.home, "other", "link"));
      const r = runAs(cmd, w, { MISSION_LEDGER_DIR: `${w.home}/other/link/..` }, "road", "create/production-readiness");
      expect(r.out).toContain("create/production-readiness (create/throughput)");
    });
    test("another spelling of a merged ledger cannot run its checks", () => {
      const w = world();
      if (!existsSync(join(w.led, "create", "Gym.jsonl"))) symlinkSync("gym.jsonl", join(w.led, "create", "Gym.jsonl"));
      expect(run(cmd, w, "ledger", "create/Gym", "--verify").err).toContain("create/gym");
      const distinct = world();
      if (existsSync(join(distinct.led, "create", "Gym.jsonl"))) return;
      writeFileSync(join(distinct.led, "create", "Gym.jsonl"), "");
      expect(run(cmd, distinct, "ledger", "create/Gym", "--verify").err).not.toContain("create/gym");
    });
    test("the shown name leads to the key, and the road shows it first", () => {
      const w = world(), r = run(cmd, w, "road", "create/production-readiness");
      expect(r.code).toBe(0);
      expect(r.out.split("\n")[0]).toStartWith("create/production-readiness (create/throughput) · road · ");
      expect(r.out).toContain("t1");
      expect(run(cmd, w, "road", "create/throughput").out.split("\n")[0]).toStartWith("create/production-readiness (create/throughput) · road · ");
    });

    test("a merged name reads its old road and ledger, with one line that says where it went", () => {
      const w = world(), r = run(cmd, w, "road", "create/gym"), l = run(cmd, w, "ledger", "create/gym");
      expect(r.code).toBe(0);
      expect(r.out.split("\n")[0]).toBe("create/gym is merged into create/agent-talk (create/tool-max): this is its old road. The new one: mission road create/agent-talk");
      expect(r.out.split("\n")[1]).toStartWith("create/gym · road · ");
      expect(l.code).toBe(0);
      expect(l.out.split("\n")[0]).toBe("create/gym is merged into create/agent-talk (create/tool-max): this is its old ledger. The new one: mission ledger create/agent-talk");
    });

    test("retire of a merged name is refused and touches no ledger", () => {
      const w = world(), before = [readFileSync(join(w.led, "create", "tool-max.jsonl"), "utf8"), readFileSync(join(w.led, "create", "gym.jsonl"), "utf8")];
      for (const c of [["retire", "create/gym"], ["start", "create/gym"], ["adopt", "create/gym"], ["doer", "answer", "create/gym"], ["leg", "create/gym", "g1", "next"]]) {
        const r = run(cmd, w, ...c);
        expect({ c, code: r.code === 0 ? 0 : 1 }).toEqual({ c, code: 1 });
        expect(r.err).toContain("mission: create/gym is merged into create/agent-talk. Use: mission");
      }
      expect([readFileSync(join(w.led, "create", "tool-max.jsonl"), "utf8"), readFileSync(join(w.led, "create", "gym.jsonl"), "utf8")]).toEqual(before);
    });

    test("a call of the stdio mission tools gives keys", () => {
      const w = world(), r = runAs(cmd, w, { MISSION_VIA: "mcp" }, "road", "create/production-readiness");
      expect(r.code).not.toBe(0);
      expect(r.err).toContain("create/production-readiness is a name of create/throughput; a tool call gives the key: mission road create/throughput");
      const g = runAs(cmd, w, { MISSION_VIA: "mcp" }, "road", "create/gym");
      expect(g.out.split("\n")[0]).toBe("create/gym is merged into create/agent-talk (create/tool-max): this is its old road. The new one: mission road create/tool-max");
      expect(runAs(cmd, w, { MISSION_VIA: "mcp" }, "road", "create/throughput").code).toBe(0);
    });

    test("mission new refuses a name in names.json", () => {
      const w = world(), r = run(cmd, w, "new", "create/production-readiness", "a goal");
      expect(r.code).not.toBe(0);
      expect(r.err).toContain("mission: create/production-readiness is a name of create/throughput (names.json). Pick another name.");
    });

    test("a names.json that is not JSON stops every command", () => {
      const w = world("{"), r = run(cmd, w, "road", "create/throughput");
      expect(r.code).not.toBe(0);
      expect(r.err).toContain("mission: names.json is not JSON. Mend it by hand.");
    });

    test("with no names.json every road reads as before", () => {
      const w = world(null);
      expect(run(cmd, w, "road", "create/throughput").out.split("\n")[0]).toStartWith("create/throughput · road · ");
      expect(run(cmd, w, "road", "create/gym").out.split("\n")[0]).toStartWith("create/gym · road · ");
    });
  });
}

describe("a note follows a merged name (cmds/mission.ts)", () => {
  test("mission note create/gym <leg> goes to the key's ledger", () => {
    // the human at a terminal (a test world): an agent of no mission may not write a note
    const w = world(), r = runAs(CORES[1]?.[1] ?? [], w, { MISSION_HUMAN: "1" }, "note", "create/gym", "gym.g1", "found: a fact");
    expect(r.code).toBe(0);
    expect(readFileSync(join(w.led, "create", "tool-max.jsonl"), "utf8")).toContain("found: a fact");
    expect(readFileSync(join(w.led, "create", "gym.jsonl"), "utf8")).not.toContain("found: a fact");
  });
});
