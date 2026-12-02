// The spool of the telemetry on this machine: files in one folder, and HTTP posts with a time limit.
import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { resource } from "@tinkered/core";

import type { SpoolHost } from "../src/telemetry/index.ts";

export const spoolDisk = resource({
  label: "host.spool",
  factory: (): SpoolHost => ({
    append: (p, text) => { try { appendFileSync(p, text); } catch { mkdirSync(dirname(p), { recursive: true }); appendFileSync(p, text); } },
    read: (p) => { try { return readFileSync(p, "utf8"); } catch { return null; } },
    // a new file, then a rename: a reader sees the old text or the new, never half of it
    write: (p, text) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p + ".tmp", text); renameSync(p + ".tmp", p); },
    list: (d) => { try { return readdirSync(d); } catch { return []; } },
    rename: (a, b) => { try { renameSync(a, b); return true; } catch { return false; } },
    remove: (p) => { rmSync(p, { force: true }); },
    mtime: (p) => { try { return statSync(p).mtimeMs; } catch { return null; } },
    lock: (p, staleMs) => {
      try { if (Date.now() - statSync(p).mtimeMs > staleMs) rmdirSync(p); } catch { /* none */ }
      try { mkdirSync(dirname(p), { recursive: true }); mkdirSync(p); return true; } catch { return false; }
    },
    touch: (p) => { try { const t = new Date(); utimesSync(p, t, t); } catch { /* gone */ } },
    unlock: (p) => { try { rmdirSync(p); } catch { /* gone */ } },
    // this same program with MISSION_SHIP=1, in its own process group, so it lives on when the command ends
    startSender: () => {
      Bun.spawn({ cmd: [process.execPath, ...(Bun.main.startsWith("/$bunfs/") ? [] : [Bun.main])], env: { ...process.env, MISSION_SHIP: "1" }, stdio: ["ignore", "ignore", "ignore"], detached: true }).unref();
    },
    post: async (url, body, type, ms) => {
      // a request with no answer in time counts as failed; the sender ends its process after the round
      const late = new Promise<number>((done) => { setTimeout(() => done(0), ms); });
      try { return await Promise.race([fetch(url, { method: "POST", body, headers: { "Content-Type": type } }).then((r) => r.status), late]); } catch { return 0; }
    },
  }),
});
