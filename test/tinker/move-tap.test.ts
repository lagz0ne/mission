// `mission move` as a person taps it (docs/research/move-account.md, sections 1 and 2): what --check says of a turn, a doer and an open move,
// what a tap saves, and what --status reads. No controller here: nothing is switched.
import { expect, test } from "bun:test";
import { argv, at, doers, facts, type Facts, now, run } from "../fixtures/move-world.ts";
import { requestFile, requestIdOf } from "../../shared/move-request.ts";

const check = async (f: Facts, part = "lead") => JSON.parse((await run(f, [...argv.map((x) => (x === "lead" ? part : x)), "--json"])).out);
const tap = async (f: Facts, checkId: string, part = "lead", agentId = "") => run(f, ["move", "journal/index", "--part", part, "--to", "sky", "--check-id", checkId, "--json"], undefined, agentId);
const status = async (f: Facts, id: string) => JSON.parse((await run(f, ["move", "journal/index", "--status", id, "--json"])).out);
const later = (f: Facts, change: object) => { const n = Object.keys(f.saves)[0]!; f.saves[n] = JSON.stringify({ ...JSON.parse(f.saves[n]!), ...change }); };
const turn = "The lead is in a turn. Check again when the turn ends.";
const broken = (id: string) => "A saved move could not be read: .account-" + id + ".json. Nobody can move a chat on this machine until that file is right.";

test("a turn alone can be waited for: the answer is still no, and its check id is the one at rest", async () => {
  const f = facts(), rest = await check(f);
  f.agent.status = "running";
  const busy = await check(f);
  expect(busy).toEqual({ ...rest, checks: [{ code: "running", ok: false, message: turn }], canMove: false, canWait: true });
  expect((await run(f, argv)).out).toBe(turn + "\n");
  // a second thing in the way: no waiting, and nothing but the turn is said
  f.probe.ok = false;
  expect(await check(f)).toMatchObject({ checks: [{ code: "running", ok: false, message: turn }], canMove: false, canWait: false, from: "", to: "" });
});

test("the check id is of what the person agreed to: a new look at the room keeps it, another model, agent or permission does not", async () => {
  const f = facts(), id = async () => (await check(f)).checkId, first = await id();
  f.sky.room.left = 40; f.sky.room.windows[0]!.left = 40; f.probe.at = now - 5000; f.used.updatedAt = new Date(now - 60_000).toISOString();
  expect(await id()).toBe(first);
  const other = [(g: Facts) => { g.agent.model = "opus"; }, (g: Facts) => { g.agent.currentModeId = "plan"; }, (g: Facts) => { g.agent.thinkingOptionId = "low"; }, (g: Facts) => { g.agent.labels.gen = "2"; }];
  const ids = await Promise.all(other.map(async (change) => { const g = facts(); change(g); return (await check(g)).checkId; }));
  expect(new Set([first, ...ids]).size).toBe(5);
});

test("a tap saves the request once and answers it; a second tap has the status of the first, and a review names it", async () => {
  const f = facts(), { checkId } = await check(f), id = requestIdOf(checkId), one = await tap(f, checkId);
  expect([one.code, one.err]).toEqual([0, ""]);
  const said = JSON.parse(one.out);
  expect(said).toEqual({ version: 1, requestId: id, revision: 1, mission: "journal/index", part: "lead", from: "ink", to: "sky", state: "pending", reason: { code: "queued", message: "Waiting for Mission to look at it." },
    canRetry: false, canUndo: false, since: at, stale: false });
  expect(Object.keys(f.saves)).toEqual([requestFile(id)]);
  expect(JSON.parse(f.saves[requestFile(id)]!)).toMatchObject({ checkId, agentId: "one", model: "sonnet", mode: "auto", thinking: "high", workspace: "work", state: "pending" });
  const kept = f.saves[requestFile(id)];
  expect(JSON.parse((await tap(f, checkId)).out)).toEqual(said);
  expect(await status(f, id)).toEqual(said);
  expect(f.saves[requestFile(id)]).toBe(kept!);
  expect(await check(f)).toMatchObject({ canMove: false, canWait: false, requestId: id, checks: [{ code: "other", ok: false, message: "A move of this lead is open already." }] });
  expect((await run(f, ["move", "journal/index", "--status", id])).out).toBe("Waiting for Mission to look at it.\n");
});

