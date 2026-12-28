// mission mcp: the messages it answers, with a made-up run; then the real program over stdio, against a ledger of a
// test world: a tool gives what the command gives. scripts/mcp-smoke.ts talks to the built bin with the MCP SDK client.
import { describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { exits } from "@tinkered/cli/test";

import { INSTRUCTIONS, mcpTool, type Msg, type Run, VERSIONS } from "../cmds/mcp.ts";
import { TOOLS } from "../shared/lead-tools.ts";

/** a scope of the server's own, with a made-up run, and the answers to write when given */
const scoped = (run: Run, write?: (s: string) => void) => createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), mcpTool], presets: [preset(mcpTool.runner, () => run), ...(write ? [preset(mcpTool.wire, () => ({ write, flushed: () => Promise.resolve() }))] : [])] }).ready;
const handle = async (m: Msg, run: Run, env: Record<string, string | undefined>, signal?: AbortSignal) => {
  const s = await scoped(run);
  try { return await s.run(mcpTool.handle, { input: { m, env, signal } }); } finally { await s.close(); }
};
const serveMcp = async (o: { input: AsyncIterable<Buffer | string>; write: (s: string) => void; run: Run; env: Record<string, string | undefined> }) => {
  const s = await scoped(o.run, o.write);
  try { return await s.run(mcpTool.serve, { input: { input: o.input, env: o.env } }); } finally { await s.close(); }
};

const fake = (code = 0, out = "ok\n", err = "") => { const calls: string[][] = []; const run: Run = async (argv) => { calls.push(argv); return { code, out, err }; }; return { run, calls }; };
const call = (name: string, args: object, id = 1) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
const AGENT = { PASEO_AGENT_ID: "a1" };

