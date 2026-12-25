// host-open (mission/mediator-2, found by mission/app): a linked host whose tunnel is up, and whose route opened slowly once, is not down.
// The home daemon's own log: hosts.route.open.request took 8 to 15 s while the controller's tunnel to that host stayed up. The hosts are
// made up, and so is the clock.
import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HomeSilent, hostLink } from "../server/daemon-port.ts";
import { hostLeads, hostMembers, linkAlone, linkWithin, reachOf } from "../server/host-start.ts";
import { leadTokensFile, tokenStore } from "../server/lead-tokens.ts";
import type { Host } from "../src/mission/types.ts";

const HOST = "srv-far", OTHER = "srv-two";
/** how long each open of a route takes, in order; "offline": the daemon refuses at once; no: it fails with this, after so long */
let opens: (number | "offline" | { ms: number; no: Error })[] = [];
let asked: string[] = [], closed = 0, dir = "";
const open: any = (_cfg: unknown, sid: string) => {
  asked.push(sid);
  const wait = opens.shift() ?? 0;
  if (wait === "offline") return Promise.reject(new Error(`cannot reach host ${sid}: Host ${sid} is offline`));
  return new Promise((done, no) => (typeof wait === "object" ? setTimeout(() => no(wait.no), wait.ms) : setTimeout(() => done({ port: { of: sid }, close: async () => { closed++; }, alive: () => true }), wait)));
};
/** Paseo 0.22.3 ends an open itself after 15 s, with the code of a host that is offline */
const HANDSHAKE = { ms: 15_000, no: new Error("cannot reach host srv-far: Host handshake timed out") };
const marked = (): string[] => { try { return Object.keys(JSON.parse(readFileSync(join(dir, ".hosts-offline.json"), "utf8"))); } catch { return []; } };
/** what the controller says: its process, the hosts whose tunnel is up, and the hosts Paseo lists offline */
const controller = (up: string[], o: { pid?: number; offline?: string[] } = {}): void => writeFileSync(join(dir, ".lead-mcp.json"), JSON.stringify({ pid: o.pid ?? process.pid, port: 1,
  hosts: Object.fromEntries(up.map((s) => [s.slice(4), { serverId: s, remotePort: 47100 }])), paseo: [HOST, OTHER].map((s) => ({ label: s.slice(4), serverId: s, online: !o.offline?.includes(s) })) }));
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "host-open-"));
  controller([HOST, OTHER]);
  opens = []; asked = []; closed = 0;
  jest.useFakeTimers();
});
afterEach(() => { jest.useRealTimers(); rmSync(dir, { recursive: true, force: true }); });

const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
/** how long a call takes on the made-up clock, in steps of 100 ms, and what it gives */
async function took<T>(p: Promise<T>): Promise<{ ms: number; said: string }> {
  let said: string | undefined, ms = 0;
  p.then(() => { said = "in"; }, (e: unknown) => { said = String(e); });
  for (await settle(); said === undefined && ms < 60_000; ms += 100) { jest.advanceTimersByTime(100); await settle(); }
  return { ms, said: said ?? "no end" };
}
/** one read over all hosts, or a command about this host alone */
const command = (alone = false) => took(linkWithin({} as never, {}, dir, { open, ...(alone ? { alone: () => true } : {}) })(HOST));
const later = (ms: number): void => { jest.advanceTimersByTime(ms); };

// mission/app's two cases are in host-open-slow.test.ts as they were given; the first one here with its waits
test("one slow open does not hide a host that is up from the next command", async () => {
  opens = [10_000, 200];
  expect(await command()).toEqual({ ms: 8000, said: "Error: host srv-far does not answer" });
  later(5_000);
  expect((await command()).said).toBe("in");
  expect(asked.length).toBe(2);
});
test("a host the daemon says is offline, or that it refuses in a few seconds, is still skipped without a wait", async () => {
  for (const no of ["offline", { ms: 7_900, no: new Error("Host transport failed") }] as const) for (const alone of [false, true]) {
    rmSync(join(dir, ".hosts-offline.json"), { force: true });
    opens = [no, 200]; asked = [];
    expect((await command(alone)).said).toContain("does not answer");
    expect(await command()).toEqual({ ms: 0, said: "Error: host srv-far did not answer in the last minute" });
    expect(asked.length).toBe(1);
  }
});

