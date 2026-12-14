// Parity of Mission's daemon with the daemon the machine runs now (b-parity, docs/missions/embed.md): what each one
// offers a lead, side by side, read only. The live daemon is the one paseoHome names (default ~/.paseo); it is only
// read: its config file and, over its own socket or port, the providers it has. Mission's daemon runs in a home of the
// run (HOME stays, so the logins in it count, as in real use). Values of the config are never printed: only its keys.
// Run: bun run build, then this. Exit 0 when the two are on par, 1 with the list of what differs.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const BIN = join(import.meta.dir, "..", "dist", "mission");
const env = process.env, home = env.HOME || homedir();
const liveHome = env.PARITY_LIVE_HOME || join(home, ".paseo");
const ownHome = join(env.XDG_CACHE_HOME || join(home, ".cache"), "mission", "parity", "home");
const fromPaseo = (): string => {
  const p = spawnSync("bash", ["-c", "command -v paseo"], { encoding: "utf8" }).stdout.trim();
  return p === "" ? "" : dirname(dirname(realpathSync(p)));
};
const server = env.MISSION_DAEMON_SERVER || fromPaseo();
if (!existsSync(BIN) || server === "") { console.log("FAIL: bun run build, and a server (MISSION_DAEMON_SERVER)"); process.exit(1); }
const daemon = (word: string) => spawnSync(BIN, ["daemon", word], { encoding: "utf8", timeout: 360_000, env: { ...env, MISSION_DAEMON_HOME: ownHome, MISSION_DAEMON_SERVER: server } });

/** Key paths of a config, each with the kind of its value; a list or a value is a leaf. */
const keysOf = (o: unknown, p = ""): Map<string, string> => {
  const m = new Map<string, string>();
  if (o !== null && typeof o === "object" && !Array.isArray(o)) for (const [k, v] of Object.entries(o)) for (const [kk, vv] of keysOf(v, p ? `${p}.${k}` : k)) m.set(kk, vv);
  else m.set(p, Array.isArray(o) ? `list of ${o.length}` : typeof o === "string" ? "text" : JSON.stringify(o));
  return m;
};
const configOf = (h: string): unknown => { try { return JSON.parse(readFileSync(join(h, "config.json"), "utf8")); } catch { return {}; } };

const { createHostClient } = await import("@getpaseo/client/node");
const { createPaseoApi } = await import("@getpaseo/client");
const open = async (h: string) => {
  const listen: string = JSON.parse(readFileSync(join(h, "paseo.pid"), "utf8")).listen;
  const c = createHostClient(listen, { clientId: "mission-parity", clientType: "cli", localCredential: () => readFileSync(join(h, "local-credential"), "utf8").trim(), connectTimeoutMs: 10_000, reconnect: { enabled: false } });
  try { await c.connect(); } catch (e) { await c.close().catch(() => {}); throw e; }
  return { c, api: createPaseoApi(c) };
};
type Side = { config: Map<string, string>; providers: Map<string, string> };
const sideOf = async (h: string): Promise<Side> => {
  const config = keysOf(configOf(h)), providers = new Map<string, string>();
  const o = await open(h);
  try {
    const snap = await o.api.providers.waitForReady({ timeoutMs: 60_000 } as never).catch(() => o.api.providers.snapshot());
    const list = ((snap as { entries?: unknown[]; providers?: unknown[] }).entries ?? (snap as { providers?: unknown[] }).providers ?? []) as Record<string, unknown>[];
    for (const e of list) {
      const id = String(e.provider ?? e.id ?? "?");
      const models = Array.isArray(e.models) ? e.models.length : 0;
      providers.set(id, `${String(e.status ?? (e.available === false ? "unavailable" : "available"))}, ${models} models${e.enabled === false ? ", off" : ""}`);
    }
    if (env.PARITY_RAW) console.log(JSON.stringify(snap).slice(0, 2000));
  } finally { await o.c.close().catch(() => {}); }
  return { config, providers };
};

const started = daemon("start");
if (started.status !== 0) { console.log(`FAIL: mission daemon start: ${(started.stdout + started.stderr).trim()}`); process.exit(1); }
let differ = 0;
try {
  const [live, own] = [await sideOf(liveHome), await sideOf(ownHome)];
  const rows: [string, string, string, string][] = [];
  const cmp = (kind: string, a: Map<string, string>, b: Map<string, string>, ignore: RegExp) => {
    for (const k of [...new Set([...a.keys(), ...b.keys()])].sort()) {
      if (ignore.test(k)) continue;
      const x = a.get(k) ?? "-", y = b.get(k) ?? "-";
      // config text values are not compared (they hold paths and secrets): only that both have the key
      const same = x === y;
      if (!same) differ++;
      rows.push([kind, k, x, y]);
    }
  };
  // the socket, the mark and the skill sync are Mission's daemon's own on purpose
  cmp("config", live.config, own.config, /^(version|daemon\.listen|agents\.skills\.selection\.)/);
  cmp("provider", live.providers, own.providers, /^$/);
  for (const [kind, k, x, y] of rows) console.log(`${x === y ? "same" : "DIFF"} ${kind} ${k}: live ${x} · own ${y}`);
} finally { daemon("stop"); }
console.log(differ === 0 ? "ON PAR" : `NOT ON PAR: ${differ} differ`);
process.exit(differ === 0 ? 0 : 1);
