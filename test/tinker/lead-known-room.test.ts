// A lead goes to an account of the other kind only when that account is known to work (src/mission/accounts.ts planMoves): on
// 2026-12-27 a lead near its limit was sent to a Codex with no sign-in, which gives no usage reading, and its turn was stopped for it.
import { expect, test } from "bun:test";

import { accountMemory } from "../../server/account-memory.ts";
import { keepAccounts } from "../../server/rotation.ts";
import { rotationStrategyOf } from "../../shared/rotation-strategy.ts";
import type { Config, PaseoPort, PortAgent, PortUsage } from "../../src/mission/types.ts";

const NOW = Date.parse("2026-12-27T13:26:00Z"), MIN = 60_000, HOUR = 60 * MIN;
const iso = (ms: number): string => new Date(ms).toISOString();
const base: Config = { projects: {}, ledgerDir: "/l", lead: "claude/opus", mode: "", thinking: "", reporterThinking: "", ctxMax: 1,
  checkTimeout: "1", checkTimeoutRun: "1", home: "/h", paseoHome: "/p", claudeHome: "/c", cacheDir: "/k", worktrees: {} };
const BASES = { "claude-t": "claude", "codex-b": "codex" };
const MODES: Record<string, string[]> = { claude: ["auto"], "claude-t": ["auto"], codex: ["auto", "auto-review"], "codex-b": ["auto", "auto-review"] };
const REFUSAL = "Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again.";
const room = (id: string, usedPct: number | null): PortUsage => ({ id, status: "available", error: "", windows: [{ id: "weekly", usedPct, resetsAt: iso(NOW + 9 * HOUR) }] });

function world(o: { usage: PortUsage[]; accounts?: string[]; fallback?: string[]; strategy?: unknown; lead?: Partial<PortAgent>; others?: Partial<PortAgent>[]; beats?: { id: string; at: number }[]; answers?: Record<string, { at: string; type: string; error?: true }[]> }) {
  const w = { now: NOW }, said: string[] = [], went: string[] = [], read: string[] = [], waits: Record<string, number | "unknown">[] = [];
  const agent = (x: Partial<PortAgent>): PortAgent => ({ id: "lead", title: null, createdAt: iso(NOW - HOUR), updatedAt: iso(NOW - MIN), lastUserMessageAt: iso(NOW - 2 * MIN), status: "running", lastError: "", workspaceId: "w", cwd: "/x", background: false, labels: { role: "lead", project: "p", mission: "m" }, metadata: {}, provider: "claude", model: "opus", mode: "auto", thinking: "high", ...x }) as unknown as PortAgent;
  const agents = [agent(o.lead ?? {}), ...(o.others ?? []).map((x, i) => agent({ id: "other" + i, status: "idle", labels: { role: "chat" }, ...x }))];
  const port = { agents: async () => structuredClone(agents), usage: async () => o.usage, providers: async () => Object.keys(MODES), providerBases: async () => BASES, providerModes: async (ids: string[]) => Object.fromEntries(ids.map((id) => [id, MODES[id]])),
    timeline: async (id: string) => { read.push(id); return o.answers?.[id] ?? []; }, switchProvider: async (id: string, to: { provider: string }) => { went.push(id + " " + to.provider); } } as unknown as PaseoPort;
  const keeper = keepAccounts({ cfg: { ...base, rotation: { accounts: o.accounts ?? ["claude"], switchAt: 93, fallback: o.fallback ?? ["codex"] }, ...rotationStrategyOf(o.strategy) }, memory: accountMemory(() => w.now), now: () => w.now, everyMs: 0,
    beats: () => o.beats ?? [], say: (l) => { said.push(l); }, waits: (x) => { waits.push(x); }, ports: async () => ({ ports: [{ name: "box", id: "srv", port }], close: async () => {} }) });
  return { ...w, w, said, went, read, waits, agents, look: () => keeper.look(), stays: () => said.filter((l) => l.includes("stays on")) };
}
const STAYS = "accounts: lead lead (p/m) on box stays on claude: codex gives no usage reading and no answer: no move to it";

test("an account of the other kind with no usage reading and no answer takes no lead, by each strategy, also one that stops a turn; said once", async () => {
  for (const strategy of [undefined, { fallback: "configured" }, { fallback: "same-family-first" }, { fallback: "same-family-first", running: "interrupt" }]) {
    for (const status of ["running", "error"] as const) for (const reading of [[], [room("codex", null)], [{ id: "codex", status: "available", error: "", windows: [] }]]) {
      const t = world({ usage: [room("claude", 94), ...reading], strategy, lead: { status } });
      for (let i = 0; i < 3; i++) { await t.look(); t.w.now += MIN; }
      expect([strategy, status, t.went, t.stays()]).toEqual([strategy, status, [], [STAYS]]);
      // the road says that it waits, and until when
      expect(t.waits.at(-1)).toEqual(status === "error" ? { "p/m": NOW + 9 * HOUR } : {});
    }
  }
  // as a rolling account of the rotation too
  const t = world({ usage: [room("claude", 94)], accounts: ["claude", "codex"], fallback: [] });
  await t.look();
  expect([t.went, t.stays()]).toEqual([[], [STAYS]]);
});

