// Which agents get the tools, and the environment a check gets from a tool.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCheckProcess } from "../server/core/check.ts";
import { loadConfig } from "../server/core/config.ts";
import { projectOf } from "../server/scope.ts";
import { loginEnv, parseEnv } from "../server/shell-env.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "mission-scope-")));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const cfgOf = (projects: Record<string, string>) => ({ ...loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "none.json") }), projects });

test("an agent in a project folder, inside it, or in a git worktree of it gets the tools; no other does", () => {
  const a = join(dir, "a"), b = join(dir, "ab"), wt = join(dir, "trees", "one"), other = join(dir, "trees", "two");
  for (const d of [join(a, "src"), b, join(a, ".git", "worktrees", "one"), join(wt, "deep"), other]) mkdirSync(d, { recursive: true });
  writeFileSync(join(wt, ".git"), `gitdir: ${join(a, ".git", "worktrees", "one")}\n`);
  writeFileSync(join(other, ".git"), `gitdir: ${join(dir, "elsewhere", ".git", "worktrees", "two")}\n`);
  symlinkSync(a, join(dir, "link"));
  const cfg = cfgOf({ a, slash: b + "/" });
  expect(projectOf(cfg, a)).toBe("a");
  expect(projectOf(cfg, a + "/")).toBe("a");
  expect(projectOf(cfg, join(a, "src"))).toBe("a");
  expect(projectOf(cfg, join(dir, "link", "src"))).toBe("a");      // through a link
  expect(projectOf(cfg, b)).toBe("slash");                          // the config names it with a slash at the end
  expect(projectOf(cfg, join(a, "src", "..", "..", "ab"))).toBe("slash");
  expect(projectOf(cfg, join(a, "..", "abc"))).toBe(null);          // a name that only starts the same
  expect(projectOf(cfg, wt)).toBe("a");
  expect(projectOf(cfg, join(wt, "deep"))).toBe("a");
  expect(projectOf(cfg, other)).toBe(null);                         // a worktree of a checkout that is no project
  expect(projectOf(cfg, dir)).toBe(null);
  expect(projectOf(cfg, "")).toBe(null);
  expect(projectOf(cfg, "relative/a")).toBe(null);
});

test("a project folder that is the root, empty or not a full path takes in no agent", () => {
  for (const folder of ["/", "", ".", "a"]) expect(projectOf(cfgOf({ p: folder }), join(dir, "a"))).toBe(null);
});

test("the environment of the login shell is read between the marks", () => {
  expect(parseEnv("a profile prints this\nMARKPATH=/x/bin:/usr/bin\0HOME=/x\0A=b=c\0MARK", "MARK")).toEqual({ PATH: "/x/bin:/usr/bin", HOME: "/x", A: "b=c" });
  expect(parseEnv("no marks", "MARK")).toBe(null);
  expect(parseEnv("MARKHOME=/x\0MARK", "MARK")).toBe(null);       // no PATH: not a usable environment
});

test("a check from a tool finds the commands of the user and knows the agent", async () => {
  const env = loginEnv();
  expect(env.PATH.length).toBeGreaterThan(0);
  expect(env.HOME.length).toBeGreaterThan(0);
  const r = await runCheckProcess(dir, 'echo "$PASEO_AGENT_ID" && command -v bash >/dev/null', "10", { ...env, PASEO_AGENT_ID: "an-agent" });
  expect(r).toEqual({ rc: 0, out: "an-agent" });
}, 20_000);
