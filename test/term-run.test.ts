// The terminal run of server/term-run.ts against a stand-in for Paseo's terminal: a real sh with pipes (no pty, so
// stty is a stand-in that does nothing), its output as terminal events, the input as typed (CR for Enter).
import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { termRunOn } from "../server/term-run.ts";

// a pipe has no echo to turn off: a stty that says yes (one test, a stty that fails)
const bin = mkdtempSync(join(tmpdir(), "term-run-bin-")), noBin = mkdtempSync(join(tmpdir(), "term-run-nobin-"));
writeFileSync(join(bin, "stty"), "#!/bin/sh\nexit 0\n"); chmodSync(join(bin, "stty"), 0o755);
writeFileSync(join(noBin, "stty"), "#!/bin/sh\nexit 1\n"); chmodSync(join(noBin, "stty"), 0o755);

function fakeHost(o: { drop?: boolean; dieAfterReady?: boolean; noStty?: boolean; lose?: string } = {}) {
  const procs = new Map<string, ReturnType<typeof spawn>>(), typed: string[] = [], killed: string[] = [];
  let n = 0;
  const rc = {
    createTerminal: async (cwd: string, _name: string, _x: unknown, opt: { command: string; args: string[] }) => {
      const id = `t${++n}`;
      procs.set(id, spawn(opt.command, opt.args, { cwd, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, PATH: `${o.noStty ? noBin : bin}:${process.env.PATH}` } }));
      return { terminal: { id } };
    },
    observeTerminal: (id: string, cb: (e: unknown) => void) => {
      const p = procs.get(id)!;
      const on = (b: Buffer) => { cb({ type: "output", data: new Uint8Array(o.lose === undefined ? b : Buffer.from(b.toString().split("\n").filter((l) => !l.endsWith(o.lose!)).join("\n"))) }); if (o.dieAfterReady && b.toString().includes("-ready")) p.kill("SIGKILL"); };
      p.stdout!.on("data", on); p.stderr!.on("data", on);
      let upd: ((m: unknown) => void) | undefined;
      p.on("close", () => upd?.({ type: "terminal_stream_exit", payload: {} }));
      return { ready: Promise.resolve({}), release: async () => {}, subscribe: (s: { update: (m: unknown) => void }) => { upd = s.update; } };
    },
    sendTerminalInput: async (id: string, m: { data: string }) => {
      typed.push(m.data);
      // a line dropped on the way (the first input after go): the sum must catch it
      const data = o.drop && typed.length === 2 ? m.data.replace(/^[^\r]*\r/, "") : m.data;
      procs.get(id)!.stdin!.write(data.replace(/\r/g, "\n"));
    },
    killTerminal: async (id: string) => { killed.push(id); procs.get(id)?.kill("SIGKILL"); },
  };
  return { rc, typed, killed };
}

describe("term run", () => {
  test("input past the 4095-byte line limit comes whole, as 76-character lines; words, output and exit code come back", async () => {
    const h = fakeHost(), dir = mkdtempSync(join(tmpdir(), "term-run-"));
    const big = "x".repeat(20_000) + "\nsecond line\n";
    const run = termRunOn(h.rc, { cwd: dir, workspaceId: "w", ms: 10_000 });
    const r = await run('cat > "$1/got"; echo "words: $1 $2"; echo second; exit 7', [dir, "two"], big);
    expect(r).toEqual({ code: 7, out: `words: ${dir} two\nsecond` });
    expect(readFileSync(join(dir, "got"), "utf8")).toBe(big);
    // no typed line is longer than 76 characters and a CR
    expect(h.typed.join("").split("\r").every((l) => l.length <= 76 || l.startsWith("mission-term-"))).toBe(true);
    expect(h.killed).toEqual(["t1"]);
  });

  test("an output line that is lost on the way is an error, not a shorter answer; empty lines count and are dropped", async () => {
    const dir = mkdtempSync(join(tmpdir(), "term-run-")), script = "echo '## main'; echo; echo ' M notes.txt'";
    const run = (h: ReturnType<typeof fakeHost>) => termRunOn(h.rc, { cwd: dir, workspaceId: "w", ms: 10_000 })(script, [], "");
    expect(await run(fakeHost())).toEqual({ code: 0, out: "## main\n M notes.txt" });
    // without the count it reads as a worktree with nothing in it
    await expect(run(fakeHost({ lose: " M notes.txt" }))).rejects.toThrow("2 of the 3 lines of its output came");
  });

  test("a file it writes under umask 077 is 0600; the scratch folder goes", async () => {
    const h = fakeHost(), dir = mkdtempSync(join(tmpdir(), "term-run-"));
    const r = await termRunOn(h.rc, { cwd: dir, workspaceId: "w", ms: 10_000 })('cat > "$1/tok"; echo ok', [dir], "secret\n");
    expect(r.code).toBe(0);
    expect(statSync(join(dir, "tok")).mode & 0o777).toBe(0o600);
  });

  test("a damaged input does not run the script (91)", async () => {
    const h = fakeHost({ drop: true }), dir = mkdtempSync(join(tmpdir(), "term-run-"));
    const r = await termRunOn(h.rc, { cwd: dir, workspaceId: "w", ms: 10_000 })('touch "$1/ran"', [dir], "y".repeat(5000));
    expect(r.code).toBe(91);
    expect(r.out).toContain("damaged");
    expect(existsSync(join(dir, "ran"))).toBe(false);
  });

  test("a terminal that ends before the exit line: an error, and it is killed", async () => {
    const h = fakeHost({ dieAfterReady: true }), dir = mkdtempSync(join(tmpdir(), "term-run-"));
    await expect(termRunOn(h.rc, { cwd: dir, workspaceId: "w", ms: 10_000 })("echo hi", [], "z")).rejects.toThrow(/the terminal ended|did not go/);
    expect(h.killed).toEqual(["t1"]);
  });

  test("echo that cannot be turned off: nothing is sent, 93", async () => {
    const h = fakeHost({ noStty: true }), dir = mkdtempSync(join(tmpdir(), "term-run-"));
    const r = await termRunOn(h.rc, { cwd: dir, workspaceId: "w", ms: 10_000 })("echo ran", [], "secret");
    expect(r.code).toBe(93);
    expect(h.typed.join("")).not.toContain(Buffer.from("secret").toString("base64"));
  });

  test("no end in time: an error with the last screen", async () => {
    const h = fakeHost(), dir = mkdtempSync(join(tmpdir(), "term-run-"));
    await expect(termRunOn(h.rc, { cwd: dir, workspaceId: "w", ms: 300 })("sleep 5", [], "")).rejects.toThrow("no end in 0.3 s");
  });
});