describe("mission mcp: the messages", () => {
  test("child server discovery and calls are limited to the saved role", async () => {
    for (const role of ["reviewer", "doer"]) {
      const f = fake(), env = { ...AGENT, MISSION_TOOL_ROLE: role };
      const listed: any = await handle({ jsonrpc: "2.0", id: 1, method: "tools/list" }, f.run, env);
      expect(listed.result.tools.map((t: any) => t.name)).toEqual(role === "reviewer" ? ["road", "rules", "verdict"] : ["road", "leg", "open", "log", "close", "note", "rules"]);
      for (const name of ["doer", "send", role === "doer" ? "verdict" : "leg"]) {
        const denied: any = await handle(call(name, {}), f.run, env);
        expect(denied.error.message).toBe("no tool " + name);
      }
      expect(f.calls).toEqual([]);
    }
  });
  test("each tool runs the command of its own name", async () => {
    const s = await scoped(fake().run);
    try { for (const t of TOOLS) expect((await s.run(mcpTool.argv, { input: { name: t.name, a: {} } }))[0]).toBe(t.name); } finally { await s.close(); }
  });
  test("initialize: the version the client asks when we speak it, else the newest; tools; the instructions", async () => {
    const f = fake();
    const a: any = await handle({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18" } }, f.run, AGENT);
    expect(a.result.protocolVersion).toBe("2025-06-18");
    expect(a.result.capabilities).toEqual({ tools: {} });
    expect(a.result.serverInfo.name).toBe("mission");
    expect(a.result.instructions).toBe(INSTRUCTIONS);
    const b: any = await handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999-01-01" } }, f.run, AGENT);
    expect(b.result.protocolVersion).toBe(VERSIONS[0]);
    expect(f.calls).toEqual([]);
  });
  test("ping an empty answer; an unknown method an error", async () => {
    const f = fake();
    expect(await handle({ jsonrpc: "2.0", id: 2, method: "whatever" }, f.run, AGENT)).toEqual({ jsonrpc: "2.0", id: 2, error: { code: -32601, message: "no method whatever" } });
    expect(await handle({ jsonrpc: "2.0", id: 3, method: "ping" }, f.run, AGENT)).toEqual({ jsonrpc: "2.0", id: 3, result: {} });
  });
  test("tools/list: the agent tools, each with a schema", async () => {
    const r: any = await handle({ jsonrpc: "2.0", id: 1, method: "tools/list" }, fake().run, AGENT);
    expect(r.result.tools.map((t: any) => t.name)).toEqual(["road", "leg", "open", "log", "close", "note", "pin", "rules", "send", "doer", "verdict", "term", "terms"]);
    expect(r.result.tools.filter((t: any) => t.annotations?.readOnlyHint).map((t: any) => t.name)).toEqual(["road", "rules"]);
    for (const t of r.result.tools) { expect(t.inputSchema.type).toBe("object"); for (const k of t.inputSchema.required) expect(Object.keys(t.inputSchema.properties)).toContain(k); }
  });
  test("each tool is the words of its command", async () => {
    const f = fake(), m = "p/s";
    await handle(call("road", { mission: m, all: true }), f.run, AGENT);
    await handle(call("road", { mission: m }), f.run, AGENT);
    await handle(call("road", { mission: m, memory: true }), f.run, AGENT);
    await handle(call("leg", { mission: m, leg: "a", state: "next", what: "x y", after: "b", under: "c", waits: ["d", "e"] }), f.run, AGENT);
    await handle(call("leg", { mission: m, leg: "a", state: "done", what: "w (abc123)" }), f.run, AGENT);
    await handle(call("leg", { mission: m, leg: "a", state: "done" }), f.run, AGENT);
    await handle(call("leg", { mission: m, leg: "a", state: "next", what: "", under: "", waits: [] }), f.run, AGENT);
    await handle(call("open", { mission: m, stream: "a.1", text: "t", check: "bun test x", leg: "a", baseline_ok: "tracked" }), f.run, AGENT);
    await handle(call("log", { mission: m, stream: "-", text: "note: n" }), f.run, AGENT);
    await handle(call("close", { mission: m, stream: "a.1", text: "done abc" }), f.run, AGENT);
    await handle(call("note", { mission: m, leg: "a", text: "found: f" }), f.run, AGENT);
    await handle(call("rules", { mission: m }), f.run, AGENT);
    await handle(call("send", { mission: "p/t", text: "hi" }), f.run, AGENT);
    await handle(call("send", { mission: "p/t", text: "why?", ask: true }), f.run, AGENT);
    for (const o of ["third", "fourth", "fifth"]) await handle(call("doer", { mission: m, action: "start", brief: "docs", [o]: "docs work" }), f.run, AGENT);
    await handle(call("doer", { mission: m, action: "start", brief: "build a", model: "codex/gpt-5", mode: "auto-review", second: "two legs", why: "w" }), f.run, AGENT);
    await handle(call("doer", { mission: m, action: "stop", id: "abc", why: "moved" }), f.run, AGENT);
    await handle(call("doer", { mission: m, action: "set", effort: "low" }), f.run, AGENT);
    await handle(call("doer", { mission: m, action: "adopt", id: "abc", why: "it builds", second: "tests", model: "x" }), f.run, AGENT);
    await handle(call("doer", { mission: m, action: "close", id: "abc", why: "not needed", second: "x" }), f.run, AGENT);
    await handle(call("doer", { mission: m, action: "answer", answer: "deny", why: "not on main", ask: "perm-1", id: "abc" }), f.run, AGENT);
    await handle(call("doer", { mission: m, action: "start", brief: "review leg a", reviewer: true, model: "" }), f.run, AGENT);
    await handle(call("doer", { mission: m, action: "adopt", id: "abc", why: "it reviews", reviewer: true }), f.run, AGENT);
    await handle(call("verdict", { mission: m, leg: "a", verdict: "return", sha: "abc1234", why: "x is wrong" }), f.run, AGENT);
    await handle(call("term", { command: ["sudo", "true"] }), f.run, AGENT);
    await handle(call("term", { command: ["sudo", "dnf", "install", "jq"], name: "jq", wait: "5" }), f.run, AGENT);
    await handle(call("terms", {}), f.run, AGENT);
    await handle(call("terms", { read: "t1" }), f.run, AGENT);
    await handle(call("terms", { keys: "t1", text: "y" }), f.run, AGENT);
    await handle(call("terms", { keys: "t1", text: "ls", enter: true }), f.run, AGENT);
    expect(f.calls.slice(-6)).toEqual([
      ["term", "--wait", "9", "--", "sudo", "true"], ["term", "--name", "jq", "--wait", "5", "--", "sudo", "dnf", "install", "jq"],
      ["terms"], ["terms", "--read", "t1"], ["terms", "--keys", "t1", "y"], ["terms", "--keys", "t1", "ls", "--enter"],
    ]);
    f.calls.splice(-6);
    expect(f.calls).toEqual([
      ["road", m, "--all"], ["road", m], ["road", m, "--memory"],
      ["leg", m, "a", "next", "x y", "--after", "b", "--under", "c", "--waits", "d,e"], ["leg", m, "a", "done", "w (abc123)"], ["leg", m, "a", "done", ""], ["leg", m, "a", "next", "", "--under", "", "--waits", ""],
      ["open", m, "a.1", "t", "--check", "bun test x", "--leg", "a", "--baseline-ok", "tracked"],
      ["log", m, "-", "note: n"], ["close", m, "a.1", "done abc"], ["note", m, "a", "found: f"],
      ["rules", m], ["send", "p/t", "hi"], ["send", "p/t", "why?", "--ask"],
      ...["--third", "--fourth", "--fifth"].map((o) => ["doer", "start", m, "docs", o, "docs work"]),
      ["doer", "start", m, "build a", "--model", "codex/gpt-5", "--mode", "auto-review", "--second", "two legs", "--why", "w"],
      ["doer", "stop", m, "--id", "abc", "--why", "moved"], ["doer", "set", m, "--effort", "low"],
      ["doer", "adopt", m, "it builds", "--second", "tests", "--id", "abc"], ["doer", "close", m, "not needed", "--id", "abc"],
      ["doer", "answer", m, "deny", "not on main", "--id", "abc", "--ask", "perm-1"],
      ["doer", "start", m, "review leg a", "--reviewer"], ["doer", "adopt", m, "it reviews", "--reviewer", "--id", "abc"], ["verdict", m, "a", "return", "abc1234", "x is wrong"],
    ]);
  });
  test("pin: one tool for the list, a pin and an unpin; its card goes as text, and no text of it is read as a flag", async () => {
    const f = fake(), say = async (a: Record<string, unknown>) => ((await handle(call("pin", { mission: "p/s", ...a }), f.run, AGENT)) as any).result.content[0].text;
    await say({}); await say({ pin: "color", text: "Which color?" }); await say({ pin: "color", text: "Which color?", card: "--leg", leg: "color" }); await say({ pin: "color", off: true });
    await say({ pin: "--card", text: "/etc/hostname" });
    expect(f.calls).toEqual([["pin", "p/s"], ["pin", "p/s", "color", "Which color?"], ["pin", "p/s", "color", "Which color?", "--card-text", "--leg", "--leg", "color"], ["unpin", "p/s", "color"], ["pin", "p/s", "--card", "/etc/hostname"]]);
    f.calls.splice(0);
    expect(await say({ off: true })).toBe("give the pin");
    expect(await say({ text: "x" })).toBe("give the pin");
    expect(await say({ pin: "a" })).toBe("give the text of the pin, or off");
    expect(await say({ pin: "a", text: "x", card: "a\0b" })).toBe("the card is no text");
    expect(await say({ pin: "a", text: "x", card: "é".repeat(16 * 1024) + "!" })).toBe("the card is at most 32768 bytes (32 KB)");
    expect(f.calls).toEqual([]);
  });
  test("a tool's answer: out then err, isError on a failing exit; a missing argument runs nothing", async () => {
    const r: any = await handle(call("road", { mission: "p/s" }), fake(1, "", "mission: no such mission\n").run, AGENT);
    expect(r.result).toEqual({ content: [{ type: "text", text: "mission: no such mission" }], isError: true });
    const f = fake();
    const m: any = await handle(call("leg", { mission: "p/s", leg: "a" }), f.run, AGENT);
    expect(m.result).toEqual({ content: [{ type: "text", text: "missing: state" }], isError: true });
    expect(f.calls).toEqual([]);
    for (const name of ["claim", "free", "who"]) {
      const r: any = await handle(call(name, { mission: "p/s", paths: ["a.ts"] }), f.run, AGENT);
      expect(r.error.code).toBe(-32602);
    }
    expect(f.calls).toEqual([]);
    expect(await handle(call("rm", {}), f.run, AGENT)).toEqual({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "no tool rm" } });
  });
  test("a wrong type, an unknown argument or a wrong state runs nothing", async () => {
    const f = fake();
    const say = async (name: string, a: unknown) => ((await handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: a } } as any, f.run, AGENT)) as any);
    expect((await say("road", { mission: ["p/s"] })).result).toEqual({ content: [{ type: "text", text: "mission must be a string" }], isError: true });
    expect((await say("road", { mission: "p/s", all: "true" })).result.content[0].text).toBe("all must be a boolean");
    expect((await say("road", { mission: "p/s", force: true })).result.content[0].text).toBe("no argument force");
    expect((await say("road", { mission: "p/s", constructor: "x" })).result.content[0].text).toBe("no argument constructor");
    expect((await say("leg", { mission: "p/s", leg: "a", state: "sideways" })).result.content[0].text).toBe("state: one of done, now, next, ask, cut");
    expect((await say("road", [1])).error.code).toBe(-32602);
    expect((await say("send", { mission: "p/t", text: "--ask" })).result.content[0].text).toBe("the text cannot be --ask");
    expect((await say("term", { command: ["true"], wait: "15" })).result.content[0].text).toBe("wait: minutes, more than 0 and at most 9");
    expect((await say("term", { command: ["true"], wait: "soon" })).result.content[0].text).toBe("wait: minutes, more than 0 and at most 9");
    expect((await say("terms", { read: "t1", keys: "t2", text: "x" })).result.content[0].text).toBe("give read or keys, not both");
    expect((await say("terms", { keys: "t2" })).result.content[0].text).toBe("keys needs text");
    expect(TOOLS.find((t) => t.name === "send")?.description).toContain("without ask the message goes as the human's word");
    expect(TOOLS.find((t) => t.name === "send")?.description).toContain("project manager");
    expect(f.calls).toEqual([]);
  });
  test("a tool that writes needs to know who asks; one that reads does not", async () => {
    const f = fake();
    const w: any = await handle(call("note", { mission: "p/s", leg: "a", text: "found: x" }), f.run, {});
    expect(w.result.isError).toBe(true);
    expect(w.result.content[0].text).toContain("no PASEO_AGENT_ID");
    for (const [n, a] of [["send", { mission: "p/t", text: "hi" }], ["doer", { mission: "p/s", action: "stop" }]] as const) expect(((await handle(call(n, a), f.run, {})) as any).result.isError).toBe(true);
    await handle(call("road", { mission: "p/s" }), f.run, {});
    await handle(call("rules", { mission: "p/s" }), f.run, {});
    // the list of the pins is a read
    await handle(call("pin", { mission: "p/s" }), f.run, {});
    expect(f.calls).toEqual([["road", "p/s"], ["rules", "p/s"], ["pin", "p/s"]]);
  });
  test("the tools are the ones in TOOLS, no more", () => { expect(TOOLS.length).toBe(13); });
});