test("two taps at the same time save one request, and both have its status", async () => {
  // the stand-in for the lock lets both in: the file itself is made once
  const f = facts(), { checkId } = await check(f), two = await Promise.all([tap(f, checkId), tap(f, checkId)]), said = two.map((r) => JSON.parse(r.out));
  expect(two.map((r) => r.code)).toEqual([0, 0]); expect(Object.keys(f.saves)).toEqual([requestFile(requestIdOf(checkId))]);
  expect(said[0]).toMatchObject({ requestId: requestIdOf(checkId), revision: 1, state: "pending" }); expect(said[1]).toEqual(said[0]);
});

test("a tap in a turn waits for its end", async () => {
  const f = facts(); f.agent.status = "running";
  expect(JSON.parse((await tap(f, (await check(f)).checkId)).out)).toMatchObject({ state: "pending", reason: { code: "turn", message: "Waiting for this turn to end." } });
});

test("what is refused before anything is saved: another state than the one reviewed, a lock that stays taken, an open move, a check that says no", async () => {
  const no = async (f: Facts, checkId: string) => { const before = { ...f.saves }, r = await tap(f, checkId), a = JSON.parse(r.out); expect([r.code, f.saves]).toEqual([0, before]); expect([a.state, a.revision]).toEqual(["refused", 0]); return [a.reason.code, a.requestId, a.canRetry]; };
  const { checkId } = await check(facts());
  const changed = facts(); changed.agent.model = "opus";
  expect(await no(changed, checkId)).toEqual(["check", null, true]);
  const busy = facts(); busy.lock = "busy";
  expect(await no(busy, checkId)).toEqual(["busy", null, true]);
  const out = facts(); out.probe.ok = false;
  expect(await no(out, checkId)).toEqual(["probe", null, true]);
  const open = facts(); await tap(open, checkId);
  const first = requestIdOf(checkId);
  expect(await no(open, "0".repeat(64))).toEqual(["other", first, false]);
});

test("after a final request the old review does not work twice, and a new one does", async () => {
  const f = facts(), { checkId } = await check(f);
  await tap(f, checkId); later(f, { state: "refused", code: "waited", revision: 2 });
  const again = await check(f);
  expect(again).toMatchObject({ canMove: true, requestId: null });
  expect(again.checkId).not.toBe(checkId);
  // the old one answers with what became of it
  expect(JSON.parse((await tap(f, checkId)).out)).toMatchObject({ state: "refused", reason: { code: "waited" }, canRetry: true });
  expect(Object.keys(f.saves)).toHaveLength(1);
  expect(JSON.parse((await tap(f, again.checkId)).out)).toMatchObject({ state: "pending", requestId: requestIdOf(again.checkId) });
  expect(Object.keys(f.saves)).toHaveLength(2);
});

test("an open request that nobody looks at is stale after 3 minutes; an unknown one stands before another for 6 hours", async () => {
  const f = facts(), { checkId } = await check(f), id = requestIdOf(checkId); await tap(f, checkId);
  f.clock = now + 3 * 60_000 - 1; expect((await status(f, id)).stale).toBe(false);
  f.clock = now + 3 * 60_000; expect((await status(f, id)).stale).toBe(true);
  f.clock = now;
  later(f, { state: "unknown", code: "reply_lost", sent: new Date(now - 6 * 3600_000 + 1000).toISOString() });
  expect((await check(f)).requestId).toBe(id);
  later(f, { sent: new Date(now - 6 * 3600_000).toISOString() });
  expect(await check(f)).toMatchObject({ canMove: true, requestId: null });
  expect(await status(f, id)).toMatchObject({ state: "unknown", stale: true, canRetry: true });
});

test("a saved move that does not read holds the agent back, and is never taken for none", async () => {
  const f = facts(), { checkId } = await check(f), id = requestIdOf("1".repeat(64)); f.saves[requestFile(id)] = "{"; const before = { ...f.saves };
  // of any chat on the machine: the check and a tap of this one say which file it is
  expect(await check(f)).toMatchObject({ canMove: false, canWait: false, requestId: null, agentId: "one", checks: [{ code: "unreadable", ok: false, message: broken(id) }] });
  expect((await run(f, argv)).out).toBe(broken(id) + "\n");
  expect(JSON.parse((await tap(f, checkId)).out)).toMatchObject({ state: "refused", reason: { code: "unreadable", message: broken(id) }, requestId: null, canRetry: true });
  expect(f.saves).toEqual(before);
  // another cause keeps its word
  const g = facts(); g.fail = "queue"; expect((await check(g)).checks).toEqual([{ code: "read", ok: false, message: "A required check did not answer. Check again." }]);
});

