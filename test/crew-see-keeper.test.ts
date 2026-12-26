// The controller's look at the agents of its missions (server/crew-see.ts), on made-up daemons: what it writes, when it tells the
// lead, and that it ends nothing by itself.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runCli } from "../server/core/cli.ts";
import { loadConfig } from "../server/core/config.ts";
import { tryFlock } from "../server/core/lock.ts";
import type { PaseoPort } from "../server/core/port.ts";
import { keepCrew } from "../server/crew-see.ts";
import { leadTokensFile, tokenStore } from "../server/lead-tokens.ts";
import type { Place } from "../shared/crew.ts";
import type { Seen } from "../shared/crew-see.ts";
import { type FakeAgent, fakePort, type FakeState, loadState } from "./fake-paseo.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
type At = "home" | "srv";
const KEY = "proj/one", T = "2026-12-25T09:00:00.000Z";
const id = (c: string): string => `${c.repeat(8)}-${c.repeat(4)}-4${c.repeat(3)}-8${c.repeat(3)}-${c.repeat(12)}`;
const LEAD = id("a"), D1 = id("b"), X = id("d"), Y = id("e"), Z = id("f");
type More = Partial<FakeAgent>;
const agent = (i: string, more: More = {}): FakeAgent => ({ id: i, title: null, status: "running", labels: {}, metadata: {}, workspaceId: "w", cwd: "/w", createdAt: T, background: false, archivedAt: null, ...more });
const mine = { project: "proj", mission: "one" }, tag = (role: string, more: object = {}) => ({ mission: { key: KEY, project: "proj", slug: "one", role, by: LEAD, ...more } });
const child = (i: string, of: string, more: More = {}): FakeAgent => agent(i, { ...more, labels: { "paseo.parent-agent-id": of, ...more.labels } });
const doer = (i: string, more: More = {}): FakeAgent => child(i, LEAD, { metadata: tag("doer", { place: true }), ...more, labels: { ...mine, role: "doer" } });
const place = (i: string, more: Partial<Place> = {}): Place => ({ request: "r" + i, agentId: i, state: "live", serverId: "", workspaceId: "w", dir: "", branch: "", reason: "", how: "start", by: LEAD, at: T, ...more });

