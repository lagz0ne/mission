import { expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isolatedOpen } from "../server/isolated.ts";

function scratch(check: (cwd: string, root: string) => void) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "mission paths [test]-")));
  try { check(cwd, join(cwd, "private")); }
  finally { rmSync(cwd, { recursive: true, force: true }); }
}

function open(root: string, shim?: string, provider = "codex") {
  return isolatedOpen({ agentId: "lead", provider, cwd: root } as Parameters<typeof isolatedOpen>[0], root, shim).env!;
}

test("isolation rejects PATH separators before creating provider state", () => scratch((cwd, root) => {
  expect(() => open(root + ":extra")).toThrow("PATH");
  expect(() => open("/")).toThrow("root cannot be /");
  expect(() => open(root, join(cwd, "shim:extra"))).toThrow("PATH");
  expect(() => open(root, "relative")).toThrow("PATH");
  expect(() => open(root + "/../other")).toThrow("PATH");
  expect(() => open(root, join(cwd, "missing"))).toThrow("directory");
  expect(readdirSync(cwd)).toEqual([]);
}));

test("isolation verifies ownership and write access on every open without changing permissions", () => scratch((cwd, root) => {
  const shim = join(cwd, "shim");
  const bin = join(root, "bin");
  for (const dir of [shim, bin]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const env = open(root, shim);
  expect(env.PATH).toBe([shim, bin, "/usr/bin", "/bin"].join(":"));
  for (const dir of [root, shim, bin, env.HOME!]) {
    for (const mode of [0o720, 0o702]) {
      chmodSync(dir, mode);
      expect(() => open(root, shim)).toThrow("writable");
      expect(statSync(dir).mode & 0o777).toBe(mode);
    }
    chmodSync(dir, 0o700);
  }
  const uid = spyOn(process, "geteuid").mockReturnValue(statSync(root).uid + 1);
  try { expect(() => open(root)).toThrow("owner"); }
  finally { uid.mockRestore(); }
  expect(open(root, shim).HOME).toBe(env.HOME);
}));

test("a linked root or parent cannot redirect even the first mkdir", () => scratch((cwd, root) => {
  const other = join(cwd, "other");
  mkdirSync(other, { mode: 0o700 });
  symlinkSync(other, root);
  for (const path of [root, root + "/", join(root, "nested")]) {
    expect(() => open(path)).toThrow("directory");
  }
  expect(readdirSync(other)).toEqual([]);
}));

test("a linked provider folder on resume cannot redirect a new lead or its settings", () => scratch((cwd, root) => {
  const other = join(cwd, "other");
  mkdirSync(other, { mode: 0o700 });
  for (const provider of ["codex", "claude", "pi", "custom"]) {
    const env = open(root, undefined, provider);
    const home = env.HOME!;
    for (const path of [join(root, "bin"), env.CODEX_HOME!, env.CLAUDE_CONFIG_DIR!, env.XDG_CONFIG_HOME!,
      env.XDG_DATA_HOME!, env.XDG_STATE_HOME!, env.XDG_CACHE_HOME!, env.PI_CODING_AGENT_DIR!,
      join(home, ".agents"), join(home, ".local"), join(home, ".pi"), home]) {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      if (existsSync(path)) rmSync(path, { recursive: true });
      symlinkSync(other, path);
      expect(() => open(root, undefined, provider)).toThrow("directory");
      expect(readdirSync(other)).toEqual([]);
      rmSync(path);
    }
  }
}));

test("a linked shim and a dangling config are rejected without creating their targets", () => scratch((cwd, root) => {
  const shim = join(cwd, "shim");
  symlinkSync(cwd, shim);
  expect(() => open(root, shim)).toThrow("directory");
  const env = open(root);
  const target = join(cwd, "unused");
  symlinkSync(target, env.CLAUDE_CONFIG_DIR!);
  expect(() => open(root)).toThrow("directory");
  expect(existsSync(target)).toBe(false);
}));

test("umask 002 provider caches can reopen only within a private lead home", () => scratch((cwd, root) => {
  const env = open(root);
  expect(statSync(root).mode & 0o777).toBe(0o700);
  expect(statSync(env.HOME!).mode & 0o777).toBe(0o700);
  const cache = env.XDG_CACHE_HOME!;
  mkdirSync(cache);
  chmodSync(cache, 0o775);
  expect(open(root).XDG_CACHE_HOME).toBe(cache);
  expect(statSync(cache).mode & 0o777).toBe(0o775);
  chmodSync(env.HOME!, 0o750);
  expect(() => open(root)).toThrow("private home");
}));
