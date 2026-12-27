// A lead whose account is out goes to an account of the other kind only with a mode that is known there: what is sent to Paseo is looked at,
// as with no mode Codex takes what the settings of its home say. The first two come from mission/app's study.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { portOn } from "../../server/daemon-port.ts";
import { keepAccounts } from "../../server/rotation.ts";
import type { Config, PortAgent, PortUsage } from "../../src/mission/types.ts";

const NOW = Date.parse("2026-12-27T10:00:00Z");
const CLAUDE = { provider: "violet", model: "claude-opus-5-5", thinking: "high", mode: "auto" }, CODEX = { provider: "codex", model: "gpt-6.3-astra", thinking: "high", mode: "auto-review" };
type Sent = { provider: string; model: string | null; modeId: string | null; thinkingOptionId: string | null };
type Read = () => Promise<string[]>;

/** a machine with a Claude account "violet", a second one "indigo", and Codex; the lead's account is out and only to has room */
function machine(o: { lead?: typeof CLAUDE; to?: string; strategy?: "configured" | "same-family-first"; fallback?: string[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "model-map-")), lead = { id: "lead-01", labels: { role: "lead", project: "shop", mission: "orders" }, status: "running", metadata: {}, busy: true, updatedAt: "", lastError: "", ...(o.lead ?? CLAUDE) } as unknown as PortAgent;
  const ids = ["violet", "indigo", "codex"], sent: Sent[] = [], said: string[] = [], to = o.to ?? "codex";
  const w = { profiles: true, now: NOW, lead, to, told: 0, modes: async (p: string): Promise<{ modes: { id: string }[] }> => ({ modes: (p === "codex" ? ["auto", "auto-review", "read-only"] : ["auto", "default"]).map((id) => ({ id })) }) };
  const usage = () => ids.map((id): PortUsage => ({ id, status: "available", error: "", windows: [{ id: "5h", usedPct: id === w.to ? 10 : 99, resetsAt: new Date(w.now + 3_600_000).toISOString() }] }));
  const cfg: Config = { projects: {}, ledgerDir: dir, lead: "violet/claude-opus-5-5", mode: "auto", thinking: "high", reporterThinking: "", ctxMax: 1, checkTimeout: "1", checkTimeoutRun: "1", home: dir, paseoHome: dir, claudeHome: dir, cacheDir: dir, worktrees: {},
    rotation: { accounts: ids.filter((x) => !o.fallback?.includes(x)), switchAt: 95, ...(o.fallback ? { fallback: o.fallback } : {}) }, rotationStrategy: { fallback: o.strategy ?? "configured" } };
  const port = {
    ...portOn({
      getDaemonConfig: async () => { if (!w.profiles) throw new Error("no profiles"); return { config: { providers: { violet: { extends: "claude" }, indigo: { extends: "claude" } } } }; },
      listProviderModes: (p: string) => w.modes(p), listAgentQueue: async () => ({ held: false, items: [] }), sendAgentMessage: async () => { w.told++; },
      switchAgentProvider: async (_: string, { provider, model, modeId, thinkingOptionId }: Sent) => { sent.push({ provider, model, modeId, thinkingOptionId }); },
    }),
    agents: async () => [structuredClone(lead)], providers: async () => ids, usage: async () => usage(),
  };
  const keeper = keepAccounts({ cfg, everyMs: 0, now: () => w.now, probeFile: join(dir, "none.json"), say: (l) => { said.push(l); }, ports: async () => ({ ports: [{ name: "home", port }], close: async () => {} }) });
  return { w, sent, said, look: () => keeper.look(), end: () => { keeper.close(); rmSync(dir, { recursive: true, force: true }); } };
}
const TO_CODEX = { provider: "codex", model: null, modeId: "auto-review", thinkingOptionId: null }, stays = (why: string, on = "violet") => "accounts: lead lead-01 (shop/orders) on home stays on " + on + ": " + why;

test("Claude auto goes to Codex as auto-review and back as auto, with no model or effort of the other kind", async () => {
  for (const strategy of ["configured", "same-family-first"] as const) {
    const a = machine({ strategy }), b = machine({ strategy, lead: CODEX, to: "violet" });
    try { await a.look(); await b.look(); expect([strategy, a.sent, b.sent]).toEqual([strategy, [TO_CODEX], [{ ...TO_CODEX, provider: "violet", modeId: "auto" }]]); } finally { a.end(); b.end(); }
  }
});