/** One machine and one linked host, with a mission that has a lead at home and one doer with a place. */
function world(more: FakeAgent[] = [], there: FakeAgent[] = [], places: Place[] | null = [place(D1)]) {
  const dir = mkdtempSync(join(tmpdir(), "crew-keeper-"));
  roots.push(dir);
  const proj = join(dir, "proj"), ledgers = join(dir, "ledgers"), files = { home: join(dir, "home.json"), srv: join(dir, "srv.json") };
  for (const d of [join(proj, "docs", "handoff"), join(ledgers, "proj"), join(dir, "ph", "agents", "w")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { proj }, ledgerDir: ledgers, paseoHome: join(dir, "ph"), worktrees: { proj: false } }));
  const cfg = loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "config.json") });
  const state = (agents: FakeAgent[]): FakeState => ({ agents, workspaces: [], schedules: [], seq: 0, calls: [] });
  writeFileSync(files.home, JSON.stringify(state([agent(LEAD, { status: "idle", labels: { ...mine, role: "lead", gen: "1" }, metadata: tag("lead") }), doer(D1), ...more])));
  writeFileSync(files.srv, JSON.stringify(state(there)));
  const book = (s: string) => join(ledgers, "proj", ".one." + s);
  if (places) writeFileSync(book("crew"), JSON.stringify({ version: 1, mission: KEY, places }) + "\n");
  writeFileSync(join(ledgers, "proj", "one.jsonl"), JSON.stringify({ t: T, by: "human", stream: "-", kind: "step", text: "start" }) + "\n" + JSON.stringify({ t: T, by: "lead", kind: "leg", leg: "build", state: "now", text: "the first leg" }) + "\n");
  const w = {
    dir, ledgers, cfg, files, said: [] as string[], got: new Set<string>(), now: Date.parse(T), listed: true, down: "", over: { home: {}, srv: {} } as Record<At, Partial<PaseoPort>>,
    port: (at: At): PaseoPort => ({ ...fakePort(files[at], w.now), cancelAgent: async (i) => { w.set(at, (s) => { s.calls.push({ op: "cancel", id: i }); }); }, messageSeen: async (_, i) => w.got.has(i), ...w.over[at] }),
    ports: async () => ({ listed: w.listed, names: { srv: "hosta" }, close: async () => {}, ports: [{ name: "home", id: "home", port: w.port("home") }, w.down ? { name: "hosta", error: w.down } : { name: "hosta", id: "srv", port: w.port("srv") }] }),
    keeper: () => keepCrew({ cfg: () => cfg, ports: w.ports, say: (l) => w.said.push(l), now: () => w.now, everyMs: 0, readMs: 50 }),
    /** a look of a controller that has just started */
    look: async () => { w.now += 60_000; await w.keeper().look(); },
    book,
    seen: (): Seen | null => (existsSync(book("strays")) ? JSON.parse(readFileSync(book("strays"), "utf8")) : null),
    places: (): Place[] => JSON.parse(readFileSync(book("crew"), "utf8")).places,
    strays: () => w.seen()?.strays.map((s) => s.id) ?? [],
    calls: (at: At) => loadState(files[at]).calls,
    notes: () => (["home", "srv"] as const).flatMap((at) => w.calls(at)).filter((c) => c.op === "send"),
    set: (at: At, f: (s: FakeState) => void) => { const s = loadState(files[at]); f(s); writeFileSync(files[at], JSON.stringify(s)); },
    cli: async (...argv: string[]) => (await runCli(argv, { cfg, agentId: "", tty: true, cwd: proj, now: () => w.now, paseo: async () => w.port("home"), check: async () => ({ rc: 0, out: "" }) })).stdout,
  };
  return w;
}

test("the agents with no place on every daemon come to the file, to road and once to the lead; a restart says nothing more and nothing is ended", async () => {
  const w = world([child(X, LEAD, { title: "fix the build" }), agent("beat", { labels: { role: "heartbeat", account: "a", owner: "o" } }), agent("mine"), agent("old", { labels: { ...mine, role: "retired" }, metadata: tag("lead") }), child("rest", LEAD, { status: "closed" })], [child(Y, D1)]);
  await w.look();
  expect(w.seen()).toMatchObject({ hosts: { srv: "hosta" }, lost: [], doers: [{ id: D1, host: "" }], strays: [{ id: X, host: "", title: "fix the build", by: LEAD, told: true }, { id: Y, host: "srv", by: D1, told: true }], chats: [], note: null });
  expect(w.notes()).toHaveLength(1);
  expect(w.notes()[0]).toMatchObject({ to: LEAD, steer: false, from: "", text: expect.stringContaining('2 agents work for proj/one without a place: ddddddd "fix the build" on home; eeeeeee on hosta.') });
  const road = await w.cli("road", KEY);
  expect(road).toContain('not registered: ddddddd running, home, "fix the build", made by aaaaaaa');
  expect(road).toContain("not registered: eeeeeee running, hosta, made by bbbbbbb");
  await w.look();
  await w.look();
  // a new one: the message names only it
  w.set("home", (s) => { s.agents.push(child(Z, X)); });
  await w.look();
  await w.look();
  expect(w.notes().map((n) => [X, Y, Z].map((i) => n.text.includes(i.slice(0, 7))))).toEqual([[true, true, false], [false, false, true]]);
  expect([...w.calls("home"), ...w.calls("srv")].filter((c) => c.op !== "send")).toEqual([]);
  // gone from the list: gone from the file, and with it the file of a mission with nothing to show
  for (const at of ["home", "srv"] as const) w.set(at, (s) => { for (const a of s.agents) if ([X, Y, Z].includes(a.id)) a.archivedAt = T; });
  await w.look();
  expect(w.seen()).toBeNull();
});

