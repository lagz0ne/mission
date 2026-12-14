// The README must stay true: its config file loads, its steps are 5 or fewer, and what it names is there.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMMANDS } from "../server/core/cli.ts";
import { loadConfig } from "../server/core/config.ts";
import { TOOLS } from "../server/tools.ts";

const ROOT = join(import.meta.dir, ".."), readme = readFileSync(join(ROOT, "README.md"), "utf8");
const setupPart = readme.slice(readme.indexOf("## Set up a new machine"), readme.indexOf("## What runs where"));

test("a new machine is set up in 5 steps or fewer, and they are numbered in order", () => {
  const steps = [...setupPart.matchAll(/^(\d+)\. \*\*/gm)].map((m) => Number(m[1]));
  expect(steps.length).toBeGreaterThan(2);
  expect(steps.length).toBeLessThanOrEqual(5);
  expect(steps).toEqual(steps.map((_, i) => i + 1));
  // Mission is a Paseo client: the setup builds the command line and adds the hooks, with no plugin
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  expect(pkg.scripts.build).toContain("--outfile dist/mission");
  for (const line of ["bun run build", "bun bin/mission-setup.ts", "cp dist/mission ~/.local/bin/mission"]) expect(setupPart).toContain(line);
  expect(setupPart.indexOf("bun bin/mission-setup.ts")).toBeLessThan(setupPart.indexOf("cp dist/mission"));
  expect(setupPart).not.toContain("paseo plugin install");
});
test("the config file it shows is filled in, loads, and shows the defaults as they are", () => {
  const json = /```json\n([\s\S]*?)```/.exec(setupPart)?.[1] ?? "", dir = mkdtempSync(join(tmpdir(), "mission-readme-"));
  try {
    const shown = JSON.parse(json);
    expect(json).not.toMatch(/[<>]|TODO|\.\.\./);
    writeFileSync(join(dir, "config.json"), json);
    const cfg = loadConfig({ HOME: "/h", MISSION_CONFIG: join(dir, "config.json") }), plain = loadConfig({ HOME: "/h", MISSION_CONFIG: join(dir, "none.json") });
    expect(cfg.projects).toEqual({ shop: "/h/dev/shop", docs: "/h/dev/docs" });
    // each other line of the example is a default: with only "projects", the config is the same
    expect({ ...cfg, projects: {} }).toEqual(plain);
    for (const k of Object.keys(shown)) expect(Object.keys(cfg)).toContain(k);
    expect(setupPart).toContain("~/.config/mission/config.json");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("each command, tool, file and flag it names is there", () => {
  for (const m of readme.matchAll(/`mission (start|new|adopt|doctor|status|road|board|[a-z]+) /g)) expect({ cmd: m[1], known: Object.hasOwn(COMMANDS, m[1]) }).toEqual({ cmd: m[1], known: true });
  // also the commands in the blocks of shell lines
  const inBlocks = [...readme.matchAll(/```sh\n([\s\S]*?)```/g)].flatMap((b) => b[1].split("\n")).map((l) => /^\s*mission ([a-z]+)\b/.exec(l)?.[1]).filter((c) => c !== undefined);
  expect(inBlocks.length).toBeGreaterThanOrEqual(3);
  for (const cmd of inBlocks) expect({ cmd, known: Object.hasOwn(COMMANDS, cmd) }).toEqual({ cmd, known: true });
  for (const m of readme.matchAll(/`(mission_[a-z]+)`/g)) expect({ tool: m[1], known: TOOLS.some((t) => t.name === m[1]) }).toEqual({ tool: m[1], known: true });
  for (const m of readme.matchAll(/`((?:bin|scripts|test|docs|server)\/[\w./-]*\w\/?)`/g)) expect({ path: m[1], there: existsSync(join(ROOT, m[1])) }).toEqual({ path: m[1], there: true });
  const setup = readFileSync(join(ROOT, "bin", "mission-setup.ts"), "utf8"), hook = readFileSync(join(ROOT, "bin", "mission-hook.ts"), "utf8");
  for (const m of readme.matchAll(/mission-setup`? (--[a-z-]+)|`(--dry-run)`/g)) expect({ flag: m[1] ?? m[2], known: setup.includes(`"${m[1] ?? m[2]}"`) }).toEqual({ flag: m[1] ?? m[2], known: true });
  for (const m of readme.matchAll(/`mission-hook ([a-z-]+)`/g)) expect({ event: m[1], known: hook.includes(`"${m[1]}"`) }).toEqual({ event: m[1], known: true });
  expect(existsSync(join(ROOT, "bin", "mission-setup"))).toBe(true);
  // the plugin is legacy: its part names the files that are still there, and how it still installs
  const legacy = readme.slice(readme.indexOf("## Legacy: the plugin"));
  expect(legacy).toContain("paseo plugin install");
  expect(legacy).toContain("pluginsEnabled");
  for (const f of ["server", "client", "paseo-plugin.json", "index.client.tsx", "index.server.ts"]) expect({ f, there: existsSync(join(ROOT, f)) }).toEqual({ f, there: true });
});
test("nothing of one machine or one person is in it", () => {
  expect(readme).not.toMatch(/\/home\/[a-z]|\/Users\/[A-Za-z]|@[a-z0-9-]+\.(com|dev|io)\b/);
});
