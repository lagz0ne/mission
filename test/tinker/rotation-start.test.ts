// mission new with "rotation" in the config (mission/account-auto-rotation): the lead starts on the account with the
// most room, as the daemon reports usage; every account out: it starts on the one back first, and the human is told.
import { beforeAll, expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";

import { daemonPort } from "../../server/daemon-port.ts";
import { probeBook, probesOf } from "../../server/probe.ts";
import { tokenKeys } from "../../server/token-room.ts";
import { SILENT } from "../../shared/no-answer.ts";
import { disk } from "../../server/disk.ts";
import { type Opener, paseoLink } from "../../cmds/link.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission } from "../../src/mission/index.ts";
import type { Host, PaseoPort, PortUsage } from "../../src/mission/types.ts";
import { fakePort } from "../fake-paseo.ts";
import { buildWorld, NOW, ROOT, STATE, worldConfig } from "../world.ts";

// the test world is shared with other runs: wait for its lock here, not inside a test's 5 s
beforeAll(() => { buildWorld(); }, 600_000);

const at = (h: number): string => new Date(NOW + h * 3_600_000).toISOString();
const used = (id: string, usedPct: number, resetsAt: string): PortUsage => ({ id, status: "available", error: "", windows: [{ id: "five_hour", usedPct, resetsAt }] });

async function start(rotation: object | null, usage: PortUsage[], slug: string, probes?: object, lead = "claude/claude-opus-5-5", memory?: object, named = false, twist?: (port: PaseoPort) => void) {
  buildWorld();
  const probeFile = join(worldConfig({}).ledgerDir, ".account-probes.json");
  if (probes) writeFileSync(probeFile, JSON.stringify(probes));
  else rmSync(probeFile, { force: true });
  if (memory) writeFileSync(join(worldConfig({}).ledgerDir, ".account-memory.json"), JSON.stringify(memory));
  const cfg = JSON.parse(readFileSync(join(ROOT, "config.json"), "utf8"));
  writeFileSync(join(ROOT, "config-rot.json"), JSON.stringify({ ...cfg, lead, ...(rotation ? { rotation } : {}) }));
  // the config's lead: MISSION_LEAD would name it, and a named lead changes to no other kind
  const env = { MISSION_CONFIG: join(ROOT, "config-rot.json"), ...(named ? { MISSION_LEAD: lead } : {}) };
  const said = { out: "", err: "" };
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: (t) => { said.out += t; }, say: (l) => { said.out += l + "\n"; }, err: (t) => { said.err += t; } }) });
  const port: PaseoPort = { ...fakePort(STATE, NOW), providerBases: async () => ({ reserve: "codex", "claude-b": "claude" }), usage: async () => usage,
    // each login lists the models of these cases: a start that changes account asks (shared/start-gate.ts)
    moveModels: async () => ["claude-opus-5-5", "claude-fable-5-2", "gpt-5", "gpt-6.3-astra"].map((id) => ({ id, names: [], efforts: [] })) };
  if (slug === "toknew") {
    port.rotationProfiles = async () => ({ bases: {}, keys: new Map([["claude", "tok:new"]]) });
    writeFileSync(join(ROOT, "account-probes.json"), JSON.stringify({ probes: [
      { key: "tok:new", at: at(0), windows: [{ id: "5h", usedPct: 97, resetsAt: at(1) }] },
    ] }));
  }
  if (slug === "kept" || slug === "listed") {
    const login = { CLAUDE_CODE_OAUTH_TOKEN: "fixture" };
    const providers = { claude: { env: { CLAUDE_CONFIG_DIR: ROOT, ...(slug === "listed" ? login : {}) } } };
    writeFileSync(join(ROOT, "settings.json"), JSON.stringify({ env: login }));
    const key = (await tokenKeys(providers, ["claude"], true)).get("claude");
    writeFileSync(join(ROOT, "account-probes.json"), JSON.stringify({ probes: [
      { key, at: at(0), failed: null, windows: [{ id: "5h", usedPct: 97, resetsAt: at(1) }] },
    ] }));
    const connect = async () => ({
      getDaemonConfig: async () => ({ config: { providers } }),
      getProvidersSnapshot: async () => ({ entries: [{ provider: "claude" }, { provider: "claude-b" }] }),
    });
    const local = await daemonPort(worldConfig(env), {}, 5000, connect);
    port.rotationProfiles = local.port.rotationProfiles;
    port.providers = local.port.providers;
    if (slug === "kept") {
      const far = await daemonPort(worldConfig(env), { PASEO_HOST: "other" }, 5000, connect);
      expect((await far.port.rotationProfiles!(["claude"])).keys.size).toBe(0);
    }
  }
  twist?.(port);
  const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port, close: async () => {} }) }) });
  const app = mission({ cfg: { ...worldConfig(env), cacheDir: `${ROOT}/cache` }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
  const live = await createScope({ clock: makeTestClock({ now: NOW }), capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
  const code = await live.run(app.main, { input: { argv: ["new", `gamma/${slug}`, "a goal"], agentId: "", taskActor: "", cwd: ROOT } });
  await live.close();
  const calls: { op: string; title?: string; mode?: string; provider?: string }[] = JSON.parse(readFileSync(STATE, "utf8")).calls;
  const run = calls.find((c) => c.op === "run" && c.title === `m: gamma/${slug}`);
  const made = calls.filter((c) => c.op === "run" || c.op === "ws-create").map((c) => c.op);
  return { code, mode: run?.mode, provider: run?.provider ?? "", err: said.err, made };
}

const rotation = { accounts: ["claude", "claude-b"], switchAt: 95 };

test("mission new skips the first unreported account when its token is at 97%", async () => {
  const before = process.env.APP_STATE_DIR;
  try {
    process.env.APP_STATE_DIR = ROOT;
    const r = await start(rotation, [], "toknew");
    expect(r.code).toBe(0);
    expect(r.provider.split("/")[0]).toBe("claude-b");
  } finally {
    if (before === undefined) delete process.env.APP_STATE_DIR;
    else process.env.APP_STATE_DIR = before;
  }
});

test("a new Codex lead and a Codex fallback profile start in auto review", async () => {
  const direct = await start(null, [], "modedirect", undefined, "codex/gpt-5");
  const fallback = await start({ ...rotation, fallback: ["reserve"] }, [used("claude", 99, at(1)), used("claude-b", 99, at(2)), used("reserve", 10, at(3))], "modefallback");
  expect([direct.provider, direct.mode, fallback.provider, fallback.mode]).toEqual(["codex/gpt-5", "auto-review", "reserve", "auto-review"]);
});

test("every account out: a fallback of the other kind takes the lead only when a reading, or a heartbeat of the last day, shows that it works", async () => {
  const full = [used("claude", 99, at(1)), used("claude-b", 100, at(3))], beat = (h: number, ok = true) => ({ home: { shown: [{ id: "reserve", host: "home", by: "heartbeat", ok, why: "", at: NOW - h * 3_600_000 }] } });
  const go = (slug: string, usage = full, probes?: object) => start({ ...rotation, fallback: ["reserve"] }, usage, slug, probes);
  const stays = "mission: every account is out; claude is back first, at " + at(1) + ": the lead waits until then; reserve gives no usage reading and no answer: the lead does not start there\n";
  for (const [slug, r] of [["dark1", await go("dark1")], ["dark2", await go("dark2", full, beat(25))], ["dark3", await go("dark3", [...full, { ...used("reserve", 0, ""), windows: [] }])]] as const) {
    expect([slug, r.code, r.provider]).toEqual([slug, 0, "claude/claude-opus-5-5"]);
    expect(r.err).toContain(stays);
    expect(r.err).not.toContain("starts on the fallback");
  }
  for (const r of [await go("lit1", [...full, used("reserve", 10, at(3))]), await go("lit2", full, beat(1))]) expect([r.code, r.provider, r.err.replace(/^Using workspace .*\n/, "")]).toEqual([0, "reserve", "mission: every account is out; the lead starts on the fallback reserve\n"]);
});

test("a refused login that the controller's memory still holds takes no new lead, also when its usage reads and the refused agent is gone", async () => {
  const usage = [used("claude", 99, at(1)), used("claude-b", 100, at(3)), used("reserve", 10, at(3))];
  const kept = (on: string, more: object = {}) => ({ version: 1, refused: [[on + "\nreserve", { at: NOW - 60_000, asked: NOW - 61_000, here: NOW - 60_000, ...more }]] });
  const go = async (slug: string, memory: object) => { const r = await start({ ...rotation, fallback: ["reserve"] }, usage, slug, undefined, undefined, memory); return [slug, r.code, r.provider]; };
  expect([await go("held1", kept("home")), await go("held2", kept("home", { at: NOW - 20 * 86_400_000, reads: true }))]).toEqual([["held1", 0, "claude/claude-opus-5-5"], ["held2", 0, "claude/claude-opus-5-5"]]);
  // another host's, one that is over, one from ahead of now, and files that do not read
  for (const [i, m] of [kept("srv-b"), { version: 1, refused: [], worked: [["home\nreserve", { at: NOW, asked: 0, here: NOW }]] }, kept("home", { here: NOW + 3_600_000 }), { version: 1, refused: [null, ["home\nreserve"], ["home", {}]] }].entries()) expect(await go("free" + i, m)).toEqual(["free" + i, 0, "reserve"]);
});

test("a start never pairs a login with the other kind's model", async () => {
  const two = { accounts: ["claude", "codex"], switchAt: 95 };
  const a = await start(two, [used("claude", 99, at(1)), used("codex", 10, at(2))], "kind1");
  const b = await start(two, [used("claude", 10, at(1)), used("codex", 99, at(2))], "kind2", undefined, "codex/gpt-6.3-astra");
  expect([a.code, a.provider, a.mode, b.code, b.provider, b.mode]).toEqual([0, "codex", "auto-review", 0, "claude", "auto"]);
  expect(a.err).not.toContain("is of another kind");
});

test("a lead that MISSION_LEAD names changes to no other kind, by rotation or by fallback: it waits", async () => {
  const two = { accounts: ["claude", "codex"], switchAt: 95, fallback: ["reserve"] };
  const r = await start(two, [used("claude", 99, at(1)), used("codex", 10, at(2)), used("reserve", 10, at(3))], "named1", undefined, undefined, undefined, true);
  expect([r.code, r.provider, r.mode]).toEqual([0, "claude/claude-opus-5-5", "auto"]);
  expect(r.err).toContain(`every account that takes claude/claude-opus-5-5 is out; claude is back first, at ${at(1)}: the lead waits until then`);
  expect(r.err).toContain("not taken for claude/claude-opus-5-5, as not known to be of its kind: codex, reserve; to start there, name its model too: MISSION_LEAD=<login>/<model>");
});

test("mission new starts the lead on the account with the most room; the model stays", async () => {
  const r = await start(rotation, [used("claude", 80, at(1)), used("claude-b", 10, at(2))], "rot1");
  expect(r.code).toBe(0);
  expect(r.provider).toBe("claude-b/claude-opus-5-5");
  expect(r.err).not.toContain("every account is out");
});

test("every account out: the lead starts on the one back first, and the human is told until when", async () => {
  const r = await start(rotation, [used("claude", 99, at(1)), used("claude-b", 100, at(3))], "rot2");
  expect(r.code).toBe(0);
  expect(r.provider).toBe("claude/claude-opus-5-5");
  expect(r.err).toContain(`mission: every account is out; claude is back first, at ${at(1)}: the lead waits until then`);
});

test("an account a heartbeat found out in the last 10 min is out at the start; an older failure is no news", async () => {
  const beat = (at: number) => ({ home: { shown: [{ id: "claude-b", host: "home", by: "heartbeat", ok: false, why: "Token expired", at }] } });
  const usage = [used("claude", 80, at(1)), used("claude-b", 10, at(2))];
  const fresh = await start(rotation, usage, "rot5", beat(NOW - 60_000));
  expect(fresh.code).toBe(0);
  expect(fresh.provider).toBe("claude/claude-opus-5-5");

  const old = await start(rotation, usage, "rot6", beat(NOW - 11 * 60_000));
  expect(old.provider).toBe("claude-b/claude-opus-5-5");

  // a host's failure is not home's
  const there = await start(rotation, usage, "rot7", { srv_x: beat(NOW).home });
  expect(there.provider).toBe("claude-b/claude-opus-5-5");
});

test("an account whose login is refused for more than a week is out at the start until its next heartbeat, a day later", async () => {
  const usage = [used("claude", 80, at(1)), used("claude-b", 10, at(2))];
  let file: object = {};
  const book = probeBook({}, () => ["claude-b"], (all) => { file = all; }, () => ["claude-b"]);
  const go = (h: number, slug: string) => {
    book.put("home", probesOf("home", usage, ["claude", "claude-b"], null, NOW), true);
    book.put("home", [{ id: "claude-b", host: "home", by: "heartbeat", ok: false, why: "Login expired · Please run /login", at: NOW - h * 3_600_000 }], false);
    return start(rotation, usage, slug, file);
  };
  expect((await go(25, "rot8")).provider).toBe("claude-b/claude-opus-5-5");
  expect((await go(20, "rot9")).provider).toBe("claude/claude-opus-5-5");
});

test("no rotation in the config: the lead starts on the config's lead, whatever the usage", async () => {
  const r = await start(null, [used("claude", 100, at(1))], "rot3");
  expect(r.code).toBe(0);
  expect(r.provider).toBe("claude/claude-opus-5-5");
});

test("a single Home daemon skips a full folder login and an account only installed elsewhere", async () => {
  const before = process.env.APP_STATE_DIR;
  try {
    process.env.APP_STATE_DIR = ROOT;
    const order = { ...rotation, accounts: ["claude", "absent", "claude-b"] };
    const kept = await start(order, [], "kept");
    const listed = await start(order, [], "listed");
    expect([kept.provider, listed.provider].map(p => p.split("/")[0])).toEqual(["claude-b", "claude-b"]);
  } finally {
    if (before === undefined) delete process.env.APP_STATE_DIR;
    else process.env.APP_STATE_DIR = before;
  }
});

test("a model that hit its limit on an account: a new lead on that model starts on another, one on another model stays", async () => {
  const usage = [used("claude", 10, at(1)), used("claude-b", 40, at(1))];
  const memory = { version: 1, models: [{ host: "home", id: "claude", model: "fable", until: NOW + 3_600_000, at: NOW }, { host: "home", id: "claude-b", model: "fable", until: NOW - 1, at: NOW - 9 }] };
  expect((await start(rotation, usage, "mfable", undefined, "claude/claude-fable-5-2", memory)).provider).toBe("claude-b/claude-fable-5-2");
  expect((await start(rotation, usage, "mopus", undefined, undefined, memory)).provider).toBe("claude/claude-opus-5-5");
  // a lead that names an account only: which model it will be is not known
  expect((await start(rotation, usage, "mnone", undefined, "claude", memory)).provider).toBe("claude-b");
});

test("a new lead does not start on an account that was last read full and is read no more; after its reset, by a newer reading, or on another machine's word it does", async () => {
  const kept = (until: number, host = "home", more = {}) => ({ version: 1, full: [[host + "\nclaude", { at: NOW - 3_600_000, from: 95, windows: [{ id: "weekly", usedPct: 98, until, ...more }] }]] });
  const week = (id: string, usedPct: number, resetsAt: string): PortUsage => ({ ...used(id, usedPct, resetsAt), windows: [{ id: "weekly", usedPct, resetsAt }] });
  const later = NOW + 82 * 3_600_000, go = async (slug: string, usage: PortUsage[], memory: object) => { const r = await start(rotation, usage, slug, undefined, undefined, memory); return [slug, r.code, r.provider.split("/")[0]]; };
  // nothing reads: claude is the first of the rotation
  expect(await go("sfa", [], kept(later))).toEqual(["sfa", 0, "claude-b"]);
  expect(await go("sfb", [], kept(NOW - 1))).toEqual(["sfb", 0, "claude"]);
  expect(await go("sfc", [week("claude", 10, at(82)), used("claude-b", 40, at(1))], kept(later))).toEqual(["sfc", 0, "claude"]);
  // with another reset time it may be another account's: not at once, but when the controller has read it for long enough
  expect(await go("sff", [week("claude", 10, at(1)), used("claude-b", 40, at(1))], kept(later))).toEqual(["sff", 0, "claude-b"]);
  expect(await go("sfg", [week("claude", 10, at(1)), used("claude-b", 40, at(1))], kept(later, "home", { since: NOW - 2 * 3_600_000 }))).toEqual(["sfg", 0, "claude"]);
  expect(await go("sfd", [], kept(later, "srv"))).toEqual(["sfd", 0, "claude"]);
  const all = await start(rotation, [used("claude-b", 99, at(3))], "sfe", undefined, undefined, kept(NOW + 2 * 3_600_000));
  expect(all.err).toContain("every account is out; claude is back first, at " + at(2) + ": the lead waits until then");
});

// the client's words and code for a request with no answer (@getpaseo/client daemon-client-core waitForWithCancel)
const noAnswer = () => Promise.reject(Object.assign(new Error("No response to a_request after 60000ms"), { code: "DAEMON_REQUEST_TIMEOUT" }));
const nearlyFull = [used("claude", 99, at(1)), used("claude-b", 10, at(2))];
const withPort = (slug: string, twist: (port: PaseoPort) => void, usage = nearlyFull) => start(rotation, usage, slug, undefined, undefined, undefined, false, twist);
const REFUSED = "mission: " + SILENT + "\n";

test("a daemon whose config never answers: no lead after 15 s, and nothing is made", async () => {
  const t0 = Date.now(), r = await withPort("silent1", (port) => { port.providerBases = () => new Promise(() => {}); });
  expect([r.code, r.made]).toEqual([1, []]);
  expect(r.err).toContain(REFUSED);
  expect(Date.now() - t0).toBeGreaterThanOrEqual(15_000);
}, 30_000);

test("a read of a rotation start with no answer stops it: no lead goes to the account that is at 99 %", async () => {
  const lose: Record<string, (port: PaseoPort) => void> = {
    // only a pick's read of the usage says that it had no answer (server/profile-usage.ts)
    usage: (port) => { port.usage = async (pick) => (pick ? noAnswer() : []); },
    // only the pick's read: the command reads the agents before it too
    agents: (port) => { const agents = port.agents, bases = port.providerBases; let picking = false; port.providerBases = async () => { picking = true; return (await bases?.()) ?? {}; }; port.agents = async (mode) => (picking ? noAnswer() : agents(mode)); },
    logins: (port) => { port.providers = noAnswer; },
    tokens: (port) => { port.rotationProfiles = noAnswer; },
    // the first word answers, a later one does not
    bases: (port) => { let asked = 0; port.providerBases = async () => (asked++ === 0 ? {} : noAnswer()); },
  };
  const before = process.env.APP_STATE_DIR;
  try {
    process.env.APP_STATE_DIR = ROOT;
    for (const [what, twist] of Object.entries(lose)) {
      const r = await withPort("lost-" + what, twist);
      expect([what, r.code, r.provider, r.err.endsWith(REFUSED)]).toEqual([what, 1, "", true]);
    }
  } finally {
    if (before === undefined) delete process.env.APP_STATE_DIR;
    else process.env.APP_STATE_DIR = before;
  }
  // run again once the daemon answers, it starts where the room is
  const again = await start(rotation, nearlyFull, "lost-usage");
  expect([again.code, again.provider]).toEqual([0, "claude-b/claude-opus-5-5"]);
});

test("an answer that says no, and an account with no reading of its own, start as before", async () => {
  const said = await withPort("saysno", (port) => { port.usage = () => Promise.reject(new Error("Failed to list provider usage: Unknown request")); });
  const unknown = await withPort("unread", () => {}, [used("claude", 99, at(1))]);
  expect([said.code, said.provider, unknown.code, unknown.provider]).toEqual([0, "claude/claude-opus-5-5", 0, "claude-b/claude-opus-5-5"]);
});