test("the word to the lead has its id on disk before it goes: a lost answer, or a controller that ends there, sends it once", async () => {
  const w = world([child(X, LEAD)]), real = w.port("home").send;
  let before: Seen | null = null;
  const lose = (came: boolean) => { w.over.home = { send: async (to, text, how) => { before = w.seen(); if (came) { w.got.add(how.messageId!); await real(to, text, how); } throw new Error("the connection closed"); } }; };
  lose(false);
  await w.look();
  const note = before!.note!;
  expect([note.ids, w.notes().length, w.seen()!.note]).toEqual([[X], 0, note]);
  lose(true);
  await w.look();
  expect(w.notes().map((n) => n.messageId)).toEqual([note.id]);
  w.over.home = {};
  await w.look();
  expect([w.notes().length, w.seen()!.note, w.seen()!.strays[0]!.told]).toEqual([1, null, true]);
  // a daemon that takes the call and says it was not delivered
  const v = world([child(X, LEAD)]);
  v.over.home = { send: async () => ({ deliveryStatus: "failed" }) as never };
  await v.look();
  expect(v.seen()!.strays[0]!.told).toBe(false);
  v.over.home = {};
  await v.look();
  expect(v.notes()).toHaveLength(1);
});

test("a host that does not answer: its strays and doers stay as they were, status says so, and the lead hears nothing twice", async () => {
  const w = world([], [child(X, LEAD), doer(Z)], [place(D1), place(Z, { serverId: "srv" })]);
  await w.look();
  expect([w.strays(), w.notes().length]).toEqual([[X], 1]);
  for (const how of ["offline", "slow"]) {
    if (how === "offline") w.down = "no route"; else { w.down = ""; w.over.srv = { agents: () => new Promise(() => {}) }; }
    await w.look();
    expect([w.strays(), w.seen()!.lost, w.seen()!.doers.map((d) => d.id), w.places().length]).toEqual([[X], ["srv"], [D1, Z], 2]);
    const road = await w.cli("road", KEY);
    expect(road).toContain("fffffff host hosta lost");
    expect(road).toContain("not registered: ddddddd host hosta lost, made by aaaaaaa");
  }
  // no list of the hosts, or no answer of Mission's own daemon: nothing is judged
  const kept = readFileSync(w.book("strays"), "utf8");
  w.listed = false;
  await w.look();
  w.listed = true;
  w.over.home = { agents: async () => { throw new Error("down"); } };
  await w.look();
  expect(readFileSync(w.book("strays"), "utf8")).toBe(kept);
  w.over = { home: {}, srv: {} };
  await w.look();
  expect([w.strays(), w.seen()!.lost, w.notes().length]).toEqual([[X], [], 1]);
});

test("a command that works on the mission now: the look leaves it alone, and the next one does it", async () => {
  const w = world([child(X, LEAD)]), free = await tryFlock(join(w.ledgers, "proj", ".one.lock"), 0);
  if (free === "busy") throw new Error("busy");
  await w.look();
  expect([w.seen(), w.notes()]).toEqual([null, []]);
  await free();
  await w.look();
  expect([w.strays(), w.notes().length]).toEqual([[X], 1]);
});

test("a doer stopped between the list and the lock is no stray", async () => {
  const w = world([child(X, LEAD)], [], [place(D1), place(Z)]);
  w.set("home", (s) => { s.agents.push(doer(Z)); });
  const real = w.port("home").agents;
  let reads = 0;
  w.over.home = { agents: async (v) => { const all = await real(v); if (++reads === 1) { w.set("home", (s) => { s.agents.find((a) => a.id === Z)!.archivedAt = T; }); writeFileSync(w.book("crew"), JSON.stringify({ version: 1, mission: KEY, places: [place(D1)] })); } return all; } };
  await w.look();
  expect([w.strays(), reads]).toEqual([[X], 2]);
  expect(w.notes()[0].text).not.toContain("fffffff");
});

