// The probe of a doer on another host (docs/research/mediator-2/far-doer.md, S1): what mission doer start, set and stop
// would ask of a far host's daemon, through Mission's own port (server/many-port.ts over A and B's route, as the home
// command opens it for a far lead). A workspace on B tagged as hostStart tags a far mission's; a doer run there by the
// many port with the 4 labels of a far doer; its labels as B keeps them on disk (does paseo.parent-agent-id stay? the far
// shim's childOf reads it); its birth tag; its provider as the port lists it (the far lead's pick of a model); set, cancel
// and archive by its id. The agent is Paseo's "mock" provider (no login), B is started by Paseo's own command in its dev
// mode, as in scripts/hosts-probe.ts. Run: bun run build, then this. One line per call, then PASS or FAIL: n. Nothing it
// prints names a folder here. Each run has its own folder (removed at its end, also on Ctrl-C), so two runs share nothing.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import { homeReach, hostPort, portOn } from "../server/daemon-port.ts";
import { HOST_KEY, manyPort } from "../server/many-port.ts";

const BIN = join(import.meta.dir, "..", "dist", "mission");
const env = process.env;
const cache = join(env.XDG_CACHE_HOME || join(env.HOME || homedir(), ".cache"), "mission");
mkdirSync(cache, { recursive: true });
const base = mkdtempSync(join(cache, "far-doer-probe-"));
const fakeHome = join(base, "home"), cfg = join(base, "config.json");
const homes = { a: join(base, "a"), b: join(base, "b") };
const fromPaseo = (): string => {
  const p = spawnSync("bash", ["-c", "command -v paseo"], { encoding: "utf8" }).stdout.trim();
  return p === "" ? "" : dirname(dirname(realpathSync(p)));
};
const server = env.MISSION_DAEMON_SERVER || fromPaseo();
if (!existsSync(BIN) || server === "") { rmSync(base, { recursive: true, force: true }); console.log(existsSync(BIN) ? "FAIL: no server: set MISSION_DAEMON_SERVER" : "FAIL: no dist/mission: bun run build"); process.exit(1); }
mkdirSync(fakeHome, { recursive: true });
// the controller of A writes its log in the ledger folder
mkdirSync(join(base, "ledgers"), { recursive: true });
writeFileSync(cfg, JSON.stringify({ projects: {}, ledgerDir: join(base, "ledgers"), daemon: "own" }));
const daemon = (home: string, word: string) => spawnSync(BIN, ["daemon", word], { encoding: "utf8", timeout: 360_000, env: { PATH: env.PATH ?? "", HOME: fakeHome, MISSION_CONFIG: cfg, MISSION_DAEMON_HOME: home, MISSION_DAEMON_SERVER: server, MISSION_DAEMON_UNIT: "" } });
const paseoStart = (home: string) => spawnSync("paseo", ["daemon", "start", "--home", home], { encoding: "utf8", timeout: 360_000, env: { PATH: env.PATH ?? "", HOME: fakeHome, PASEO_NODE_ENV: "development" } });
const say = (s: string): string => s.split(base).join("<probe>");
let bad = 0;
const line = (ok: boolean, what: string): void => { if (!ok) bad++; console.log(say(`${ok ? "ok  " : "FAIL"} ${what}`)); };
/** one call: its own line, a failure does not stop the next */
const step = async <T>(what: string, f: () => Promise<T>, ok: (v: T) => boolean = () => true, detail: (v: T) => string = () => ""): Promise<T | undefined> => {
  try { const v = await f(); line(ok(v), `${what}${detail(v) ? ": " + detail(v) : ""}`); return v; }
  catch (e) { line(false, `${what}: ${(e as Error).message}`); return undefined; }
};
const openOf = async (home: string) => {
  const { createHostClient } = await import("@getpaseo/client/node");
  const { createPaseoApi } = await import("@getpaseo/client");
  const listen: string = JSON.parse(readFileSync(join(home, "paseo.pid"), "utf8")).listen;
  const { where, legacy } = homeReach(home);
  const c = createHostClient(where, { clientId: "mission-far-doer-probe", clientType: "cli", ...(legacy ? { legacyLocalCredential: legacy } : {}), connectTimeoutMs: 10_000, reconnect: { enabled: false } });
  try { await c.connect(); } catch (e) { await c.close().catch(() => {}); throw e; }
  return { c, api: createPaseoApi(c), listen };
};
/** the record B's daemon keeps of an agent on disk, as the far shim reads it (server/lead-shim.ts recordOf) */
const recordOnB = (id: string): Record<string, unknown> | null => {
  const root = join(homes.b, "agents");
  let dirs: string[] = [];
  try { dirs = readdirSync(root); } catch { return null; }
  for (const d of dirs) { try { return JSON.parse(readFileSync(join(root, d, id + ".json"), "utf8")); } catch { /* not in this folder */ } }
  return null;
};
const git = (cwd: string, ...args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8", env: { ...env, HOME: fakeHome, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "probe", GIT_AUTHOR_EMAIL: "probe@invalid", GIT_COMMITTER_NAME: "probe", GIT_COMMITTER_EMAIL: "probe@invalid" } });
const repo = join(base, "repo-on-b");
mkdirSync(repo, { recursive: true });
git(repo, "init", "-q", "-b", "main"); writeFileSync(join(repo, "README"), "probe\n"); git(repo, "add", "README"); git(repo, "commit", "-q", "-m", "probe");
const KEY = "probe/far", LEAD = "far-lead-0000-probe";
const opened: { c: { close(): Promise<void> } }[] = [];
const cleanup: [string, () => Promise<unknown>][] = [];
/** the end of a run, once: undo its calls, stop both daemons, remove its folder */
let ended: Promise<void> | null = null;
const end = (): Promise<void> => (ended ??= (async () => {
  for (const [what, f] of cleanup) await f().catch((e: Error) => line(false, `${what}: ${e.message}`));
  for (const o of opened) await o.c.close().catch(() => {});
  let stopped = true;
  for (const [name, h] of Object.entries(homes)) { const r = daemon(h, "stop"); stopped &&= r.status === 0; line(r.status === 0, `daemon ${name} stop -> ${r.status}`); }
  // a daemon that did not stop keeps its folder (its pid file is how a stop finds it again)
  if (stopped) rmSync(base, { recursive: true, force: true });
  // its own settings, all of them: with the shell's own config a stop would end the controller of the real ledgers
  else {
    console.log(`kept its folder ${basename(base)} (in the mission cache folder). Stop each daemon with the probe's own settings:`);
    for (const h of Object.values(homes)) console.log(`  env -i PATH="$PATH" HOME=<folder>/home MISSION_CONFIG=<folder>/config.json MISSION_DAEMON_HOME=<folder>/${basename(h)} MISSION_DAEMON_SERVER=<the server of this run> MISSION_DAEMON_UNIT= dist/mission daemon stop`);
    console.log("Remove the folder only after both stop commands exit successfully.");
  }
})());
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { bad++; line(false, `stopped by ${sig}`); void end().finally(() => process.exit(130)); });
try {
  daemon(homes.b, "start"); daemon(homes.b, "stop");
  for (const [name, h] of Object.entries(homes)) {
    const r = name === "b" ? paseoStart(h) : daemon(h, "start");
    line(r.status === 0, `daemon ${name} start -> ${r.status}`);
    if (r.status !== 0) throw new Error(`daemon ${name} did not start: ${(r.stdout + r.stderr).trim()}`);
  }
  const a = await openOf(homes.a); opened.push(a);
  const b = await openOf(homes.b); opened.push(b);
  const selfB = (await b.api.hosts.list()).self;
  const added = await a.api.hosts.add({ connection: b.listen, label: "b" });
  cleanup.push(["remove the host B from A", () => a.api.hosts.remove(added.registrationId)]);
  let row = added;
  for (let i = 0; i < 60 && row.status !== "online"; i++) { await Bun.sleep(500); row = (await a.api.hosts.list()).hosts.find((h) => h.registrationId === added.registrationId) ?? row; }
  line(row.status === "online", `A's link to B: ${row.status}`);
  const hp = await step("hostPort: B's route through A", () => hostPort(a.c, selfB.serverId), (h) => h.alive());
  if (!hp) throw new Error("no route to B");
  cleanup.unshift(["close B's route", () => hp.close()]);
  const m = manyPort(portOn(a.c), [{ name: "host b", port: hp.port, strict: false, serverId: selfB.serverId }]);
  // the far mission's workspace, as hostStart makes it (src/mission/lead-cmds.ts:480): on B by mission.host
  const ws = await step("createWorkspace with mission.host B and mission.onHost: on B", () => m.port.createWorkspace(repo, `m: ${KEY}`, { [HOST_KEY]: selfB.serverId, "mission.onHost": KEY }));
  if (!ws) throw new Error("no far workspace");
  cleanup.unshift(["archive the far workspace", () => b.api.workspaces.archive(ws)]);
  const found = (await m.port.workspaces("all")).find((w) => w.metadata["mission.onHost"] === KEY && w.metadata[HOST_KEY] === selfB.serverId);
  line(found?.id === ws, "the far workspace is found by mission.onHost and mission.host, as doer start would find it");
  const labels = { project: "probe", mission: "far", role: "doer", "paseo.parent-agent-id": LEAD };
  const id = await step("run a doer in the far workspace through the many port, with the 4 labels", () => m.port.run({ workspace: ws, provider: "mock/e2e-fast-stream", title: `d: ${KEY}`, labels, prompt: "probe doer" }), (x) => x !== "");
  if (!id) throw new Error("no doer");
  cleanup.unshift(["archive the doer", () => m.port.archiveAgent(id).catch(() => "")]);
  line(m.owner(id) === selfB.serverId || m.owner(id) === undefined, `the many port notes the doer on B: ${m.owner(id) === selfB.serverId ? "yes" : "not yet listed"}`);
  const listed = await step("the doer is listed through A, as liveDoers reads it", () => m.port.agents("all"), (l) => l.some((x) => x.id === id));
  const me = listed?.find((x) => x.id === id);
  console.log(say(`info the doer as listed: status ${me?.status}, provider ${me?.provider ?? "none"}, model ${me?.model ?? "none"}`));
  line((me?.provider ?? "") !== "", "the port lists the doer's provider (the far lead's pick of a model reads the same field)");
  for (const [k, v] of Object.entries(labels)) line(me?.labels[k] === v, `label ${k} as listed through A: ${JSON.stringify(me?.labels[k] ?? null)}`);
  await step("tag the doer by its birth (setAgentMetadata through the many port)", () => m.port.setAgentMetadata(id, { mission: { key: KEY, project: "probe", slug: "far", role: "doer", by: LEAD, workspace: ws } }));
  // the record on B's disk, as the far shim reads it (childOf): labels, the parent, the birth tag
  let rec: Record<string, unknown> | null = null;
  for (let i = 0; i < 20; i++) { rec = recordOnB(id); if (JSON.stringify(rec?.metadata ?? {}).includes(KEY)) break; await Bun.sleep(250); }
  const rl = (rec?.labels ?? {}) as Record<string, unknown>;
  line(rec !== null, "B keeps a record of the doer on its disk");
  line(rl["paseo.parent-agent-id"] === LEAD, `B's record keeps paseo.parent-agent-id as given: ${JSON.stringify(rl["paseo.parent-agent-id"] ?? null)}`);
  line(rl.role === "doer" && rl.project === "probe" && rl.mission === "far", "B's record keeps role, project and mission");
  line(JSON.stringify(rec?.metadata ?? {}).includes(`"key":"${KEY}"`), "B's record has the birth tag");
  console.log(say(`info B's record: lastStatus ${String(rec?.lastStatus)}, archivedAt ${String(rec?.archivedAt ?? null)}`));
  await step("set the doer's mode through the many port (mission doer set)", () => (m.port.setAgent ? m.port.setAgent(id, { mode: "default" }) : Promise.reject(new Error("no setAgent"))));
  await step("end the doer's turn through the many port (mission doer stop)", () => (m.port.cancelAgent ? m.port.cancelAgent(id) : Promise.reject(new Error("no cancelAgent"))));
  await step("label the doer retired through the many port", () => m.port.updateAgent(id, { labels: { role: "retired" } }));
  await step("archive the doer through the many port", () => m.port.archiveAgent(id), (t) => typeof t === "string" && t !== "");
  await step("the archived doer is not listed any more", () => m.port.agents("all"), (l) => !l.some((x) => x.id === id));
  const gone = recordOnB(id);
  line(gone?.archivedAt != null, "B's record says archived");
} catch (e) {
  bad++;
  console.log(say(`FAIL ${(e as Error).message ?? e}`));
} finally {
  await end();
}
console.log(bad === 0 ? "PASS" : `FAIL: ${bad}`);
process.exit(bad === 0 ? 0 : 1);
