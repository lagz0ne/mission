// Who works for a mission without a place, and what status and road say of its agents (shared/crew-see.ts).
import { expect, test } from "bun:test";

import { farReviewer, holders, leadsIn, type Place, placedDoer, placeSays, reviewerLost, reviewersBy } from "../shared/crew.ts";
import { crewLines, cutAdopt, type Held, judged, nothingSeen, type Row, sameSeen, seenBook, seenNow, type Sight, sightOf, strayNotice } from "../shared/crew-see.ts";
import type { LaunchStore } from "../shared/home-launch.ts";

const KEY = "app/one", T = "2026-12-25T10:00:00.000Z", NOW = Date.parse(T);
const id = (c: string): string => `${c.repeat(8)}-${c.repeat(4)}-4${c.repeat(3)}-8${c.repeat(3)}-${c.repeat(12)}`;
const LEAD = id("a"), D1 = id("b"), D2 = id("c"), X = id("d"), Y = id("e"), Z = id("f");
const row = (i: string, more: Partial<Row> = {}): Row => ({ id: i, workspaceId: "w", createdAt: T, title: null, status: "idle", host: "", labels: {}, metadata: {}, ...more });
const lead = (more: Partial<Row> = {}): Row => row(LEAD, { labels: { role: "lead", project: "app", mission: "one" }, ...more });
const child = (i: string, of: string, more: Partial<Row> = {}): Row => row(i, { status: "running", ...more, labels: { "paseo.parent-agent-id": of, ...more.labels } });
const doer = (i: string, more: Partial<Row> = {}): Row => row(i, { labels: { role: "doer", project: "app", mission: "one", "paseo.parent-agent-id": LEAD }, metadata: { mission: { key: KEY, role: "doer", by: LEAD, place: true } }, ...more });
const place = (i: string, more: Partial<Place> = {}): Place => ({ request: "r" + i, agentId: i, state: "live", serverId: "", workspaceId: "w", dir: "", branch: "", reason: "", how: "start", by: LEAD, at: T, ...more });
const held = (more: Partial<Held> = {}): Held => ({ places: [place(D1)], reviewer: [], named: [], also: [], leads: [LEAD], ...more });
const see = (rows: Row[], h: Held = held(), before = new Map<string, string>()): Sight => sightOf(rows, new Map([[KEY, h]]), before).get(KEY)!;
const strays = (rows: Row[], h?: Held, before?: Map<string, string>): string[] => see(rows, h, before).strays.map((s) => s.row.id);
const has = (x: Sight): string[][] => [x.doers.map((a) => a.id), x.strays.map((s) => s.row.id), x.chats.map((a) => a.id)];

test("an agent with no place is a stray when its labels name the mission or its parents lead to it, over hosts too", () => {
  const base = [lead(), doer(D1)];
  expect(strays([...base, child(X, LEAD)])).toEqual([X]);
  expect(strays([...base, child(X, D1, { host: "srv" })])).toEqual([X]);
  // by its labels alone: also when it calls itself a doer, or has the tag of a start that was given up
  expect(strays([...base, row(X, { status: "running", labels: { project: "app", mission: "one" } })])).toEqual([X]);
  expect(strays([...base, doer(X, { status: "running" })])).toEqual([X]);
  expect(strays([...base, row(X, { status: "running", metadata: { mission: { key: KEY, role: "doer" } } })])).toEqual([X]);
  // a child of a stray is one as well; eight steps up, not nine
  expect(strays([...base, child(X, LEAD), child(Y, X)])).toEqual([X, Y]);
  const chain = Array.from({ length: 10 }, (_, i) => child("n" + i, i === 0 ? LEAD : "n" + (i - 1)));
  expect(strays([...base, ...chain])).toEqual(chain.slice(0, 8).map((a) => a.id));
  // parents in a ring
  expect(strays([...base, child(X, Y), child(Y, X)])).toEqual([]);
});

