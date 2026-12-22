// b-cut step 2: a link cut during a call. Home dials again; the host sends the held call again with the same id;
// home's store runs it once and the reply comes over the new link.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { missionLink } from "../server/mission-link.ts";
import { watchLinkedLeads } from "../server/linked-leads.ts";
import { callStore, type Kept } from "../server/link-calls.ts";
import { tokenStore, leadTokensFile } from "../server/lead-tokens.ts";
import type { LeadMcp } from "../server/lead-mcp.ts";

const ok = (text: string): Kept => ({ text, isError: false });

// B's plugin as home reaches it: each dial is one connection; a cut connection refuses every request
function hostB(link: ReturnType<typeof missionLink>) {
  const dials: { cut(): void }[] = [];
  const dial = () => {
    let dead = false, observer: any, stop: AbortController | undefined;
    const c = {
      async invokePluginRpc(_p: string, method: string, input: any) {
        if (dead) throw new Error("connection closed");
        if (method === "mission.reply") return link.reply(input.agent, input.id, input.result);
        throw new Error("unexpected " + method);
      },
      observePluginRpc(_p: string, _m: string, input: { agent: string }) {
        stop = new AbortController();
        const signal = stop.signal;
        return {
          ready: Promise.resolve(),
          subscribe(o: any) {
            observer = o;
            link.attach(input.agent, async (event) => {
              if (dead) throw new Error("connection closed");
              o.update({ type: "plugin.rpc.event", payload: { event } });
            }, signal);
            return () => {};
          },
          release: async () => { stop?.abort(); },
        };
      },
    };
    dials.push({ cut() { dead = true; stop?.abort(); observer?.update({ type: "plugin.rpc.closed", payload: { error: "cut" } }); } });
    return { c, close: async () => { dead = true; stop?.abort(); } };
  };
  return { dial, dials };
}

function setup(timeoutMs = 5000) {
  const d = mkdtempSync(join(tmpdir(), "link-resend-"));
  const file = leadTokensFile(d);
  tokenStore(file).mint({ agentId: "lead-b", mission: "p/s", serverId: "srv-b", plugin: "mission" });
  const link = missionLink(timeoutMs), b = hostB(link);
  let runs = 0, release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const server = { async linked() { runs++; await gate; return ok("logged " + runs); } } as unknown as LeadMcp;
  const lines: string[] = [];
  const stop = watchLinkedLeads(file, async () => ({ c: {}, close: async () => {} }), server, () => {}, (l) => lines.push(l),
    async () => b.dial(), callStore(join(d, ".link-calls.jsonl")));
  const linked = async () => { for (let i = 0; i < 100 && !link.connected("lead-b"); i++) await Bun.sleep(20); return link.connected("lead-b"); };
  return { d, link, b, release, runs: () => runs, lines, linked,
    done: async () => { await stop(); rmSync(d, { recursive: true, force: true }); } };
}

test("a call held over a cut link gets its one result over the new link", async () => {
  const s = setup();
  try {
    expect(await s.linked()).toBe(true);
    const call = s.link.call("lead-b", "mission_log", { mission: "p/s" });
    for (let i = 0; i < 50 && s.runs() === 0; i++) await Bun.sleep(10);
    expect(s.runs()).toBe(1);
    s.b.dials[0].cut();
    expect(s.link.connected("lead-b")).toBe(false);
    // home dials again; B sends the held call again; home waits for the same run
    expect(await s.linked()).toBe(true);
    expect(s.b.dials).toHaveLength(2);
    s.release();
    expect(await call).toEqual(ok("logged 1"));
    expect(s.runs()).toBe(1);
    expect(s.lines.some((l) => l.includes("dialing again"))).toBe(true);
    // the new link carries new calls
    expect(await s.link.call("lead-b", "mission_road", { mission: "p/s" })).toEqual(ok("logged 2"));
  } finally { await s.done(); }
});

test("a call that ran while the link was cut gets its kept result, not a second run", async () => {
  const s = setup();
  try {
    expect(await s.linked()).toBe(true);
    const call = s.link.call("lead-b", "mission_log", { mission: "p/s" });
    for (let i = 0; i < 50 && s.runs() === 0; i++) await Bun.sleep(10);
    s.b.dials[0].cut();
    // the run ends while the link is cut: its reply is lost
    s.release();
    await Bun.sleep(20);
    expect(await s.linked()).toBe(true);
    expect(await call).toEqual(ok("logged 1"));
    expect(s.runs()).toBe(1);
  } finally { await s.done(); }
});

test("a held call ends unknown at its timer when home does not come back; new calls are not sent", async () => {
  const link = missionLink(50);
  const stop = new AbortController();
  const pushed: string[] = [];
  link.attach("a", async (c) => { pushed.push(c.id); }, stop.signal);
  const held = link.call("a", "mission_log", {});
  const stream = link.call("a", "mcp.call", {}, undefined, {});
  stop.abort();
  // a stream cannot go on over a new link
  expect((await stream).text).toContain("unknown");
  expect((await link.call("a", "mission_road", {})).text).toContain("not sent");
  expect((await held).text).toContain("unknown");
  // a session with nothing held is gone: home may link again
  link.attach("a", async () => {}, new AbortController().signal);
  expect(link.connected("a")).toBe(true);
  expect(pushed).toHaveLength(2);
});

test("a push that fails just before the drop is seen is still held and sent again", async () => {
  const link = missionLink(5000);
  const first = new AbortController();
  link.attach("a", async () => { throw new Error("closed"); }, first.signal);
  const held = link.call("a", "mission_log", {});
  await Bun.sleep(1200);
  first.abort();
  const pushed: string[] = [];
  link.attach("a", async (c) => { pushed.push(c.id); }, new AbortController().signal);
  expect(pushed).toHaveLength(1);
  link.reply("a", pushed[0], ok("done"));
  expect(await held).toEqual(ok("done"));
});

test("home dialing again sends each held call once more with its id; a second live link is refused", async () => {
  const link = missionLink(1000);
  const first = new AbortController();
  const pushed: string[] = [];
  link.attach("a", async (c) => { pushed.push(c.id); }, first.signal);
  const held = link.call("a", "mission_log", {});
  first.abort();
  link.attach("a", async (c) => { pushed.push(c.id); }, new AbortController().signal);
  expect(() => link.attach("a", async () => {}, new AbortController().signal)).toThrow("already linked");
  expect(pushed).toHaveLength(2);
  expect(pushed[1]).toBe(pushed[0]);
  expect(link.reply("a", pushed[0], ok("done"))).toBe(true);
  expect(await held).toEqual(ok("done"));
});
