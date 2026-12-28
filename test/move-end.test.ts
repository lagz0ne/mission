// A start or a retire of a mission ends a move of it that a person asked for and that did not start yet, and is refused while one may be on
// its way (docs/research/move-account.md, sections 2 and 3). In both cores. The migrate's words are the same function's (below).
import { beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runCheckProcess } from "../server/core/check.ts";
import { runCli, type Result } from "../server/core/cli.ts";
import { answerOf, endMoves, HOLD_MS, requestFile, requestIdOf, requestText, type Saved } from "../shared/move-request.ts";
import { fakePort } from "./fake-paseo.ts";
import { runApp } from "./tinker/run-app.ts";
import { NOW, STATE, worldConfig } from "./world.ts";

const key = "gamma/bgm", sent = new Date(NOW - 60_000).toISOString();
const request = (more: Partial<Saved> = {}, digit = "a"): Saved => {
  const checkId = digit.repeat(64), id = requestIdOf(checkId);
  return { version: 1, sequence: 1, requestId: id, checkId, mission: key, part: "lead", from: "ink", to: "sky", place: "home", server: "local", agentId: "one", born: sent, gen: "1", workspace: "work", logins: ["1", "2"],
    model: null, mode: null, thinking: null, last: "", state: "pending", code: "turn", revision: 3, at: sent, since: sent, looked: sent, asked: "account-" + id, ...more };
};
let root: string, cwd: string, env: Record<string, string>;
const runners: Record<string, (argv: string[]) => Promise<Result>> = {
  plugin: (argv) => runCli(argv, { cwd, cfg: worldConfig(env), now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) }),
  binary: (argv) => runApp({ argv, cwd, env }, NOW),
};
for (const [name, run] of Object.entries(runners)) describe(name, () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "move-end-")); cwd = join(root, "proj", "gamma"); env = { HOME: root, MISSION_CONFIG: join(root, "config.json") };
    for (const d of [join(cwd, "docs/handoff"), join(root, "ledgers/gamma"), dirname(STATE)]) mkdirSync(d, { recursive: true });
    writeFileSync(join(cwd, "docs/handoff/bgm.md"), "# bgm\n"); writeFileSync(join(root, "ledgers", key + ".jsonl"), JSON.stringify({ t: sent, by: "human", kind: "leg", leg: "a", state: "now", text: "a" }) + "\n");
    writeFileSync(env.MISSION_CONFIG!, JSON.stringify({ projects: { gamma: cwd }, ledgerDir: join(root, "ledgers") }));
    writeFileSync(STATE, JSON.stringify({ agents: [], schedules: [], workspaces: [], calls: [] }));
  });
  const put = (s: Saved): Saved => { writeFileSync(join(root, "ledgers", requestFile(s.requestId)), requestText(s)); return s; };
  const got = (s: Saved): Saved => JSON.parse(readFileSync(join(root, "ledgers", requestFile(s.requestId)), "utf8"));
  for (const word of ["start", "retire"]) {
    test(word + " ends a pending one of its mission, and no other", async () => {
      const s = put(request()), other = put(request({ mission: "gamma/other" }, "b")), r = await run([word, key]);
      expect([r.code, r.stderr]).toEqual([0, expect.not.stringContaining("on its way")]);
      expect(got(s)).toEqual({ ...s, state: "refused", code: "ended", revision: 4, since: expect.any(String), looked: expect.any(String) }); expect(got(other)).toEqual(other);
      expect(answerOf(got(s), NOW)).toMatchObject({ canRetry: true, reason: { code: "ended", message: "The mission was started, moved or closed by another command, so this move was taken back. The chat was on ink." } });
    });
    test(word + " waits for one that may be on its way", async () => {
      const s = put(request({ state: "moving", code: "switch", sent })), r = await run([word, key]);
      expect(r.code).not.toBe(0); expect(r.stderr).toContain("gamma/bgm: its lead is on its way from account ink to sky. No " + word + " now; nothing was changed. How it stands: mission move gamma/bgm --status " + s.requestId); expect(got(s)).toEqual(s);
      expect(JSON.parse(readFileSync(STATE, "utf8")).agents).toEqual([]);
    });
  }
  test("a retire goes on when nobody knows where it is; a start does not", async () => {
    const s = put(request({ state: "unknown", code: "reply_lost", sent }));
    const no = await run(["start", key]); expect(no.code).not.toBe(0); expect(no.stderr).toContain("it is not known yet where it is");
    expect((await run(["retire", key])).code).toBe(0); expect(got(s)).toEqual(s);
  });
});

test("the one function of them: a migrate that only looks, more than one, a final one, one whose hold is over, a file that does not read", () => {
  const files: Record<string, string> = {}, f = { list: () => Object.keys(files), read: (n: string) => files[n] ?? null, replace: (n: string, t: string) => { files[n] = t; } };
  const put = (s: Saved) => { files[requestFile(s.requestId)] = requestText(s); }, codes = () => Object.values(files).map((t) => { try { return JSON.parse(t).code; } catch { return "bad"; } });
  const end = (word: "start" | "migrate" | "retire", look = false, now = NOW) => endMoves(f, { mission: key, word, now, look });
  put(request()); put(request({ part: "doer-2", code: "other_move" }, "b")); put(request({ state: "moved", code: "done", sent, there: true }, "c")); files[".account-move-" + "d".repeat(16) + ".json"] = "{"; files["x.jsonl"] = "no";
  expect(end("migrate", true)).toBe(""); expect(codes()).toEqual(["turn", "other_move", "done", "bad", "bad"]);
  put(request({ part: "doer-2", state: "moving", code: "tools", sent, there: true }, "b")); expect(end("migrate")).toContain("its doer-2 is on its way"); expect(codes()[0]).toBe("turn");
  put(request({ part: "doer-2", state: "unknown", code: "gone", sent }, "b")); expect(end("migrate")).toContain("not known yet"); expect(end("retire")).toBe(""); expect(codes()).toEqual(["ended", "gone", "done", "bad", "bad"]);
  expect(end("start", false, NOW + HOLD_MS)).toBe("");
  put(request({ part: "doer-2", state: "unknown", code: "no_tools", sent, there: true }, "b")); expect(end("start")).toBe("");
});
