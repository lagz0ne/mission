// A message to a lead never cuts its running turn (shim H1). Paseo 0.21 reads a send with no behaviour and no sender as
// an interrupt (server session.js: send() with activeTurnBehavior "interrupt" and clearPendingPermissions true), so the
// port always names one: "steer" when the caller asks for it, else "queue". A far lead's mission send, a home lead's
// send and the rotation keeper's go-on all come to the port with steer false.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";

import { disk } from "../server/disk.ts";
import { type Opener, paseoLink } from "../cmds/link.ts";
import { portOn } from "../server/daemon-port.ts";
import { keepKnown as keepAccounts } from "./known-kinds.ts";
import { hostOf } from "../src/mission/deps.ts";
import { mission } from "../src/mission/index.ts";
import type { Config, Host, PaseoPort, PortAgent, PortUsage } from "../src/mission/types.ts";

type Sent = { id: string; text: string; opts: Record<string, unknown> };
/** a daemon client that keeps each sendAgentMessage */
const client = (sent: Sent[], running: (id: string) => boolean = () => true) => ({
  listAgentQueue: async () => ({ items: [], held: false }),
  sendAgentMessage: async (id: string, text: string, opts: Record<string, unknown> = {}) => {
    sent.push({ id, text, opts });
    if (opts.activeTurnBehavior !== "queue") return {};
    // Paseo 0.21.3 (agent-messages/guidance.js describeAgentMessage): a queue send is "queued", idle or not
    return { deliveryStatus: "queued", guidance: running(id) ? "Queued, not delivered yet. The agent is working and reads your message when its current turn ends."
      : opts.sourceAgentId ? "Queued. The agent is idle, so your message starts a turn in about 2 seconds." : "The agent is idle, so your message starts a turn now." };
  },
});

test("the port names a behaviour on every send: queue unless steer is asked; never left to Paseo's default", async () => {
  const sent: Sent[] = [];
  const P = portOn(client(sent));
  await P.send("a1", "far or keeper", { steer: false, from: "" });
  await P.send("a1", "home lead", { steer: false, from: "lead-b" });
  await P.send("a1", "human", { steer: true, from: "" });
  expect(sent.map((s) => [s.text, s.opts.activeTurnBehavior, s.opts.sourceAgentId])).toEqual([
    ["far or keeper", "queue", undefined], ["home lead", "queue", "lead-b"], ["human", "steer", undefined],
  ]);
});

test("a sender goes with its name, and the server of its daemon when that is another one; a host too old for it gets none", async () => {
  const sent: Sent[] = [], both = { agentMessageProvenance: true, agentMessageBatching: true };
  let features: Record<string, boolean> = both;
  const P = portOn({ ...client(sent), getLastServerInfoMessage: () => ({ features }) });
  const all = async () => {
    sent.length = 0;
    for (const how of [{ from: "" }, { from: "near" }, { from: "far", fromHost: "srv_b" }]) await P.send("a1", "x", { steer: false, ...how });
    return sent.map((s) => [s.opts.sourceAgentId, s.opts.sourceAgentServerId, s.opts.activeTurnBehavior]);
  };
  const none = [undefined, undefined, "queue"];
  expect(await all()).toEqual([none, ["near", undefined, "queue"], ["far", "srv_b", "queue"]]);
  // knows a sender, but not one of another daemon: its bare id would read as an agent of this one
  features = { agentMessageProvenance: true };
  expect(await all()).toEqual([none, ["near", undefined, "queue"], none]);
  features = {};
  expect(await all()).toEqual([none, none, none]);
});

const NOW = Date.parse("2026-12-16T09:00:00Z");
const base: Config = { projects: {}, ledgerDir: "/l", lead: "claude/claude-opus-5-5", mode: "", thinking: "", reporterThinking: "", ctxMax: 1,
  checkTimeout: "1", checkTimeoutRun: "1", home: "/h", paseoHome: "/p", claudeHome: "/c", cacheDir: "/k", worktrees: {} };
const lead = (id: string, status: string, more: Partial<PortAgent> = {}): PortAgent => ({ id, title: "m: p/m", status, metadata: {}, workspaceId: "w", cwd: "/w",
  createdAt: "2026-12-16T00:00:00Z", background: false, provider: "claude", model: "claude-opus-5-5", mode: "bypassPermissions", thinking: "high",
  labels: { role: "lead", project: "p", mission: "m" }, ...more });