describe("mission mcp: the framing", () => {
  /** serve these chunks; the answers, parsed */
  const serve = async (chunks: (string | Buffer)[], run: Run = fake().run, env: Record<string, string> = AGENT) => {
    const out: string[] = [];
    async function* input() { for (const c of chunks) { yield c; await Bun.sleep(1); } }
    await serveMcp({ input: input(), write: (s) => { out.push(s); }, run, env });
    return out.join("").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l));
  };
  const line = (v: unknown) => `${JSON.stringify(v)}\n`;
  test("null, a scalar, an empty batch, bad JSON, a wrong id or version: an error with id null, and the server goes on", async () => {
    const got = await serve(["null\n", "5\n", "\"x\"\n", "[]\n", "{oops\n", line({ jsonrpc: "2.0", id: { a: 1 }, method: "ping" }), line({ jsonrpc: "1.0", id: 4, method: "ping" }), line({ jsonrpc: "2.0", id: 1, method: "ping" })]);
    expect(got.map((g) => [g.id, g.error?.code ?? "ok"])).toEqual([[null, -32600], [null, -32600], [null, -32600], [null, -32600], [null, -32700], [null, -32600], [null, -32600], [1, "ok"]]);
  });
  test("a batch gets one array back, without the notifications", async () => {
    const f = fake();
    const got = await serve([line([{ jsonrpc: "2.0", id: 1, method: "ping" }, { jsonrpc: "2.0", method: "notifications/initialized" }, call("rules", { mission: "p/s" }, 2)])], f.run);
    expect(got).toEqual([[{ jsonrpc: "2.0", id: 1, result: {} }, { jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: "ok" }], isError: false } }]]);
  });
  test("a tool call with an id that is pending already is refused", async () => {
    let free = () => {};
    const run: Run = (argv) => new Promise((done) => { if (argv[0] === "road") free = () => done({ code: 0, out: "road", err: "" }); else done({ code: 0, out: "x", err: "" }); });
    const p = serve([line(call("road", { mission: "p/s" }, 1)), line(call("rules", { mission: "p/s" }, 1)), line({ jsonrpc: "2.0", id: 2, method: "ping" })], run);
    await Bun.sleep(30);
    free();
    const got = await p;
    expect(got.map((g) => [g.id, g.error?.code ?? "ok"])).toEqual([[1, -32600], [2, "ok"], [1, "ok"]]);
  });
  test("a cancel for an id that is not pending changes nothing", async () => {
    const f = fake();
    const got = await serve([line({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 7 } }), line(call("rules", { mission: "p/s" }, 7))], f.run);
    expect(got.map((g) => g.id)).toEqual([7]);
    expect(f.calls).toEqual([["rules", "p/s"]]);
  });
  test("a notification runs nothing and gets no answer, a tools/call one too; an answer from the client is dropped", async () => {
    const f = fake();
    const got = await serve([line({ jsonrpc: "2.0", method: "notifications/initialized" }), line({ jsonrpc: "2.0", method: "tools/call", params: { name: "rules", arguments: { mission: "p/s" } } }),
      line({ jsonrpc: "2.0", id: 5, result: {} }), line({ jsonrpc: "2.0", id: 6, method: "ping" })], f.run);
    expect(got).toEqual([{ jsonrpc: "2.0", id: 6, result: {} }]);
    expect(f.calls).toEqual([]);
  });
  test("a sign split over two reads, CRLF, and a last line with no newline", async () => {
    const f = fake();
    const b = Buffer.from(line(call("note", { mission: "p/s", leg: "a", text: "found: ✔ done" }, 1)).replace("\n", "\r\n"));
    const at = b.indexOf(Buffer.from("✔")) + 1;
    const got = await serve([b.subarray(0, at), b.subarray(at), JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" })], f.run);
    expect(f.calls).toEqual([["note", "p/s", "a", "found: ✔ done"]]);
    expect(got.map((g) => g.id)).toEqual([1, 2]);
  });
  test("a slow call holds back the next call, not a ping; a cancel ends it, with no answer", async () => {
    const calls: string[][] = [];
    const run: Run = (argv, signal) => new Promise((done) => {
      calls.push(argv);
      if (argv[0] !== "road") { done({ code: 0, out: "fast", err: "" }); return; }
      signal?.addEventListener("abort", () => done({ code: 1, out: "", err: "cancelled" }));
    });
    const got = await serve([line(call("road", { mission: "p/s" }, 1)), line(call("rules", { mission: "p/s" }, 2)), line({ jsonrpc: "2.0", id: 3, method: "ping" }),
      line({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } })], run);
    expect(got.map((g) => g.id)).toEqual([3, 2]);
    expect(calls).toEqual([["road", "p/s"], ["rules", "p/s"]]);
  });
  test("a term that waits for the human holds back no other call; a second term and terms wait for it", async () => {
    const calls: string[] = [];
    let free = (): void => {};
    const held = new Promise<void>((go) => { free = go; });
    const run: Run = async (argv) => { calls.push(argv[0] ?? ""); if (argv[0] === "term" && calls.filter((c) => c === "term").length === 1) await held; return { code: 0, out: "ok", err: "" }; };
    const p = serve([line(call("term", { command: ["x"] }, 1)), line(call("term", { command: ["y"] }, 2)), line(call("terms", {}, 3)), line(call("leg", { mission: "p/s", leg: "a", state: "now" }, 4)),
      line(call("road", { mission: "p/s" }, 5)), line({ jsonrpc: "2.0", id: 6, method: "ping" })], run);
    await Bun.sleep(100);
    expect(calls).toEqual(["term", "leg", "road"]);
    free();
    const got = await p;
    const ids = got.map((g) => g.id);
    expect(ids.slice(0, 3).sort()).toEqual([4, 5, 6]);
    expect(ids.slice(3)).toEqual([1, 2, 3]);
    expect(calls).toEqual(["term", "leg", "road", "term", "terms"]);
  });
  test("its input ends: the calls so far are done; those of a doer in a box end with the harness that asked", async () => {
    for (const [env, want] of [[AGENT, ["1 ran", "2 ran"]], [{ ...AGENT, MISSION_DOER_BOX: "pi" }, ["1 cancelled"]]] as const) {
      const said: string[] = [];
      let began = (): void => {};
      const first = new Promise<void>((ok) => { began = ok; });
      const run: Run = (argv, signal) => new Promise((done) => {
        const n = argv[1]!.slice(-1), end = (how: string) => () => { said.push(n + " " + how); done({ code: 0, out: "", err: "" }); };
        signal?.addEventListener("abort", end("cancelled"));
        setTimeout(end("ran"), 30); began();
      });
      await serveMcp({ input: (async function* () { yield [1, 2].map((id) => JSON.stringify(call("rules", { mission: "p/" + id }, id)) + "\n").join(""); await first; })(), write: () => {}, run, env });
      expect([env, said.slice(0, 2)]).toEqual([env, [...want]]);
    }
  });
  test("a cancel of a held term ends it alone: the other lane goes on", async () => {
    const calls: string[] = [];
    const run: Run = (argv, signal) => new Promise((done) => {
      calls.push(argv[0] ?? "");
      if (argv[0] !== "term") { done({ code: 0, out: "ok", err: "" }); return; }
      signal?.addEventListener("abort", () => done({ code: 1, out: "", err: "cancelled" }));
    });
    const got = await serve([line(call("term", { command: ["x"] }, 1)), line(call("road", { mission: "p/s" }, 2)),
      line({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } }), line(call("rules", { mission: "p/s" }, 3))], run);
    expect(got.map((g) => g.id)).toEqual([2, 3]);
    expect(calls).toEqual(["term", "road", "rules"]);
  });
  test("many answers, then the end: every one is out", async () => {
    const got = await serve(Array.from({ length: 300 }, (_, i) => line({ jsonrpc: "2.0", id: i, method: "tools/list" })));
    expect(got.length).toBe(300);
  });
});

