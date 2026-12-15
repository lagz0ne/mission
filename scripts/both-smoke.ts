// The smoke run of two daemons at once (server/both-port.ts): A, as the paseoHome word names it (the live one), and B,
// as daemonHome names it (Mission's). Both are real daemons that `mission daemon start` starts, each in a home of its own.
// The built bin, with the config naming both, reads both in one command and writes each change to the daemon that holds
// it; with B stopped it reads A alone and says nothing of B. Run: bun run build, then this. HOME is a folder of the run.
// The homes stay in the cache folder: a first start makes Paseo's database (slow on a slow disk), the next is quicker.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const BIN = join(import.meta.dir, "..", "dist", "mission");
const env = process.env;
const base = join(env.XDG_CACHE_HOME || join(env.HOME || homedir(), ".cache"), "mission", "both-smoke");
const fakeHome = join(base, "home"), startCfg = join(base, "start.json"), runCfg = join(base, "config.json"), ledgers = join(base, "ledgers");
const homes = { a: join(base, "a"), b: join(base, "b") };
const fromPaseo = (): string => {
  const p = spawnSync("bash", ["-c", "command -v paseo"], { encoding: "utf8" }).stdout.trim();
  return p === "" ? "" : dirname(dirname(realpathSync(p)));
};
const server = env.MISSION_DAEMON_SERVER || fromPaseo();
if (!existsSync(BIN)) { console.log(`FAIL: no ${BIN}: bun run build`); process.exit(1); }
if (server === "") { console.log("FAIL: no server: set MISSION_DAEMON_SERVER"); process.exit(1); }
rmSync(fakeHome, { recursive: true, force: true });
for (const d of [fakeHome, ledgers]) mkdirSync(d, { recursive: true });
// the daemons start with a config that names neither as paseoHome (start refuses the live home); the command line runs
// with one that names A as paseoHome and B as daemonHome, with no "daemon" word: home A, the other B
writeFileSync(startCfg, JSON.stringify({ projects: {}, ledgerDir: ledgers }));
writeFileSync(runCfg, JSON.stringify({ projects: {}, ledgerDir: ledgers, paseoHome: homes.a, daemonHome: homes.b }));
const daemon = (home: string, word: string) => spawnSync(BIN, ["daemon", word], { encoding: "utf8", timeout: 360_000, env: { PATH: env.PATH ?? "", HOME: fakeHome, MISSION_CONFIG: startCfg, MISSION_DAEMON_HOME: home, MISSION_DAEMON_SERVER: server, MISSION_DAEMON_UNIT: "" } });
const mission = (args: string[]) => spawnSync(BIN, args, { encoding: "utf8", timeout: 120_000, env: { PATH: env.PATH ?? "", HOME: fakeHome, MISSION_CONFIG: runCfg } });
let bad = 0;
// what the run prints names no folder of this machine: the run's folder is <smoke>
const say = (s: string): string => s.split(base).join("<smoke>");
const check = (ok: boolean, what: string): void => { if (!ok) bad++; console.log(say(`${ok ? "ok  " : "FAIL"} ${what}`)); };
for (const h of Object.values(homes)) daemon(h, "stop");