test("heartbeats, retired agents, leads, the human's own chats, a project's chat and what it starts, and other controllers' agents are no strays", () => {
  const rows = [lead(), doer(D1), row(X, { status: "running", labels: { role: "heartbeat", account: "a", owner: "o" } }), row(Y, { status: "running", labels: { role: "retired", project: "app", mission: "one" } }), row(Z), row("own", { status: "running", labels: { project: "app", mission: "elsewhere" } }),
    row("chat", { labels: { role: "lead", project: "app", mission: "reporter" } }), child("ofchat", "chat"), child("lead2", LEAD, { labels: { role: "lead", project: "app", mission: "two" } }), child("lost", "nobody"),
    // its own word goes before its parent's, also for a mission that has no ledger here
    child("away", LEAD, { labels: { project: "app", mission: "elsewhere" } })];
  expect(has(see(rows))).toEqual([[D1], [], []]);
  // the nearest word wins: a child of this lead that says it is of another mission here is that one's
  const two = sightOf([lead(), child(X, LEAD, { labels: { project: "app", mission: "two" } })], new Map([[KEY, held()], ["app/two", held({ places: null, leads: [] })]]));
  expect([has(two.get(KEY)!)[1], has(two.get("app/two")!)[1]]).toEqual([[], [X]]);
});

test("a chat that a lead started for the human is counted, not hidden, also with the mission's labels; one with a birth tag of the mission is a stray", () => {
  const both = { for: "human", project: "app", mission: "one" }, chats = [child(X, LEAD, { labels: { for: "human" } }), child(Y, LEAD, { labels: both }), row(Z, { labels: { for: "human" } })];
  const rows = [lead(), doer(D1), ...chats, child("born", LEAD, { labels: both, metadata: { mission: { key: KEY, role: "doer" } } })];
  expect(has(see(rows))).toEqual([[D1], ["born"], [X, Y]]);
  expect([Y, "born"].map((i) => judged(rows, KEY, held(), i, []))).toEqual(["chat", "stray"]);
  // what it starts is the human's too, but for one that names the mission; a place goes before the label
  expect(has(see([...rows, child("kid", Y), child("says", Y, { labels: { project: "app", mission: "one" } })]))).toEqual([[D1], ["born", "says"], [X, Y, "kid"]]);
  expect(has(see([lead(), doer(D1, { labels: { ...both, role: "doer" }, metadata: {} }), child(X, D1)]))).toEqual([[D1], [X], []]);
});

test("a place comes from the birth tag, the page or an adopt; a doer's labels and who made it give none (crew-door)", () => {
  const bare = doer(D2, { metadata: {}, status: "running" }), rows = [lead(), doer(D1), bare];
  expect([placedDoer(doer(D1), KEY, []), placedDoer(bare, KEY, []), placedDoer(bare, KEY, [D2.slice(0, 7)]), placedDoer(bare, KEY, ["", D2.slice(0, 6)]), placedDoer(doer(D1), "app/two", [])]).toEqual([true, false, true, false, false]);
  expect(holders(rows, KEY, []).map((a) => a.id)).toEqual([D1]);
  // no file; and a place that an older start gave for the labels alone: a stray both times. The page gives it a place
  for (const places of [null, [place(D1), place(D2, { how: "old" })]]) {
    expect(has(see(rows, held({ places })))).toEqual([[D1], [D2], []]);
    expect(has(see(rows, held({ places, named: [D2.slice(0, 8)] })))).toEqual([[D1, D2], [], []]);
  }
  // an adopt wrote its place and was cut before the tag: it keeps the place
  expect(has(see(rows, held({ places: [place(D1), place(D2, { how: "adopt" })] })))).toEqual([[D1, D2], [], []]);
});

test("the word on a write by place: with the file lost the doers go on, but not one that was seen without a place", () => {
  const no = (i: string, others: string): string => `${KEY} gave agent ${i.slice(0, 7)} no place: it writes nothing here. Its doers: ${others}. Ask the lead`, look = { strays: [{ id: X }], doers: [{ id: D1 }], reviewer: [{ id: Y }] };
  expect([placeSays([place(D1)], D1, KEY), placeSays([place(D1)], D2, KEY), placeSays([], D2, KEY)]).toEqual(["", no(D2, "bbbbbbb"), no(D2, "none")]);
  for (const lost of ["gone", "bad"] as const) {
    expect([placeSays(lost, D1, KEY), placeSays(lost, D1, KEY, look), placeSays(lost, D2, KEY, look)]).toEqual(["", "", ""]);
    expect([placeSays(lost, X, KEY, look), placeSays(lost, Y, KEY, look)]).toEqual([no(X, "bbbbbbb"), no(Y, "bbbbbbb")]);
  }
  // a place for labels alone holds no more once it was seen; one from a start or an adopt does, whatever an old look says
  expect([placeSays([place(D1), place(X, { how: "old" })], X, KEY, look), placeSays([place(X, { how: "old" })], X, KEY)]).toEqual([no(X, "bbbbbbb"), ""]);
  for (const how of ["start", "adopt"] as const) expect(placeSays([place(X, { how })], X, KEY, look)).toBe("");
});