describe("mission mcp: the real program over stdio", () => {
  test("open, leg and road through the tools give what the commands give", async () => {
    const d = mkdtempSync(join(tmpdir(), "mission-mcp-")), proj = join(d, "proj");
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(d, "config.json"), JSON.stringify({ projects: { demo: proj }, ledgerDir: join(d, "led"), paseoHome: join(d, "ph") }));
    // the lead of demo/one, as Paseo keeps its record
    mkdirSync(join(d, "ph", "agents", "x"), { recursive: true });
    writeFileSync(join(d, "ph", "agents", "x", "lead1.json"), JSON.stringify({ id: "lead1", labels: { project: "demo", mission: "one", role: "lead" }, metadata: { mission: { key: "demo/one" } } }));
    const env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: d, MISSION_CONFIG: join(d, "config.json"), MISSION_NOW: "1797235200", PASEO_AGENT_ID: "lead1" };
    const main = join(import.meta.dir, "..", "cmds", "mission.ts");
    // the stdio tools run in the agent's own environment, as its shell does: a lead there adds no leg (roles-build.3);
    // the human adds it, and the lead takes it
    const { PASEO_AGENT_ID: _, ...human } = env;
    expect(spawnSync(process.execPath, [main, "leg", "demo/one", "build", "next", "the build"], { env: { ...human, MISSION_HUMAN: "1" }, cwd: proj, encoding: "utf8" }).status).toBe(0);
    const p = spawn(process.execPath, [main, "mcp"], { env, cwd: proj, stdio: ["pipe", "pipe", "inherit"] });
    let got = "";
    p.stdout.on("data", (b: Buffer) => { got += b.toString(); });
    const msgs = [
      { jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      call("open", { mission: "demo/one", stream: "s1", text: "first", check: "false" }, 2),
      call("leg", { mission: "demo/one", leg: "build", state: "now", what: "the build" }, 3),
      call("road", { mission: "demo/one" }, 4),
      call("leg", { mission: "demo/one", leg: "build", state: "sideways", what: "x" }, 5),
      call("note", { mission: "demo/two", leg: "build", text: "found: not mine" }, 6),
      // this stdio server runs under bun test, not under a provider the daemon started: it is a shell (roles-build.3)
      call("doer", { mission: "demo/one", action: "start", brief: "the brief" }, 7),
    ];
    for (const m of msgs) p.stdin.write(`${JSON.stringify(m)}\n`);
    p.stdin.end();
    const code = await new Promise<number | null>((done) => p.on("close", done));
    expect(code).toBe(0);
    const out = got.trim().split("\n").map((l) => JSON.parse(l));
    expect(out.map((o) => o.id)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(out[1].result.tools.length).toBe(13);
    expect(out[2].result).toEqual({ content: [{ type: "text", text: "ledger demo/one: open s1 (check: proxy, fails first: yes)" }], isError: false });
    expect(out[3].result.isError).toBe(false);
    const road = spawnSync(process.execPath, [main, "road", "demo/one"], { env, cwd: proj, encoding: "utf8" });
    expect(out[4].result).toEqual({ content: [{ type: "text", text: road.stdout.replace(/\n+$/, "") }], isError: false });
    expect(out[4].result.content[0].text).toContain("the build");
    expect(out[5].result.isError).toBe(true);
    // the scope of the command holds through the tool: a lead writes only to its own mission
    expect(out[6].result).toEqual({ content: [{ type: "text", text: "mission: this ledger is demo/two. Your mission is demo/one. Do not take its work. Ask its lead: mission send demo/two \"...\"" }], isError: true });
    expect(out[7].result).toEqual({ content: [{ type: "text", text: "mission: an agent's shell cannot start a doer of demo/one: use the mission tool mission_doer." }], isError: true });
  }, 60_000);
});
