// Worktrees (create's spec T1502, MT1-MT3, MT5): a mission of a project with worktrees works in its own. start makes it
// (through Paseo) and names it in the ledger; every command then works there: checks, its page and handoff. retire
// removes it only when it holds nothing that origin/main lacks, as Paseo deletes the folder with its uncommitted files.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runCheckProcess } from "../server/core/check.ts";
import { runCli } from "../server/core/cli.ts";
import { worktreesOf } from "../server/core/config.ts";
import { fakePort } from "./fake-paseo.ts";
import { runApp } from "./tinker/run-app.ts";
import { buildWorld, NOW, ROOT, STATE, worldConfig } from "./world.ts";

const K = "gamma/wtm", G = join(ROOT, "proj", "gamma"), WT = `${G}.worktrees/m-wtm`, LEDGER = join(ROOT, "ledgers", "gamma", "wtm.jsonl");
const git = (dir: string, ...a: string[]): string => {
  const g = spawnSync("git", ["-C", dir, "-c", "user.name=test", "-c", "user.email=test@invalid", ...a], { encoding: "utf8" });
  if (g.status !== 0) throw new Error(`git ${a.join(" ")}: ${g.stderr}`);
  return g.stdout;
};
/** The world, with gamma a git repo on origin/main whose missions get worktrees. */
function world(handoff = true): Record<string, string> {
  buildWorld();
  if (handoff) writeFileSync(join(G, "docs", "handoff", "wtm.md"), "# Handoff: wtm\n\nMission page: `docs/missions/wtm.md`.\n");
  spawnSync("mkdir", ["-p", join(G, "docs", "missions")]);
  writeFileSync(join(G, "docs", "missions", "wtm.md"), "# m: wtm\n\nLead: x. State: open.\n");
  spawnSync("git", ["init", "-q", "--bare", "-b", "main", join(ROOT, "origin.git")]);
  writeFileSync(join(G, ".gitignore"), ".setup-ran\n");
  git(G, "init", "-q", "-b", "main"); git(G, "add", "."); git(G, "commit", "-q", "-m", "init");
  git(G, "remote", "add", "origin", join(ROOT, "origin.git")); git(G, "push", "-q", "origin", "main"); git(G, "fetch", "-q", "origin");
  const cfg = JSON.parse(readFileSync(join(ROOT, "config.json"), "utf8"));
  writeFileSync(join(ROOT, "config-wt.json"), JSON.stringify({ ...cfg, worktrees: { gamma: { setup: "echo ready > .setup-ran" } } }));
  return { MISSION_CONFIG: join(ROOT, "config-wt.json") };
}
const core = (env: Record<string, string>, argv: string[]) =>
  runCli(argv, { cfg: worldConfig(env), now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) });
/** The lead that start made stops its turn and has an agent record, as retire wants. The daemon writes that record
 *  before start ends, and a claim needs it; the stand-in does not write it. */
function idle(): void {
  const st = JSON.parse(readFileSync(STATE, "utf8"));
  for (const a of st.agents) if (a.labels?.mission === "wtm") {
    a.status = "idle";
    writeFileSync(join(ROOT, "home", ".paseo", "agents", "d1", a.id + ".json"), JSON.stringify({ id: a.id, labels: a.labels }));
  }
  writeFileSync(STATE, JSON.stringify(st, null, 1));
}
/** The lead that start made is archived, as a retire that keeps the worktree leaves it. */
function archived(): void {
  const st = JSON.parse(readFileSync(STATE, "utf8"));
  for (const a of st.agents) if (a.labels?.mission === "wtm") a.archivedAt = "2026-12-01T03:00:00.000Z";
  writeFileSync(STATE, JSON.stringify(st, null, 1));
}

