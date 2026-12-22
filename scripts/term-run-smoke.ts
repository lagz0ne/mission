// A terminal run on a host (server/term-run.ts) over a real Paseo pty: two scratch Paseo daemons, B added to A as a
// host, a routed client to B through A. 20 KB of input reaches a script on B whole (past the pty's 4095-byte line), a
// file it writes is 0600, a non-zero exit comes back, and no line of the input shows on the terminal's screen.
// docs/research/controller.md part 4, b-term. Run: bun scripts/term-run-smoke.ts (about 20 s). Needs paseo on PATH.
// It writes only under ~/.cache/mission/term-run-smoke.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { brokerWorkspace } from "../server/host-broker.ts";
import { termRunOn } from "../server/term-run.ts";
import { routedClient } from "../server/tunnel-client.ts";
import { homeReach } from "../server/daemon-port.ts";

const env = process.env;
const base = join(env.XDG_CACHE_HOME || join(env.HOME || homedir(), ".cache"), "mission", "term-run-smoke");
const homes = { a: join(base, "a"), b: join(base, "b") }, fakeHome = join(base, "home"), work = join(base, "work");
mkdirSync(fakeHome, { recursive: true });
const paseo = (home: string, word: string) => spawnSync("paseo", ["daemon", word, "--home", home], { encoding: "utf8", timeout: 120_000, env: { PATH: env.PATH ?? "", HOME: fakeHome } });
let bad = 0;
const t0 = performance.now();
const line = (ok: boolean, what: string): void => { if (!ok) bad++; console.log("[" + ((performance.now() - t0) / 1000).toFixed(1) + "s] " + (ok ? "ok   " : "FAIL ") + what.split(base).join("<smoke>")); };

const cleanup: (() => unknown)[] = [];
try {
  for (const h of Object.values(homes)) {
    paseo(h, "stop"); rmSync(join(h, "hosts.json"), { force: true });
    mkdirSync(h, { recursive: true });
    writeFileSync(join(h, "config.json"), JSON.stringify({ daemon: { listen: "unix://" + join(h, "paseo.sock"), relay: { enabled: false } } }));
  }
  rmSync(work, { recursive: true, force: true }); mkdirSync(work, { recursive: true });
  for (const [n, h] of Object.entries(homes)) {
    const r = paseo(h, "start");
    line(r.status === 0, "daemon " + n + " start");
    if (r.status !== 0) throw new Error("daemon " + n + ": " + (r.stdout + r.stderr).trim().slice(0, 300));
    cleanup.push(() => paseo(h, "stop"));
  }
  const { createHostClient } = await import("@getpaseo/client/node");
  const { createPaseoApi } = await import("@getpaseo/client");
  const open = async (home: string) => {
    const listen: string = JSON.parse(readFileSync(join(home, "paseo.pid"), "utf8")).listen; // a host link goes to this socket
    const { where: listenAt, legacy: listenToken } = homeReach(home);
    const c: any = createHostClient(listenAt, { clientId: "mission-term-smoke-" + crypto.randomUUID().slice(0, 8), clientType: "cli", ...(listenToken ? { legacyLocalCredential: listenToken } : {}), connectTimeoutMs: 10_000, reconnect: { enabled: false } } as any);
    await c.connect();
    cleanup.unshift(() => c.close().catch(() => {}));
    return { c, api: createPaseoApi(c), listen };
  };
  const a = await open(homes.a), b = await open(homes.b);
  const selfB = (await b.api.hosts.list()).self;
  const added = await a.api.hosts.add({ connection: b.listen, label: "b" });
  cleanup.unshift(() => a.api.hosts.remove(added.registrationId).catch(() => {}));
  let row: any = added;
  for (let i = 0; i < 60 && row.status !== "online"; i++) { await Bun.sleep(500); row = (await a.api.hosts.list()).hosts.find((h: any) => h.registrationId === added.registrationId) ?? row; }
  line(row.status === "online", "A's link to B: " + row.status);
  const r = await routedClient(a.c, selfB.serverId);
  cleanup.unshift(() => r.close());
  const ws = await brokerWorkspace(r.c, work);
  let screen = "";
  const run = termRunOn(r.c, { cwd: work, workspaceId: ws, ms: 30_000, screen: (t) => { screen += t; } });
  const big = Array.from({ length: 400 }, (_, i) => "line " + i + " " + "z".repeat(40)).join("\n") + "\n";
  const got = await run('cat > "$1/got"; echo "words: $2"; exit 3', [work, "two"], big);
  line(got.code === 3, "the exit code comes back: " + got.code);
  line(got.out === "words: two", "the output and words come back: " + JSON.stringify(got.out));
  let whole = "";
  try { whole = readFileSync(join(work, "got"), "utf8"); } catch { /* none */ }
  line(whole === big, "20 KB of input came whole (" + whole.length + " of " + big.length + " bytes)");
  line((statSync(join(work, "got")).mode & 0o777) === 0o600, "the file is 0600");
  const b64 = Buffer.from(big).toString("base64").slice(0, 76);
  line(!screen.includes(b64) && !screen.includes("zzzzzzzz"), "no line of the input on the screen (" + screen.length + " chars seen)");
} catch (e) {
  bad++;
  console.log("FAIL " + (e instanceof Error ? e.message : String(e)).split(base).join("<smoke>"));
} finally {
  for (const f of cleanup) { try { await f(); } catch { /* best effort */ } }
}
console.log(bad === 0 ? "PASS" : "FAIL");
process.exit(bad === 0 ? 0 : 1);
