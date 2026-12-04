// Telemetry: a command writes one spool line and no request; the sender ships the spool to the three sinks, keeps what
// failed for the next round, and sends how many lines are still not shipped.
import { describe, expect, test } from "bun:test";

import { exits } from "@tinkered/cli/test";
import { capsule, createScope, operation, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";

import { type SpoolHost, spoolOf, type TeleConfig, telemetry } from "../../src/telemetry/index.ts";

const T0 = Date.parse("2026-12-01T04:00:00Z");
const conf: TeleConfig = { spool: "/spool", logs: "http://logs", metrics: "http://metrics", traces: "http://traces", service: "mission", keepDays: 7, projects: ["mission"] };

/** A spool in memory, and a network that answers each post with the status the test gives. */
function memory(status: (url: string) => number) {
  const files = new Map<string, string>(), times = new Map<string, number>(), posts: { url: string; body: string }[] = [], locks = new Set<string>();
  const said = { senders: 0 };
  const host: SpoolHost = {
    append: (p, t) => { files.set(p, (files.get(p) ?? "") + t); },
    read: (p) => files.get(p) ?? null,
    write: (p, t) => { files.set(p, t); times.set(p, T0); },
    list: (d) => [...files.keys()].filter((f) => f.startsWith(d + "/")).map((f) => f.slice(d.length + 1)),
    rename: (a, b) => { const v = files.get(a); if (v === undefined) return false; files.delete(a); files.set(b, v); return true; },
    remove: (p) => { files.delete(p); },
    mtime: (p) => times.get(p) ?? null,
    lock: (p) => { if (locks.has(p)) return false; locks.add(p); return true; },
    touch: () => {},
    unlock: (p) => { locks.delete(p); },
    post: async (url, body) => { posts.push({ url, body }); return status(url); },
    startSender: () => { said.senders++; },
  };
  return { files, posts, said, host: resource({ label: "test.spool", factory: () => host }) };
}

/** A command that ends well as an op, as main does when it catches a Die and answers exit code 1. */
const fakeMain = operation({ label: "mission.main", run: () => 1 });
const fakeApp = capsule({ label: "fake", exports: { main: fakeMain } });

async function scopeOf(m: ReturnType<typeof memory>, now = T0) {
  const t = telemetry({ conf, spoolHost: spoolOf({ backend: m.host }) });
  const live = await createScope({ clock: makeTestClock({ now }), capsules: [exits({ file: process.env.TINKER_EXITS }), t] }).ready;
  return { t, live };
}

describe("telemetry", () => {
  test("the trace of a command that exits 1 says it failed", async () => {
    const m = memory(() => 204);
    const t = telemetry({ conf, spoolHost: spoolOf({ backend: m.host }) }), app = fakeApp();
    const live = await createScope({ clock: makeTestClock({ now: T0 }), capsules: [exits({ file: process.env.TINKER_EXITS }), t, app] }).ready;
    await live.run(app.main, {});
    await live.run(t.record, { input: { argv: ["road", "mission/bin"], code: 1, ms: 2 } });
    await live.close();
    const line = JSON.parse((m.files.get("/spool/events.jsonl") ?? "").trim());
    expect(line.spans.map((s: { name: string; ok: boolean }) => [s.name, s.ok])).toEqual([["mission.main", false]]);
  });

  test("a command writes one spool line, makes no request, and starts the sender at most every 30 s", async () => {
    const m = memory(() => 204);
    const { t, live } = await scopeOf(m);
    await live.run(t.record, { input: { argv: ["road", "mission/bin"], code: 0, ms: 17.5 } });
    await live.run(t.record, { input: { argv: ["say", "free text"], code: 1, ms: 3 } });
    // no text but a mission or a project of the config leaves the machine
    await live.run(t.record, { input: { argv: ["who", "src/secret-plan.md"], code: 0, ms: 3 } });
    await live.run(t.record, { input: { argv: ["frob", "a_private_token"], code: 1, ms: 3 } });
    await live.run(t.record, { input: { argv: ["road", "elsewhere/bin"], code: 1, ms: 3 } });
    await live.run(t.record, { input: { argv: ["board", "mission"], code: 0, ms: 3 } });
    await live.close();
    const lines = (m.files.get("/spool/events.jsonl") ?? "").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.map((l) => [l.cmd, l.mission, l.code, l.ms])).toEqual([["road", "mission/bin", 0, 17.5], ["other", "", 1, 3], ["who", "", 0, 3], ["other", "", 1, 3], ["road", "", 1, 3], ["board", "mission", 0, 3]]);
    expect(m.posts).toEqual([]);
    expect(m.said.senders).toBe(1);
  });

  test("the commands of the notes log the leg and reader, and the logs carry them (note-kinds)", async () => {
    const m = memory(() => 204);
    const { t, live } = await scopeOf(m);
    await live.run(t.record, { input: { argv: ["leg", "show", "mission/bin", "gh44"], code: 0, ms: 20, reader: "own", via: "cmd" } });
    await live.run(t.record, { input: { argv: ["leg", "show", "mission/bin"], code: 0, ms: 20, reader: "own", via: "hook" } });
    await live.run(t.record, { input: { argv: ["leg", "mission/bin", "gh44", "now"], code: 0, ms: 20, reader: "other-lead" } });
    await live.run(t.record, { input: { argv: ["note", "mission/bin", "gh44", "found: a private fact"], code: 0, ms: 20, reader: "none" } });
    // a leg name of another form, a reader or a via not of the list: not logged; other commands: none of these fields
    await live.run(t.record, { input: { argv: ["note", "mission/bin", "Secret Leg", "x"], code: 1, ms: 20, reader: "duke", via: "somewhere" } });
    await live.run(t.record, { input: { argv: ["road", "mission/bin"], code: 0, ms: 20, reader: "own", via: "hook" } });
    // a mission of no project of the config: no mission and no leg (a leg name is the lead's own words)
    await live.run(t.record, { input: { argv: ["note", "elsewhere/x", "fix-client-acme", "x"], code: 0, ms: 20, reader: "own" } });
    await live.close();
    const lines = (m.files.get("/spool/events.jsonl") ?? "").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.map((l) => [l.cmd, l.mission, l.leg, l.state, l.reader, l.via])).toEqual([
      ["leg-show", "mission/bin", "gh44", undefined, "own", "cmd"], ["leg-show", "mission/bin", undefined, undefined, "own", "hook"],
      ["leg", "mission/bin", "gh44", "now", "other-lead", "cmd"], ["note", "mission/bin", "gh44", undefined, "none", "cmd"],
      ["note", "mission/bin", undefined, undefined, undefined, "cmd"], ["road", "mission/bin", undefined, undefined, undefined, undefined],
      ["note", "", undefined, undefined, "own", "cmd"]]);
    expect(JSON.stringify(lines)).not.toContain("private");
    expect(JSON.stringify(lines)).not.toContain("acme");
    const { t: t2, live: l2 } = await scopeOf(m, T0 + 1000);
    await l2.run(t2.ship, {});
    await l2.close();
    const logs = m.posts.filter((p) => p.url.startsWith("http://logs")).map((p) => p.body).join("").trim().split("\n").map((l) => JSON.parse(l));
    expect(logs.map((l) => [l.cmd, l.leg, l.reader, l.via])).toEqual([["leg-show", "gh44", "own", "cmd"], ["leg-show", undefined, "own", "hook"],
      ["leg", "gh44", "other-lead", "cmd"], ["note", "gh44", "none", "cmd"], ["note", undefined, undefined, "cmd"], ["road", undefined, undefined, undefined], ["note", undefined, "own", "cmd"]]);
  });

  test("the sender ships logs, metrics and a trace, and sends 0 lines not shipped", async () => {
    const m = memory(() => 204);
    const span = { traceId: "a".repeat(32), spanId: "b".repeat(16), parentSpanId: "", name: "mission.main", start: T0, end: T0 + 9, ok: true };
    m.files.set("/spool/events.jsonl", JSON.stringify({ t: T0, ms: 9, cmd: "status", mission: "mission/bin", code: 0, spans: [span] }) + "\n"
      + JSON.stringify({ t: T0 + 1, ms: 4, cmd: "status", mission: "mission/bin", code: 0, spans: [] }) + "\n{cut sh");
    const { t, live } = await scopeOf(m, T0 + 1000);
    expect(await live.run(t.ship, {})).toBe(0);
    await live.close();
    const to = (u: string): string => m.posts.filter((p) => p.url.startsWith(u)).map((p) => p.body).join("");
    expect(to("http://logs/insert/jsonline")).toContain('"_msg":"mission status mission/bin: exit 0 in 9 ms"');
    expect(to("http://metrics")).toContain(`mission_cmd_total{cmd="status",code="0",service="mission"} 2 ${T0 + 1}`);
    expect(to("http://metrics")).toContain(`mission_cmd_duration_ms{cmd="status",code="0",service="mission"} 9 ${T0}`);
    expect(to("http://metrics")).toContain(`mission_telemetry_unshipped_lines{service="mission"} 0 ${T0 + 1000}`);
    expect(JSON.parse(to("http://traces")).resourceSpans[0].scopeSpans[0].spans[0].name).toBe("mission.main");
    expect([...m.files.keys()].filter((f) => f.includes("batch-"))).toEqual([]);
  });

  test("a sink that fails keeps its payload, counts its lines once, is tried once a round, and gets it again next round", async () => {
    let down = true;
    const m = memory((u) => (down && (u.startsWith("http://logs") || u.startsWith("http://traces")) ? 0 : 204));
    m.files.set("/spool/events.jsonl", JSON.stringify({ t: T0, ms: 5, cmd: "board", mission: "", code: 0, spans: [] }) + "\n");
    m.files.set(`/spool/batch-${T0 - 5}-y.2.logs`, "{}\n{}\n");
    const first = await scopeOf(m, T0 + 1000);
    expect(await first.live.run(first.t.ship, {})).toBe(3);
    expect(m.posts.filter((p) => p.url.startsWith("http://logs")).length).toBe(1);
    await first.live.close();
    expect(m.posts.map((p) => p.body).join("")).toContain(`mission_telemetry_unshipped_lines{service="mission"} 3 ${T0 + 1000}`);
    down = false;
    const second = await scopeOf(m, T0 + 2000);
    expect(await second.live.run(second.t.ship, {})).toBe(0);
    await second.live.close();
    expect(m.posts.filter((p) => p.url.startsWith("http://logs")).length).toBe(3);
    expect(m.posts.filter((p) => p.url.includes("/import/prometheus")).map((p) => p.body).join("")).toContain("mission_telemetry_ship_failures_total{service=\"mission\"} 1");
  });

  test("a payload older than keepDays is dropped and counted", async () => {
    const m = memory(() => 0);
    m.files.set(`/spool/batch-${T0}-x.3.logs`, "{}\n");
    const { t, live } = await scopeOf(m, T0 + 8 * 86_400_000);
    expect(await live.run(t.ship, {})).toBe(0);
    expect(m.posts.map((p) => p.body).join("")).toContain("mission_telemetry_dropped_lines_total{service=\"mission\"} 3");
    await live.close();
  });
});