test("an open that Paseo itself gives up after 15 s is a slow one, not a refusal", async () => {
  opens = [HANDSHAKE, 200];
  expect(await command(true)).toEqual({ ms: 15_000, said: "Error: host srv-far does not answer" });
  expect(marked()).toEqual(["slow srv-far"]);
  expect(await command()).toEqual({ ms: 200, said: "in" });
  // a second one in the minute hides it, as two slow reads do
  opens = [HANDSHAKE, HANDSHAKE];
  await command(true); await command(true);
  expect((await command()).ms).toBe(0);
  expect(marked()).toEqual([HOST]);
});

test("Mission's own daemon that does not let the command in says nothing of the host", async () => {
  opens = [{ ms: 5_000, no: new HomeSilent("cannot reach the Paseo daemon at /x/paseo.sock: timeout") }, 200];
  expect(await command()).toEqual({ ms: 5_000, said: "Error: host srv-far does not answer" });
  expect(marked()).toEqual([]);
  expect((await command()).said).toBe("in");
  // hostLink says it so: there is no daemon at all in this home
  jest.useRealTimers();
  expect(await hostLink({ paseoHome: join(dir, "none") } as never, HOST, {}).catch((e: unknown) => e)).toBeInstanceOf(HomeSilent);
});

test("commands side by side on one slow moment count as one", async () => {
  opens = [10_000, 10_000, 10_000, 10_000, 200];
  const all = [command()];
  for (let i = 0; i < 3; i++) { later(1_000); all.push(command()); }
  for (const one of all) expect((await one).said).toContain("does not answer");
  expect(marked()).toEqual(["slow srv-far"]);
  expect((await command()).said).toBe("in");
});

test("a host that hangs while the controller says it is up costs the reads two waits, then none for a minute", async () => {
  opens = Array(9).fill(600_000);
  const waits: number[] = [];
  for (let i = 0; i < 5; i++) waits.push((await command()).ms);
  expect(waits).toEqual([8000, 8000, 0, 0, 0]);
  later(60_000);
  expect((await command()).ms).toBe(8000);
  expect(asked.length).toBe(3);
  // an answer in between starts the count again, and so does a minute
  opens = [0, 600_000, 0, 600_000, 0];
  const said: string[] = [];
  for (let i = 0; i < 5; i++) said.push((await command()).said);
  expect(said.map((s) => s === "in")).toEqual([true, false, true, false, true]);
  opens = [600_000, 600_000, 0];
  await command(); later(60_000); await command();
  expect((await command()).said).toBe("in");
});

test("the controller does not say it is up: one slow open marks it, as before", async () => {
  const cases: (() => void)[] = [() => controller([OTHER]), () => controller([HOST], { offline: [HOST] }), () => controller([HOST], { pid: 2 ** 22 + 7 }), () => rmSync(join(dir, ".lead-mcp.json"))];
  for (const down of cases) {
    rmSync(join(dir, ".hosts-offline.json"), { force: true });
    down();
    for (const alone of [false, true]) {
      rmSync(join(dir, ".hosts-offline.json"), { force: true });
      opens = [600_000, 0]; asked = [];
      expect(await command(alone)).toEqual({ ms: 8000, said: "Error: host srv-far does not answer" });
      expect(await command(alone)).toEqual({ ms: 0, said: "Error: host srv-far did not answer in the last minute" });
      expect(asked.length).toBe(1);
    }
  }
  // it went down while the link was opening
  rmSync(join(dir, ".hosts-offline.json"), { force: true });
  controller([HOST]);
  opens = [600_000, 0];
  const first = command();
  controller([]);
  await first;
  expect((await command()).said).toContain("in the last minute");
});