describe("worktrees: one per mission", () => {
  test("the config takes a list or a map of projects", () => {
    expect(worktreesOf(["create"])).toEqual({ create: { setup: "" } });
    expect(worktreesOf({ create: { setup: "bun install" }, b: true, c: false })).toEqual({ create: { setup: "bun install" }, b: { setup: "" } });
    expect(worktreesOf(undefined)).toEqual({});
  });

  for (const [name, run] of [["the binary", (env: Record<string, string>, argv: string[]) => runApp({ argv, env }, NOW)], ["the plugin core", core]] as const) {
    test(`${name}: start makes the worktree, names it in the ledger and starts the lead there; a check runs there`, async () => {
      const env = world();
      const r = await run(env, ["start", K]);
      expect(r.code).toBe(0);
      expect(r.stderr).toContain(`Made worktree ${WT} on m-wtm from origin/main`);
      expect(r.stderr).toContain("Setup (echo ready > .setup-ran): ok");
      expect(existsSync(join(WT, ".setup-ran"))).toBe(true);
      expect(git(WT, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("m-wtm");
      const line = JSON.parse(readFileSync(LEDGER, "utf8").trim().split("\n").pop() ?? "{}");
      expect(line).toMatchObject({ stream: "-", kind: "step", text: `worktree: ${WT} on m-wtm` });
      const st = JSON.parse(readFileSync(STATE, "utf8")), lead = st.agents.find((a: any) => a.labels?.mission === "wtm"), ws = st.workspaces.find((w: any) => w.id === lead.workspaceId);
      expect(ws.dir).toBe(WT);
      expect(ws.metadata.mission.key).toBe(K);
      expect(lead.cwd).toBe(WT);
      // a second start finds the lead; no second worktree
      const again = await run(env, ["start", K]);
      expect(again.stdout).toContain("has a lead");
      expect(st.workspaces.filter((w: any) => w.worktree).length).toBe(1);
      // the check of a stream runs in the worktree
      const o = await run(env, ["open", K, "here", "where it runs", "--check", "pwd > .where; false"]);
      expect(o.code).toBe(0);
      expect(readFileSync(join(WT, ".where"), "utf8").trim()).toBe(WT);
      expect(existsSync(join(G, ".where"))).toBe(false);
    });

    test(`${name}: start says so when the handoff is not on origin/main, and makes nothing`, async () => {
      const env = world(false);
      writeFileSync(join(G, "docs", "handoff", "wtm.md"), "# only here, uncommitted\n");
      const r = await run(env, ["start", K]);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("docs/handoff/wtm.md is not on origin/main, where the worktree of gamma/wtm starts. Ship it first.");
      expect(existsSync(WT)).toBe(false);
    });

    test(`${name}: retire keeps a worktree with work origin/main lacks, and removes it with its branch once it holds none`, async () => {
      const env = world();
      expect((await run(env, ["start", K])).code).toBe(0);
      idle();
      writeFileSync(join(WT, "draft.txt"), "not shipped\n");
      const kept = await run(env, ["retire", K]);
      expect(kept.code).toBe(0);
      expect(kept.stdout).toContain(`worktree kept: ${WT} (1 uncommitted files). Ship it, then retire again; or a new lead goes on there: mission start ${K}`);
      expect(existsSync(join(WT, "draft.txt"))).toBe(true);
      // its page and handoff are read from the worktree while it is there (MT3)
      writeFileSync(join(WT, "docs", "missions", "wtm.md"), "# m: wtm\n\nState: done 2026-12-11.\n");
      rmSync(join(WT, "draft.txt"));
      const gone = await run(env, ["retire", K]);
      expect(gone.stdout).toContain(`worktree kept: ${WT} (1 uncommitted files)`);
      // the main folder's page still says open; the binary reads the worktree's, which says done
      expect(gone.stdout).not.toContain("still says State: open");
      git(WT, "checkout", "-q", "--", "docs/missions/wtm.md");
      const done = await run(env, ["retire", K]);
      expect(done.stdout).toContain(`worktree removed: ${WT} and its branch m-wtm`);
      expect(existsSync(WT)).toBe(false);
      expect(git(G, "branch", "--list", "m-wtm").trim()).toBe("");
      expect(readFileSync(LEDGER, "utf8")).toContain(`"worktree gone: ${WT}"`);
    });
  }

  test("a commit not on origin/main keeps the worktree too", async () => {
    const env = world();
    expect((await runApp({ argv: ["start", K], env }, NOW)).code).toBe(0);
    idle();
    writeFileSync(join(WT, "new.txt"), "x\n"); git(WT, "add", "new.txt"); git(WT, "commit", "-q", "-m", "work");
    const r = await runApp({ argv: ["retire", K], env }, NOW);
    expect(r.stdout).toContain("(1 commits not on origin/main)");
    expect(git(WT, "log", "--oneline", "-1")).toContain("work");
  });

  test("both cores print the same for start and retire", async () => {
    let env = world();
    const a = [await runApp({ argv: ["start", K], env }, NOW)];
    idle(); a.push(await runApp({ argv: ["retire", K], env }, NOW));
    env = world();
    const b = [await core(env, ["start", K])];
    idle(); b.push(await core(env, ["retire", K]));
    // only the binary says what the page of a retired mission says (as before worktrees)
    const same = (x: { stdout: string }) => x.stdout.split("\n").filter((l) => !l.startsWith("page ")).join("\n");
    expect(b.map(same)).toEqual(a.map(same));
  });
});

describe("worktrees: the cases the cross-review found (Fable 12-11)", () => {
  for (const [name, run] of [["the binary", (env: Record<string, string>, argv: string[]) => runApp({ argv, env }, NOW)], ["the plugin core", core]] as const) {
    test(`${name}: a workspace with the mission's tag already: start makes nothing and says what to do`, async () => {
      const env = world();
      const st = JSON.parse(readFileSync(STATE, "utf8"));
      st.workspaces.push({ id: "wks_old0000000000000", name: "m: gamma/wtm", dir: G, createdAt: "2026-11-30T00:00:00.000Z", metadata: { mission: { key: K, project: "gamma", slug: "wtm" } }, background: false, archivedAt: null });
      writeFileSync(STATE, JSON.stringify(st, null, 1));
      const r = await run(env, ["start", K]);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain(`${K} has a workspace already: "m: gamma/wtm" (wks_old0000000000000) in ${G}. A worktree needs a workspace of its own.`);
      expect(existsSync(WT)).toBe(false);
      expect(existsSync(LEDGER) ? readFileSync(LEDGER, "utf8") : "").not.toContain("worktree:");
    });

    test(`${name}: retire never deletes a branch that is not the mission's own (here main)`, async () => {
      const env = world();
      expect((await run(env, ["start", K])).code).toBe(0);
      idle();
      git(G, "checkout", "-q", "-b", "other");
      git(WT, "checkout", "-q", "main");
      const r = await run(env, ["retire", K]);
      expect(r.stdout).toContain(`worktree removed: ${WT}\n`);
      expect(git(G, "branch", "--list", "main").trim()).not.toBe("");
    });

    test(`${name}: a worktree that git knows and the ledger does not is taken as it is`, async () => {
      const env = world();
      git(G, "worktree", "add", "-q", "-b", "m-wtm", WT, "origin/main");
      const r = await run(env, ["start", K]);
      expect(r.code).toBe(0);
      expect(r.stderr).toContain(`Made worktree ${WT} on m-wtm (there already)`);
      expect(readFileSync(LEDGER, "utf8")).toContain(`"worktree: ${WT} on m-wtm"`);
    });

    test(`${name}: Mission does not go on with Paseo's m-<slug>-1: the worktree goes again, and the start says who has the branch`, async () => {
      const env = world();
      // m-wtm is checked out in a worktree that git keeps listing (locked) while its folder is gone: Paseo makes m-wtm-1
      git(G, "worktree", "add", "-q", "-b", "m-wtm", join(ROOT, "elsewhere"), "origin/main");
      git(G, "worktree", "lock", join(ROOT, "elsewhere"));
      rmSync(join(ROOT, "elsewhere"), { recursive: true });
      const r = await run(env, ["start", K]);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain(`m-wtm is taken: ${join(ROOT, "elsewhere")} has it, so Paseo made m-wtm-1. That worktree is gone again.`);
      expect(r.stderr).toContain(`git -C '${G}' worktree unlock '${join(ROOT, "elsewhere")}' && git -C '${G}' worktree prune, then: mission start ${K}`);
      expect(existsSync(`${WT}-1`)).toBe(false);
      expect(git(G, "branch", "--list", "m-wtm-1")).toBe("");
      expect(existsSync(LEDGER) ? readFileSync(LEDGER, "utf8") : "").not.toContain("worktree:");
      // the command that it names frees the branch, and the next start goes
      git(G, "worktree", "unlock", join(ROOT, "elsewhere")); git(G, "worktree", "prune");
      expect((await run(env, ["start", K])).stderr).toContain(`Made worktree ${WT} on m-wtm`);
    });

    test(`${name}: start goes on from origin's m-<slug>, which another machine pushed: here no such branch, an old one, or a worktree`, async () => {
      for (const from of ["none", "old branch", "worktree"] as const) {
        const env = world(from !== "none"), other = join(ROOT, "other");
        git(ROOT, "clone", "-q", join(ROOT, "origin.git"), other);
        if (from === "old branch") git(G, "branch", "m-wtm", "origin/main");
        if (from === "worktree") { expect((await run(env, ["start", K])).code).toBe(0); archived(); }
        git(other, "checkout", "-q", "-b", "m-wtm");
        // with no handoff on main, the one on the branch counts
        writeFileSync(join(other, "docs", "handoff", "wtm.md"), "# Handoff: wtm, from the other machine\n");
        git(other, "add", "."); git(other, "commit", "-q", "-m", "far"); git(other, "push", "-q", "origin", "m-wtm");
        const r = await run(env, ["start", K]);
        expect([from, r.code, r.stderr]).toEqual([from, 0, expect.any(String)]);
        if (from !== "none") expect(r.stderr).toContain(`m-wtm is at origin's ${git(other, "rev-parse", "HEAD").slice(0, 8)} now: 1 commit that this worktree did not have`);
        else expect(r.stderr).toContain(`Made worktree ${WT} on m-wtm from origin/m-wtm`);
        expect(git(WT, "rev-parse", "HEAD")).toBe(git(other, "rev-parse", "HEAD"));
      }
    });

    test(`${name}: start stops when the worktree and origin's m-<slug> both have work of their own`, async () => {
      const env = world(), other = join(ROOT, "other");
      expect((await run(env, ["start", K])).code).toBe(0);
      archived();
      git(ROOT, "clone", "-q", join(ROOT, "origin.git"), other);
      git(other, "checkout", "-q", "-b", "m-wtm"); writeFileSync(join(other, "far"), "x"); git(other, "add", "."); git(other, "commit", "-q", "-m", "far"); git(other, "push", "-q", "origin", "m-wtm");
      writeFileSync(join(WT, "mine"), "x"); git(WT, "add", "mine"); git(WT, "commit", "-q", "-m", "mine");
      const was = git(WT, "rev-parse", "HEAD"), before = JSON.parse(readFileSync(STATE, "utf8")).agents.length, r = await run(env, ["start", K]);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain(`m-wtm went two ways: ${WT} has 1 commit that origin does not have`);
      expect(git(WT, "rev-parse", "HEAD")).toBe(was);
      expect(JSON.parse(readFileSync(STATE, "utf8")).agents.length).toBe(before);
    });

    /** a mission whose lead has gone and whose worktree is there; other: a clone that pushes its branch, as another machine does */
    const again = async (env: Record<string, string>) => {
      const other = join(ROOT, "other"); expect((await run(env, ["start", K])).code).toBe(0); archived();
      git(ROOT, "clone", "-q", join(ROOT, "origin.git"), other); git(other, "checkout", "-q", "-b", "m-wtm");
      const put = (dir: string, file: string, text = "x") => { writeFileSync(join(dir, file), text); git(dir, "add", "-f", file); git(dir, "commit", "-q", "-m", file); return git(dir, "rev-parse", "HEAD").trim(); };
      const head = () => git(WT, "rev-parse", "HEAD").trim(), leads = () => JSON.parse(readFileSync(STATE, "utf8")).agents.filter((a: any) => a.labels?.mission === "wtm" && !a.archivedAt).length;
      return { other, put, head, leads, push: () => git(other, "push", "-q", "origin", "m-wtm"), stops: async (why: string) => { const was = head(), r = await run(env, ["start", K]); expect([r.code, r.stderr]).toEqual([1, expect.stringContaining(why)]); expect([head(), leads()]).toEqual([was, 0]); } };
    };

    test(`${name}: start loses no commit: one that was taken back here has a ref of its own after the move, and the start says it`, async () => {
      const env = world(), x = await again(env); x.put(WT, "mine"); git(WT, "revert", "--no-edit", "HEAD"); const was = x.head(); x.put(x.other, "far"); x.push();
      const r = await run(env, ["start", K]); expect(r.code).toBe(0);
      expect(r.stderr).toContain(`Commits that no other branch has are kept: refs/mission/kept/m-wtm/${was}`); expect(git(G, "rev-parse", `refs/mission/kept/m-wtm/${was}`).trim()).toBe(was);
    });

    test(`${name}: start stops when git cannot count the commits, and moves nothing`, async () => {
      const env = world(), x = await again(env); x.put(WT, "mine"); x.put(x.other, "far"); x.push();
      const bin = join(ROOT, "bin-git"), real = Bun.which("git") ?? "", path = process.env.PATH; mkdirSync(bin, { recursive: true }); writeFileSync(join(bin, "git"), `#!/bin/sh\ncase "$*" in *"rev-list --count"*--not*) echo "fatal: a broken object" >&2; exit 128 ;; esac\nexec ${real} "$@"\n`, { mode: 0o755 });
      process.env.PATH = `${bin}:${path}`; try { await x.stops("git rev-list: fatal: a broken object"); } finally { process.env.PATH = path; }
    });

    test(`${name}: start leaves a merge or a rebase that is open as it is, and stops as origin has more`, async () => {
      for (const what of ["merge", "rebase"]) {
        const env = world(), x = await again(env); git(WT, "branch", "side"); x.put(WT, "same", "mine"); git(WT, "push", "-q", "origin", "m-wtm"); git(x.other, "pull", "-q", "origin", "m-wtm"); x.put(x.other, "far"); x.push();
        git(WT, "checkout", "-q", "side"); x.put(WT, "same", "side"); git(WT, "checkout", "-q", "m-wtm"); expect(() => git(WT, what, "side")).toThrow(); const was = git(WT, "status", "--porcelain");
        await x.stops(`a ${what} is open there: nothing is changed`); expect(git(WT, "status", "--porcelain")).toBe(was);
      }
    });

    test(`${name}: start does not write over an ignored file`, async () => {
      const env = world(), x = await again(env); x.put(x.other, ".setup-ran", "theirs"); x.push(); writeFileSync(join(WT, ".setup-ran"), "mine");
      await x.stops("are in the way (.setup-ran, not in git)"); expect(readFileSync(join(WT, ".setup-ran"), "utf8")).toBe("mine");
    });

    test(`${name}: start stops when origin's change was applied here and taken back`, async () => {
      const env = world(), x = await again(env); const sha = x.put(x.other, "far"); x.push(); git(WT, "fetch", "-q", "origin", "m-wtm"); x.put(WT, "own"); git(WT, "cherry-pick", sha); git(WT, "revert", "--no-edit", "HEAD"); x.put(WT, "more");
      await x.stops("m-wtm went two ways");
    });

    test(`${name}: start does not touch a worktree with the workspace of another mission, also when this ledger names it`, async () => {
      for (const ledger of [true, false]) {
        const env = world(), x = await again(env); x.put(x.other, "far"); x.push();
        const st = JSON.parse(readFileSync(STATE, "utf8")); for (const w of st.workspaces) if (w.dir === WT) w.metadata = { mission: { key: "gamma/two", project: "gamma", slug: "two" } }; writeFileSync(STATE, JSON.stringify(st));
        if (!ledger) rmSync(LEDGER);
        await x.stops(`the worktree ${WT} on m-wtm has the workspace of gamma/two. Retire that`);
      }
    });

    test(`${name}: start sees the workspace of another mission also when it is not the first on that folder, and takes its own beside an untagged one`, async () => {
      for (const ledger of [true, false]) for (const two of [true, false]) {
        const env = world(), x = await again(env); x.put(x.other, "far"); x.push();
        const st = JSON.parse(readFileSync(STATE, "utf8")), own = st.workspaces.find((w: any) => w.dir === WT), next = { ...own, id: "wks_second0000000", metadata: two ? { mission: { key: "gamma/two", project: "gamma", slug: "two" } } : {} };
        st.workspaces = two ? [...st.workspaces, next] : [next, ...st.workspaces]; writeFileSync(STATE, JSON.stringify(st)); if (!ledger) rmSync(LEDGER);
        if (two) { await x.stops(`the worktree ${WT} on m-wtm has the workspace of gamma/two. Retire that`); continue; }
        expect((await run(env, ["start", K])).code).toBe(0); const at = JSON.parse(readFileSync(STATE, "utf8")); expect(at.agents.find((a: any) => a.labels?.mission === "wtm" && !a.archivedAt)?.workspaceId).toBe(own.id); expect(at.workspaces.find((w: any) => w.id === next.id).metadata).toEqual({});
      }
    });

    test(`${name}: start knows the worktree of the other Paseo of this machine also when that one has stopped`, async () => {
      const env = world(), beside = join(ROOT, "beside"), far = join(beside, "worktrees", "a1", "m-wtm"); git(G, "worktree", "add", "-q", "-b", "m-wtm", far, "origin/main"); const was = git(far, "rev-parse", "HEAD");
      const r = name === "the binary" ? await run({ ...env, PAST_HOME: beside }, ["start", K]) : await runCli(["start", K], { cfg: { ...worldConfig(env), pastHome: beside }, now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) });
      expect([r.code, r.stderr]).toEqual([1, expect.stringContaining(`the worktree ${far} of the other Paseo of this machine has it`)]); expect(git(far, "rev-parse", "HEAD")).toBe(was);
    });

    test(`${name}: start does not take the worktree that a host, another Paseo on this same clone, made for the mission`, async () => {
      const env = world(), far = join(ROOT, "beside", "worktrees", "a1", "m-wtm");
      git(G, "worktree", "add", "-q", "-b", "m-wtm", far, "origin/main");
      mkdirSync(join(ROOT, "ledgers", "gamma"), { recursive: true });
      writeFileSync(LEDGER, JSON.stringify({ t: "2026-12-10T00:00:00Z", by: "paseo-aaaaaaa", stream: "-", kind: "step", text: `host: sm (worktree ${far} there; gen 1)` }) + "\n");
      for (const argv of [["start", K, ...(name === "the binary" ? ["--host", "here"] : [])], ["worktree", K]]) {
        const r = await run(env, argv);
        expect(r.code).toBe(1);
        expect(r.stderr).toContain(`m-wtm is taken: the worktree ${far} of host sm has it, on this same clone.`);
        expect(r.stderr).toContain(`paseo worktree archive '${far}' --cwd '${G}' --home '${join(ROOT, "beside")}', then: mission start ${K} --host here`);
        expect(readFileSync(LEDGER, "utf8").trim().split("\n")).toHaveLength(1);
      }
    });

    test(`${name}: start fetches origin/main first: a handoff that landed on the remote counts`, async () => {
      const env = world(false);
      const other = join(ROOT, "other");
      git(ROOT, "clone", "-q", join(ROOT, "origin.git"), other);
      writeFileSync(join(other, "docs", "handoff", "wtm.md"), "# Handoff: wtm\n");
      git(other, "add", "."); git(other, "commit", "-q", "-m", "handoff"); git(other, "push", "-q", "origin", "main");
      const r = await run(env, ["start", K]);
      expect(r.code).toBe(0);
      expect(existsSync(join(WT, "docs", "handoff", "wtm.md"))).toBe(true);
    });

    test(`${name}: a commit the train rebased onto main counts as landed; a .env file keeps the worktree`, async () => {
      const env = world();
      expect((await run(env, ["start", K])).code).toBe(0);
      idle();
      writeFileSync(join(WT, "work.txt"), "x\n"); git(WT, "add", "work.txt"); git(WT, "commit", "-q", "-m", "work");
      // the train: the same change, rebased onto a newer main, pushed
      const other = join(ROOT, "train");
      git(ROOT, "clone", "-q", join(ROOT, "origin.git"), other);
      writeFileSync(join(other, "newer.txt"), "y\n"); git(other, "add", "."); git(other, "commit", "-q", "-m", "newer");
      writeFileSync(join(other, "work.txt"), "x\n"); git(other, "add", "."); git(other, "commit", "-q", "-m", "work"); git(other, "push", "-q", "origin", "main");
      writeFileSync(join(WT, ".gitignore"), ".setup-ran\n.env\n");
      git(WT, "add", ".gitignore"); git(WT, "commit", "-q", "-m", "ignore env");
      writeFileSync(join(WT, ".env"), "LOCAL=1\n");
      const r = await run(env, ["retire", K]);
      expect(r.stdout).toContain("(1 commits not on origin/main, 1 .env files)");
    });
  }
});

describe("worktrees: the cases of the confirm pass (Fable 12-11)", () => {
  for (const [name, run] of [["the binary", (env: Record<string, string>, argv: string[]) => runApp({ argv, env }, NOW)], ["the plugin core", core]] as const) {
    test(`${name}: a worktree of another mission (m-wtm-2, the mission wtm-2) is not taken`, async () => {
      const env = world();
      git(G, "worktree", "add", "-q", "-b", "m-wtm-2", join(ROOT, "wt2"), "origin/main");
      const r = await run(env, ["start", K]);
      expect(r.stderr).toContain(`Made worktree ${WT} on m-wtm from origin/main`);
    });

    test(`${name}: a worktree taken "there already" is removed by git on retire, with its branch`, async () => {
      const env = world();
      git(G, "worktree", "add", "-q", "-b", "m-wtm", WT, "origin/main");
      expect((await run(env, ["start", K])).code).toBe(0);
      idle();
      const r = await run(env, ["retire", K]);
      expect(r.stdout).toContain(`worktree removed: ${WT} and its branch m-wtm`);
      expect(existsSync(WT)).toBe(false);
    });

    test(`${name}: a start that tagged the workspace and stopped before the ledger line is taken again`, async () => {
      const env = world();
      expect((await run(env, ["start", K])).code).toBe(0);
      // the ledger line was never written; the lead is gone
      writeFileSync(LEDGER, readFileSync(LEDGER, "utf8").split("\n").filter((l) => !l.includes('"worktree: ')).join("\n"));
      const st = JSON.parse(readFileSync(STATE, "utf8"));
      for (const a of st.agents) if (a.labels?.mission === "wtm") a.archivedAt = "2026-12-01T03:00:00.000Z";
      writeFileSync(STATE, JSON.stringify(st, null, 1));
      const r = await run(env, ["start", K]);
      expect(r.code).toBe(0);
      expect(r.stderr).toContain(`Made worktree ${WT} on m-wtm (there already)`);
    });

    test(`${name}: work that landed squashed counts as landed`, async () => {
      const env = world();
      expect((await run(env, ["start", K])).code).toBe(0);
      idle();
      for (const n of ["a", "b"]) { writeFileSync(join(WT, `${n}.txt`), `${n}\n`); git(WT, "add", "."); git(WT, "commit", "-q", "-m", n); }
      const other = join(ROOT, "squash");
      git(ROOT, "clone", "-q", join(ROOT, "origin.git"), other);
      for (const n of ["a", "b"]) writeFileSync(join(other, `${n}.txt`), `${n}\n`);
      git(other, "add", "."); git(other, "commit", "-q", "-m", "a and b"); git(other, "push", "-q", "origin", "main");
      const r = await run(env, ["retire", K]);
      expect(r.stdout).toContain(`worktree removed: ${WT}`);
    });

    test(`${name}: offline, start says the fetch failed and works from the copy of origin/main it has`, async () => {
      const env = world();
      git(G, "remote", "set-url", "origin", join(ROOT, "no-such-origin.git"));
      const r = await run(env, ["start", K]);
      expect(r.code).toBe(0);
      expect(r.stderr).toContain("could not fetch origin/main; using the copy from before");
    });
  }
});

describe("worktrees: the leftovers of the second confirm pass", () => {
  for (const [name, run] of [["the binary", (env: Record<string, string>, argv: string[]) => runApp({ argv, env }, NOW)], ["the plugin core", core]] as const) {
    test(`${name}: a start that stopped half way on m-<slug>-1 is taken again`, async () => {
      const env = world();
      // a start before 12-26 took what Paseo made: such a worktree has the mission's tag
      git(G, "checkout", "-q", "-b", "m-wtm"); git(G, "worktree", "add", "-q", "-b", "m-wtm-1", `${WT}-1`, "m-wtm");
      const st = JSON.parse(readFileSync(STATE, "utf8"));
      st.workspaces.push({ id: "wks_old1", name: "m: wtm", dir: `${WT}-1`, createdAt: "2026-12-01T03:00:00.000Z", metadata: { mission: { key: K, project: "gamma", slug: "wtm" } }, background: false, archivedAt: null, worktree: true });
      writeFileSync(STATE, JSON.stringify(st, null, 1));
      const r = await run(env, ["start", K]);
      expect(r.code).toBe(0);
      expect(r.stderr).toContain(`Made worktree ${WT}-1 on m-wtm-1 (there already)`);
    });
  }
});

describe("worktrees: claims are paths from the worktree's root (MT4)", () => {
  for (const [name, run] of [
    ["the binary", (env: Record<string, string>, argv: string[], cwd?: string) => runApp({ argv, env, cwd }, NOW)],
    ["the plugin core", (env: Record<string, string>, argv: string[], cwd?: string) => runCli(argv, { cfg: worldConfig(env), cwd, now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) } as Parameters<typeof runCli>[1])],
  ] as const) {
    test(`${name}: a claim made in one worktree shows in who from another worktree of the project`, async () => {
      const env = world();
      expect((await run(env, ["start", K])).code).toBe(0);
      idle();
      const c = await run(env, ["claim", K, `${WT}/docs/missions/wtm.md`]);
      expect(c.stdout).toContain("claimed for gamma/wtm: docs/missions/wtm.md");
      const other = join(ROOT, "other-wt");
      git(G, "worktree", "add", "-q", "-b", "m-other", other, "origin/main");
      const w = await run(env, ["who", "docs/missions/wtm.md"], other);
      expect(w.code).toBe(0);
      expect(w.stdout).toContain("gamma/wtm");
    });

    test(`${name}: a worktree inside the main folder, a submodule in a worktree, and paths into two checkouts at once`, async () => {
      const env = world();
      expect((await run(env, ["start", K])).code).toBe(0);
      idle();
      expect((await run(env, ["claim", K, `${WT}/docs/missions/wtm.md`])).code).toBe(0);
      const claimed = "gamma/wtm claims docs/missions/wtm.md";
      // a worktree nested in the main checkout: a full path counts from the worktree's root, not the main folder
      const nest = join(G, ".wt", "n");
      git(G, "worktree", "add", "-q", "-b", "m-nest", nest, "origin/main");
      const n = await run(env, ["who", `${nest}/docs/missions/wtm.md`], ROOT);
      expect(n.stdout).toStartWith("docs/missions/wtm.md: ");
      expect(n.stdout).toContain(claimed);
      // a submodule inside a worktree is not the worktree's root: its files are paths under sub/
      const other = join(ROOT, "other-wt"), src = join(ROOT, "subsrc");
      git(G, "worktree", "add", "-q", "-b", "m-other", other, "origin/main");
      spawnSync("git", ["init", "-q", "-b", "main", src]);
      mkdirSync(join(src, "docs", "missions"), { recursive: true });
      writeFileSync(join(src, "docs", "missions", "wtm.md"), "x\n");
      git(src, "add", "."); git(src, "commit", "-q", "-m", "s");
      git(other, "-c", "protocol.file.allow=always", "submodule", "add", "-q", src, "sub");
      const s = await run(env, ["who", `${other}/sub/docs/missions/wtm.md`], ROOT);
      expect(s.stdout).toContain("sub/docs/missions/wtm.md: free (no mission claims it)");
      expect(s.stdout).not.toContain("gamma/wtm claims");
      // one call with a relative path here and a full path into another worktree: each finds its own checkout
      const both = await run(env, ["who", "docs/missions/wtm.md", `${WT}/docs/missions/wtm.md`], G);
      expect(both.code).toBe(0);
      expect(both.stdout.split("\n").filter((l) => l.startsWith("docs/missions/wtm.md: ") && l.includes(claimed))).toHaveLength(2);
    });
  }
});