test("the keeper's go-on to a stopped lead names queue, so a turn that starts meanwhile is not cut", async () => {
  const sent: Sent[] = [];
  // the lead stopped on its limit at 06:00 (reset 07:00): its account is back now
  const stopped = lead("ddddddd-1", "idle", { lastError: "You've hit your session limit · resets 7am (UTC)", updatedAt: new Date(NOW - 3 * 3_600_000).toISOString() });
  const port = { ...portOn(client(sent)), usage: async () => [] as PortUsage[], agents: async () => [stopped], providers: async () => ["claude", "claude-b"],
    switchProvider: async () => {} } as PaseoPort;
  const k = keepAccounts({ cfg: { ...base, rotation: { accounts: ["claude", "claude-b"], switchAt: 95 } }, ports: async () => ({ ports: [{ name: "box", port }], close: async () => {} }), now: () => NOW, everyMs: 0 });
  await k.look(); k.close();
  expect(sent.map((s) => [s.id, s.opts.activeTurnBehavior])).toEqual([["ddddddd-1", "queue"]]);
});

const d = mkdtempSync(join(tmpdir(), "send-behaviour-"));
afterAll(() => rmSync(d, { recursive: true, force: true }));

type Remote = { mission: string; host: string; name: string };
/** mission send through the real app scope, to the one lead of p/m (running or idle), over portOn and a fake client */
async function sendAs(status: string, calls: { text: string; agentId: string; remote?: Remote; sender?: string }[]) {
  const proj = join(d, "proj"), ledgers = join(d, "ledgers");
  mkdirSync(join(proj, "docs", "handoff"), { recursive: true }); mkdirSync(join(ledgers, "p"), { recursive: true });
  writeFileSync(join(proj, "docs", "handoff", "m.md"), "# m\n");
  writeFileSync(join(ledgers, "p", "m.jsonl"), "");
  const sent: Sent[] = [];
  const target = lead("tttttttt-1", status, { cwd: proj });
  const port = { ...portOn(client(sent, () => status === "running")), agents: async () => [target], workspaces: async () => [] } as unknown as PaseoPort;
  const said = { out: "", err: "" };
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: (t) => { said.out += t; }, say: (l) => { said.out += l + "\n"; }, err: (t) => { said.err += t; } }) });
  const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port, close: async () => {} }) }) });
  const app = mission({ cfg: { ...base, projects: { p: proj }, ledgerDir: ledgers, paseoHome: join(d, "ph"), home: d, cacheDir: join(d, "cache") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
  const live = await createScope({ clock: makeTestClock({ now: NOW }), capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
  const codes: number[] = [];
  try {
    for (const c of calls) codes.push(await live.run(app.main, { input: { argv: ["send", "p/m", c.text], agentId: c.agentId, taskActor: "", cwd: proj,
      ...(c.remote ? { remote: c.remote } : {}), ...(c.sender ? { sender: c.sender } : {}) } }));
  } finally { await live.close(); }
  return { sent, said, codes };
}

test("mission send: a far lead, a home lead and a sender on a host queue; the human at a shell steers", async () => {
  const { sent, said, codes } = await sendAs("running", [
    { text: "from far", agentId: "far-lead-1", remote: { mission: "q/other", host: "srv_b", name: "b" } },
    { text: "from home", agentId: "home-lead-1" },
    // a sender (server/lead-mcp.ts asSender): no agent id, no remote; MISSION_FAR_SENDER names it
    { text: "From tick on host b: build done", agentId: "", sender: "tick" },
    { text: "from the human", agentId: "" },
  ]);
  expect(codes).toEqual([0, 0, 0, 0]);
  expect(said.err).toBe("");
  expect(sent.map((s) => [s.text, s.opts.activeTurnBehavior, s.opts.sourceAgentId ?? ""])).toEqual([
    ["(from the lead of q/other, on another host) from far", "queue", "far-lead-1"], ["from home", "queue", "home-lead-1"],
    ["From tick on host b: build done", "queue", ""], ["from the human", "steer", ""],
  ]);
  expect(sent.map((s) => s.opts.sourceAgentServerId)).toEqual(["srv_b", undefined, undefined, undefined]);
});

test("mission send says queued only when the target runs; to an idle one it says what the bash CLI said", async () => {
  const running = await sendAs("running", [{ text: "hi", agentId: "home-lead-1" }]);
  expect(running.said.out).toContain("queued");
  expect(running.said.out).toContain("Queued, not delivered yet.");
  for (const who of [{ text: "hi", agentId: "home-lead-1" }, { text: "hi", agentId: "", sender: "tick" }]) {
    const idle = await sendAs("idle", [who]);
    expect(idle.sent[0]?.opts.activeTurnBehavior).toBe("queue");
    expect(idle.said.out).toContain("Message sent, not waiting for completion");
    expect(idle.said.out).not.toContain("queued");
    expect(idle.said.out).not.toContain("idle");
  }
});