test("a saved move that does not read has an answer of its own, for its status and for its own tap, and nothing is written", async () => {
  const { checkId } = await check(facts()), id = requestIdOf(checkId), file = requestFile(id);
  for (const text of ["{", "{}", "null", JSON.stringify({ version: 1, requestId: id, mission: "journal/index" })]) {
    const f = facts(); f.saves[file] = text;
    const said = { version: 1, requestId: id, revision: 0, mission: "journal/index", part: "", from: "", to: "", state: "unknown", reason: { code: "unreadable", message: broken(id) }, canRetry: false, canUndo: false, since: at, stale: false };
    for (const args of [["--status", id], ["--part", "lead", "--to", "sky", "--check-id", checkId]]) {
      const r = await run(f, ["move", "journal/index", ...args, "--json"]);
      expect([r.code, r.err]).toEqual([0, ""]); expect(JSON.parse(r.out)).toEqual(said);
      expect((await run(f, ["move", "journal/index", ...args])).out).toBe(said.reason.message + "\n");
    }
    expect(f.saves).toEqual({ [file]: text });
  }
});

test("--check names the agent it looked at from the moment that it is confirmed, and null before", async () => {
  const id = async (change: (f: Facts) => void, part = "lead") => { const f = facts(); doers(f, 1); change(f); const a = await check(f, part); return [a.checks.at(-1).code, a.agentId]; };
  expect(await id(() => {})).toEqual(["account", "one"]); expect(await id(() => {}, "doer")).toEqual(["account", "doer-a"]);
  expect(await id((f) => { f.agent.status = "running"; })).toEqual(["running", "one"]);
  expect(await id((f) => { f.probe.ok = false; })).toEqual(["probe", "one"]);
  expect(await id((f) => { f.fail = "config"; })).toEqual(["read", "one"]);
  // one saved move that does not read stops the check of every mission on that machine
  expect(await id((f) => { f.saves[requestFile("move-" + "1".repeat(16))] = "{"; })).toEqual(["unreadable", "one"]);
  const open = facts(), { checkId } = await check(open); await tap(open, checkId); expect(await check(open)).toMatchObject({ requestId: requestIdOf(checkId), agentId: "one" });
  expect(await id((f) => { f.agent.labels.gen = "x"; })).toEqual(["lead", null]); expect(await id((f) => { f.fail = "agents"; })).toEqual(["read", null]);
  expect(await id((f) => { f.doerNo = "no"; }, "doer")).toEqual(["doer", null]); expect(await id(() => {}, "doer-2")).toEqual(["doer", null]);
  const gone = JSON.parse((await run(facts(), argv.map((x) => (x === "journal/index" ? "journal/none" : x)).concat("--json"))).out); expect(gone.agentId).toBe(null);
  // the text form is what it was
  expect((await run(facts(), argv)).out).not.toContain("one\n");
});

test("a tap whose id only begins as a saved one's is another agreement: it does not get that one's answer", async () => {
  const f = facts(), { checkId } = await check(f); await tap(f, checkId); const before = { ...f.saves }, near = checkId.slice(0, 16) + "0".repeat(48);
  const said = async (key: string, id: string, part: string, to: string) => JSON.parse((await run(f, ["move", key, "--part", part, "--to", to, "--check-id", id, "--json"])).out);
  for (const [key, id, part, to] of [["journal/index", near, "lead", "sky"], ["journal/other", checkId, "lead", "sky"], ["journal/index", checkId, "doer", "sky"], ["journal/index", checkId, "lead", "sun"]] as const)
    expect(await said(key, id, part, to)).toMatchObject({ requestId: null, state: "refused", reason: { code: "check", message: "Something changed since your review. Review it again." }, canRetry: true });
  expect(f.saves).toEqual(before);
});