test("a command about one host waits 20 s, asks it also when the reads skip it, and closes one that opens after that", async () => {
  opens = [15_000];
  expect(await command(true)).toEqual({ ms: 15_000, said: "in" });
  opens = [600_000, 600_000, 14_900];
  await command(); await command();
  expect((await command()).ms).toBe(0);
  expect(await command(true)).toEqual({ ms: 14_900, said: "in" });
  // and the reads ask it again
  expect((await command()).said).toBe("in");
  closed = 0; opens = [25_000];
  expect(await command(true)).toEqual({ ms: 20_000, said: "Error: host srv-far does not answer" });
  expect(closed).toBe(0);
  later(5_000); await settle();
  expect(closed).toBe(1);
});

/** the hosts a command opens: two leads, p/far on HOST and p/two on OTHER */
const members = async (argv: string[], waits: number[]) => {
  opens = [...waits]; asked = [];
  let got: Awaited<ReturnType<typeof hostMembers>> | undefined;
  const { ms } = await took(hostMembers({ lead: "claude/opus" } as never, {}, { ledgerDir: dir, configFile: join(dir, "none.json"), argv, open }).then((x) => { got = x; }));
  rmSync(join(dir, ".hosts-offline.json"), { force: true });
  return { ms, in: got!.members.map((m) => m.serverId), offline: got!.offline, missed: got!.missed, asked };
};
test("only the host of the command's own mission gets the long wait; a read over all hosts gives none", async () => {
  for (const [mission, serverId] of [["p/far", HOST], ["p/two", OTHER]] as const) tokenStore(leadTokensFile(dir)).mint({ mission, agentId: "lead-" + serverId, serverId, name: serverId.slice(4) });
  const both = [12_000, 12_000], one = { ms: 12_000, in: [HOST], offline: ["two"], missed: [OTHER], asked: [HOST, OTHER] };
  for (const argv of [["send", "p/far", "x"], ["start", "p/far"], ["migrate", "p/far"], ["retire", "p/far"], ["doer", "start", "p/far", "x"], ["verdict", "p/far", "leg", "pass", "77aa012", "why"]]) expect({ argv, ...(await members(argv, both)) }).toEqual({ argv, ...one });
  for (const argv of [[], ["status"], ["status", "p/far"], ["road", "p/far"], ["board"], ["send", "p/home", "x"], ["doer", "p/far"]]) expect({ argv, ...(await members(argv, both)) }).toEqual({ argv, ms: 8000, in: [], offline: ["far", "two"], missed: [HOST, OTHER], asked: [HOST, OTHER] });
  // a start on a named host, for a mission with no lead yet
  expect(await members(["start", "p/new", "--host", "two"], both)).toMatchObject({ ms: 12_000, in: [OTHER] });
  // a lead that a retire could not archive, and one that a migrate holds
  const s = tokenStore(leadTokensFile(dir));
  s.revoke((l) => l.mission === "p/two");
  s.park({ mission: "p/two", agentId: "old", serverId: OTHER, name: "two" });
  expect(await members(["retire", "p/two"], both)).toMatchObject({ ms: 12_000, in: [OTHER], offline: ["far"] });
  s.park({ mission: "p/far", agentId: "older", serverId: HOST, name: "far" });
  s.unpark("older");
  s.hold((l) => l.mission === "p/far");
  s.release(() => true);
});