test("who holds a place: by the file; with no file the doers of before it, by tag or the page; a grant; the first doer while it is made", () => {
  const rows = [lead(), doer(D1), doer(D2)];
  expect(has(see(rows))).toEqual([[D1], [D2], []]);
  expect(has(see(rows, held({ places: null })))).toEqual([[D1, D2], [], []]);
  expect(has(see([lead(), row(D1, { status: "running" })], held({ places: null, named: [D1.slice(0, 8)] })))).toEqual([[D1], [], []]);
  expect(has(see(rows, held({ also: [D2] })))).toEqual([[D1, D2], [], []]);
  // an older command's doer, beside the file: its tag names no place, and its lead made it
  const theirs = doer(D2, { metadata: { mission: { key: KEY, role: "doer", by: LEAD } } });
  expect(has(see([lead(), doer(D1), theirs]))).toEqual([[D1, D2], [], []]);
});

test("one at rest is no stray by itself; one that was seen stays one, also when its parent is gone", () => {
  const rest = child(X, LEAD, { status: "closed" }), was = new Map([[X, KEY]]);
  expect(strays([lead(), rest])).toEqual([]);
  expect(strays([lead(), rest], undefined, was)).toEqual([X]);
  expect(strays([lead(), child(X, D2)], undefined, was)).toEqual([X]);
  expect(strays([lead(), child(X, D2)])).toEqual([]);
});

test("the next look keeps what the lead heard, what was closed, and what is on a host that did not answer", () => {
  const first = seenNow(null, see([lead(), doer(D1), child(X, LEAD), child(Y, LEAD, { host: "srv", title: 'say "hi"\n\x1b[2J there, a very long title that goes on and on' })]), { srv: "hosta" }, [], T);
  expect(first.strays.map((s) => [s.title, s.by, s.told])).toEqual([["", LEAD, false], ["say 'hi' [2J there, a very long title t…", LEAD, false]]);
  const told = { ...first, strays: first.strays.map((s) => ({ ...s, told: true, ...(s.id === Y ? { end: { by: "human", why: "done", at: T } } : {}) })) };
  const lost = seenNow(told, see([lead(), doer(D1), child(X, LEAD)]), {}, ["srv"], T);
  expect(lost.strays.map((s) => [s.id, s.told, s.end?.why])).toEqual([[X, true, undefined], [Y, true, "done"]]);
  // its host is back without it
  expect(seenNow(lost, see([lead(), doer(D1), child(X, LEAD)]), { srv: "hosta" }, [], T).strays.map((s) => s.id)).toEqual([X]);
  // that host does not answer, and the agent has a place here now
  expect(seenNow(told, see([lead(), doer(D1), doer(Y)], held({ places: [place(D1), place(Y)] })), {}, ["srv"], T).strays.map((s) => s.id)).toEqual([]);
  // it got a place meanwhile
  expect(seenNow(told, see([lead(), doer(D1), child(X, LEAD)], held({ places: [place(D1), place(X)] })), {}, [], T).strays.map((s) => s.id)).toEqual([]);
});

const MISSION = { p: "app", s: "one" };
const memory = (): LaunchStore & { files: Map<string, string> } => { const files = new Map<string, string>(); return { files, read: (p) => files.get(p) ?? null, create: (p, t) => void files.set(p, t), replace: (p, t) => void files.set(p, t), remove: (p) => void files.delete(p), time: () => null }; };
test("the file: what it says comes back; one that does not read, or is another mission's, is none", () => {
  const store = memory(), book = seenBook(store, "/l", MISSION), x = seenNow(null, see([lead(), doer(D1), child(X, LEAD)]), {}, [], T);
  expect(book.read()).toBeNull();
  book.save(x);
  expect(book.read()).toMatchObject({ strays: [{ id: X, told: false }], doers: [{ id: D1 }], note: null });
  book.out(X);
  expect(book.read()?.strays).toEqual([]);
  for (const bad of ["{", "null", '{"version":1,"mission":"app/two"}', store.files.get(book.file)!.replace('"strays":[]', '"strays":[{"id":1}]')]) { store.files.set(book.file, bad); expect(book.read()).toBeNull(); }
  book.drop(); book.drop();
  expect(store.files.size).toBe(0);
});