describe("worktrees: a claim is a notice across checkouts, and git shows the overlap (the human's yes 12-11)", () => {
  const WT2 = `${G}.worktrees/m-two`, K2 = "gamma/two";
  /** A second live mission, gamma/two, in its own worktree, beside gamma/wtm in its worktree. */
  async function two(run: (env: Record<string, string>, argv: string[], cwd?: string) => Promise<{ code: number; stdout: string; stderr: string }>): Promise<Record<string, string>> {
    const env = world();
    expect((await run(env, ["start", K])).code).toBe(0);
    idle();
    git(G, "worktree", "add", "-q", "-b", "m-two", WT2, "origin/main");
    writeFileSync(join(ROOT, "ledgers", "gamma", "two.jsonl"), JSON.stringify({ t: "2026-12-11T08:00:00Z", by: "human", stream: "-", kind: "step", text: `worktree: ${WT2} on m-two` }) + "\n");
    writeFileSync(join(ROOT, "home", ".paseo", "agents", "d1", "twolead0001.json"), JSON.stringify({ id: "twolead0001", labels: { role: "lead", project: "gamma", mission: "two" } }));
    return env;
  }
  /** A live lead of gamma/<slug>, with no worktree: it works in the main folder. */
  const lead = (slug: string): void => writeFileSync(join(ROOT, "home", ".paseo", "agents", "d1", `${slug}lead001.json`), JSON.stringify({ id: `${slug}lead001`, labels: { role: "lead", project: "gamma", mission: slug } }));
  for (const [name, run] of [
    ["the binary", (env: Record<string, string>, argv: string[], cwd?: string) => runApp({ argv, env, cwd }, NOW)],
    ["the plugin core", (env: Record<string, string>, argv: string[], cwd?: string) => runCli(argv, { cfg: worldConfig(env), cwd, now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) } as Parameters<typeof runCli>[1])],
  ] as const) {
    test(`${name}: a file another live mission claims in another worktree is claimed, naming that mission, with no ask to agree`, async () => {
      const env = await two(run);
      expect((await run(env, ["claim", K, `${WT}/docs/a.md`])).code).toBe(0);
      const c = await run(env, ["claim", K2, `${WT2}/docs`]);
      expect(c.code).toBe(0);
      expect(c.stdout).toContain("claimed for gamma/two: docs\n");
      expect(c.stdout).toMatch(/docs: gamma\/wtm claims docs\/a\.md too \(lead \S+, live\), in another checkout\.\n/);
      expect(c.stdout).not.toContain("Agree on the approach");
      expect(c.stderr).not.toContain("not claimed");
      // who from the other worktree: the claim is a notice there too, with no ask
      const w = await run(env, ["who", "docs/a.md"], WT2);
      expect(w.stdout).toMatch(/docs\/a\.md: gamma\/wtm claims docs\/a\.md too \(lead \S+, live\), in another checkout\.\n/);
      // gamma/two's own claim is in this checkout (the test runs with no lead id), so only that line may ask
      expect(w.stdout).not.toMatch(/gamma\/wtm claims[^\n]*Ask it/);
    });

    test(`${name}: claim and who name the files another worktree changes, and who lists each file two missions touch`, async () => {
      const env = await two(run);
      // wtm changes the page in a commit and adds a new file; two changes the same page, uncommitted
      writeFileSync(join(WT, "docs", "missions", "wtm.md"), "# m: wtm\n\nmine\n");
      git(WT, "commit", "-q", "-am", "page"); writeFileSync(join(WT, "new.txt"), "n\n");
      writeFileSync(join(WT2, "docs", "missions", "wtm.md"), "# m: wtm\n\ntheirs\n");
      const c = await run(env, ["claim", K2, `${WT2}/docs/missions`]);
      expect(c.code).toBe(0);
      expect(c.stdout).toContain("docs/missions: gamma/wtm changes docs/missions/wtm.md in its worktree (not on origin/main yet).\n");
      expect(c.stdout).not.toContain("Agree on the approach");
      const w = await run(env, ["who", "docs/missions/wtm.md", "new.txt"], WT2);
      expect(w.stdout).toContain("docs/missions/wtm.md: gamma/wtm changes docs/missions/wtm.md in its worktree (not on origin/main yet).");
      expect(w.stdout).toContain("docs/missions/wtm.md: gamma/two changes docs/missions/wtm.md in its worktree");
      expect(w.stdout).toContain("new.txt: gamma/wtm changes new.txt in its worktree");
      expect(w.stdout).not.toContain("free (no mission claims it)");
      const all = await run(env, ["who"], G);
      expect(all.code).toBe(0);
      const lines = all.stdout.split("\n");
      expect(lines.filter((l) => l.includes(" touched by "))).toEqual([expect.stringMatching(/^docs\/missions\/wtm\.md +touched by gamma\/two gamma\/wtm \(claims, and worktree changes not on origin\/main\)\.$/)]);
      expect(all.stdout).not.toContain("Agree on the approach");
    });

    test(`${name}: inside one checkout a claim is still refused, also in a project with worktrees; the main folder against a worktree is a notice`, async () => {
      const env = world();
      expect((await run(env, ["start", K])).code).toBe(0);
      idle(); lead("three"); lead("four");
      expect((await run(env, ["claim", "gamma/three", `${G}/docs/x.md`])).code).toBe(0);
      const no = await run(env, ["claim", "gamma/four", `${G}/docs/x.md`]);
      expect(no.code).toBe(1);
      expect(no.stderr).toMatch(/docs\/x\.md: gamma\/three claims docs\/x\.md \(lead \S+, live\)\. Ask it: mission send gamma\/three "\.\.\."/);
      expect(no.stderr).toContain("not claimed. Do other work until that lead answers.");
      expect(existsSync(join(ROOT, "ledgers", "gamma", "four.jsonl")) ? readFileSync(join(ROOT, "ledgers", "gamma", "four.jsonl"), "utf8") : "").not.toContain('"claim"');
      const yes = await run(env, ["claim", K, `${WT}/docs/x.md`]);
      expect(yes.code).toBe(0);
      expect(yes.stdout).toMatch(/docs\/x\.md: gamma\/three claims docs\/x\.md too \(lead \S+, live\), in another checkout\./);
      expect(readFileSync(LEDGER, "utf8")).toContain('"kind":"claim","files":["docs/x.md"]');
      // who in the main folder: a claim in the same checkout still says ask it; the worktree's is a notice
      const w = await run(env, ["who", "docs/x.md"], G);
      expect(w.stdout).toMatch(/docs\/x\.md: gamma\/three claims docs\/x\.md \(lead \S+, live\)\. Ask it: mission send gamma\/three "\.\.\."/);
      expect(w.stdout).toMatch(/docs\/x\.md: gamma\/wtm claims docs\/x\.md too \(lead \S+, live\), in another checkout\.\n/);
    });

    test(`${name}: git names a renamed file's old path, drops a file a squash shipped, shortens a long list, and says when it cannot read a worktree`, async () => {
      const env = await two(run);
      git(WT, "mv", "docs/missions/wtm.md", "docs/missions/moved.md"); git(WT, "commit", "-q", "-m", "move");
      mkdirSync(join(WT, "many"));
      for (const i of [1, 2, 3, 4, 5]) writeFileSync(join(WT, "many", `f${i}.txt`), "x\n");
      writeFileSync(join(WT, "s.txt"), "s\n"); git(WT, "add", "s.txt"); git(WT, "commit", "-q", "-m", "s");
      const old = await run(env, ["who", "docs/missions/wtm.md", "s.txt"], WT2);
      expect(old.stdout).toContain("docs/missions/wtm.md: gamma/wtm changes docs/missions/wtm.md in its worktree");
      expect(old.stdout).toContain("s.txt: gamma/wtm changes s.txt in its worktree");
      const many = await run(env, ["claim", K2, `${WT2}/many`]);
      expect(many.stdout).toContain("many: gamma/wtm changes many/f1.txt many/f2.txt many/f3.txt and 2 more in its worktree");
      // the ship squashes s.txt into a commit of its own on origin/main: the worktree's branch still has the old commit
      writeFileSync(join(G, "s.txt"), "s\n"); git(G, "add", "s.txt"); git(G, "commit", "-q", "-m", "s (squashed)"); git(G, "push", "-q", "origin", "main"); git(WT, "fetch", "-q", "origin");
      expect((await run(env, ["who", "s.txt"], WT2)).stdout).toContain("s.txt: free (no mission claims it)");
      // two's worktree is no git checkout any more: unknown, not free
      rmSync(join(WT2, ".git"));
      const lost = await run(env, ["who", "docs/y.md"], G);
      expect(lost.stdout).toContain("docs/y.md: no mission claims it, but git could not read the worktree of gamma/two: unknown there");
      const all = await run(env, ["who"], G);
      expect(all.stderr).toContain("git could not read the worktree of gamma/two: what it changes is unknown");
    });
  }
});

