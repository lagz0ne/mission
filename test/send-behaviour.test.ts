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

import { disk } from "../cmds/host.ts";
import { type Opener, paseoLink } from "../cmds/link.ts";
import { portOn } from "../server/daemon-port.ts";
import { keepAccounts } from "../server/rotation.ts";
import { hostOf } from "../src/mission/deps.ts";
import { mission } from "../src/mission/index.ts";
import type { Config, Host, PaseoPort, PortAgent, PortUsage } from "../src/mission/types.ts";

type Sent = { id: string; text: string; opts: Record<string, unknown> };
/** a daemon client that keeps each sendAgentMessage */
const client = (sent: Sent[]) => ({
  sendAgentMessage: async (id: string, text: string, opts: Record<string, unknown> = {}) => { sent.push({ id, text, opts }); return { deliveryStatus: "queued" }; },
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

test("mission send: a far lead and a home lead queue; the human at a shell steers", async () => {
  const proj = join(d, "proj"), ledgers = join(d, "ledgers");
  mkdirSync(join(proj, "docs", "handoff"), { recursive: true }); mkdirSync(join(ledgers, "p"), { recursive: true });
  writeFileSync(join(proj, "docs", "handoff", "m.md"), "# m\n");
  writeFileSync(join(ledgers, "p", "m.jsonl"), "");
  const sent: Sent[] = [];
  const target = lead("tttttttt-1", "running", { cwd: proj });
  const port = { ...portOn(client(sent)), agents: async () => [target], workspaces: async () => [] } as unknown as PaseoPort;
  const said = { out: "", err: "" };
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: (t) => { said.out += t; }, say: (l) => { said.out += l + "\n"; }, err: (t) => { said.err += t; } }) });
  const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port, close: async () => {} }) }) });
  const app = mission({ cfg: { ...base, projects: { p: proj }, ledgerDir: ledgers, paseoHome: join(d, "ph"), home: d, cacheDir: join(d, "cache") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
  const live = await createScope({ clock: makeTestClock({ now: NOW }), capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
  try {
    const run = (text: string, agentId: string, remote?: { mission: string; host: string; name: string }) =>
      live.run(app.main, { input: { argv: ["send", "p/m", text], agentId, taskActor: "", cwd: proj, ...(remote ? { remote } : {}) } });
    expect(await run("from far", "far-lead-1", { mission: "q/other", host: "srv_b", name: "b" })).toBe(0);
    expect(await run("from home", "home-lead-1")).toBe(0);
    expect(await run("from the human", "")).toBe(0);
  } finally { await live.close(); }
  expect(said.err).toBe("");
  expect(sent.map((s) => [s.id, s.opts.activeTurnBehavior, s.opts.sourceAgentId ?? ""])).toEqual([
    ["tttttttt-1", "queue", ""], ["tttttttt-1", "queue", "home-lead-1"], ["tttttttt-1", "steer", ""],
  ]);
});