test("status and road say nothing of a mission with one doer and no stray, so they stay as they were", () => {
  const calm = seenNow(null, see([lead(), doer(D1)]), {}, [], T);
  expect(crewLines(KEY, [place(D1)], calm, NOW)).toEqual([]);
  expect(crewLines(KEY, null, null, NOW)).toEqual([]);
  expect(crewLines(KEY, [place(D1)], calm, NOW + 86_400_000)).toEqual([]);
  expect([nothingSeen(calm, [place(D1)]), nothingSeen(calm, [place(D1), place(D2)]), nothingSeen({ ...calm, lost: [""] }, [place(D1)])]).toEqual([true, false, false]);
});

test("the lines of a mission's agents, as the human said yes to them", () => {
  const places = [place(D1), place(D2, { serverId: "srv", branch: "m-app-d2" }), place(Z, { serverId: "gone", branch: "m-app-d3" })];
  const x = seenNow(null, see([lead(), doer(D1, { status: "running" }), doer(D2, { host: "srv" }), child(X, D2, { host: "srv", title: "builder tests" })], held({ places })), { srv: "hosta", gone: "hostb" }, ["gone"], T);
  const lines = [
    "doers 3 of 5: bbbbbbb running, home · ccccccc idle, hosta on m-app-d2 · fffffff host hostb lost, on m-app-d3",
    'not registered: ddddddd running, hosta, "builder tests", made by ccccccc',
    'adopt it: mission doer adopt app/one "<why>" --id ddddddd · or end it: mission doer close app/one "<why>" --id ddddddd',
  ];
  expect(crewLines(KEY, places, x, NOW)).toEqual(lines);
  expect(crewLines(KEY, places, x, NOW + 6 * 60_000)).toEqual([...lines, "agents as seen at 12-25 10:00 UTC: the controller has not looked since"]);
  // before the controller looked: the places alone
  expect(crewLines(KEY, places.slice(0, 2), null, NOW)).toEqual(["doers 2 of 5: bbbbbbb, home · ccccccc, srv on m-app-d2"]);
  // one lost host is enough; a place under way; a doer at rest
  expect(crewLines(KEY, [place(Z, { serverId: "gone" })], x, NOW)[0]).toBe("doers 1 of 5: fffffff host hostb lost");
  expect(crewLines(KEY, [place(D1), place(Y, { state: "making" })], { ...x, strays: [], doers: [{ id: D1, host: "", state: "closed" }] }, NOW)).toEqual(["doers 2 of 5: bbbbbbb at rest, home · eeeeeee starting, home"]);
  // adopted since the look: no stray any more, before the controller looks again
  expect(crewLines(KEY, [place(D1), place(X)], x, NOW).filter((l) => l.startsWith("not"))).toEqual([]);
});

test("a place that an older start gave for the labels alone holds no more: status says that its agent is not registered (crew-door)", () => {
  const bare = doer(X, { metadata: {}, status: "running" }), places = [place(D1), place(X, { how: "old" })], x = seenNow(null, see([lead(), doer(D1), bare], held({ places })), {}, [], T);
  expect(crewLines(KEY, places, x, NOW)).toEqual(["doers 1 of 5: bbbbbbb idle, home", "not registered: ddddddd running, home, made by aaaaaaa", 'adopt it: mission doer adopt app/one "<why>" --id ddddddd · or end it: mission doer close app/one "<why>" --id ddddddd']);
  // one with Mission's tag has its place, and so has one of an adopt, whatever an old look says
  const both = seenNow(null, see([lead(), doer(D1), doer(X)], held({ places })), {}, [], T);
  expect(crewLines(KEY, places, both, NOW)).toEqual(["doers 2 of 5: bbbbbbb idle, home · ddddddd idle, home"]);
  expect(crewLines(KEY, [place(D1), place(X, { how: "adopt" })], x, NOW)).toEqual(["doers 2 of 5: bbbbbbb idle, home · ddddddd, home"]);
});

