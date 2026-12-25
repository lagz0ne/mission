import { beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { runCheckProcess } from "../server/core/check.ts";
import { runCli, type Result } from "../server/core/cli.ts";
import { leadTokensFile, tokenStore } from "../server/lead-tokens.ts";
import { fakePort } from "./fake-paseo.ts";
import { runApp } from "./tinker/run-app.ts";
import { NOW, STATE, worldConfig } from "./world.ts";

let root: string, cwd: string, file: string, env: Record<string, string>;
const lead = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const key = "gamma/bgm";
const ledger = () => readFileSync(file, "utf8");
const last = () => JSON.parse(ledger().trimEnd().split("\n").at(-1)!);
const state = (leg: string, state: string) => appendFileSync(file, JSON.stringify({ kind: "leg", leg, state, text: leg }) + "\n");
const labels = { project: "gamma", mission: "bgm", role: "worker", leg: "build" };
function agent(id: string, overrides = {}, archivedAt: string | null = null) {
  writeFileSync(join(root, ".paseo", "agents", "d1", id + ".json"), JSON.stringify({ id, labels: { ...labels, ...overrides }, archivedAt }));
}

type Run = (argv: string[], agentId?: string) => Promise<Result>;
const runners: Record<string, Run> = {
  plugin: (argv, agentId) => runCli(argv, { cwd, agentId, cfg: worldConfig(env), now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) }),
  binary: (argv, agent) => runApp({ argv, agent, cwd, env }, NOW),
};