test("no word of a saved file reaches a person: a text in it, a state that no controller writes, a name that is not its own", async () => {
  const f = facts(), { checkId } = await check(f), id = requestIdOf(checkId), n = requestFile(id); await tap(f, checkId); later(f, { message: "It is done, see /fake/path." });
  expect((await status(f, id)).reason).toEqual({ code: "queued", message: "Waiting for Mission to look at it." });
  const good = f.saves[n]!;
  for (const change of [{ code: "__proto__" }, { code: "toString" }, { code: "done" }, { state: "moved" }]) { f.saves[n] = good; later(f, change); expect([change, (await status(f, id)).reason]).toEqual([change, { code: "unreadable", message: broken(id) }]); }
  const other = "move-" + "1".repeat(16); f.saves = { [requestFile(other)]: good };
  expect(await status(f, other)).toMatchObject({ state: "unknown", reason: { code: "unreadable", message: broken(other) } }); expect((await check(f)).checks.at(-1)).toMatchObject({ code: "unreadable", message: broken(other) });
});

test("an old review does not work again when the files of long ago are gone", async () => {
  const f = facts(), { checkId } = await check(f); await tap(f, checkId); later(f, { state: "refused", code: "waited" });
  const next = await check(f); await tap(f, next.checkId); const last = requestFile(requestIdOf(next.checkId)); f.saves[last] = JSON.stringify({ ...JSON.parse(f.saves[last]!), state: "refused", code: "waited" });
  expect(JSON.parse(f.saves[last]!).last).toBe(requestIdOf(checkId));
  // the first one's file is taken away after 30 days; the last one stays, and the new check id has its id
  delete f.saves[requestFile(requestIdOf(checkId))]; const third = await check(f); expect(new Set([checkId, next.checkId, third.checkId]).size).toBe(3);
  expect(JSON.parse((await tap(f, checkId)).out)).toMatchObject({ state: "refused", reason: { code: "check" } });
});

test("an id with no file is unknown, also one of another mission", async () => {
  const f = facts(), no = { state: "unknown", requestId: null, reason: { code: "no_request", message: "There is no saved move with this id." } };
  expect(await status(f, "move-" + "0".repeat(16))).toMatchObject(no);
  const { checkId } = await check(f); await tap(f, checkId); later(f, { mission: "journal/other" });
  expect(await status(f, requestIdOf(checkId))).toMatchObject(no);
});

test("a doer is checked by its place on the page, with the three rows of a lead; the part that is asked for is moved and no other", async () => {
  const f = facts(), [one, two] = doers(f, 2), first = await check(f, "doer"), second = await check(f, "doer-2");
  expect(second).toMatchObject({ part: "doer-2", from: "ink", to: "sky", canMove: true, canWait: false });
  expect(second.checks.map((x: any) => [x.code, x.ok])).toEqual([["agent", true], ["model", true], ["account", true]]);
  expect(second.checks[0].message).toBe("The doer is idle on this machine.");
  expect(second.checks[2].message).toStartWith("The doer can move to sky now");
  expect(first.checkId).not.toBe(second.checkId);
  two!.status = "running";
  expect(await check(f, "doer-2")).toMatchObject({ canMove: false, canWait: true, checkId: second.checkId });
  expect(JSON.parse((await tap(f, second.checkId, "doer-2")).out)).toMatchObject({ part: "doer-2", state: "pending", reason: { code: "turn" } });
  expect(JSON.parse(Object.values(f.saves)[0]!).agentId).toBe(two!.id);
  // an open move of one doer is not in the way of the other, nor of the lead
  expect([(await check(f, "doer")).canMove, (await check(f)).canMove, (await check(f, "doer-2")).requestId]).toEqual([true, true, requestIdOf(second.checkId)]);
  expect(await check(f, "doer-3")).toMatchObject({ canMove: false, checks: [{ code: "doer", message: "The mission has no doer-3." }] });
  f.doerNo = "it has no assignment";
  expect((await check(f, "doer")).checks).toEqual([{ code: "doer", ok: false, message: "This doer could not be confirmed: it has no assignment." }]);
  expect(one!.id).not.toBe(two!.id);
});