describe("worktrees: the lead rules name the worktree (MT8)", () => {
  for (const [name, run] of [["the binary", (env: Record<string, string>, argv: string[]) => runApp({ argv, env }, NOW)], ["the plugin core", core]] as const) {
    test(`${name}: a mission with a worktree is told to work and test only there`, async () => {
      const env = world();
      const before = await run(env, ["rules", K]);
      expect(before.stdout).toContain(`\nWork and test only in ${G}.\n`);
      expect((await run(env, ["start", K])).code).toBe(0);
      const first = JSON.parse(readFileSync(STATE, "utf8")).calls.filter((x: any) => x.op === "run").at(-1);
      expect(first.prompt).toContain(`\nWork and test only in the worktrees of this mission: ${WT} on m-wtm, and each further doer in its own. Files there need no claim. Before each ship run git fetch then git rebase origin/main.\n`);
      const r = await run(env, ["rules", K]);
      expect(r.stdout).toContain(`\nWork and test only in the worktrees of this mission: ${WT} on m-wtm, and each further doer in its own. Files there need no claim. Before each ship run git fetch then git rebase origin/main.\n`);
      expect(r.stdout).not.toContain(`Work and test only in ${G}.\n`);
    });
  }
});

describe("worktrees: status shows each worktree (MT6)", () => {
  for (const [name, run] of [["the binary", (env: Record<string, string>, argv: string[]) => runApp({ argv, env }, NOW)], ["the plugin core", core]] as const) {
    test(`${name}: a line under the lead with path, branch, ahead, behind and uncommitted files`, async () => {
      const env = world();
      expect((await run(env, ["start", K])).code).toBe(0);
      writeFileSync(join(WT, "a.txt"), "a\n");
      git(WT, "add", "a.txt"); git(WT, "commit", "-q", "-m", "a");
      writeFileSync(join(WT, "b.txt"), "b\n");
      const r = await run(env, ["status", K]);
      expect(r.code).toBe(0);
      const lines = r.stdout.split("\n");
      const row = lines.findIndex((l) => l.startsWith("gamma   wtm "));
      expect(row).toBeGreaterThan(0);
      expect(lines[row + 1]).toMatch(/^ {8}worktree \S+\/m-wtm on m-wtm · 1 ahead, 0 behind origin\/main · 1 uncommitted$/);
      // a mission with no worktree gets no such line
      const all = await run(env, ["status"]);
      expect(all.stdout.split("\n").filter((l) => l.includes(" worktree "))).toHaveLength(1);
    });
  }
});