test("one the lead closed while its host was away is ended when the host answers; no other one is", async () => {
  const w = world([child(Y, LEAD)], [child(X, LEAD)]);
  await w.look();
  w.down = "no route";
  await w.look();
  const x = w.seen()!;
  writeFileSync(w.book("strays"), JSON.stringify({ version: 1, mission: KEY, ...x, strays: x.strays.map((s) => (s.id === X ? { ...s, end: { by: LEAD, why: "not needed", at: T } } : s)) }));
  await w.look();
  expect(w.calls("srv")).toEqual([]);
  expect(await w.cli("road", KEY)).toContain("ddddddd host hosta lost, made by aaaaaaa, to be closed when its host answers");
  w.down = "";
  // its archive fails once: asked again at the next look
  w.over.srv = { archiveAgent: async () => { throw new Error("busy"); } };
  await w.look();
  expect(w.strays()).toEqual([Y, X]);
  w.over.srv = {};
  await w.look();
  expect(w.calls("srv").map((c) => [c.op, c.id, c.labels?.role])).toEqual([["cancel", X, undefined], ["cancel", X, undefined], ["archive", X, undefined], ["update", X, "retired"]]);
  expect(w.calls("home").filter((c) => c.op !== "send")).toEqual([]);
  expect(w.strays()).toEqual([Y]);
  expect(w.said.filter((l) => l.includes("is closed"))).toEqual(["crew: proj/one: ddddddd is closed, as asked at " + T + ": not needed"]);
});

test("the end of one that Paseo has at rest and has not loaded goes on to the archive; one that runs or that Paseo no longer lists does not", async () => {
  for (const [status, ops, left] of [["idle", ["archive", "update"], []], ["error", ["archive", "update"], []], ["running", [], [X]], ["gone", [], [X]]] as const) {
    const w = world([], [child(X, LEAD)]);
    await w.look();
    const x = w.seen()!;
    writeFileSync(w.book("strays"), JSON.stringify({ version: 1, mission: KEY, ...x, strays: x.strays.map((s) => ({ ...s, end: { by: LEAD, why: "not needed", at: T } })) }));
    // Paseo started again: it lists the agent from its record and has no session of it
    w.over.srv = { cancelAgent: async (i) => {
      w.set("srv", (s) => { if (status === "gone") s.agents = []; else s.agents[0]!.status = status; });
      throw new Error(`Agent ${i} not found`);
    } };
    await w.look();
    expect([status, w.calls("srv").map((c) => c.op), w.strays()]).toEqual([status, [...ops], [...left]]);
    expect(w.said.at(-1)).toBe(left.length === 0 ? `crew: proj/one: ddddddd is closed, as asked at ${T}: not needed` : `crew: proj/one: ddddddd was not closed: Agent ${X} not found`);
  }
});

test("a doer that an older command started beside the file gets its place; with no file all doers of that time hold one", async () => {
  const theirs = child(Z, LEAD, { metadata: tag("doer"), labels: { ...mine, role: "doer" } }), w = world([theirs]);
  await w.look();
  expect([w.places().map((p) => [p.agentId, p.how]), w.strays()]).toEqual([[[D1, "start"], [Z, "old"]], []]);
  const v = world([theirs], [], null);
  await v.look();
  expect([v.strays(), v.seen()!.doers.map((d) => d.id), existsSync(v.book("crew"))]).toEqual([[], [D1, Z], false]);
  expect(await v.cli("road", KEY)).toContain("doers 2 of 5: bbbbbbb running, home · fffffff running, home");
});