for (const [name, run] of Object.entries(runners)) describe(name + " leg claims", () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "claims-"));
    cwd = join(root, "proj", "gamma");
    file = join(root, "ledgers", key + ".jsonl");
    env = { HOME: root, MISSION_CONFIG: join(root, "config.json") };
    mkdirSync(cwd, { recursive: true });
    mkdirSync(join(root, ".paseo", "agents", "d1"), { recursive: true });
    writeFileSync(env.MISSION_CONFIG, JSON.stringify({ projects: { gamma: cwd }, ledgerDir: join(root, "ledgers") }));
    agent(lead, { role: "lead" });
    mkdirSync(join(root, "ledgers", "gamma"), { recursive: true });
    state("build", "now");
    state("review", "next");
  });
  const claim = (leg: string, ...paths: string[]) => run(["claim", key, ...paths, "--leg", leg]);
  const free = (leg: string, ...paths: string[]) => run(["free", key, ...paths, "--leg", leg]);
  const who = async (path: string) => (await run(["who", path])).stdout;

  test("canonical paths, same leg extension, whole request refused in both directions", async () => {
    expect((await claim("build", "./src/", "docs/a")).code).toBe(0);
    expect(last()).toMatchObject({ kind: "claim", files: ["src", "docs/a"], leg: "build" });
    expect((await claim("build", "src/a")).code).toBe(0);
    expect((await claim("review", "src2")).code).toBe(0);
    const before = ledger();
    for (const [path, holder] of [["src/dir/a", "src"], ["docs", "docs/a"], ["docs/a", "docs/a"]]) {
      const result = await claim("review", "other", path);
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("build");
      expect(result.stderr).toContain(holder);
      expect(result.stderr).toContain(path);
      expect(ledger()).toBe(before);
    }
  });

  test("who resolves a live worker by labels even when called by the mission lead", async () => {
    expect((await claim("build", "src")).code).toBe(0);
    agent("other01", { project: "alpha" });
    agent("other02", { mission: "else" });
    agent("other03", { role: "chat" });
    agent("other04", { leg: "review" });
    expect(await who("src/a")).toMatch(/leg build.*unassigned/);
    agent("worker1-1234");
    expect(await who("src/a")).toMatch(/leg build.*worker worker1/);
    expect((await run(["who", "src"], lead)).stdout).toMatch(/yours.*leg build.*worker worker1/);
    expect((await run(["who"])).stdout).toMatch(/src .*leg build.*worker worker1/);
    agent("worker1-1234", {}, "2026-12-01T04:00:00Z");
    expect(await who("src")).toMatch(/leg build.*unassigned/);
  });

  test("review: who still shows the worker beside a malformed agent file", async () => {
    expect((await claim("build", "src")).code).toBe(0);
    agent("worker1-1234");
    writeFileSync(join(root, ".paseo", "agents", "d1", "bad.json"), "{");
    expect(await who("src/a")).toContain("leg build, worker worker1-1234");
  });

  test("free by leg or by path preserves other legs and byte-exact plain claims", async () => {
    const before = ledger();
    expect(await run(["claim", key, "a"])).toEqual({ code: 0, stdout: "claimed for gamma/bgm: a\n", stderr: "" });
    expect(ledger()).toBe(before + '{"t":"2026-12-01T04:00:00Z","by":"human","kind":"claim","files":["a"]}\n');
    const plain = 'a: gamma/bgm claims a (lead bbbbbbb, live). Ask it: mission send gamma/bgm "..."\n';
    expect(await who("a")).toBe(plain);
    expect((await claim("build", "a", "b", "c")).code).toBe(0);
    expect((await claim("review", "d")).code).toBe(0);
    expect((await free("build", "d")).code).not.toBe(0);
    expect((await free("build", "b")).code).toBe(0);
    expect(await who("b")).toContain("no mission claims it");
    expect(await who("c")).toContain("leg build");
    expect((await free("build")).code).toBe(0);
    expect(last()).toMatchObject({ kind: "free", files: ["a", "c"], leg: "build" });
    expect(await who("a")).toBe(plain);
    expect(await who("c")).toContain("no mission claims it");
    expect(await who("d")).toContain("leg review");
    const held = ledger();
    expect((await run(["free", key, "a"])).stdout).toBe("freed for gamma/bgm: a\n");
    expect(ledger()).toBe(held + '{"t":"2026-12-01T04:00:00Z","by":"human","kind":"free","files":["a"]}\n');
  });

  test("retire frees a path with a space as one path", async () => {
    appendFileSync(file, JSON.stringify({ kind: "claim", files: ["docs/my page.md", "src"] }) + "\n");
    mkdirSync(dirname(STATE), { recursive: true });
    writeFileSync(STATE, JSON.stringify({ agents: [], schedules: [], workspaces: [] }));
    expect(await run(["retire", key])).toMatchObject({ code: 0 });
    const freed = ledger().trimEnd().split("\n").map((line) => JSON.parse(line)).find((line) => line.kind === "free");
    expect(freed.files.sort()).toEqual(["docs/my page.md", "src"]);
  });

  test("a leg that was cut and used again has no old wait: its doer may take it", async () => {
    const doer = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", worker = "paseo-" + doer.slice(0, 7);
    writeFileSync(join(root, ".paseo", "agents", "d1", doer + ".json"), JSON.stringify({ id: doer, labels: { ...labels, role: "doer" }, archivedAt: null, metadata: { mission: { key, project: "gamma", slug: "bgm", role: "doer" } } }));
    for (const line of [{ leg: "first", state: "next" }, { leg: "again", state: "next", waits: "first" }, { leg: "again", state: "cut" }, { leg: "again", state: "next", worker }])
      appendFileSync(file, JSON.stringify({ kind: "leg", text: "x", ...line }) + "\n");
    expect(await run(["leg", key, "again", "now"], doer)).toMatchObject({ code: 0, stderr: "" });
  });

  test("a done leg goes back to recheck when the cut leg it waits on opens again", async () => {
    for (const line of [{ leg: "base", state: "next" }, { leg: "top", state: "now", waits: "base" }, { leg: "base", state: "cut" }])
      appendFileSync(file, JSON.stringify({ kind: "leg", text: "x", ...line }) + "\n");
    expect((await run(["leg", key, "top", "done", "checked abcdef1"])).code).toBe(0);
    expect((await run(["leg", key, "base", "next", "needed after all"])).code).toBe(0);
    const top = ledger().trimEnd().split("\n").map((line) => JSON.parse(line)).filter((line) => line.leg === "top").at(-1);
    expect(top.state).not.toBe("done");
  });

  test("a retire-style free line clears every listed path across live legs", async () => {
    expect((await claim("build", "src")).code).toBe(0);
    expect((await claim("review", "docs")).code).toBe(0);
    appendFileSync(file, '{"t":"2026-12-01T04:00:00Z","by":"human","kind":"free","files":["docs","src"]}\n');
    expect(await who("src")).toContain("no mission claims it");
    expect(await who("docs")).toContain("no mission claims it");
    expect((await claim("review", "src")).code).toBe(0);
  });

  test("plain free accepts a leg-only path and leaves unrelated claims intact", async () => {
    expect((await claim("build", "src", "docs")).code).toBe(0);
    expect(await run(["free", key, "src"])).toEqual({ code: 0, stdout: "freed for gamma/bgm: src\n", stderr: "" });
    expect(await who("src")).toContain("no mission claims it");
    expect(await who("docs")).toContain("leg build");
  });

  test("plain free --all lists each active path once and clears every holder", async () => {
    expect((await run(["claim", key, "a"])).code).toBe(0);
    expect((await claim("build", "c", "a")).code).toBe(0);
    expect((await claim("review", "b")).code).toBe(0);
    const before = ledger();
    expect(await run(["free", key, "--all"])).toEqual({ code: 0, stdout: "freed for gamma/bgm: a b c\n", stderr: "" });
    expect(ledger()).toBe(before + '{"t":"2026-12-01T04:00:00Z","by":"human","kind":"free","files":["a","b","c"]}\n');
    expect((await run(["who"])).stdout).toBe("");
  });

  for (const end of ["done", "cut"]) test(end + " releases paths and late free leaves the next holder alone", async () => {
    expect((await claim("build", "src")).code).toBe(0);
    state("build", end);
    expect(await who("src")).toContain("no mission claims it");
    expect((await claim("build", "new")).code).not.toBe(0);
    expect((await claim("review", "src")).code).toBe(0);
    expect((await free("build")).code).toBe(0);
    expect(last()).toMatchObject({ kind: "free", leg: "build", files: ["src"] });
    expect(await who("src")).toContain("leg review");
  });

  test("a reopened leg starts fresh and an ask still holds its paths", async () => {
    expect((await claim("build", "src")).code).toBe(0);
    state("build", "ask");
    expect((await claim("review", "src")).code).not.toBe(0);
    state("build", "cut");
    state("build", "now");
    expect((await claim("review", "src")).code).toBe(0);
  });

  test("another live mission in the checkout still blocks a leg", async () => {
    const other = join(root, "ledgers", "gamma", "other.jsonl");
    writeFileSync(other, '{"kind":"claim","by":"human","files":["shared"]}\n');
    agent("another", { role: "lead", mission: "other" });
    const before = ledger();
    const result = await claim("review", "available", "shared/file");
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("gamma/other claims shared");
    expect(ledger()).toBe(before);
  });

  test("a claim for a mission with no live lead is refused: it would hold nothing, and hold again at the next start", async () => {
    agent(lead, { role: "lead" }, "2026-12-01T04:00:00Z");
    const before = ledger();
    for (const more of [[], ["--leg", "build"]])
      expect(await run(["claim", key, "src", ...more])).toEqual({ code: 1, stdout: "", stderr: "mission: gamma/bgm has no live lead, so a claim would hold nothing. Start it first: mission start gamma/bgm\n" });
    expect(ledger()).toBe(before);
  });

  test("a claim of a mission that lost its lead is free for another one", async () => {
    writeFileSync(join(root, "ledgers", "gamma", "other.jsonl"), '{"kind":"claim","by":"human","files":["shared"]}\n');
    expect((await run(["who"])).stdout).toMatch(/^shared +gamma\/other no lead: free\n$/);
    expect(await who("shared")).toContain("shared: free (gamma/other claims shared, but has no lead). Claim it:");
    expect(await run(["claim", key, "shared"])).toEqual({ code: 0, stdout: "claimed for gamma/bgm: shared\nfree before, now yours: shared (inside shared of gamma/other, which has no lead)\n", stderr: "" });
  });

  test("a lead on another host is live by its token: its mission may claim", async () => {
    agent(lead, { role: "lead" }, "2026-12-01T04:00:00Z");
    tokenStore(leadTokensFile(join(root, "ledgers"))).mint({ mission: key, agentId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", serverId: "srv", name: "far" });
    expect(await run(["claim", key, "src"])).toMatchObject({ code: 0, stdout: "claimed for gamma/bgm: src\n" });
  });

  test("an agent file that cannot be read says nothing about the lead: the claim goes on", async () => {
    writeFileSync(join(root, ".paseo", "agents", "d1", "bad.json"), "{");
    expect(await run(["claim", key, "src"])).toMatchObject({ code: 0, stdout: "claimed for gamma/bgm: src\n" });
  });

  test("competing claims have a single winner", async () => {
    const results = await Promise.all([claim("build", "src"), claim("review", "src/a")]);
    expect(results.filter(r => r.code === 0)).toHaveLength(1);
    expect(ledger().match(/"kind":"claim"/g)).toHaveLength(1);
  });

  test("missing leg or path never becomes a file claim", async () => {
    const before = ledger();
    for (const args of [["claim", key, "a", "--leg"], ["claim", key, "--leg", "build"], ["free", key, "--leg"], ["claim", key, "a", "--leg", "unknown"]]) {
      expect((await run(args)).code).not.toBe(0);
    }
    expect(ledger()).toBe(before);
  });
});