test("with profiles that do not read nobody is sent anywhere, for each strategy; the look after they do moves the lead", async () => {
  for (const strategy of ["configured", "same-family-first"] as const) {
    const m = machine({ strategy }); m.w.profiles = false;
    try {
      await m.look(); await m.look(); await m.look(); expect([strategy, m.sent, m.said.length]).toEqual([strategy, [], 1]);
      if (strategy === "configured") expect(m.said).toEqual([stays("the kind of account violet is not known: no move to codex")]);
      m.w.profiles = true; await m.look(); expect([strategy, m.sent]).toEqual([strategy, [TO_CODEX]]);
    } finally { m.end(); }
  }
});

const good = machine(); const read = good.w.modes; good.end();
const lost: [string, () => ReturnType<typeof read>, string][] = [
  ["a read of the modes that never answers", () => new Promise(() => {}), "the modes of codex do not read"],
  ["a read that fails", async () => { throw new Error("no answer"); }, "the modes of codex do not read"],
  ["an empty list", async () => ({ modes: [] }), "the modes of codex do not read"],
  ["a list with no such mode", async () => ({ modes: [{ id: "auto" }, { id: "full-access" }] }), "codex does not list the mode auto-review"],
];
for (const [how, modes, why] of lost) for (const fallback of [undefined, ["codex"]]) test(how + (fallback ? ", to a fallback" : "") + ": the lead stays, said once, and the look after it moves the lead", async () => {
  const m = machine({ fallback }); m.w.modes = modes;
  try {
    await m.look(); await m.look(); expect([m.sent, m.said]).toEqual([[], [stays(why + ": no move to codex")]]);
    m.w.modes = read; await m.look(); expect(m.sent).toEqual([TO_CODEX]);
  } finally { m.end(); }
}, 30_000);

test("to an account of the same kind it goes with its own mode, model and effort, list or none; to such a fallback with its mode", async () => {
  for (const [fallback, model, thinkingOptionId] of [[undefined, CLAUDE.model, "high"], [["indigo"], null, null]] as const) {
    const m = machine({ to: "indigo", lead: { ...CLAUDE, mode: "bypassPermissions" }, ...(fallback ? { fallback: [...fallback] } : {}) }); m.w.modes = async () => ({ modes: [] });
    try { await m.look(); expect(m.sent).toEqual([{ provider: "indigo", model, modeId: "bypassPermissions", thinkingOptionId }]); } finally { m.end(); }
  }
});

test("a third account that never answers takes only its own list away: both directions move", async () => {
  const a = machine(), b = machine({ lead: CODEX, to: "violet" });
  for (const m of [a, b]) m.w.modes = (p) => p === "indigo" ? new Promise(() => {}) : read(p);
  try { await Promise.all([a.look(), b.look()]); expect([a.sent, b.sent, a.said.length, b.said.length]).toEqual([[TO_CODEX], [{ ...TO_CODEX, provider: "violet", modeId: "auto" }], 1, 1]); } finally { a.end(); b.end(); }
}, 30_000);

test("an account of the same kind whose list does not have the lead's mode: it stays, rolling or fallback, and goes when the list has it", async () => {
  for (const fallback of [undefined, ["indigo"]]) {
    const m = machine({ to: "indigo", lead: { ...CLAUDE, mode: "bypassPermissions" }, fallback });
    try {
      await m.look(); await m.look(); expect([m.sent, m.said]).toEqual([[], [stays("indigo does not list its mode bypassPermissions: no move to indigo")]]);
      m.w.modes = async () => ({ modes: [{ id: "auto" }, { id: "bypassPermissions" }] }); await m.look(); expect(m.sent.map((s) => [s.provider, s.modeId])).toEqual([["indigo", "bypassPermissions"]]);
    } finally { m.end(); }
  }
});