test("the next fallback is tried when the first one is not known to work; when none is, each is named", async () => {
  const next = world({ usage: [room("claude", 94), room("codex-b", 20)], fallback: ["codex", "codex-b"] });
  await next.look();
  expect([next.went, next.stays()]).toEqual([["lead codex-b"], []]);
  const none = world({ usage: [room("claude", 94)], fallback: ["codex", "codex-b"] });
  await none.look();
  expect([none.went, none.stays()]).toEqual([[], [STAYS.replace("codex gives", "codex and codex-b give").replace("to it", "to them")]]);
});

test("a usage reading with a used %, a heartbeat or a turn answered there in the last day: it takes the lead", async () => {
  const said = (at: number, type = "assistant_message") => ({ other0: [{ at: iso(at), type }] });
  const turn = (prompt: number, last: number, more: Partial<PortAgent> = {}): Partial<PortAgent> => ({ provider: "codex", lastUserMessageAt: iso(prompt), updatedAt: iso(last), ...more });
  const usage = [room("claude", 94)], hour = NOW - HOUR, old = NOW - 25 * HOUR;
  const cases: [string, Parameters<typeof world>[0], string[]][] = [
    ["a reading", { usage: [...usage, room("codex", 20)] }, ["lead codex"]],
    ["a reading of a window whose reset has passed", { usage: [...usage, { ...room("codex", 20), windows: [{ id: "weekly", usedPct: 20, resetsAt: iso(old) }] }] }, []],
    ["a reading with no reset time", { usage: [...usage, { ...room("codex", 20), windows: [{ id: "weekly", usedPct: 20, resetsAt: "" }] }] }, ["lead codex"]],
    ["a percentage below 0", { usage: [...usage, room("codex", -1)] }, []],
    ["a heartbeat", { usage, beats: [{ id: "codex", at: hour }] }, ["lead codex"]],
    ["a heartbeat of yesterday", { usage, beats: [{ id: "codex", at: old }] }, []],
    ["a heartbeat of another account", { usage, beats: [{ id: "claude", at: hour }] }, []],
    ["a turn", { usage, others: [turn(hour, hour + MIN)], answers: said(hour + MIN) }, ["lead codex"]],
    ["a turn that ended with no answer", { usage, others: [turn(hour, hour + MIN)], answers: said(hour, "user_message") }, []],
    ["a turn of yesterday, its agent touched since", { usage, others: [turn(old, hour)], answers: said(old + MIN) }, []],
    ["a turn, and a refusal after it", { usage, others: [turn(hour, hour + MIN), turn(hour + 2 * MIN, hour + 3 * MIN, { status: "error", lastError: REFUSAL })], answers: said(hour + MIN) }, []],
  ];
  for (const [name, o, went] of cases) {
    const t = world(o);
    await t.look();
    expect([name, t.went]).toEqual([name, went]);
  }
});

test("turns are read for that answer only while a lead's own account is out or at switchAt, and never when it may not go to another kind", async () => {
  const others: Partial<PortAgent>[] = [{ provider: "codex", lastUserMessageAt: iso(NOW - HOUR), updatedAt: iso(NOW - HOUR + MIN) }];
  for (const [used, strategy, read] of [[92, undefined, []], [93, undefined, ["other0"]], [94, { fallback: "same-family-only" }, []]] as const) {
    const t = world({ usage: [room("claude", used)], others, strategy, answers: { other0: [{ at: iso(NOW - HOUR + MIN), type: "assistant_message" }] } });
    await t.look();
    expect([used, t.read]).toEqual([used, [...read]]);
  }
});

test("inside one kind a lead moves as before, with no reading of the account it goes to", async () => {
  for (const o of [{ accounts: ["claude", "claude-t"], fallback: ["codex"] }, { accounts: ["claude"], fallback: ["codex", "claude-t"], strategy: { fallback: "same-family-first" } }]) {
    const t = world({ usage: [room("claude", 94)], ...o });
    await t.look();
    expect([t.went, t.stays()]).toEqual([["lead claude-t"], []]);
  }
});

test("a lead that Codex refuses for its sign-in goes back to an account with room, and Codex takes none until a turn works there", async () => {
  const t = world({ usage: [room("claude", 40)], lead: { provider: "codex", mode: "auto-review", status: "error", lastError: REFUSAL }, answers: { lead: [{ at: iso(NOW - MIN), type: "assistant_message", error: true }] } });
  await t.look();
  expect(t.went).toEqual(["lead claude"]);
  expect(t.said).toContain("accounts: codex on box: its login is refused: out until a turn works there again");
});
