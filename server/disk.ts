// The host of the mission tools on this machine: the disk, processes and the terminal. The bin gives it to the app
// (cmds/mission.ts), and so does the plugin for the commands it runs on the app (server/send-app.ts).
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname } from "node:path";

import { resource } from "@tinkered/core";

import type { Host } from "mission-core/types.ts";

export const disk = resource({
  label: "host.disk",
  factory: (): Host => ({
    read: (p) => { try { return readFileSync(p, "utf8"); } catch { return null; } },
    size: (p) => { try { return statSync(p).size; } catch { return -1; } },
    mtime: (p) => { try { return statSync(p).mtimeMs; } catch { return null; } },
    exists: (p) => existsSync(p),
    isDir: (p) => { try { return statSync(p).isDirectory(); } catch { return false; } },
    list: (p) => { try { return readdirSync(p); } catch { return null; } },
    realpath: (p) => { try { return realpathSync(p); } catch { return null; } },
    // a ledger (JSONL) whose last line has no end yet (a write cut off) gets one first, so a new line never runs into it
    // (quiet-mail, codex round 3)
    append: (p, text) => {
      mkdirSync(dirname(p), { recursive: true });
      let lead = "";
      if (p.endsWith(".jsonl")) try { const fd = openSync(p, "r"); try { const n = fstatSync(fd).size, last = Buffer.alloc(1); if (n > 0 && readSync(fd, last, 0, 1, n - 1) === 1 && last[0] !== 10) lead = "\n"; } finally { closeSync(fd); } } catch { /* no file yet */ }
      appendFileSync(p, lead + text);
    },
    write: (p, text) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); },
    mkdir: (p) => { mkdirSync(p, { recursive: true }); },
    stat: (p) => { try { const s = statSync(p); return { mtime: s.mtimeMs, ctime: s.ctimeMs, size: s.size, ino: s.ino }; } catch { return null; } },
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
    flock: async (f, wait) => {
      const got = await new Promise<(() => Promise<void>) | "busy" | "no flock">((done) => {
        // the child holds the lock while its stdin is open; it lets go when this process ends, however it ends
        const ch = spawn("flock", [...(wait > 0 ? ["-w", String(wait)] : ["-n"]), f, "sh", "-c", "echo ok; read x"], { stdio: ["pipe", "pipe", "ignore"] });
        ch.on("error", () => done("no flock"));
        ch.stdout.once("data", () => done(() => new Promise<void>((gone) => { if (ch.exitCode !== null || ch.signalCode !== null) { gone(); return; } ch.once("close", () => gone()); ch.stdin.end(); })));
        ch.on("close", () => done("busy"));
      });
      if (got !== "no flock") return got;
      // a box with no flock: a folder is the lock; one older than 10 minutes was left behind
      const d = f + ".d";
      try { if (Date.now() - statSync(d).mtimeMs > 600_000) rmdirSync(d); } catch { /* none */ }
      try { mkdirSync(d); } catch { return "busy"; }
      return async () => { try { rmdirSync(d); } catch { /* gone */ } };
    },
    out: (text) => { process.stdout.write(text); },
    say: (line) => { process.stdout.write(line + "\n"); },
    err: (text) => { process.stderr.write(text); },
  }),
});