test("only a person moves an account or asks for its status, and wrong words read nothing", async () => {
  const f = facts(), { checkId } = await check(f);
  for (const args of [["--part", "lead", "--to", "sky", "--check"], ["--part", "lead", "--to", "sky", "--check-id", checkId], ["--status", requestIdOf(checkId)]]) {
    // an agent, and a program with no terminal that does not say MISSION_HUMAN=1
    for (const [agentId, tty] of [["11111111-2222-4333-8444-555555555555", true], ["", false]] as const) {
      const r = await run(f, ["move", "journal/index", ...args], undefined, agentId, tty);
      expect([r.code, r.out, r.err, r.reads]).toEqual([2, "", "Only a person can move an account.\n", []]);
    }
  }
  // the app asks so whether this command knows the check at all
  for (const tty of [true, false]) { const r = await run(f, ["move", "--check"], undefined, "", tty); expect([r.code, r.err]).toEqual([2, "Use mission move <project/slug> --part lead --to <profile> --check [--json].\n"]); }
  for (const args of [["--part", "lead", "--to", "sky", "--check-id", "12"], ["--part", "lead", "--check-id", checkId], ["--status", "x"], ["--status", requestIdOf(checkId), "--part", "lead"], ["--part", "lead", "--to", "sky", "--check-id", checkId, "--check"]]) {
    const r = await run(f, ["move", "journal/index", ...args]);
    expect([r.code, r.out, r.reads]).toEqual([2, "", []]);
    expect(r.err).toStartWith("Use mission move <project/slug>");
  }
  expect(f.saves).toEqual({});
});

test("the tap binds birth and the request binds its message", async () => {
  const f = facts(), first = await check(f);
  f.agent.createdAt = new Date(now - 1000).toISOString();
  expect(JSON.parse((await tap(f, first.checkId)).out)).toMatchObject({ state: "refused", reason: { code: "check" } });
  const saved = JSON.parse((await tap(f, (await check(f)).checkId)).out);
  later(f, { asked: "other" });
  expect(await status(f, saved.requestId)).toMatchObject({ state: "unknown", reason: { code: "unreadable" } });
});

test("a cycle cannot authorize another tap", async () => {
  const f = facts(), first = JSON.parse((await tap(f, (await check(f)).checkId)).out);
  const second = "b".repeat(64), id = requestIdOf(second);
  later(f, { state: "refused", code: "waited", last: id });
  f.saves[requestFile(id)] = JSON.stringify({ ...JSON.parse(f.saves[requestFile(first.requestId)]!), checkId: second, requestId: id, asked: "account-" + id, last: first.requestId });
  expect((await check(f)).canMove).toBe(false);
});

test("a possible queued switch has its own check code even after arrival", async () => {
  const f = facts(), id = JSON.parse((await tap(f, (await check(f)).checkId)).out).requestId;
  later(f, { state: "unknown", code: "settings", there: true, queued: true, sent: at });
  expect((await status(f, id)).canRetry).toBe(true);
  expect((await check(f)).checks.at(-1).code).toBe("switch_pending");
});

test("the tap assigns a durable sequence under the save lock", async () => {
  const f = facts();
  const first = JSON.parse((await tap(f, (await check(f)).checkId)).out);
  later(f, { state: "refused", code: "waited" });
  const second = JSON.parse((await tap(f, (await check(f)).checkId)).out);
  expect([first, second].map(x => JSON.parse(f.saves[requestFile(x.requestId)]!).sequence)).toEqual([1, 2]);
});

test("saved move states reject missing or contradictory dispatch fields", async () => {
  const f = facts(), { checkId } = await check(f), id = requestIdOf(checkId), n = requestFile(id);
  await tap(f, checkId);
  const initial = f.saves[n]!;
  for (const change of [
    { sequence: undefined }, { sequence: 0 }, { sent: at }, { seen: at }, { queued: true }, { there: true },
    { state: "moving", code: "switch" }, { state: "moving", code: "tools", sent: at },
    { state: "moved", code: "done", there: true }, { state: "moved", code: "done", sent: at, there: true, queued: true },
    { state: "unknown", code: "reply_lost" }, { state: "unknown", code: "no_request", sent: at },
    { state: "refused", code: "not_taken" }, { state: "refused", code: "declined", sent: at, queued: true },
    { state: "refused", code: "waited", sent: at },
  ]) {
    f.saves[n] = initial; later(f, change);
    expect([change, (await status(f, id)).reason.code]).toEqual([change, "unreadable"]);
  }
});
