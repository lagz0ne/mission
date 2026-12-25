// Parity of Mission's daemon with the daemon the machine runs now (b-parity, docs/missions/embed.md): what each one
// offers a lead, side by side, read only. The live daemon is the one paseoHome names (default ~/.paseo); it is only
// read: its config file and, over its own socket or port, the providers it has. Mission's daemon runs in a home of the
// run (HOME stays, so the logins in it count, as in real use). A text or a list in the config is compared by its hash
// and never printed; a flag or a number is. What ON PAR covers: each config key and value but Mission's own parts, and
// each provider's status and model count. Not covered: plugins loaded, tools in a live agent, the relay connected.
// Run: bun run build, then this. Exit 0 when the two are on par, 1 with the list of what differs.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { COPIES, OWN } from "../cmds/daemon.ts";
import { homeReach } from "../server/daemon-port.ts";

const BIN = join(import.meta.dir, "..", "dist", "mission");
const env = process.env, home = env.HOME || homedir();
// the live home as mission reads it: the paseoHome word of its config file (PASEO_HOME is a session's, not the machine's)
const tilde = (s: string): string => s.replace(/^~(?=\/|$)/, home);
const wordOf = (): string => {
  const file = env.MISSION_CONFIG || join(env.XDG_CONFIG_HOME || join(home, ".config"), "mission", "config.json");
  try { const v = JSON.parse(readFileSync(file, "utf8")); return typeof v?.paseoHome === "string" ? tilde(v.paseoHome) : ""; } catch { return ""; }
};
const liveHome = wordOf() || join(home, ".paseo");
const ownHome = join(env.XDG_CACHE_HOME || join(home, ".cache"), "mission", "parity", "home");
const fromPaseo = (): string => {
  const p = spawnSync("bash", ["-c", "command -v paseo"], { encoding: "utf8" }).stdout.trim();
  return p === "" ? "" : dirname(dirname(realpathSync(p)));
};
const server = env.MISSION_DAEMON_SERVER || fromPaseo();
if (!existsSync(BIN) || server === "") { console.log("FAIL: bun run build, and a server (MISSION_DAEMON_SERVER)"); process.exit(1); }
const daemon = (word: string) => spawnSync(BIN, ["daemon", word], { encoding: "utf8", timeout: 360_000, env: { ...env, MISSION_DAEMON_HOME: ownHome, MISSION_DAEMON_SERVER: server, MISSION_DAEMON_UNIT: "" } });

const hash = (s: string): string => createHash("sha256").update(s).digest("hex");
const shown = (v: string): string => v.replace(/#[0-9a-f]{64}$/, "");
/** Key paths of a config, each with the kind of its value; a list or a value is a leaf. */
const keysOf = (o: unknown, p = ""): Map<string, string> => {
  const m = new Map<string, string>();
  if (o !== null && typeof o === "object" && !Array.isArray(o)) for (const [k, v] of Object.entries(o)) for (const [kk, vv] of keysOf(v, p ? `${p}.${k}` : k)) m.set(kk, vv);
  // a text is compared by its hash and shown as "text": its value (a path, a login) is never printed
  else m.set(p, Array.isArray(o) ? `list of ${o.length}#${hash(JSON.stringify(o))}` : typeof o === "string" ? `text#${hash(o)}` : JSON.stringify(o));
  return m;
};
// a plugin that the live Paseo installed runs from a copy in Mission's home: the path it was copied from is compared
const configOf = (h: string): unknown => { try { return JSON.parse(readFileSync(join(h, "config.json"), "utf8"), (k, v) => (k === "path" && typeof v === "string" && v.startsWith(join(ownHome, COPIES, "/")) ? join(liveHome, "plugins", v.slice(join(ownHome, COPIES).length)) : v)); } catch { return {}; } };

const { createHostClient } = await import("@getpaseo/client/node");
const { createPaseoApi } = await import("@getpaseo/client");
const open = async (h: string) => {
  const { where: listenAt, legacy } = homeReach(h);
  const c = createHostClient(listenAt, { clientId: "mission-parity", clientType: "cli", ...(legacy ? { legacyLocalCredential: legacy } : {}), connectTimeoutMs: 10_000, reconnect: { enabled: false } });
  try { await c.connect(); } catch (e) { await c.close().catch(() => {}); throw e; }
  return { c, api: createPaseoApi(c) };
};
type Side = { config: Map<string, string>; providers: Map<string, string> };
const sideOf = async (h: string): Promise<Side> => {
  const config = keysOf(configOf(h)), providers = new Map<string, string>();
  const o = await open(h);
  try {
    // half-loaded providers would compare as the same: not ready is a failure
    const snap = await o.api.providers.waitForReady({ timeoutMs: 60_000 } as never);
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

// a daemon of the run left up would run on an older config: stopped first
daemon("stop");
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
      const same = x === y;
      if (!same) differ++;
      rows.push([kind, k, x, y]);
    }
  };
  // Mission's daemon's own on purpose: its OWN parts (cmds/daemon.ts), never carried
  cmp("config", live.config, own.config, new RegExp(`^(${OWN.map((path) => path.join("\\.")).join("|")})(\\.|$)`));
  cmp("provider", live.providers, own.providers, /^$/);
  for (const [kind, k, x, y] of rows) console.log(`${x === y ? "same" : "DIFF"} ${kind} ${k}: live ${shown(x)} · own ${shown(y)}${x !== y && shown(x) === shown(y) ? " (another value)" : ""}`);
} catch (e) {
  differ++;
  console.log(`FAIL ${(e as Error).message}`);
} finally {
  daemon("stop");
  // the carried config holds the live one's logins: not left in a cache folder
  for (const f of readdirSync(ownHome)) if (/^(config\.json|\.carried-config|\.carried-accounts|\.carried-plugin-settings|\.accounts-said|\.config-started|plugin-settings|carried-plugins|\.config-check\.\d+|\.plugin-settings(-old)?\.\d+|\.carried-plugins\.\d+)$/.test(f)) rmSync(join(ownHome, f), { recursive: true, force: true });
}
console.log(differ === 0 ? "ON PAR" : `NOT ON PAR: ${differ} differ`);
process.exit(differ === 0 ? 0 : 1);