test("places that do not read: the mission is not judged, its file stays, and it is said once", async () => {
  const w = world([child(X, LEAD)]);
  await w.look();
  const kept = readFileSync(w.book("strays"), "utf8"), good = readFileSync(w.book("crew"), "utf8"), k = w.keeper();
  writeFileSync(w.book("crew"), "{");
  await k.look();
  await k.look();
  // as with no file: its doers of that time hold a place, and nothing is written to it
  expect(readFileSync(w.book("crew"), "utf8")).toBe("{");
  expect([w.strays(), w.notes().length]).toEqual([[X], 1]);
  writeFileSync(w.book("crew"), good);
  await k.look();
  expect([JSON.parse(kept).strays, w.notes().length]).toEqual([w.seen()!.strays, 1]);
});

test("the lead that hears is the mission's one lead: none while it moves; on its own host when it runs there", async () => {
  const w = world([child(X, LEAD)]), file = leadTokensFile(w.ledgers), far = id("c");
  tokenStore(file).mint({ agentId: far, mission: KEY, serverId: "srv", name: "hosta" });
  tokenStore(file).hold((l) => l.mission === KEY);
  await w.look();
  expect([w.strays(), w.notes()]).toEqual([[X], []]);
  rmSync(file);
  tokenStore(file).mint({ agentId: far, mission: KEY, serverId: "srv", name: "hosta" });
  w.set("srv", (s) => { s.agents.push(agent(far, { labels: { ...mine, role: "lead" }, metadata: tag("lead") })); });
  await w.look();
  expect([w.notes().map((n) => n.to), w.calls("srv").length]).toEqual([[far], 1]);
  // two tokens for the one mission: which lead is the right one is not known
  tokenStore(file).mint({ agentId: id("9"), mission: KEY, serverId: "srv", name: "hosta" });
  w.set("srv", (s) => { s.agents.push(child(Z, far)); });
  await w.look();
  expect([w.strays().includes(Z), w.calls("srv").length]).toEqual([true, 1]);
  // two leads listed at home and no token: nobody is told until one is left
  const v = world([child(X, LEAD), agent(far, { labels: { ...mine, role: "lead" }, metadata: tag("lead") })]);
  const k = v.keeper();
  await k.look();
  await k.look();
  expect([v.strays(), v.notes()]).toEqual([[X], []]);
  expect(v.said.filter((l) => l.includes("leads"))).toEqual(["crew: proj/one has 2 leads (aaaaaaa, ccccccc): nobody hears of its agents with no place until one is left"]);
});

test("a helper that calls itself a lead of its mission is a stray, and the lead hears of it and of the others", async () => {
  const w = world([child(X, LEAD), child(Y, LEAD, { labels: { ...mine, role: "lead" } })]);
  await w.look();
  expect([w.strays(), w.notes().map((n) => n.to)]).toEqual([[X, Y], [LEAD]]);
  expect(w.said.filter((l) => l.includes("leads"))).toEqual([]);
});

test("a call that gets no answer holds the lock for one wait: the rest of that host is left for the next look, and the word goes once", async () => {
  const w = world([child(X, LEAD), child(Y, LEAD)]), never = () => new Promise<never>(() => {}), free = async (): Promise<void> => { const f = await tryFlock(join(w.ledgers, "proj", ".one.lock"), 0); expect(f).not.toBe("busy"); if (f !== "busy") await f(); };
  let sends = 0, asks = 0;
  w.over.home = { send: () => { sends++; return never(); } };
  await w.look();
  await free();
  const note = w.seen()!.note!;
  expect([sends, note.ids]).toEqual([1, [X, Y]]);
  // it came after all, and the daemon does not say so: nothing is sent on a guess
  w.over.home = { send: () => { sends++; return never(); }, messageSeen: () => { asks++; return never(); } };
  await w.look();
  await free();
  expect([sends, asks, w.seen()!.note!.id]).toEqual([1, 1, note.id]);
  w.got.add(note.id);
  w.over.home = {};
  await w.look();
  expect([w.notes(), w.seen()!.note, w.seen()!.strays.map((s) => s.told)]).toEqual([[], null, [true, true]]);
  // two to end on a host that hangs: one wait, and both are asked again later
  const end = { by: LEAD, why: "not needed", at: T };
  const close = () => { const x = w.seen()!; writeFileSync(w.book("strays"), JSON.stringify({ version: 1, mission: KEY, ...x, strays: x.strays.map((s) => ({ ...s, end })) })); };
  close();
  for (const op of ["cancelAgent", "archiveAgent"] as const) {
    let n = 0;
    w.over.home = { [op]: () => { n++; return never(); } };
    await w.look();
    await free();
    expect([op, n, w.strays()]).toEqual([op, 1, [X, Y]]);
  }
  w.over.home = {};
  await w.look();
  expect(w.seen()).toBeNull();
});

