// Exercise the real entry points in a small tree with its own manifests and installed versions.
import { expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pkg from "../package.json";

const build = ["scripts/build.ts", "--out", "dist/mission"];
function tree(bun = Bun.version) {
  const cwd = mkdtempSync(join(tmpdir(), "build-lock-")), root = join(import.meta.dir, "..");
  for (const dir of ["scripts", "cmds", "node_modules/@tinkered/core", "node_modules/@tinkered/cli"]) mkdirSync(join(cwd, dir), { recursive: true });
  for (const file of readdirSync(join(root, "scripts")).filter(f => /^(build.*|stamp|test-tmp.preload|golden-world)\.ts$/.test(f)))
    copyFileSync(join(root, "scripts", file), join(cwd, "scripts", file));
  for (const file of ["cmds/revision.ts", "bunfig.toml"]) copyFileSync(join(root, file), join(cwd, file));
  const put = (file: string, text: string) => writeFileSync(join(cwd, file), text);
  const install = (name: string, version: string) => put("node_modules/" + name + "/package.json", JSON.stringify({ name, version }));
  const deps = { dependencies: { "@tinkered/core": "^0.60.0" }, devDependencies: { "@tinkered/cli": "0.60.2" } };
  put("package.json", JSON.stringify({ packageManager: "bun@" + bun, scripts: pkg.scripts, ...deps }));
  put("bun.lock", `{"workspaces":{"":${JSON.stringify(deps)}}, "packages":{"@tinkered/core":["@tinkered/core@0.60.2"], "@tinkered/cli":["@tinkered/cli@0.60.2"],}}`);
  for (const name of ["@tinkered/core", "@tinkered/cli"]) install(name, "0.60.2");
  put("example.test.ts", 'import { test } from "bun:test"; test("example", () => {});');
  const run = (args: string[]) => spawnSync(process.execPath, args, { cwd, encoding: "utf8", env: { ...process.env, MISSION_BUILD_SHA: "a".repeat(40) } });
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  return { run, install, put, git };
}

test("build names the pinned Bun release", () => {
  const r = tree("1.0.0").run(build);
  expect(r.status).toBe(1);
  expect(r.stderr).toMatch(/^[^\n]*Bun[^\n]*1\.0\.0[^\n]*\n$/);
});
for (const name of ["@tinkered/core", "@tinkered/cli"]) test("build checks the installed version of " + name + " against bun.lock", () => {
  const w = tree();
  w.install(name, "0.58.1");
  const r = w.run(build);
  expect(r.status).toBe(1);
  expect(r.stderr).toContain(name);
  expect(r.stderr).toMatch(/^[^\n]*0\.58\.1.*0\.60\.2.*bun install --frozen-lockfile\n$/);
});
for (const args of [["scripts/stamp.ts"], ["scripts/stamp.ts", "--check"], ["run", "tinker", "graph", "--write"], ["run", "tinker", "check", "--no-tests"], ["test", "example.test.ts"]]) {
  test(args.join(" ") + " checks packages first", () => {
    const w = tree();
    w.install("@tinkered/cli", "0.58.1");
    const r = w.run(args);
    expect(r.stderr).toContain("bun install --frozen-lockfile");
    expect(r.status).toBe(1);
  });
}
test("an archive SHA cannot excuse untracked, staged or unstaged changes in a checkout", () => {
  const w = tree();
  w.git("init", "-q");
  w.git("add", ".");
  const commit = () => w.git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture");
  commit();
  w.put("source.ts", "1");
  expect(w.run(build).stderr).toContain("commit or stash");
  w.git("add", "source.ts");
  expect(w.run(build).stderr).toContain("commit or stash");
  commit();
  w.put("source.ts", "2");
  expect(w.run(build).stderr).toContain("commit or stash");
});