test("why a lead stays is said again when it is another reason, on another account after a move by hand, and after a move that went well", async () => {
  const none = async () => ({ modes: [] }), NONE = "the modes of codex do not read: no move to codex", other = "codex does not list the mode auto-review: no move to codex";
  const m = machine(), on = async (provider: string, modes: typeof none) => { m.w.lead.provider = provider; m.w.modes = modes; await m.look(); await m.look(); return m.said.splice(0); };
  try {
    expect(await on("violet", none)).toEqual([stays(NONE)]);
    expect(await on("violet", async () => ({ modes: [{ id: "auto" }] }) as never)).toEqual([stays(other)]);
    expect(await on("indigo", async () => ({ modes: [{ id: "auto" }] }) as never)).toEqual([stays(other, "indigo")]);
    expect(await on("violet", none)).toEqual([stays(NONE)]);
    m.w.modes = read; await m.look(); expect([m.sent, m.said.splice(0).length]).toEqual([[TO_CODEX], 1]);
    // somebody puts it back, a day later
    m.w.now += 86_400_000; expect(await on("violet", none)).toEqual([stays(NONE)]);
  } finally { m.end(); }
});

test("a lead whose mode is changed while the lists are read does not move with the old one: the next look plans it again", async () => {
  for (const [lead, modes] of [[CLAUDE, read], [{ ...CLAUDE, mode: "bypassPermissions" }, async () => { throw new Error("no answer"); }]] as [typeof CLAUDE, typeof read][]) {
    const m = machine({ lead, ...(lead === CLAUDE ? {} : { to: "indigo" }) }); m.w.modes = async (p) => { m.w.lead.mode = "plan"; return modes(p); };
    try {
      await m.look(); expect([m.sent, m.said.splice(0)]).toEqual([[], [stays("its mode is plan now")]]);
      await m.look(); if (lead === CLAUDE) { expect([m.sent, m.said.splice(0)]).toEqual([[], [stays("its mode plan has no equal on Codex: no move to codex")]]); m.w.modes = read; m.w.lead.mode = "auto"; await m.look(); expect(m.sent).toEqual([TO_CODEX]); }
      else expect(m.sent.map((s) => s.modeId)).toEqual(["plan"]);
    } finally { m.end(); }
  }
});

test("why a lead stayed is said again after it went on by itself", async () => {
  const m = machine(), why = stays("the modes of codex do not read: no move to codex"), said = () => m.said.splice(0).filter((l) => l.startsWith("accounts: lead ")); m.w.modes = async () => ({ modes: [] });
  try {
    Object.assign(m.w.lead, { status: "error", busy: false, lastError: "You've hit your limit", updatedAt: new Date(NOW - 60_000).toISOString() }); await m.look(); await m.look(); expect(said()).toEqual([why]);
    m.w.to = "violet"; m.w.now += 86_400_000; await m.look(); expect([m.w.told, said()]).toEqual([1, ["accounts: lead lead-01 on home goes on: violet is back"]]);
    Object.assign(m.w.lead, { status: "running", busy: true, lastError: "" }); m.w.to = "codex"; m.w.now += 3_600_000; await m.look(); expect([m.sent, said()]).toEqual([[], [why]]);
  } finally { m.end(); }
});

test("an account has five seconds for its modes: an answer in that time is used, a later one is not, and no timer stays", async () => {
  const set = globalThis.setTimeout, clear = globalThis.clearTimeout, open = new Set<unknown>();
  globalThis.setTimeout = ((f: () => void, ms?: number) => { const t = set(() => { open.delete(t); f(); }, ms); open.add(t); return t; }) as typeof setTimeout;
  globalThis.clearTimeout = ((t: Timer) => { open.delete(t); clear(t); }) as typeof clearTimeout;
  try {
    for (const [ms, sent] of [[4000, [TO_CODEX]], [6000, []]] as const) {
      const m = machine(); m.w.modes = (p) => p === "codex" ? new Promise((done) => set(() => done(read(p)), ms)) : read(p);
      try { await m.look(); expect([ms, m.sent, open.size]).toEqual([ms, [...sent], 0]); } finally { m.end(); }
    }
  } finally { globalThis.setTimeout = set; globalThis.clearTimeout = clear; }
}, 30_000);

test("no mode, read as nothing in one read and as an empty word in the next, is the same: the lead still moves to its own kind", async () => {
  const m = machine({ to: "indigo" }); m.w.lead.mode = undefined;
  m.w.modes = async (p) => { m.w.lead.mode = "" as never; return read(p); };
  try { await m.look(); expect(m.sent.map((s) => s.provider)).toEqual(["indigo"]); } finally { m.end(); }
});
