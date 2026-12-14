// b-skill: mission-setup writes the mission pointer skill into each skill folder, with a manifest; it changes and
// takes out only its own files, and leaves a skill of another tool, or one the user changed.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { setup, SKILL_TEXT } from "../bin/setup-lib.ts";

const world = () => {
  const d = mkdtempSync(join(tmpdir(), "mission-skill-"));
  const dirs = [join(d, "agents", "skills"), join(d, "claude", "skills")];
  const go = (more: object = {}) => setup({ checkout: d, binDir: join(d, "bin"), settings: join(d, "settings.json"), launchers: false, hooks: false, skillDirs: dirs, ...more });
  return { d, dirs, go, skill: (i: number) => join(dirs[i] ?? "", "mission", "SKILL.md"), man: (i: number) => join(dirs[i] ?? "", "mission", ".mission-setup.json") };
};

describe("the mission skill", () => {
  test("first run writes the skill and its manifest in each folder; a second run changes nothing", () => {
    const w = world(), r = w.go();
    expect(r.code).toBe(0);
    expect(r.lines).toEqual([`wrote the mission skill ${w.skill(0)}`, `wrote the mission skill ${w.skill(1)}`]);
    for (const i of [0, 1]) {
      expect(readFileSync(w.skill(i), "utf8")).toBe(SKILL_TEXT);
      expect(JSON.parse(readFileSync(w.man(i), "utf8")).by).toBe("mission-setup");
    }
    expect(w.go().lines).toEqual([`the mission skill ${w.skill(0)} is up to date`, `the mission skill ${w.skill(1)} is up to date`]);
  });
  test("the skill: a name and a description a harness reads, and no path of a machine", () => {
    expect(SKILL_TEXT).toStartWith("---\nname: mission\ndescription: ");
    expect(SKILL_TEXT).toContain("mission rules <project>/<slug>");
    expect(SKILL_TEXT).not.toMatch(/\/home\/|~\//);
  });
  test("an old text of ours is put right; one the user changed, or a skill of another tool, stays", () => {
    const w = world();
    w.go();
    // ours, from an older setup: the manifest has its hash
    const old = "---\nname: mission\n---\nold\n";
    writeFileSync(w.skill(0), old);
    writeFileSync(w.man(0), JSON.stringify({ by: "mission-setup", files: { "SKILL.md": new Bun.CryptoHasher("sha256").update(old).digest("hex") } }));
    // changed by the user after the setup wrote it
    writeFileSync(w.skill(1), SKILL_TEXT + "my line\n");
    const r = w.go();
    expect(r.lines).toEqual([`wrote the mission skill ${w.skill(0)}`, `NOT written: ${w.skill(1)} was changed after mission-setup wrote it; move it aside to get the new one`]);
    expect(r.code).toBe(1);
    expect(readFileSync(w.skill(0), "utf8")).toBe(SKILL_TEXT);
    expect(readFileSync(w.skill(1), "utf8")).toBe(SKILL_TEXT + "my line\n");
    const other = world();
    mkdirSync(join(other.dirs[0] ?? "", "mission"), { recursive: true });
    writeFileSync(other.skill(0), "theirs");
    const o = other.go();
    expect(o.lines[0]).toBe(`NOT written: ${other.skill(0)} is there and is not a skill of mission-setup`);
    expect(readFileSync(other.skill(0), "utf8")).toBe("theirs");
  });
  test("--remove takes out its own skill and folder; a changed one, and another tool's, stay", () => {
    const w = world();
    w.go();
    writeFileSync(w.skill(1), "changed");
    const r = w.go({ remove: true });
    expect(r.lines).toEqual([`took out the mission skill ${w.skill(0)}`, `left: ${w.skill(1)} was changed after mission-setup wrote it`]);
    expect(existsSync(join(w.dirs[0] ?? "", "mission"))).toBe(false);
    expect(readFileSync(w.skill(1), "utf8")).toBe("changed");
    const other = world();
    mkdirSync(join(other.dirs[0] ?? "", "mission"), { recursive: true });
    writeFileSync(other.skill(0), "theirs");
    expect(other.go({ remove: true }).lines).toEqual([]);
    expect(readFileSync(other.skill(0), "utf8")).toBe("theirs");
  });
  test("the frontmatter: no angle brackets, a short one-line description", () => {
    const front = SKILL_TEXT.split("---")[1] ?? "";
    expect(front).not.toMatch(/[<>]/);
    const desc = /\ndescription: (.*)\n/.exec(front)?.[1] ?? "";
    expect(desc.length).toBeGreaterThan(20);
    expect(desc.length).toBeLessThan(500);
  });
  test("our text with no manifest, or an old one (a write cut short), is ours: the manifest is put right", () => {
    const w = world();
    w.go();
    rmSync(w.man(0));
    writeFileSync(w.man(1), JSON.stringify({ by: "mission-setup", files: { "SKILL.md": "0".repeat(64) } }));
    const r = w.go();
    expect(r.code).toBe(0);
    expect(r.lines).toEqual([`wrote the manifest of the mission skill in ${join(w.dirs[0] ?? "", "mission")}`, `wrote the manifest of the mission skill in ${join(w.dirs[1] ?? "", "mission")}`]);
    expect(w.go().lines[0]).toBe(`the mission skill ${w.skill(0)} is up to date`);
  });
  test("--remove, then setup: a file of the user left in the folder, or an empty folder, does not lock it out", () => {
    const w = world();
    w.go();
    writeFileSync(join(w.dirs[0] ?? "", "mission", "notes.md"), "mine");
    w.go({ remove: true });
    expect(readFileSync(join(w.dirs[0] ?? "", "mission", "notes.md"), "utf8")).toBe("mine");
    mkdirSync(join(w.dirs[1] ?? "", "mission"), { recursive: true });
    const r = w.go();
    expect(r.code).toBe(0);
    expect(r.lines).toEqual([`wrote the mission skill ${w.skill(0)}`, `wrote the mission skill ${w.skill(1)}`]);
  });
  test("--remove with only the manifest left takes it out and says so", () => {
    const w = world();
    w.go();
    rmSync(w.skill(0));
    expect(w.go({ remove: true }).lines[0]).toBe(`took out the manifest of the mission skill in ${join(w.dirs[0] ?? "", "mission")}`);
    expect(existsSync(join(w.dirs[0] ?? "", "mission"))).toBe(false);
  });
  test("a manifest of another tool, a SKILL.md that is a link or a folder, and a mission that is a file: refused and left", () => {
    const w = world();
    w.go();
    writeFileSync(w.skill(0), "theirs");
    writeFileSync(w.man(0), JSON.stringify({ by: "other", files: { "SKILL.md": new Bun.CryptoHasher("sha256").update("theirs").digest("hex") } }));
    rmSync(w.skill(1));
    const target = join(w.d, "dotfiles-skill.md");
    writeFileSync(target, "kept");
    symlinkSync(target, w.skill(1));
    const r = w.go();
    expect(r.code).toBe(1);
    expect(r.lines).toEqual([`NOT written: ${w.skill(0)} is there and is not a skill of mission-setup`, `NOT written: ${w.skill(1)} is there and is not a plain file (a link or a folder)`]);
    expect(readFileSync(w.skill(0), "utf8")).toBe("theirs");
    expect(readFileSync(target, "utf8")).toBe("kept");
    expect(w.go({ remove: true }).code).toBe(0);
    expect(readFileSync(target, "utf8")).toBe("kept");
    const f = world();
    mkdirSync(f.dirs[0] ?? "", { recursive: true });
    writeFileSync(join(f.dirs[0] ?? "", "mission"), "a file");
    mkdirSync(join(f.dirs[1] ?? "", "mission", "SKILL.md"), { recursive: true });
    const fr = f.go();
    expect(fr.code).toBe(1);
    expect(fr.lines).toEqual([`NOT written: ${join(f.dirs[0] ?? "", "mission")} is there and is not a folder`, `NOT written: ${f.skill(1)} is there and is not a plain file (a link or a folder)`]);
  });
  test("our text under a manifest of another tool is that tool's: refused, and --remove leaves it", () => {
    const w = world();
    w.go();
    writeFileSync(w.man(0), JSON.stringify({ by: "other", files: {} }));
    const r = w.go();
    expect(r.code).toBe(1);
    expect(r.lines[0]).toBe(`NOT written: ${w.skill(0)} is there and is not a skill of mission-setup`);
    expect(w.go({ remove: true }).lines).toEqual([`took out the mission skill ${w.skill(1)}`]);
    expect(readFileSync(w.skill(0), "utf8")).toBe(SKILL_TEXT);
    expect(JSON.parse(readFileSync(w.man(0), "utf8")).by).toBe("other");
  });
  test("--remove that cannot take a file out says NOT taken out, and no tmp file is left by a failed write", () => {
    const w = world();
    w.go();
    const dir0 = join(w.dirs[0] ?? "", "mission");
    chmodSync(dir0, 0o555);
    try {
      const r = w.go({ remove: true });
      expect(r.code).toBe(1);
      expect(r.lines[0]).toStartWith(`NOT taken out: the mission skill in ${dir0} (`);
    } finally { chmodSync(dir0, 0o755); }
    const f = world();
    mkdirSync(join(f.dirs[0] ?? "", "mission", ".mission-setup.json"), { recursive: true });
    expect(f.go().code).toBe(1);
    expect(readdirSync(join(f.dirs[0] ?? "", "mission")).filter((n) => n.includes(".tmp-"))).toEqual([]);
  });
  test("a skill folder that cannot be made is said, and the next folder and the hooks still go on", () => {
    const w = world();
    writeFileSync(join(w.d, "agents"), "a file where the folder would be");
    const r = setup({ checkout: w.d, binDir: join(w.d, "bin"), settings: join(w.d, "settings.json"), launchers: false, skillDirs: w.dirs });
    expect(r.code).toBe(1);
    expect(r.lines[0]).toStartWith(`NOT written: the mission skill in ${join(w.dirs[0] ?? "", "mission")} (`);
    expect(r.lines[1]).toBe(`wrote the mission skill ${w.skill(1)}`);
    expect(existsSync(join(w.d, "settings.json"))).toBe(true);
  });
  test("--dry-run says and writes nothing", () => {
    const w = world(), r = w.go({ dryRun: true });
    expect(r.lines).toEqual([`would: wrote the mission skill ${w.skill(0)}`, `would: wrote the mission skill ${w.skill(1)}`]);
    expect(existsSync(w.skill(0))).toBe(false);
  });
  test("mission-setup the program: into the agents' and Claude's skill folders of HOME, and --no-skill leaves them", () => {
    const d = mkdtempSync(join(tmpdir(), "mission-skill-bin-")), main = join(import.meta.dir, "..", "bin", "mission-setup.ts");
    writeFileSync(join(d, "config.json"), "{}");
    const run = (...a: string[]) => spawnSync(process.execPath, [main, "--no-launchers", "--no-hooks", ...a], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: d, MISSION_CONFIG: join(d, "config.json") } });
    const no = run("--no-skill");
    expect(no.status).toBe(0);
    expect(existsSync(join(d, ".agents"))).toBe(false);
    const r = run();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`wrote the mission skill ${join(d, ".agents", "skills", "mission", "SKILL.md")}`);
    expect(readFileSync(join(d, ".claude", "skills", "mission", "SKILL.md"), "utf8")).toBe(SKILL_TEXT);
  });
});
