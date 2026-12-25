// Two commands of one mission at once: each command that writes from what the ledger says takes the lock, and reads the
// ledger again under it. The test holds the lock, lets the command come to it, writes the other command's line, lets go.
import { beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { runCheckProcess } from "../server/core/check.ts";
import { runCli, type Result } from "../server/core/cli.ts";
import { flock } from "../server/core/lock.ts";
import { fakePort } from "./fake-paseo.ts";
import { runApp } from "./tinker/run-app.ts";
import { NOW, STATE, worldConfig } from "./world.ts";

const key = "gamma/bgm", doer = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", worker = "paseo-" + doer.slice(0, 7);
let root: string, cwd: string, file: string, env: Record<string, string>;
const lines = (): Record<string, unknown>[] => readFileSync(file, "utf8").trimEnd().split("\n").map((l) => JSON.parse(l));
const write = (...more: Record<string, unknown>[]): void => { for (const l of more) appendFileSync(file, JSON.stringify({ t: "2026-12-01T03:00:00Z", by: "human", ...l }) + "\n"); };
const agent = (id: string, role: string): void => writeFileSync(join(root, ".paseo", "agents", "d1", id + ".json"),
  JSON.stringify({ id, labels: { project: "gamma", mission: "bgm", role }, archivedAt: null, metadata: { mission: { key, project: "gamma", slug: "bgm", role } } }));

type Run = (argv: string[], agentId?: string) => Promise<Result>;
const runners: Record<string, Run> = {
  plugin: (argv, agentId) => runCli(argv, { cwd, agentId, cfg: worldConfig(env), now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) }),
  binary: (argv, agent) => runApp({ argv, agent, cwd, env }, NOW),
};

for (const [name, run] of Object.entries(runners)) describe(name + ": two commands at once", () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "at-once-"));
    cwd = join(root, "proj", "gamma");
    file = join(root, "ledgers", key + ".jsonl");
    env = { HOME: root, MISSION_CONFIG: join(root, "config.json") };
    for (const d of [cwd, dirname(file), join(root, ".paseo", "agents", "d1"), dirname(STATE)]) mkdirSync(d, { recursive: true });
    writeFileSync(env.MISSION_CONFIG!, JSON.stringify({ projects: { gamma: cwd }, ledgerDir: join(root, "ledgers") }));
    writeFileSync(STATE, JSON.stringify({ agents: [], schedules: [], workspaces: [] }));
    agent("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "lead");
    agent(doer, "doer");
    write({ kind: "leg", leg: "build", state: "now", text: "build", by: worker });
  });
  /** Runs a command while another one holds the lock, and lets that one write its lines first. */
  const after = async (lock: string, other: Record<string, unknown>[], argv: string[], agentId?: string): Promise<Result> => {
    const free = await flock(lock, 0, () => { throw new Error("busy"); }), going = run(argv, agentId);
    await Promise.race([going, Bun.sleep(400)]);
    write(...other);
    await free();
    return going;
  };
  const road = (): string => file + ".road.lock", claims = (): string => join(dirname(file), ".claims.lock");

  test("an open after another open of the stream is refused", async () => {
    const said = await after(road(), [{ stream: "s", kind: "open", text: "first" }], ["open", key, "s", "second"]);
    expect(said).toMatchObject({ code: 1, stdout: "", stderr: `mission: s is open already. Use: mission log ${key} s "..."\n` });
    expect(lines().filter((l) => l.stream === "s").map((l) => l.text)).toEqual(["first"]);
  });

  test("a close after another close of the stream is refused, and its check runs once", async () => {
    write({ stream: "s", kind: "open", text: "work" });
    const said = await after(road(), [{ stream: "s", kind: "close", text: "first" }], ["close", key, "s", "second"]);
    expect(said).toMatchObject({ code: 1, stdout: "" });
    expect(said.stderr).toContain("s is not open");
    expect(lines().filter((l) => l.kind === "close").map((l) => l.text)).toEqual(["first"]);
  });

  test("a close runs the check that the stream has when it closes", async () => {
    write({ stream: "s", kind: "open", text: "work", check: "true" });
    const said = await after(road(), [{ stream: "s", kind: "step", text: "a better check", check: "exit 3" }], ["close", key, "s", "done"]);
    expect(said.stdout).toContain("check at close [proxy]: fail");
    expect(lines().at(-1)).toMatchObject({ kind: "result", ran: "exit 3", rc: 3 });
  });

  test("a log after a close does not open the stream again", async () => {
    write({ stream: "s", kind: "open", text: "work" });
    const said = await after(road(), [{ stream: "s", kind: "close", text: "done" }], ["log", key, "s", "a late word"]);
    expect(said.code).toBe(1);
    expect(said.stderr).toContain("s is not open");
    expect(lines().at(-1)).toMatchObject({ kind: "close" });
  });

  test("a doer that lost its leg meanwhile opens no stream on it", async () => {
    const said = await after(road(), [{ kind: "leg", leg: "build", state: "cut", text: "not now" }], ["open", key, "s", "work", "--leg", "build"], doer);
    expect(said).toMatchObject({ code: 1, stdout: "" });
    expect(said.stderr).toContain("build is not yours");
    expect(lines().some((l) => l.stream === "s")).toBe(false);
  });

  test("a plain free after another free names what is held now", async () => {
    write({ kind: "claim", files: ["src", "docs"] });
    const said = await after(claims(), [{ kind: "free", files: ["src"] }], ["free", key, "src"]);
    expect(said).toMatchObject({ code: 1, stdout: "", stderr: `mission: ${key} does not claim src. It claims: docs \n` });
    expect(lines().filter((l) => l.kind === "free")).toHaveLength(1);
  });

  test("a retire frees a path that was claimed while it waited", async () => {
    write({ kind: "claim", files: ["src"] });
    const said = await after(claims(), [{ kind: "claim", files: ["docs"] }], ["retire", key]);
    expect(said).toMatchObject({ code: 0 });
    expect(said.stdout).toContain("claims freed: docs src");
    expect(lines().find((l) => l.kind === "free")).toMatchObject({ files: ["docs", "src"] });
  });

  test("a retire parks a stream that was opened while it waited", async () => {
    const said = await after(road(), [{ stream: "s", kind: "open", text: "late work" }], ["retire", key]);
    expect(said.stdout).toContain("1 open streams parked");
    expect(lines().filter((l) => l.stream === "s").at(-1)).toMatchObject({ text: "parked at retire. Last: late work" });
  });
});