for (const first of [false, true]) test("a lead whose daemon never answers a send keeps no other mission of that daemon waiting: the other one is listed " + (first ? "before" : "after") + " it", async () => {
  const w = world([child(X, LEAD)]), L2 = id("7"), two = { project: "proj", mission: "two" }, book = join(w.ledgers, "proj", ".two.strays");
  writeFileSync(join(w.ledgers, "proj", "two.jsonl"), JSON.stringify({ t: T, by: "human", stream: "-", kind: "step", text: "start" }) + "\n");
  w.set("home", (s) => { const l2 = agent(L2, { status: "idle", labels: { ...two, role: "lead" }, metadata: { mission: { key: "proj/two", role: "lead" } } }); s.agents = first ? [l2, ...s.agents, child(Y, L2)] : [...s.agents, l2, child(Y, L2)]; });
  const real = w.port("home").send;
  w.over.home = { send: (to, ...rest) => (to === LEAD ? new Promise(() => {}) : real(to, ...rest)) };
  const k = w.keeper(), told = () => (JSON.parse(readFileSync(book, "utf8")) as Seen).strays.map((s) => [s.id, s.told]);
  w.now += 60_000; await k.look();
  expect(told()).toEqual([[Y, true]]);
  w.set("home", (s) => { s.agents.push(child(Z, L2)); });
  w.now += 60_000; await k.look();
  expect([told(), w.notes().map((n) => n.to)]).toEqual([[[Y, true], [Z, true]], [L2, L2]]);
  // the log names the mission whose lead did not answer, no other
  expect(w.said.filter((l) => l.includes("no answer in time"))).toEqual(["crew: proj/one: no answer in time"]);
});

test("how long a look can take: one wait for the lists, and one for each mission whose lead does not answer; no lock is held after it", async () => {
  // readMs is 50 here and 20 s in the controller: with three such leads a look ends within 4 waits, there 80 s
  const w = world([child(X, LEAD)]), more = ["two", "three"];
  for (const [i, s] of more.entries()) {
    writeFileSync(join(w.ledgers, "proj", s + ".jsonl"), JSON.stringify({ t: T, by: "human", stream: "-", kind: "step", text: "start" }) + "\n");
    w.set("home", (x) => { x.agents.push(agent(id(String(i + 1)), { status: "idle", labels: { project: "proj", mission: s, role: "lead" }, metadata: { mission: { key: "proj/" + s, role: "lead" } } }), child(id(String(i + 3)), id(String(i + 1)))); });
  }
  let calls = 0;
  const never = () => { calls++; return new Promise<never>(() => {}); };
  w.over.home = { send: never };
  // a host whose list never answers is the first wait
  w.over.srv = { agents: never };
  const at = performance.now();
  await w.look();
  const took = performance.now() - at;
  expect(calls).toBe(4);
  expect(took).toBeGreaterThan(4 * 45);
  expect(took).toBeLessThan(4 * 50 + 400);
  for (const s of ["one", ...more]) { const free = await tryFlock(join(w.ledgers, "proj", `.${s}.lock`), 0); expect(free).not.toBe("busy"); if (free !== "busy") await free(); }
});