describe("worktrees: a check proves a ship only once the work is on origin/main (MT2)", () => {
  for (const [name, run] of [["the binary", (env: Record<string, string>, argv: string[]) => runApp({ argv, env }, NOW)], ["the plugin core", core]] as const) {
    test(`${name}: a pass before the work landed is marked, and a pass after it is not`, async () => {
      const env = world();
      expect((await run(env, ["start", K])).code).toBe(0);
      expect((await run(env, ["open", K, "s1", "make a.txt", "--check", "test -f a.txt && mkdir -p shots && echo x > shots/e.png && echo evidence: ./shots/e.png"])).code).toBe(0);
      writeFileSync(join(WT, "a.txt"), "a\n");
      const before = await run(env, ["ledger", K, "--verify"]);
      expect(before.stdout).toContain(`    check passed in ${WT}, but the work is not on origin/main yet (1 uncommitted): not proof of a ship. Ship it, then verify again.`);
      const r1 = readFileSync(LEDGER, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((l) => l.kind === "result").at(-1);
      expect(r1.landed).toBe(false);
      git(WT, "add", "a.txt"); git(WT, "commit", "-q", "-m", "a");
      const ahead = await run(env, ["ledger", K, "--verify"]);
      expect(ahead.stdout).toContain("(1 ahead): not proof of a ship");
      git(WT, "push", "-q", "origin", "HEAD:main"); git(WT, "fetch", "-q", "origin");
      // another mission ships after it: the worktree is only behind, and all its work is on origin/main
      writeFileSync(join(G, "z.txt"), "z\n"); git(G, "add", "z.txt"); git(G, "commit", "-q", "-m", "z"); git(G, "pull", "-q", "--rebase", "origin", "main"); git(G, "push", "-q", "origin", "HEAD:main"); git(WT, "fetch", "-q", "origin");
      const behind = await run(env, ["ledger", K, "--verify"]);
      expect(behind.stdout).not.toContain("not proof of a ship");
      const after = await run(env, ["close", K, "s1", "landed"]);
      expect(after.stdout).toContain("check at close [proxy]: ok");
      expect(after.stdout).not.toContain("not proof of a ship");
      const r2 = readFileSync(LEDGER, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((l) => l.kind === "result").at(-1);
      expect(r2.landed).toBeUndefined();
    });
  }
});

describe("worktrees: the move of a live lead (MT7)", () => {
  for (const [name, run] of [["the binary", (env: Record<string, string>, argv: string[]) => runApp({ argv, env }, NOW)], ["the plugin core", core]] as const) {
    test(`${name}: worktree makes it beside the live lead, and the next start puts the new lead there`, async () => {
      const env = world(), before = { MISSION_CONFIG: join(ROOT, "config.json") };
      const tagged = (): string[] => JSON.parse(readFileSync(STATE, "utf8")).workspaces.filter((w: any) => w.metadata?.mission?.key === K && w.archivedAt == null).map((w: any) => w.dir);
      expect((await run(before, ["start", K])).code).toBe(0);
      expect(tagged()).toEqual([G]);
      const r = await run(env, ["worktree", K]);
      expect(r.code).toBe(0);
      expect(r.stderr).toContain(`Made worktree ${WT} on m-wtm from origin/main`);
      expect(r.stdout).toContain(`Next for the lead of ${K}: commit your own files there, write the handoff, ship what is ready. Then: mission retire ${K}, and mission start ${K} starts a new lead in the worktree.`);
      // nothing moves under the live lead: its workspace, rules, checks and files stay in the main folder
      expect(tagged()).toEqual([G]);
      const made = JSON.parse(readFileSync(STATE, "utf8")).workspaces.find((w: any) => w.dir === WT);
      expect(made.archivedAt ?? null).toBeNull();
      expect((await run(env, ["rules", K])).stdout).toContain(`\nWork and test only in ${G}.\n`);
      const again = await run(env, ["worktree", K]);
      expect(again.code).toBe(0);
      expect(again.stderr).toContain(`Made worktree ${WT} on m-wtm (there already)`);
      // the old lead commits its work there, then retires; start puts the new lead in it, in the workspace Paseo made
      writeFileSync(join(WT, "a.txt"), "a\n"); git(WT, "add", "a.txt"); git(WT, "commit", "-q", "-m", "a");
      idle();
      expect((await run(env, ["retire", K])).code).toBe(0);
      const s = await run(env, ["start", K]);
      expect(s.code).toBe(0);
      expect(s.stderr).toContain(`Made worktree ${WT} on m-wtm (there already)`);
      const st = JSON.parse(readFileSync(STATE, "utf8"));
      const live = st.agents.filter((a: any) => a.labels?.mission === "wtm" && a.labels?.role === "lead" && a.archivedAt == null);
      expect(live).toHaveLength(1);
      expect(live[0].cwd.replace(/^~/, ROOT)).toBe(WT);
      expect(tagged()).toEqual([WT]);
      expect(st.workspaces.find((w: any) => w.metadata?.mission?.key === K && w.archivedAt == null).id).toBe(made.id);
      expect((await run(env, ["worktree", K])).stderr).toContain(`${K} works in its worktree already: ${WT}`);
    });

    test(`${name}: worktree sees the workspace of another mission also when it is not the first on that folder`, async () => {
      const env = world(); expect((await run({ MISSION_CONFIG: join(ROOT, "config.json") }, ["start", K])).code).toBe(0); expect((await run(env, ["worktree", K])).code).toBe(0);
      const st = JSON.parse(readFileSync(STATE, "utf8")), made = st.workspaces.find((w: any) => w.dir === WT), tag = (slug: string) => ({ mission: { key: `gamma/${slug}`, project: "gamma", slug } });
      const beside = (first: object, second: object): void => { writeFileSync(STATE, JSON.stringify({ ...st, workspaces: [...st.workspaces.filter((w: any) => w !== made), { ...made, metadata: first }, { ...made, id: "wks_second0000000", metadata: second }] })); };
      for (const first of [{}, tag("wtm")]) {
        beside(first, tag("two")); const ledger = readFileSync(LEDGER, "utf8"), no = await run(env, ["worktree", K]);
        expect([no.code, no.stderr]).toEqual([1, `mission: the worktree ${WT} on m-wtm has the workspace of gamma/two. Retire that, or move the worktree, then start again.\n`]); expect(readFileSync(LEDGER, "utf8")).toBe(ledger);
        beside(first, {}); expect((await run(env, ["worktree", K])).stderr).toContain(`Made worktree ${WT} on m-wtm (there already)`);
      }
    });

    test(`${name}: a handoff the old lead shipped from the main folder reaches the new lead; no worktree for a mission that is not there`, async () => {
      const env = world(), before = { MISSION_CONFIG: join(ROOT, "config.json") };
      expect((await run(env, ["worktree", "gamma/nosuch"])).stderr).toContain("no mission gamma/nosuch: it has no ledger and no handoff");
      expect((await run(before, ["start", K])).code).toBe(0);
      expect((await run(env, ["worktree", K])).code).toBe(0);
      writeFileSync(join(G, "docs", "handoff", "wtm.md"), "# Handoff: wtm\n\nthe newest\n");
      git(G, "add", "docs/handoff/wtm.md"); git(G, "commit", "-q", "-m", "handoff"); git(G, "push", "-q", "origin", "main");
      idle();
      expect((await run(env, ["retire", K])).code).toBe(0);
      expect((await run(env, ["start", K])).code).toBe(0);
      expect(readFileSync(join(WT, "docs", "handoff", "wtm.md"), "utf8")).toContain("the newest");
    });
  }
});

describe("worktrees: a squash ship counts as landed (MT2, Fable 12-11)", () => {
  for (const [name, run] of [["the binary", (env: Record<string, string>, argv: string[]) => runApp({ argv, env }, NOW)], ["the plugin core", core]] as const) {
    test(`${name}: the same change on origin/main as another commit, with the worktree 1 ahead and 1 behind`, async () => {
      const env = world();
      expect((await run(env, ["start", K])).code).toBe(0);
      expect((await run(env, ["open", K, "s1", "make a.txt", "--check", "test -f a.txt"])).code).toBe(0);
      writeFileSync(join(WT, "a.txt"), "a\n"); git(WT, "add", "a.txt"); git(WT, "commit", "-q", "-m", "a");
      // the ship squashes it: the same change lands as a commit of its own
      writeFileSync(join(G, "a.txt"), "a\n"); git(G, "add", "a.txt"); git(G, "commit", "-q", "-m", "a (squashed)");
      git(G, "push", "-q", "origin", "main"); git(WT, "fetch", "-q", "origin");
      const v = await run(env, ["ledger", K, "--verify"]);
      expect(v.stdout).toContain("  s1: ok [proxy]");
      expect(v.stdout).not.toContain("not proof of a ship");
    });

    test(`${name}: a change made only in a merge commit is not on origin/main`, async () => {
      const env = world();
      expect((await run(env, ["start", K])).code).toBe(0);
      expect((await run(env, ["open", K, "s1", "make z.txt", "--check", "test -f z.txt"])).code).toBe(0);
      writeFileSync(join(G, "z.txt"), "z\n"); git(G, "add", "z.txt"); git(G, "commit", "-q", "-m", "z"); git(G, "push", "-q", "origin", "main"); git(WT, "fetch", "-q", "origin");
      git(WT, "merge", "-q", "--no-ff", "--no-commit", "origin/main");
      writeFileSync(join(WT, "only-here.txt"), "x\n"); git(WT, "add", "only-here.txt"); git(WT, "commit", "-q", "-m", "merge with a change of its own");
      const v = await run(env, ["ledger", K, "--verify"]);
      expect(v.stdout).toContain("(1 ahead): not proof of a ship");
    });
  }
});

describe("a long run's road (new-new)", () => {
  test("the binary: the bar counts the round it is on, and the road ends in its rounds", async () => {
    world(false);
    const env = { MISSION_CONFIG: join(ROOT, "config.json") }, run = (argv: string[]) => runApp({ argv, env }, NOW);
    mkdirSync(join(ROOT, "ledgers", "gamma"), { recursive: true });
    writeFileSync(LEDGER, JSON.stringify({ t: "2026-12-01T00:00:00Z", by: "human", stream: "-", kind: "step", text: "run: long" }) + "\n");
    for (const argv of [["r1", "done", "round 1"], ["a", "done", "one", "--under", "r1"], ["r2", "now", "round 2"], ["b", "done", "two", "--under", "r2"], ["c", "now", "three", "--under", "r2"], ["d", "next", "four", "--under", "r2"]])
      expect((await run(["leg", K, ...argv])).code).toBe(0);
    const road = (await run(["road", K])).stdout;
    expect(road).toContain("█░░  r2: 1 of 3 legs done");
    expect(road).toContain("◎  rounds Long run: round after round, in the mission page");
    // a next round planned after it: the bar stays on the round that is now (Fable 12-15)
    for (const argv of [["r3", "next", "round 3"], ["e", "next", "five", "--under", "r3"]]) expect((await run(["leg", K, ...argv])).code).toBe(0);
    expect((await run(["road", K])).stdout).toContain("r2: 1 of 3 legs done");
    // a road that is not a long run is as before
    writeFileSync(LEDGER, readFileSync(LEDGER, "utf8").split("\n").filter((l) => !l.includes("run: long")).join("\n"));
    const plain = (await run(["road", K])).stdout;
    expect(plain).toContain("3 of 8 legs done");
    expect(plain).toContain("◎  end");
  });
});

describe("new: a worktree by default, or the main checkout (new-new)", () => {
  /** The world's config with gamma's worktrees as given; undefined: none. */
  const cfgWith = (worktrees?: unknown): Record<string, string> => {
    const cfg = JSON.parse(readFileSync(join(ROOT, "config.json"), "utf8")), f = join(ROOT, "config-new.json");
    writeFileSync(f, JSON.stringify(worktrees === undefined ? cfg : { ...cfg, worktrees }));
    return { MISSION_CONFIG: f };
  };
  const lead = () => JSON.parse(readFileSync(STATE, "utf8")).agents.find((a: any) => a.labels?.mission === "wtm");
  const homes = [["the binary", (env: Record<string, string>, argv: string[]) => runApp({ argv, env }, NOW)], ["the plugin core", core]] as const;
  for (const [name, run] of homes) {
    test(`${name}: a git project with no worktrees in the config: new makes a worktree with no setup`, async () => {
      world(false);
      const r = await run(cfgWith(), ["new", K, "a goal"]);
      expect(r.code).toBe(0);
      expect(r.stderr).toContain(`Made worktree ${WT} on m-wtm from origin/main`);
      expect(r.stderr).not.toContain("Setup (");
      expect(readFileSync(LEDGER, "utf8")).toContain(`"worktree: ${WT} on m-wtm"`);
      const first = JSON.parse(readFileSync(STATE, "utf8")).calls.find((x: any) => x.op === "run");
      expect(first.prompt).toContain(`\nWork and test only in the worktrees of this mission: ${WT} on m-wtm, and each further doer in its own. Files there need no claim. Before each ship`);
      expect(lead().cwd).toBe(WT);
    });

    test(`${name}: new --main works in the project folder of a project with worktrees, and the ledger keeps it there`, async () => {
      const env = world(false);
      const r = await run(env, ["new", K, "--main", "a goal"]);
      expect(r.code).toBe(0);
      expect(r.stderr).toContain(`Works in the main checkout: ${G}`);
      expect(existsSync(WT)).toBe(false);
      expect(readFileSync(LEDGER, "utf8")).toContain('"text":"checkout: main"');
      expect(lead().cwd).toBe(G);
      // a later start reads the handoff in the folder and stays there
      writeFileSync(join(G, "docs", "handoff", "wtm.md"), "# Handoff: wtm\n");
      idle();
      expect((await run(env, ["retire", K])).code).toBe(0);
      const s = await run(env, ["start", K]);
      expect(s.code).toBe(0);
      expect(s.stderr).not.toContain("Made worktree");
      expect(existsSync(WT)).toBe(false);
    });

    test(`${name}: a project set to false in the config: new works in the project folder`, async () => {
      world(false);
      const r = await run(cfgWith({ gamma: false }), ["new", K, "a goal"]);
      expect(r.code).toBe(0);
      expect(existsSync(WT)).toBe(false);
      expect(readFileSync(LEDGER, "utf8")).toContain('"text":"checkout: main"');
    });

    test(`${name}: a mission from before, with no worktree in its ledger, starts in the folder of a project not in the config`, async () => {
      world(true);
      const s = await run(cfgWith(), ["start", K]);
      expect(s.code).toBe(0);
      expect(s.stderr).not.toContain("Made worktree");
      expect(lead().cwd).toBe(G);
    });

    test(`${name}: a worktree made by new in a project not in the config is found again after it is gone, at the next start`, async () => {
      world(false);
      const env = cfgWith();
      expect((await run(env, ["new", K, "a goal"])).code).toBe(0);
      writeFileSync(join(WT, "docs", "handoff", "wtm.md"), "# Handoff: wtm\n");
      git(WT, "add", "docs/handoff/wtm.md"); git(WT, "commit", "-q", "-m", "handoff"); git(WT, "push", "-q", "origin", "HEAD:main");
      idle();
      expect((await run(env, ["retire", K])).stdout).toContain(`worktree removed: ${WT}`);
      const s = await run(env, ["start", K]);
      expect(s.code).toBe(0);
      expect(s.stderr).toContain(`Made worktree ${WT} on m-wtm from origin/main`);
    });

    test(`${name}: new on a parked mission stays where its ledger, or the config before new-new, put it`, async () => {
      world(false);
      const env = cfgWith();
      // a mission from before: a ledger with neither line, in a git project not in the config
      mkdirSync(join(ROOT, "ledgers", "gamma"), { recursive: true });
      writeFileSync(LEDGER, JSON.stringify({ t: "2026-12-01T00:00:00Z", by: "human", stream: "-", kind: "step", text: "old" }) + "\n");
      const r = await run(env, ["new", K, "a goal"]);
      expect(r.code).toBe(0);
      expect(r.stderr).not.toContain("Made worktree");
      expect(readFileSync(LEDGER, "utf8")).not.toContain("checkout: main");
      expect(lead().cwd).toBe(G);
    });

    test(`${name}: new --main on a mission whose ledger says worktree is refused; a ledger that says main stays there`, async () => {
      world(false);
      const env = cfgWith();
      mkdirSync(join(ROOT, "ledgers", "gamma"), { recursive: true });
      writeFileSync(LEDGER, JSON.stringify({ t: "2026-12-01T00:00:00Z", by: "human", stream: "-", kind: "step", text: `worktree gone: ${WT}` }) + "\n");
      const no = await run(env, ["new", K, "--main", "a goal"]);
      expect(no.code).toBe(1);
      expect(no.stderr).toContain(`${K} works in a worktree, its ledger says; --main does not move it`);
      writeFileSync(LEDGER, JSON.stringify({ t: "2026-12-01T00:00:00Z", by: "human", stream: "-", kind: "step", text: "checkout: main" }) + "\n");
      const r = await run(env, ["new", K, "a goal"]);
      expect(r.code).toBe(0);
      expect(existsSync(WT)).toBe(false);
      expect(lead().cwd).toBe(G);
    });

    test(`${name}: a project folder inside a larger repo gets no worktree; an unknown flag is refused`, async () => {
      world(false);
      const sub = join(G, "sub");
      mkdirSync(join(sub, "docs", "handoff"), { recursive: true });
      const cfg = JSON.parse(readFileSync(join(ROOT, "config.json"), "utf8")), f = join(ROOT, "config-sub.json");
      writeFileSync(f, JSON.stringify({ ...cfg, projects: { ...cfg.projects, delta: sub } }));
      const env = { MISSION_CONFIG: f };
      const odd = await run(env, ["new", "delta/inner", "--lnog", "a goal"]);
      expect(odd.code).toBe(1);
      const flags = name === "the binary" ? "--main, --long, --host and --anyway" : "--main and --long";
      expect(odd.stderr).toContain(`unknown flag: --lnog (new takes ${flags})`);
      const r = await run(env, ["new", "delta/inner", "a goal"]);
      expect(r.code).toBe(0);
      expect(r.stderr).not.toContain("Made worktree");
      expect(JSON.parse(readFileSync(STATE, "utf8")).agents.find((a: any) => a.labels?.mission === "inner").cwd).toBe(sub);
    });

    test(`${name}: mission worktree moves a main mission of a git project not in the config`, async () => {
      world(false);
      const env = cfgWith();
      expect((await run(env, ["new", K, "--main", "a goal"])).code).toBe(0);
      const r = await run(env, ["worktree", K]);
      expect(r.code).toBe(0);
      expect(r.stderr).toContain(`Made worktree ${WT} on m-wtm`);
    });

    test(`${name}: new --long says so in the ledger, once, and the road ends in its rounds`, async () => {
      world(false);
      const env = cfgWith();
      const r = await run(env, ["new", K, "--long", "kill bugs, round after round"]);
      expect(r.code).toBe(0);
      expect(readFileSync(LEDGER, "utf8").split("\n").filter((l) => l.includes('"text":"run: long"')).length).toBe(1);
      expect((await run(env, ["leg", K, "r1", "now", "round 1"])).code).toBe(0);
      const road = await run(env, ["road", K]);
      expect(road.stdout).toContain("  ◎  rounds Long run: round after round, in the mission page");
      expect(road.stdout).not.toContain("Done when");
    });
  }
});