test("many strays, chats, one that is to be closed, one at rest", () => {
  const base = seenNow(null, see([lead(), doer(D1), ...Array.from({ length: 12 }, (_, i) => child("abcdef" + String.fromCharCode(97 + i), LEAD)), child(X, LEAD, { labels: { for: "human" } })]), {}, [], T);
  const out = crewLines(KEY, [place(D1)], base, NOW);
  expect(out.filter((l) => l.startsWith("not registered: abcdef"))).toHaveLength(10);
  expect(out.slice(-3)).toEqual(["not registered: 2 more: abcdefk, abcdefl", 'adopt it: mission doer adopt app/one "<why>" --id <id> · or end it: mission doer close app/one "<why>" --id <id>', "chats for the human: 1 (ddddddd)"]);
  const one = seenNow(null, see([lead(), doer(D1), child(X, LEAD)]), {}, [], T);
  expect(crewLines(KEY, [place(D1)], { ...one, strays: [{ ...one.strays[0]!, end: { by: "human", why: "done", at: T } }] }, NOW)).toEqual(["doers 1 of 5: bbbbbbb idle, home", "not registered: ddddddd running, home, made by aaaaaaa, to be closed when its host answers"]);
  expect(crewLines(KEY, [place(D1)], { ...one, strays: [{ ...one.strays[0]!, state: "closed" }] }, NOW)).toEqual([]);
});

test("the message to the lead names each stray once, with both commands", () => {
  const x = seenNow(null, see([lead(), doer(D1), child(X, LEAD, { title: "builder tests", host: "srv" }), child(Y, D1)]), { srv: "hosta" }, [], T);
  expect(strayNotice(KEY, x, [X])).toBe('An agent works for app/one without a place: ddddddd "builder tests" on hosta. Each agent of a mission needs a place that Mission gave it. For it, adopt it: mission doer adopt app/one "<why>" --id ddddddd · or end it: mission doer close app/one "<why>" --id ddddddd. You hear of it once; mission status app/one shows it until then');
  expect(strayNotice(KEY, x, [X, Y])).toStartWith('2 agents work for app/one without a place: ddddddd "builder tests" on hosta; eeeeeee on home. Each agent');
  // many at once: ten by name, the rest as a count
  const many = seenNow(null, see([lead(), doer(D1), ...Array.from({ length: 12 }, (_, i) => child("abcdef" + String.fromCharCode(97 + i), LEAD))]), {}, [], T), said = strayNotice(KEY, many, many.strays.map((s) => s.id));
  expect(said).toStartWith("12 agents work for app/one without a place: abcdefa on home; ");
  expect(said).toContain("abcdefj on home and 2 more. Each agent");
  expect(said).not.toContain("abcdefk");
});

test("a role label hides no helper: one that this mission's agents made and that calls itself a lead, a heartbeat or retired is a stray", () => {
  const mine = { project: "app", mission: "one" }, base = [lead(), doer(D1)];
  for (const role of ["lead", "heartbeat", "retired"]) {
    const rows = [...base, child(X, LEAD, { labels: { role } }), child(Y, D1, { labels: { ...mine, role } }), child(Z, X)];
    expect([role, ...strays(rows, held({ leads: leadsIn(rows, KEY) }))]).toEqual([role, X, Y, Z]);
    expect(judged(rows, KEY, held({ leads: leadsIn(rows, KEY) }), Y, [])).toBe("stray");
  }
  // Mission's own word, the birth tag, says who is one
  const word = (role: string, i: string, label: string): Row => child(i, LEAD, { labels: { ...mine, role: label }, metadata: { mission: { key: KEY, role } } });
  expect(leadsIn([...base, word("lead", X, "lead"), word("doer", Y, "lead"), child(Z, D1, { labels: { ...mine, role: "lead" } })], KEY)).toEqual([LEAD, X]);
  expect(strays([...base, word("lead", X, "retired"), word("retired", Y, "retired")])).toEqual([]);
  expect(strays([...base, word("doer", Y, "lead")])).toEqual([Y]);
  // no tag, as an older command left it: made by nobody, by a chat, or by an agent that is gone
  for (const by of ["", "chat", D2]) expect(leadsIn([row("chat"), lead(by === "" ? {} : { labels: { ...mine, role: "lead", "paseo.parent-agent-id": by } })], KEY)).toEqual([LEAD]);
  // the lead before it made it, and is retired since
  expect(leadsIn([row("old", { labels: { ...mine, role: "retired" } }), child(LEAD, "old", { labels: { ...mine, role: "lead" } })], KEY)).toEqual([LEAD]);
});