type Client = { close(): Promise<void>; [k: string]: any };
const openOf = async (home: string): Promise<Client> => {
  const { createHostClient } = await import("@getpaseo/client/node");
  const listen: string = JSON.parse(readFileSync(join(home, "paseo.pid"), "utf8")).listen;
  const c: Client = createHostClient(listen, { clientId: "mission-both-smoke", clientType: "cli", localCredential: () => readFileSync(join(home, "local-credential"), "utf8").trim(), connectTimeoutMs: 10_000, reconnect: { enabled: false } });
  try { await c.connect(); } catch (e) { await c.close().catch(() => {}); throw e; }
  return c;
};
const opened: Client[] = [];
const undo: (() => Promise<unknown>)[] = [];
const titleOf = async (c: Client, id: string): Promise<string> => ((await c.fetchWorkspaces({ filter: { includeBackground: true }, page: { limit: 200 } })).entries.find((w: any) => w.id === id)?.name ?? "(none)");
const lines = (o: string, re: RegExp): number => o.split("\n").filter((l) => re.test(l)).length;
try {
  for (const [name, h] of Object.entries(homes)) {
    const t = Date.now(), r = daemon(h, "start");
    check(r.status === 0, `daemon ${name} start -> ${r.status} in ${Date.now() - t}ms: ${(r.stdout + r.stderr).trim().split("\n")[0]?.replace(/ · pid \d+/, "")}`);
    if (r.status !== 0) throw new Error(`daemon ${name} did not start`);
  }
  const a = await openOf(homes.a); opened.push(a);
  let b = await openOf(homes.b); opened.push(b);
  // on each daemon the workspace of a mission, named wrong. No agent: Paseo's mock provider needs PASEO_NODE_ENV=development,
  // and mission daemon start passes no PASEO_ variable to the daemon; every other provider needs a login
  const made: Record<string, string> = {};
  for (const [name, c] of [["a", a], ["b", b]] as const) {
    const dir = join(base, `ws-${name}`), slug = `s${name}`;
    mkdirSync(dir, { recursive: true });
    const r = await c.createWorkspace({ source: { kind: "directory", path: dir }, title: `wrong ${name}`, metadata: { mission: { key: `p/${slug}`, project: "p", slug } } });
    if (!r.workspace?.id) throw new Error(`no workspace on ${name}: ${r.error ?? "?"}`);
    made[name] = r.workspace.id;
  }
  const A = made.a ?? "", B = made.b ?? "";
  undo.push(() => a.archiveWorkspace(A));
  // one read sees both: the doctor reads every workspace and every agent of the port
  const r1 = mission(["doctor"]), out1 = r1.stdout + r1.stderr;
  check(r1.status === 0 && out1.includes("p/sa") && out1.includes("p/sb"), `mission doctor reads both daemons -> ${r1.status}: ${lines(out1, /p\/sa/)} line names p/sa (on A), ${lines(out1, /p\/sb/)} p/sb (on B)`);
  // B stopped: the home alone, and not one line about B
  const sb = daemon(homes.b, "stop");
  check(sb.status === 0, `daemon b stop -> ${sb.status}`);
  const r3 = mission(["doctor"]), out3 = r3.stdout + r3.stderr;
  check(r3.status === 0 && out3.includes("p/sa") && !out3.includes("p/sb") && !out3.includes(homes.b) && lines(out3, /\S/) === lines(out1, /p\/sa/) * 2,
    `with B stopped, mission doctor reads A alone and says nothing of B -> ${r3.status}: ${lines(out3, /\S/)} lines, all of p/sa`);
  const sb2 = daemon(homes.b, "start");
  check(sb2.status === 0, `daemon b start again -> ${sb2.status}`);
  b = await openOf(homes.b); opened.push(b);
  const b2 = b;
  undo.push(() => b2.archiveWorkspace(B));
  // a write lands on the daemon that holds the thing: doctor --fix renames each workspace where it is
  const r2 = mission(["doctor", "--fix"]), out2 = r2.stdout + r2.stderr;
  check(r2.status === 0 && lines(out2, /^FIXED/) === 2, `mission doctor --fix -> ${r2.status}: ${lines(out2, /^FIXED/)} fixed lines`);
  const [ta, tb] = [await titleOf(a, A), await titleOf(b, B)];
  check(ta === "m: p/sa" && tb === "m: p/sb", `each workspace renamed on its own daemon: A "${ta}", B "${tb}"`);
  const crossed = (await a.fetchWorkspaces({ page: { limit: 200 } })).entries.some((w: any) => w.id === B) || (await b.fetchWorkspaces({ page: { limit: 200 } })).entries.some((w: any) => w.id === A);
  check(!crossed, "neither daemon has the other's workspace");
  const r5 = mission(["doctor"]);
  check(r5.status === 0 && r5.stdout.includes("ok, each mission has one lead and one workspace"), `after the fix, mission doctor over both -> ${r5.status}: ${r5.stdout.trim()}`);
} catch (e) {
  bad++;
  console.log(say(`FAIL ${(e as Error).stack ?? e}`));
} finally {
  for (const u of undo) await u().catch((e: Error) => { bad++; console.log(say(`FAIL undo: ${e.message}`)); });
  for (const n of ["a", "b"]) rmSync(join(base, `ws-${n}`), { recursive: true, force: true });
  for (const o of opened) await o.close().catch(() => {});
  for (const [name, h] of Object.entries(homes)) { const r = daemon(h, "stop"); check(r.status === 0, `daemon ${name} stop -> ${r.status}`); }
}
const leftover = readdirSync(fakeHome);
check(leftover.length === 0, leftover.length === 0 ? "nothing written to the home folder" : `the run wrote to its home folder: ${leftover.join(", ")}`);
console.log(bad === 0 ? "PASS" : `FAIL: ${bad}`);
process.exit(bad === 0 ? 0 : 1);