test("a list that waits under the lock leaves that daemon alone for the rest of the look", async () => {
  const w = world([child(X, LEAD)]), real = w.port("home").agents;
  writeFileSync(join(w.ledgers, "proj", "two.jsonl"), JSON.stringify({ t: T, by: "human", stream: "-", kind: "step", text: "start" }) + "\n");
  w.set("home", (s) => { s.agents.push(agent(id("7"), { status: "idle", labels: { project: "proj", mission: "two", role: "lead" }, metadata: { mission: { key: "proj/two", role: "lead" } } }), child(Y, id("7"))); });
  let n = 0;
  w.over.home = { agents: (v) => (++n === 1 ? real(v) : new Promise(() => {})) };
  await w.look();
  expect([n, w.notes()]).toEqual([2, []]);
});

test("a look that saw the same writes nothing, but that the time of the look does not get old; a word that nobody needs any more goes", async () => {
  const w = world([], [child(X, LEAD)]);
  await w.look();
  w.down = "no route";
  await w.look();
  const at = new Set<string>(), first = readFileSync(w.book("strays"), "utf8");
  await w.look();
  expect(readFileSync(w.book("strays"), "utf8")).toBe(first);
  for (let i = 0; i < 20; i++) { await w.look(); at.add(w.seen()!.at); expect(await w.cli("road", KEY)).not.toContain("has not looked since"); }
  expect(at.size).toBeLessThan(7);
  // the lead ended before it heard of a stray: the word stays while the stray is there, and goes with it
  const v = world([child(X, LEAD)]);
  v.over.home = { send: async () => { throw new Error("closed"); } };
  await v.look();
  v.over.home = {};
  v.set("home", (s) => { s.agents.find((a) => a.id === LEAD)!.archivedAt = T; });
  await v.look();
  const kept = v.seen()!;
  await v.look();
  expect([kept.note?.ids, v.seen()!.at]).toEqual([[X], kept.at]);
  v.set("home", (s) => { s.agents.find((a) => a.id === X)!.archivedAt = T; });
  await v.look();
  expect(v.seen()).toBeNull();
});

test("the reviewer: the look writes how it is, for status and road, and tells the lead nothing; after a retired one the line goes", async () => {
  const w = world([], [child(Y, LEAD, { metadata: tag("reviewer", { place: true }), labels: { ...mine, role: "reviewer" } })]), file = w.book("reviewer");
  writeFileSync(file, JSON.stringify({ version: 1, mission: KEY, places: [place(Y, { serverId: "srv", dir: "/r", branch: "one-br-r" })] }) + "\n");
  await w.look();
  expect([w.seen()?.reviewer, w.strays(), w.notes()]).toEqual([[{ id: Y, host: "srv", state: "running" }], [], []]);
  for (const cmd of ["status", "road"]) expect(await w.cli(cmd, KEY)).toContain("reviewer: eeeeeee running, hosta\n");
  w.down = "no answer";
  await w.look();
  expect(await w.cli("road", KEY)).toContain("reviewer: eeeeeee host hosta lost");
  w.down = "";
  writeFileSync(file, JSON.stringify({ version: 1, mission: KEY, places: [] }) + "\n");
  w.set("srv", (s) => { s.agents[0]!.archivedAt = T; });
  await w.look();
  expect([w.seen(), (await w.cli("road", KEY)).includes("reviewer")]).toEqual([null, false]);
  // no file, but an agent that Mission started as one: it is known by its tag, and is no stray
  rmSync(file);
  w.set("srv", (s) => { s.agents[0]!.archivedAt = null; });
  await w.look();
  expect([w.seen()?.reviewer?.map((x) => x.id), w.strays()]).toEqual([[Y], []]);
});
