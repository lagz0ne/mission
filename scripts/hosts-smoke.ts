// The smoke run of daemon to daemon on Mission's daemon (docs/research/embed.md, Daemon to daemon, pick B): two
// daemons that `mission daemon` starts, A and B, each in a home of its own. A client of A adds B as a host; A links to
// B as a daemon (Paseo's connected hosts), and the client reaches B's agents and workspaces through A, routed, with no
// client of B's own. A host that is A itself is refused. Run: bun run build, then this. HOME is a folder of the run.
// The homes stay in the cache folder: a first start makes Paseo's database (slow on a slow disk), the next is quicker.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { homeReach } from "../server/daemon-port.ts";

const BIN = join(import.meta.dir, "..", "dist", "mission");
const env = process.env;
const base = join(env.XDG_CACHE_HOME || join(env.HOME || homedir(), ".cache"), "mission", "hosts-smoke");
const fakeHome = join(base, "home"), cfg = join(base, "config.json");
const homes = { a: join(base, "a"), b: join(base, "b") };
const fromPaseo = (): string => {
  const p = spawnSync("bash", ["-c", "command -v paseo"], { encoding: "utf8" }).stdout.trim();
  return p === "" ? "" : dirname(dirname(realpathSync(p)));
};
const server = env.MISSION_DAEMON_SERVER || fromPaseo();
if (!existsSync(BIN)) { console.log(`FAIL: no ${BIN}: bun run build`); process.exit(1); }
if (server === "") { console.log("FAIL: no server: set MISSION_DAEMON_SERVER"); process.exit(1); }
rmSync(fakeHome, { recursive: true, force: true });
mkdirSync(fakeHome, { recursive: true });
writeFileSync(cfg, JSON.stringify({ projects: {}, ledgerDir: join(base, "ledgers"), daemon: "own" }));
const daemon = (home: string, word: string) => spawnSync(BIN, ["daemon", word], { encoding: "utf8", timeout: 360_000, env: { PATH: env.PATH ?? "", HOME: fakeHome, MISSION_CONFIG: cfg, MISSION_DAEMON_HOME: home, MISSION_DAEMON_SERVER: server, MISSION_DAEMON_UNIT: "" } });
let bad = 0;
// what the run prints names no folder of this machine: the run's folder is <smoke>
const say = (s: string): string => s.split(base).join("<smoke>");
const check = (ok: boolean, what: string): void => { if (!ok) bad++; console.log(say(`${ok ? "ok  " : "FAIL"} ${what}`)); };
// hosts from a run before: gone, so each run adds B anew
for (const h of Object.values(homes)) { daemon(h, "stop"); rmSync(join(h, "hosts.json"), { force: true }); }
const mark = join(base, "only-on-b");
type Open = { c: { close(): Promise<void> }; api: Awaited<ReturnType<typeof openOf>>["api"]; listen: string };
const openOf = async (home: string) => {
  const { createHostClient } = await import("@getpaseo/client/node");
  const { createPaseoApi } = await import("@getpaseo/client");
  const listen: string = JSON.parse(readFileSync(join(home, "paseo.pid"), "utf8")).listen; // a host link goes to this socket
  const { where: listenAt, legacy: listenToken } = homeReach(home);
  const c = createHostClient(listenAt, { clientId: "mission-hosts-smoke", clientType: "cli", ...(listenToken ? { legacyLocalCredential: listenToken } : {}), connectTimeoutMs: 10_000, reconnect: { enabled: false } });
  try { await c.connect(); } catch (e) { await c.close().catch(() => {}); throw e; }
  return { c, api: createPaseoApi(c), listen };
};
const opened: Open[] = [];
let onB: { archive(): Promise<unknown> } | null = null;
const regs: string[] = [];
try {
  for (const [name, h] of Object.entries(homes)) {
    const t = Date.now(), r = daemon(h, "start");
    check(r.status === 0, `daemon ${name} start -> ${r.status} in ${Date.now() - t}ms: ${(r.stdout + r.stderr).trim().split("\n")[0]?.replace(/ · pid \d+/, "")}`);
    if (r.status !== 0) throw new Error(`daemon ${name} did not start`);
  }
  const a = await openOf(homes.a); opened.push(a);
  const b = await openOf(homes.b); opened.push(b);
  const selfA = (await a.api.hosts.list()).self, selfB = (await b.api.hosts.list()).self;
  check(selfA.serverId !== "" && selfA.serverId !== selfB.serverId, "A and B are two daemons, each its own serverId");
  // a workspace only B has: a routed read that finds it read B
  mkdirSync(mark, { recursive: true });
  const ws = await b.api.workspaces.open(mark);
  onB = { archive: () => b.api.workspaces.archive(ws) };
  const added = await a.api.hosts.add({ connection: b.listen, label: "b" });
  regs.push(added.registrationId);
  check(added.status === "connecting" || added.status === "online", `A adds B by its socket: ${added.status}`);
  let row = added;
  for (let i = 0; i < 60 && row.status !== "online"; i++) {
    await Bun.sleep(500);
    row = (await a.api.hosts.list()).hosts.find((h) => h.registrationId === added.registrationId) ?? row;
  }
  check(row.status === "online" && row.serverId === selfB.serverId, `A's link to B is online, pinned to B's serverId: ${row.status} ${row.serverId === selfB.serverId ? "same id" : "another id"}`);
  check(!("connection" in row), "the host as A lists it has no connection field: a credential in it never comes back out");
  // hosts.client of another serverId opens a route on A's socket (openHostRoute), never a client of B
  const remote = await a.api.hosts.client(selfB.serverId);
  try {
    const viaA = JSON.stringify(await remote.workspaces.list()), direct = JSON.stringify(await b.api.workspaces.list()), onA = JSON.stringify(await a.api.workspaces.list());
    check(viaA.includes(mark) && direct.includes(mark) && !onA.includes(mark), "B's workspace made for the run is read through A, routed, and A has none such");
    const agents = await remote.agents.list();
    check(Array.isArray(agents.entries ?? agents), `the routed agents call answers (${JSON.stringify(agents).length} chars; the run starts no agent, that needs a login)`);
  } finally { await remote.dispose(); }
  check((await b.api.hosts.list()).hosts.length === 0, "B got no host back");
  const self = await a.api.hosts.add({ connection: a.listen, label: "a-again" });
  regs.push(self.registrationId);
  let selfRow = self;
  for (let i = 0; i < 30 && selfRow.error?.code !== "self_host"; i++) {
    await Bun.sleep(500);
    selfRow = (await a.api.hosts.list()).hosts.find((h) => h.registrationId === self.registrationId) ?? selfRow;
  }
  check(selfRow.error?.code === "self_host" && selfRow.status !== "online", `a host that is A itself is refused: ${selfRow.status} ${selfRow.error?.code ?? "no error"}`);
  for (const id of regs.splice(0)) await a.api.hosts.remove(id);
  check((await a.api.hosts.list()).hosts.length === 0, "the hosts the run added are removed");
} catch (e) {
  bad++;
  console.log(say(`FAIL ${(e as Error).stack ?? e}`));
} finally {
  if (onB !== null) await onB.archive().catch((e: Error) => { bad++; console.log(say(`FAIL archive of the run's workspace on B: ${e.message}`)); });
  rmSync(mark, { recursive: true, force: true });
  for (const o of opened) await o.c.close().catch(() => {});
  for (const [name, h] of Object.entries(homes)) { const r = daemon(h, "stop"); check(r.status === 0, `daemon ${name} stop -> ${r.status}`); }
}
const leftover = readdirSync(fakeHome);
check(leftover.length === 0, leftover.length === 0 ? "nothing written to the home folder" : `the run wrote to its home folder: ${leftover.join(", ")}`);
console.log(bad === 0 ? "PASS" : `FAIL: ${bad}`);
process.exit(bad === 0 ? 0 : 1);
