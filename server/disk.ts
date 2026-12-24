import { startRoom } from "./token-room.ts";
import { launchStore } from "./core/launch-store.ts";
// The host of the mission tools on this machine: the disk, processes and the terminal. The bin gives it to the app
// (cmds/mission.ts), and so does the plugin for the commands it runs on the app (server/send-app.ts).
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname } from "node:path";

import { resource } from "@tinkered/core";

import type { Host } from "mission-core/types.ts";

import { tryFlock } from "./core/lock.ts";
import { appendLines } from "./core/append.ts";

export const disk = resource({
  label: "host.disk",
  factory: (): Host => ({
    launchStore,
    tokenRoom: startRoom,
    read: (p, strict) => {
      try { return readFileSync(p, "utf8"); }
      catch (e) { if (strict && !(e instanceof Error && "code" in e && e.code === "ENOENT")) throw e; return null; }
    },
    size: (p) => { try { return statSync(p).size; } catch { return -1; } },
    mtime: (p) => { try { return statSync(p).mtimeMs; } catch { return null; } },
    exists: (p) => existsSync(p),
    isDir: (p) => { try { return statSync(p).isDirectory(); } catch { return false; } },
    list: (p) => { try { return readdirSync(p); } catch { return null; } },
    realpath: (p) => { try { return realpathSync(p); } catch { return null; } },
    // a ledger (JSONL) whose last line has no end yet gets one first (server/core/append.ts)
    append: (p, text) => { if (p.endsWith(".jsonl")) appendLines(p, text); else { mkdirSync(dirname(p), { recursive: true }); appendFileSync(p, text); } },
    write: (p, text) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); },
    mkdir: (p) => { mkdirSync(p, { recursive: true }); },
    stat: (p) => { try { const s = statSync(p); return { mtime: s.mtimeMs, ctime: s.ctimeMs, size: s.size, dev: s.dev, ino: s.ino }; } catch { return null; } },
    replace: (p, text) => {
      const tmp = `${p}.${process.pid}.tmp`;
      try { mkdirSync(dirname(p), { recursive: true }); writeFileSync(tmp, text); renameSync(tmp, p); } catch { try { unlinkSync(tmp); } catch { /* none */ } }
    },
    sha256: (p) => { try { return statSync(p).isFile() ? createHash("sha256").update(readFileSync(p)).digest("hex") : null; } catch { return null; } },
    *linesFromEnd(p) {
      const fd = openSync(p, "r"), chunk = 1 << 18;
      try {
        let pos = fstatSync(fd).size, rest: Buffer = Buffer.alloc(0);
        while (pos > 0) {
          const n = Math.min(chunk, pos); pos -= n;
          const buf = Buffer.alloc(n + rest.length);
          readSync(fd, buf, 0, n, pos); rest.copy(buf, n);
          let end = buf.length;
          for (;;) {
            const i = end > 0 ? buf.lastIndexOf(10, end - 1) : -1;
            if (i === -1) break;
            yield buf.toString("utf8", i + 1, end);
            end = i;
          }
          rest = buf.subarray(0, end);
        }
        yield rest.toString("utf8");
      } finally { closeSync(fd); }
    },
    git: (dir, args) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" }).stdout ?? "",
    gitAsync: (dir, args) => new Promise((done) => {
      // a hook's GIT_DIR or GIT_INDEX_FILE would win over -C dir
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "GIT_DIR" && k !== "GIT_WORK_TREE" && k !== "GIT_INDEX_FILE"));
      const p = spawn("git", ["-C", dir, ...args], { stdio: ["ignore", "pipe", "ignore"], timeout: 10_000, env }), chunks: Buffer[] = [];
      p.stdout.on("data", (b: Buffer) => chunks.push(b));
      p.on("error", () => done(null));
      p.on("close", (code) => done(code === 0 ? Buffer.concat(chunks).toString("utf8") : null));
    }),
    gitRun: (dir, args) => new Promise((done) => {
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "GIT_DIR" && k !== "GIT_WORK_TREE" && k !== "GIT_INDEX_FILE"));
      const p = spawn("git", ["-C", dir, ...args], { stdio: ["ignore", "pipe", "ignore"], timeout: 10_000, env }), chunks: Buffer[] = [];
      p.stdout.on("data", (b: Buffer) => chunks.push(b));
      p.on("error", () => done({ code: null, out: "" }));
      p.on("close", (code) => done({ code, out: Buffer.concat(chunks).toString("utf8") }));
    }),
    check: (dir, cmd, seconds) => new Promise((done) => {
      const p = spawn("bash", ["-c", 'cd "$1" && timeout "$2" bash -c "$3" 2>&1 </dev/null', "mission", dir, String(seconds), cmd], { stdio: ["ignore", "pipe", "ignore"] });
      const chunks: Buffer[] = [];
      p.stdout.on("data", (b: Buffer) => chunks.push(b));
      p.on("error", () => done({ rc: 127, out: "" }));
      p.on("close", (code) => done({ rc: code ?? 1, out: Buffer.concat(chunks).toString("utf8").replace(/\n+$/, "") }));
    }),
    flock: tryFlock,
    out: (text) => { process.stdout.write(text); },
    say: (line) => { process.stdout.write(line + "\n"); },
    err: (text) => { process.stderr.write(text); },
  }),
});

/** Ends the program once all it printed is out: a pipe holds 64 KB, and process.exit drops what its reader has not taken
 *  yet. A reader that went away ends the wait. In Bun only end waits: an empty write or writableLength says done at once. */
export async function quit(code: number): Promise<never> {
  await Promise.all([process.stdout, process.stderr].map((s) => new Promise<void>((done) => { s.on("error", () => { done(); }); s.end(() => { done(); }); })));
  process.exit(code);
}