test("the birth tag goes before the labels: a doer of another mission that says it is of this one is not this one's", () => {
  const other = child(X, LEAD, { labels: { project: "app", mission: "one", role: "doer" }, metadata: { mission: { key: "app/two", role: "doer", place: true } } });
  expect(strays([lead(), doer(D1), other])).toEqual([]);
  expect(judged([lead(), doer(D1), other], KEY, held(), X, [X])).toBe("other");
  expect(has(sightOf([lead(), other], new Map([[KEY, held()], ["app/two", held({ places: [place(X)], leads: [] })]])).get("app/two")!)).toEqual([[X], [], []]);
});

test("what a chat for the human started is the human's: counted with the chats, no stray; one that says it is of the mission, or has a place, is not", () => {
  const chat = child(X, LEAD, { labels: { for: "human" } }), rows = [lead(), doer(D1), chat, child(Y, X), child(Z, Y), child("rest", X, { status: "closed" }), child("says", X, { labels: { project: "app", mission: "one" } })];
  expect(has(see(rows))).toEqual([[D1], ["says"], [X, Y, Z]]);
  expect([judged(rows, KEY, held(), Z, []), judged(rows, KEY, held(), "rest", [Z])]).toEqual(["chat", "chat"]);
  expect(crewLines(KEY, [place(D1)], seenNow(null, see(rows.slice(0, 5)), {}, [], T), NOW)).toEqual(["doers 1 of 5: bbbbbbb idle, home", "chats for the human: 3 (ddddddd, eeeeeee, fffffff)"]);
  expect(strays([lead(), chat, doer(D1, { labels: { "paseo.parent-agent-id": X } }), child(Y, D1)])).toEqual([Y]);
  // the human's chat that no agent of the mission made
  expect(has(see([lead(), row(X, { labels: { for: "human" } }), child(Y, X)]))).toEqual([[], [], []]);
});

test("a look that saw the same says so, in any order; its time does not count", () => {
  const a = seenNow(null, see([lead(), doer(D1), child(X, LEAD), child(Y, LEAD, { host: "srv" })]), { srv: "hosta", b: "hostb" }, ["b", "c"], T);
  const b = seenNow(null, see([child(Y, LEAD, { host: "srv" }), child(X, LEAD), lead(), doer(D1)]), { b: "hostb", srv: "hosta" }, ["c", "b"], "2026-12-25T11:00:00.000Z");
  expect(sameSeen(a, b)).toBe(true);
  for (const x of [{ ...a, lost: ["b"] }, { ...a, strays: [{ ...a.strays[0]!, state: "idle" }, a.strays[1]!] }, { ...a, note: { id: "n", at: T, ids: [X] } }, { ...a, doers: [] }, { ...a, hosts: { srv: "hosta" } }, { ...a, chats: [{ id: Z, host: "" }] }]) expect(sameSeen(a, x)).toBe(false);
});

const reviewer = (i: string, more: Partial<Row> = {}): Row => row(i, { labels: { role: "reviewer", project: "app", mission: "one", "paseo.parent-agent-id": LEAD }, metadata: { mission: { key: KEY, role: "reviewer", by: LEAD, place: true } }, ...more });
test("the reviewer: its place makes it no stray and no doer; its label or its tag alone does not", () => {
  const rows = [lead(), doer(D1), reviewer(Y, { status: "running" })], h = held({ reviewer: [place(Y)] }), x = see(rows, h);
  expect([has(x), x.reviewer.map((a) => a.id)]).toEqual([[[D1], [], []], [Y]]);
  expect(strays(rows)).toEqual([Y]);
  expect(strays([lead(), doer(D1), row(Y, { status: "running", labels: { role: "reviewer", project: "app", mission: "one" } })])).toEqual([Y]);
  // what it starts is the mission's too
  expect(strays([...rows, child(X, Y)], h)).toEqual([X]);
  expect([judged(rows, KEY, h, Y, []), judged(rows, KEY, held(), Y, [])]).toEqual(["reviewer", "stray"]);
});