test("a doer stop opens the host of each place too: a lead that moved left it on a host with no token now", async () => {
  mkdirSync(join(dir, "p"));
  const place = { request: "r", agentId: "a-doer", state: "live", serverId: OTHER, workspaceId: "", dir: "", branch: "", reason: "", how: "start", by: "", at: "" };
  for (const file of [".far.crew", ".far.reviewer"]) {
    writeFileSync(join(dir, "p", file), JSON.stringify({ version: 1, mission: "p/far", places: [place] }));
    expect(await members(["doer", "stop", "p/far"], [12_000])).toMatchObject({ ms: 12_000, in: [OTHER], offline: [] });
    expect((await members(["doer", "start", "p/far", "x"], [])).asked).toEqual([]);
    // a file that does not read names no host, and stops nothing here: the command says it
    writeFileSync(join(dir, "p", file), "[]");
    expect((await members(["doer", "stop", "p/far"], [])).asked).toEqual([]);
  }
});

test("a host that missed the command's reads is not reachable for it, also when it answers now", async () => {
  const within = linkWithin({} as never, {}, dir, { open, alone: () => true });
  opens = [0, 0];
  expect(await reachOf(within, new Set([HOST]))(HOST)).toBe(false);
  expect(asked).toEqual([]);
  const on = reachOf(within, new Set())(HOST);
  await took(on);
  expect([await on, closed]).toEqual([true, 1]);
  opens = ["offline"];
  expect(await reachOf(within, new Set())(HOST)).toBe(false);
  expect(Object.keys(JSON.parse(readFileSync(join(dir, ".hosts-offline.json"), "utf8")))).toEqual([HOST]);
});

test("checks one after another on a host that hangs wait for it once; one asked again after a cut route still asks", async () => {
  const missed = new Set<string>(), check = linkWithin({} as never, {}, dir, { open, alone: () => true, missed });
  opens = [600_000, 0];
  const waits: { ms: number; said: string }[] = [];
  for (let i = 0; i < 4; i++) waits.push(await took(check(HOST)));
  expect(waits).toEqual([20_000, 0, 0, 0].map((ms) => ({ ms, said: "Error: host srv-far does not answer" })));
  expect([asked, [...missed]]).toEqual([[HOST], [HOST]]);
  expect((await took(linkWithin({} as never, {}, dir, { open, fresh: () => true, alone: () => true })(HOST))).said).toBe("in");
  // the way of cmds/mission.ts: the set of the command's reads, which a check adds to
  jest.useRealTimers();
  const reads = new Set([HOST]), own = linkAlone({ paseoHome: join(dir, "none") } as never, {}, dir, reads);
  await expect(own(HOST)).rejects.toThrow("host srv-far does not answer");
  await expect(own(OTHER)).rejects.toThrow("host srv-two does not answer");
  expect([...reads]).toEqual([HOST, OTHER]);
});

test("a host that missed the command gets no terminal to remove token files: a retire and a migrate do not wait for it", async () => {
  jest.useRealTimers();
  const s = tokenStore(leadTokensFile(dir)), went: string[] = [], mint = (): void => { for (const [agentId, serverId] of [["11111111-2222-4333-8444-555555555555", HOST], ["66666666-7777-4888-8999-aaaaaaaaaaaa", OTHER]] as const) s.mint({ mission: "p/far", agentId, serverId, name: serverId.slice(4) }); };
  const term = async (sid: string) => { went.push(sid); return { run: async () => ({ code: 0, out: "mission-shim-ok" }), close: async () => {} }; };
  const h = hostLeads({} as Host, dir, join(dir, "none.json"), undefined, undefined, term as never, undefined, new Set([HOST]));
  mint();
  expect(await h.revokeLeads?.("p/far")).toBe(2);
  expect(went).toEqual([OTHER]);
  for (const [serverId, asks] of [[HOST, []], [OTHER, [OTHER]]] as const) {
    mint(); went.length = 0;
    s.hold((l) => l.mission === "p/far");
    expect(await h.dropHeld?.("p/far", { mission: "p/far", agentId: "11111111-2222-4333-8444-555555555555", serverId, name: serverId.slice(4) } as never)).toBe(2);
    expect(went).toEqual([...asks]);
  }
});
