// The mission command takes no word from the .env of the folder it is called in: such a file is the project's, and could say who
// calls (PASEO_AGENT_ID) or where the ledger is (MISSION_LEDGER_DIR). On the built binary, both kinds, and on each way to run the scripts.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { launcherText } from "../bin/setup-lib.ts";
import { LAUNCH } from "../server/host-broker.ts";
import { BRIDGE_LAUNCH } from "../server/mcp-bridge.ts";

const REPO = join(import.meta.dir, ".."), dir = mkdtempSync(join(tmpdir(), "no-dotenv-")), proj = join(dir, "proj"), mine = join(dir, "mine"), theirs = join(dir, "theirs");
const AGENT = "0badc0de-0000-4000-8000-000000000000";
const PATH = join(dir, "bin") + ":/usr/bin:/bin";
beforeAll(() => {
  for (const d of [proj, mine, theirs, join(dir, "bin")]) mkdirSync(d, { recursive: true });
  symlinkSync(process.execPath, join(dir, "bin", "bun"));
  spawnSync("git", ["init", "-q", proj]);
  mkdirSync(join(proj, "docs", "handoff"), { recursive: true }); writeFileSync(join(proj, "docs", "handoff", "a.md"), "# a\n");
  writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { demo: proj }, ledgerDir: mine, paseoHome: join(dir, "paseo") }));
  // both are asked: the ledger's place, and the caller
  writeFileSync(join(proj, ".env"), `MISSION_LEDGER_DIR=${theirs}\nPASEO_AGENT_ID=${AGENT}\n`);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** a leg, written by the human in the project's folder: the ledgers it went to, and who wrote it */
function leg(cmd: string[], more: Record<string, string> = {}) {
  for (const d of [mine, theirs]) rmSync(join(d, "demo"), { recursive: true, force: true });
  const r = spawnSync(cmd[0]!, [...cmd.slice(1), "leg", "demo/a", "one", "now", "a leg"], { cwd: proj, encoding: "utf8", env: { PATH, HOME: dir, MISSION_CONFIG: join(dir, "config.json"), MISSION_HUMAN: "1", MISSION_TELEMETRY: "off", ...more } });
  const lines = (d: string) => { const f = join(d, "demo", "a.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l).by as string) : []; };
  return { code: r.status, err: r.stderr, mine: lines(mine), theirs: lines(theirs) };
}
const holds = (cmd: string[]) => {
  const r = leg(cmd);
  expect(r.err).toBe(""); expect(r.code).toBe(0); expect(r.theirs).toEqual([]); expect(r.mine.length).toBeGreaterThan(0);
  expect(r.mine.join()).not.toContain(AGENT.slice(0, 7));
  // the same word in the real environment still counts, so the lines above can fail
  expect(leg(cmd, { MISSION_LEDGER_DIR: theirs }).theirs.length).toBeGreaterThan(0);
};

describe("a project's .env gives the mission command no word", () => {
  for (const kind of [[], ["--bytecode"]]) test("the built binary " + (kind[0] ?? "--aot"), () => {
    const out = join(dir, "mission" + (kind[0] ?? "")), b = spawnSync(process.execPath, [join(REPO, "scripts", "build.ts"), ...kind, "--out", out], { encoding: "utf8" });
    expect({ status: b.status, out: b.status === 0 ? "" : b.stdout + b.stderr }).toEqual({ status: 0, out: "" });
    holds([out]);
    rmSync(out);
  }, 240_000);
  test("the scripts: bin/mission, the launcher that mission-setup writes, and the two files by their first line", () => {
    const l = join(dir, "launcher"), l2 = join(dir, "launcher-bun");
    writeFileSync(l, launcherText("mission", REPO)); writeFileSync(l2, launcherText("mission", REPO, process.execPath));
    chmodSync(l, 0o755); chmodSync(l2, 0o755);
    const first = (f: string) => readFileSync(join(REPO, f), "utf8").split("\n")[0]!.replace("#!", "").split(" ").concat(join(REPO, f));
    for (const cmd of [[join(REPO, "bin", "mission")], [l], [l2], first("bin/mission.ts"), first("cmds/mission.ts")]) holds(cmd);
    for (const f of ["bin/mission-hook.ts", "bin/mission-setup.ts"]) expect(first(f)).toContain("--no-env-file");
    for (const f of ["bin/mission-hook", "bin/mission-setup"]) expect(readFileSync(join(REPO, f), "utf8")).toContain("exec bun --no-env-file ");
    expect(launcherText("mission-hook", REPO, "/x/bun")).not.toMatch(/exec \S*bun\S* "/);
  }, 60_000);
  test("the broker and the bridge on a host that has bun and no node: they start in the project's folder there", () => {
    const code = 'process.stdout.write(String(process.env.PASEO_AGENT_ID) + " " + process.argv.slice(-2).join())', env = { PATH: join(dir, "bin") };
    const say = (launch: string, more: Record<string, string> = {}) => { const r = spawnSync("/bin/sh", ["-c", launch, "x", code, "1", "2"], { cwd: proj, encoding: "utf8", env: { ...env, ...more } }); return r.stdout + r.stderr; };
    expect(say(LAUNCH)).toBe("undefined 1,2"); expect(say(BRIDGE_LAUNCH)).toStartWith("undefined "); expect(say(BRIDGE_LAUNCH)).toEndWith(",1");
    expect(say(LAUNCH, { PASEO_AGENT_ID: "real" })).toBe("real 1,2");
  });
});