test("the reviewer holds no doer's place, also when the page's Doer: line names it", () => {
  const r = row(X, { metadata: { mission: { key: KEY, role: "reviewer", by: LEAD, place: true } } });
  expect(holders([doer(D1), r, row(Y)], KEY, [X.slice(0, 8), Y.slice(0, 8)]).map((a) => a.id)).toEqual([D1, Y]);
});

test("a caller on a linked host is the reviewer by its place here, and only by one that reads", () => {
  expect([farReviewer([place(X)], X), farReviewer([place(X)], D1), farReviewer("gone", X), farReviewer("bad", X), farReviewer("bad", D1)]).toEqual([true, false, false, false, false]);
  // what its host says of its label only narrows
  expect([farReviewer("gone", X, true), farReviewer("bad", X, true), farReviewer([], X, true)]).toEqual([true, true, true]);
});

test("the reviewer that keeps the place of a lost file: the last that the ledger names, else the oldest", () => {
  const a = reviewer(X), b = reviewer(Y), all = [a, b], said = (i: string, verb = "start") => ({ text: `decided: reviewer ${i} ${verb}: model m: by the lead` });
  expect(reviewersBy(all, []).map((r) => r.id)).toEqual([X, Y]);
  expect(reviewersBy(all, [said(Y)]).map((r) => r.id)).toEqual([Y, X]);
  expect(reviewersBy(all, [said(Y), said(X, "adopt"), said(Y, "set"), { text: 5 }]).map((r) => r.id)).toEqual([X, Y]);
  expect(reviewersBy(all, [said(X), said(Y, "adopt")]).map((r) => r.id)).toEqual([Y, X]);
});

test("the reviewer in the lines, also with its host away; a file from before it reads", () => {
  const p = place(Y, { serverId: "srv", branch: "one-br-r" }), h = held({ reviewer: [p] }), rows = [lead(), doer(D1), reviewer(Y, { host: "srv", status: "running" })], first = seenNow(null, see(rows, h), { srv: "hosta" }, [], T);
  expect(crewLines(KEY, [place(D1)], first, NOW, [p])).toEqual(["doers 1 of 5: bbbbbbb idle, home", "reviewer: eeeeeee running, hosta"]);
  expect([nothingSeen(first, [place(D1)], [p]), nothingSeen(first, [place(D1)]), nothingSeen({ ...first, reviewer: [] }, [place(D1)])]).toEqual([false, false, true]);
  // its host does not answer: it stays, and the line says so
  const away = seenNow(first, see([lead(), doer(D1)], h), { srv: "hosta" }, ["srv"], T);
  expect([away.reviewer, crewLines(KEY, [place(D1)], away, NOW, [p])[1]]).toEqual([[{ id: Y, host: "srv", state: "running" }], "reviewer: eeeeeee host hosta lost"]);
  expect(seenNow(first, see([lead(), doer(D1)], h), {}, [], T).reviewer).toEqual([]);
  // no file of its place, or one that does not read: as the controller saw it
  for (const how of ["gone", "bad"] as const) expect(crewLines(KEY, null, first, NOW, how).slice(1)).toEqual(["reviewer: eeeeeee running, hosta", reviewerLost(KEY, how)]);
  // one that does not read is said also when no agent is seen; no file and no reviewer is nothing
  expect(crewLines(KEY, null, null, NOW, "bad")).toEqual([reviewerLost(KEY, "bad")]);
  // it stopped or started its turn: that is news for the file
  expect([sameSeen(first, { ...first, at: "x" }), sameSeen(first, { ...first, reviewer: [{ id: Y, host: "srv", state: "idle" }] })]).toEqual([true, false]);
  const store = memory(), book = seenBook(store, "/l", MISSION);
  book.save(first);
  expect(book.read()!.reviewer).toEqual(first.reviewer);
  const { reviewer: _, ...old } = JSON.parse(store.files.get(book.file)!);
  store.files.set(book.file, JSON.stringify(old));
  expect(book.read()).toMatchObject({ doers: first.doers });
  expect(sameSeen(book.read()!, { ...first, reviewer: [] })).toBe(true);
  expect(crewLines(KEY, [place(D1)], book.read(), NOW)).toEqual([]);
});

test("an adopt that was cut is named with its own words", () => {
  expect(cutAdopt(KEY, "ddddddd", "reviewer")).toContain('mission doer adopt app/one "<why>" --id ddddddd --reviewer');
  expect(cutAdopt(KEY, "ddddddd")).not.toContain("--reviewer");
});
