import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callStore, STOPPED, type Kept } from "../server/link-calls.ts";
import { serveLead } from "../server/link-home.ts";

const ok = (text: string): Kept => ({ text, isError: false });
const dir = () => mkdtempSync(join(tmpdir(), "link-calls-"));

test("a call that comes again gets the kept result, or waits for the same run: it runs once", async () => {
  const d = dir();
  try {
    const file = join(d, ".link-calls.jsonl");
    let runs = 0, release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const store = callStore(file);
    const slow = () => { runs++; return gate.then(() => ok("done " + runs)); };
    const [a, b] = [store.run("lead-1", "c1", slow), store.run("lead-1", "c1", slow)];
    release();
    expect(await a).toEqual(ok("done 1"));
    expect(await b).toEqual(ok("done 1"));
    expect(await store.run("lead-1", "c1", slow)).toEqual(ok("done 1"));
    // another lead's call with the same id is its own call
    expect(await store.run("lead-2", "c1", async () => ok("other"))).toEqual(ok("other"));
    expect(runs).toBe(1);
    expect(statSync(file).mode & 0o077).toBe(0);
    // home starts again: the kept result stays; nothing runs
    expect(await callStore(file).run("lead-1", "c1", async () => { runs++; return ok("again"); })).toEqual(ok("done 1"));
    expect(runs).toBe(1);
    // a failed call keeps its error as the result
    expect(await store.run("lead-1", "c2", async () => { throw new Error("boom"); })).toEqual({ text: "Error: boom\n", isError: true });
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("a call that was running when home stopped is not run again: it may have run", async () => {
  const d = dir();
  try {
    const file = join(d, ".link-calls.jsonl");
    void callStore(file).run("lead-1", "c1", () => new Promise<Kept>(() => {}));
    let ran = false;
    expect(await callStore(file).run("lead-1", "c1", async () => { ran = true; return ok("x"); })).toEqual(STOPPED);
    expect(ran).toBe(false);
    // a cut last line is skipped
    writeFileSync(file, readFileSync(file, "utf8") + '{"key":');
    expect(await callStore(file).run("lead-1", "c1", async () => ok("x"))).toEqual(STOPPED);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("a cut last line is ended before the next row, so a later stop still reads as may have run", async () => {
  const d = dir();
  try {
    const file = join(d, ".link-calls.jsonl");
    writeFileSync(file, '{"key":', { mode: 0o644 });
    void callStore(file).run("lead-1", "c2", () => new Promise<Kept>(() => {}));
    expect(statSync(file).mode & 0o077).toBe(0);
    let ran = false;
    expect(await callStore(file).run("lead-1", "c2", async () => { ran = true; return ok("x"); })).toEqual(STOPPED);
    expect(ran).toBe(false);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("a result just written survives compaction", async () => {
  const d = dir();
  try {
    const file = join(d, ".link-calls.jsonl");
    const store = callStore(file, Date.now, 60_000, 3);
    let release!: () => void;
    const a = store.run("a", "first", () => new Promise<Kept>((r) => { release = () => r(ok("A")); }));
    for (let i = 0; i < 4; i++) await store.run("a", "c" + i, async () => ok("r" + i));
    release();
    expect(await a).toEqual(ok("A"));
    let ran = false;
    expect(await callStore(file, Date.now, 60_000, 3).run("a", "first", async () => { ran = true; return ok("again"); })).toEqual(ok("A"));
    expect(ran).toBe(false);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("a call home cannot record is not run", async () => {
  const d = dir();
  try {
    let ran = false;
    const r = await callStore(join(d, "gone", ".link-calls.jsonl")).run("a", "c1", async () => { ran = true; return ok("x"); });
    expect(ran).toBe(false);
    expect(r.isError).toBe(true);
    expect(r.text).toContain("did not run it");
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("a store home could not repair runs nothing", async () => {
  const d = dir();
  try {
    const file = join(d, ".link-calls.jsonl");
    // home cannot read it: a directory where the file goes
    mkdirSync(file);
    let ran = false;
    const r = await callStore(file).run("a", "c1", async () => { ran = true; return ok("x"); });
    expect(ran).toBe(false);
    expect(r.text).toContain("did not run it");
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("a compaction that fails keeps every kept result", async () => {
  const d = dir();
  try {
    const file = join(d, ".link-calls.jsonl");
    const store = callStore(file, Date.now, 60_000, 3);
    for (let i = 0; i < 3; i++) await store.run("a", "c" + i, async () => ok("r" + i));
    chmodSync(d, 0o500);
    expect((await store.run("a", "c3", async () => ok("r3"))).text).toContain("did not run it");
    let ran = false;
    expect(await store.run("a", "c0", async () => { ran = true; return ok("again"); })).toEqual(ok("r0"));
    expect(ran).toBe(false);
  } finally { chmodSync(d, 0o700); rmSync(d, { recursive: true, force: true }); }
});

test("after a failed write the store runs no new call, and home's restart repairs the file", async () => {
  const d = dir();
  try {
    const file = join(d, ".link-calls.jsonl");
    const store = callStore(file);
    await store.run("a", "c0", async () => ok("r0"));
    chmodSync(file, 0o400);
    expect((await store.run("a", "c1", async () => ok("r1"))).text).toContain("did not run it");
    chmodSync(file, 0o600);
    let ran = false;
    expect((await store.run("a", "c2", async () => { ran = true; return ok("r2"); })).text).toContain("did not run it");
    expect(ran).toBe(false);
    expect(await callStore(file).run("a", "c2", async () => ok("r2"))).toEqual(ok("r2"));
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("compaction keeps every result a host may still send again for", async () => {
  const d = dir();
  try {
    const file = join(d, ".link-calls.jsonl");
    const store = callStore(file, Date.now, 60 * 60_000, 3);
    for (let i = 0; i < 10; i++) await store.run("a", "c" + i, async () => ok("r" + i));
    let ran = false;
    expect(await callStore(file, Date.now, 60 * 60_000, 3).run("a", "c0", async () => { ran = true; return ok("again"); })).toEqual(ok("r0"));
    expect(ran).toBe(false);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("old calls are dropped after a day, and the file is compacted", async () => {
  const d = dir();
  try {
    const file = join(d, ".link-calls.jsonl");
    let t = 0;
    const store = callStore(file, () => t, 1000, 3);
    // a call each 2 s: each row is older than the kept time at the next compaction
    for (let i = 0; i < 10; i++, t += 2000) await store.run("a", "c" + i, async () => ok("r" + i));
    expect(readFileSync(file, "utf8").trim().split("\n").length).toBeLessThanOrEqual(6);
    t += 5000;
    await store.run("a", "late", async () => ok("late"));
    let ran = false;
    await callStore(file, () => t, 1000, 3).run("a", "c9", async () => { ran = true; return ok("new"); });
    expect(ran).toBe(true);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

for (const refusedFirst of [0, 1]) test("home's link answers a call that comes twice with one run" + (refusedFirst ? ", the host taking the second reply" : ""), async () => {
  let update!: (m: unknown) => void;
  const replies: unknown[] = [];
  const client = {
    async invokePluginRpc(_p: string, _m: string, input: unknown) { replies.push(input); return replies.length === refusedFirst + 1; },
    observePluginRpc() {
      return { ready: Promise.resolve(), release: async () => {}, subscribe(o: { update(m: unknown): void }) { update = o.update; return () => {}; } };
    },
  };
  let runs = 0;
  const errors: unknown[] = [];
  const close = await serveLead(client, { agent: "lead-1", mission: "p/s", plugin: "mission", kept: callStore(null),
    dispatch: async () => { runs++; return ok("road"); } }, (e) => { errors.push(e); });
  const event = { type: "plugin.rpc.event", payload: { event: { id: "c1", tool: "mission_road", input: { mission: "p/s" } } } };
  update(event);
  update(event);
  await Bun.sleep(20);
  expect(runs).toBe(1);
  // the host refuses the second reply: that is not a lost link
  expect(errors).toEqual([]);
  expect(replies).toEqual([{ agent: "lead-1", id: "c1", result: ok("road") }, { agent: "lead-1", id: "c1", result: ok("road") }]);
  await close();
});
