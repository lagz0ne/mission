// Doers who.ts would not know (roles-build.2b; the lead, 12-22 06:2x): leads made today's doers with Paseo's create_agent, and
// most pages have no Doer: line. mission doctor lists each live doer that who.ts would read as "other", with the fix (a
// Doer: line on its mission's page, in the doer cap's order). It changes nothing (a dry run): the line is the human's or
// the lead's to write.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";

import { paseoLink } from "../../cmds/link.ts";
import { loadConfig } from "../../server/core/config.ts";
import type { Ctx } from "../../server/core/ctx.ts";
import { doerFacts as coreDoerFacts, doerRows as coreDoerRows } from "../../server/core/doctor.ts";
import type { PortAgent } from "../../server/core/port.ts";
import { disk } from "../../server/disk.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { doerFacts, doerRows } from "../../src/mission/doctor.ts";
import { mission } from "../../src/mission/index.ts";

const ag = (id: string, labels: Record<string, string>, metadata: Record<string, unknown> = {}, status = "running", createdAt = "2026-12-22T00:00:00Z"): PortAgent =>
  ({ id, title: null, status, labels, metadata, workspaceId: null, cwd: "/x", createdAt, background: false });
const doer = (id: string, mission: string, parent?: string, project = "proj", createdAt?: string): PortAgent =>
  ag(id, { project, mission, role: "doer", ...(parent ? { "paseo.parent-agent-id": parent } : {}) }, {}, "running", createdAt);

test("doctor: each live doer who.ts would not know, with its place on the Doer: line (the doer cap's order); a known one is not listed; one at rest is a doer still", async () => {
  const agents = [
    ag("lead-0001-aaaa", { project: "proj", mission: "one", role: "lead" }, { mission: { key: "proj/one" } }),
    // proj/one: alone, and not known: it starts the line
    doer("doer-0001-aaaa", "one"),
    // proj/two: the older one is known (its lead made it), the newer is not: it goes after second:, with a reason
    doer("doer-0002-bbbb", "two", "lead-0002-bbbb", "proj", "2026-12-21T00:00:00Z"),
    doer("doer-0003-cccc", "two", "lead-0009-zzzz"),
    // proj/three: three live doers at one time, none known: the id breaks the tie, as the cap does; the third is over it
    doer("doer-0006-ffff", "three", "lead-0001-aaaa"),
    doer("doer-0005-eeee", "three", "lead-0001-aaaa"),
    doer("doer-0004-dddd", "three", "lead-0001-aaaa"),
    // at rest (closed: its turn ended), known, the oldest of proj/one: it keeps the first place, as in the cap
    ag("doer-0007-gggg", { project: "proj", mission: "one", role: "doer" }, {}, "closed", "2026-12-01T00:00:00Z"),
    // Paseo has it, but no record of it is in the home who.ts reads: a Doer: line cannot help, and the cap does not count it
    doer("doer-0009-iiii", "four", "lead-0001-aaaa", "proj", "2026-12-20T00:00:00Z"),
    doer("doer-0010-jjjj", "four"),
    // proj/five: the older one was adopted after the newer one came, so it is the second
    { ...doer("doer-0011-kkkk", "five", undefined, "proj", "2026-12-01T00:00:00Z"), metadata: { mission: { since: "2026-12-23T00:00:00.000Z" } } },
    doer("doer-0012-llll", "five"),
    // proj/six, on another host: the far lead made it past mission doer start; the far one before it has its place
    ag("lead-0006-ffff", { project: "proj", mission: "six", role: "lead" }), doer("doer-0013-mmmm", "six", "lead-0006-ffff", "proj", "2026-12-20T00:00:00Z"), doer("doer-0014-nnnn", "six", "lead-0006-ffff"),
  ];
  const known = { "doer-0001-aaaa": "unknown", "doer-0002-bbbb": "known", "doer-0003-cccc": "unknown", "doer-0004-dddd": "unknown", "doer-0005-eeee": "unknown", "doer-0006-ffff": "unknown", "doer-0007-gggg": "known", "doer-0009-iiii": "no record", "doer-0010-jjjj": "unknown", "doer-0011-kkkk": "unknown", "doer-0012-llll": "unknown", "doer-0013-mmmm": "far", "doer-0014-nnnn": "far unknown" } as const;
  const row = (key: string, id: string, why: string, use: string) => ({ level: "warn", key, what: `doer ${id.slice(0, 7)} would read only: no tag, no Doer: line, and ${why}`, use });
  const want = [
    row("proj/one", "doer-0001-aaaa", "no parent", "write the Doer: line in docs/handoff/one.md: \"Doer: doer-0007-gggg (<date>); second: doer-0001-aaaa (<date>) <why>\""),
    row("proj/two", "doer-0003-cccc", "its parent lead-00 is not the tagged lead of proj/two", "write the Doer: line in docs/handoff/two.md: \"Doer: doer-0002-bbbb (<date>); second: doer-0003-cccc (<date>) <why>\""),
    row("proj/three", "doer-0006-ffff", "its parent lead-00 is not the tagged lead of proj/three", "write the Doer: line in docs/handoff/three.md: \"Doer: doer-0004-dddd (<date>); second: doer-0005-eeee (<date>) <why>; third: doer-0006-ffff (<date>) <why>\""),
    row("proj/three", "doer-0005-eeee", "its parent lead-00 is not the tagged lead of proj/three", "write the Doer: line in docs/handoff/three.md: \"Doer: doer-0004-dddd (<date>); second: doer-0005-eeee (<date>) <why>\""),
    row("proj/three", "doer-0004-dddd", "its parent lead-00 is not the tagged lead of proj/three", "start the Doer: line in docs/handoff/three.md with \"Doer: doer-0004-dddd (<date>)\""),
    { level: "warn", key: "proj/four", what: "doer doer-00 would read only: who.ts finds no record of it in the Paseo homes here", use: "check paseoHome in the mission config" },
    row("proj/four", "doer-0010-jjjj", "no parent", "start the Doer: line in docs/handoff/four.md with \"Doer: doer-0010-jjjj (<date>)\""),
    row("proj/five", "doer-0011-kkkk", "no parent", "write the Doer: line in docs/handoff/five.md: \"Doer: doer-0012-llll (<date>); second: doer-0011-kkkk (<date>) <why>\""),
    row("proj/five", "doer-0012-llll", "no parent", "start the Doer: line in docs/handoff/five.md with \"Doer: doer-0012-llll (<date>)\""),
    row("proj/six", "doer-0014-nnnn", "its lead lead-00 made it past mission doer start", "write the Doer: line in docs/handoff/six.md: \"Doer: doer-0013-mmmm (<date>); second: doer-0014-nnnn (<date>) <why>\""),
  ];
  expect(coreDoerRows({ agents, known })).toEqual(want);
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  try { expect(await live.run(doerRows, { input: { agents, known } })).toEqual(want); } finally { await live.close(); }
});

// the facts, as whoCalls reads them: the records on this host and the mission's page
const dir = mkdtempSync(join(tmpdir(), "doc-doers-")), proj = join(dir, "proj"), ph = join(dir, "ph");
afterAll(() => rmSync(dir, { recursive: true, force: true }));
mkdirSync(join(proj, "docs", "handoff"), { recursive: true });
mkdirSync(join(ph, "agents", "w"), { recursive: true });
writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { proj }, ledgerDir: join(dir, "ledgers"), paseoHome: ph }));
writeFileSync(join(proj, "docs", "handoff", "one.md"), "# one\n");
const lead = ag("lead-0001", { project: "proj", mission: "one", role: "lead" }, { mission: { key: "proj/one", project: "proj", slug: "one" } });
// made: its lead made it with create_agent, so it has only labels (crew-door)
const made = doer("doer0005-eeee", "one", "lead-0001"), lost = doer("doer0006-ffff", "one", "lead-0404"), far = doer("doer0007-gggg", "one", "lead-0001", "nope");
for (const a of [lead, made, lost, far]) writeFileSync(join(ph, "agents", "w", `${a.id}.json`), JSON.stringify(a));

test("doctor: the facts come from whoIs, in both cores; a mission of no project here is left out", async () => {
  const cfg = loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "config.json") });
  const c: Ctx = { cfg, cwd: proj, agentId: "", taskActor: "", now: () => 0, w: () => {}, e: () => {}, check: async () => ({ rc: 0, out: "" }), paseo: async () => { throw new Error("no Paseo here"); } };
  // doer0009 is in Paseo's list but has no record in this home
  const agents = [lead, made, lost, far, ag("doer0008-hhhh", { project: "proj", mission: "one", role: "doer" }, {}, "closed"), doer("doer0009-iiii", "one", "lead-0001")];
  // doer0008 is at rest: a doer still, with no record here
  const want = { "doer0005-eeee": "unknown", "doer0006-ffff": "unknown", "doer0008-hhhh": "no record", "doer0009-iiii": "no record" } as const;
  expect(coreDoerFacts(c, agents)).toEqual(want);
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }) => ({ ...disk, out: () => {}, say: () => {}, err: () => {} }) });
  const none = resource({ label: "test.paseo", factory: () => ({ open: async () => { throw new Error("no Paseo here"); } }) });
  const app = mission({ cfg: { ...cfg, cacheDir: join(dir, "cache") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: none }) });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
  try { expect(await live.run(doerFacts, { input: agents })).toEqual(want); } finally { await live.close(); }
});

// The go-live blocker (the lead, 12-22 11:37): a doer of the daemon beside this one (its record in that home) and a far
// doer (no record here; its lead's token is here, so it calls by it) are no "no record" lines; a daemon that stopped
// (pastHome) gives no live record
test("doctor: a doer of the daemon beside this one is known by its record there; a far doer is far, with no line; a stopped daemon's record is none", async () => {
  const oh = join(dir, "oh"), past = join(dir, "past");
  mkdirSync(join(oh, "agents", "v"), { recursive: true });
  mkdirSync(join(past, "agents", "v"), { recursive: true });
  writeFileSync(join(proj, "docs", "handoff", "two.md"), "# two\n");
  const tag = (s: string) => ({ metadata: { mission: { key: "proj/" + s, role: "doer" } } });
  // beside: a tagged doer in the other home; gone: only in the stopped daemon's home
  const beside = { ...doer("doer0010-jjjj", "one", "lead-0001"), ...tag("one") }, gone = doer("doer0011-kkkk", "one", "lead-0001"), byToken = { ...doer("doer0012-llll", "two", "lead-far1"), ...tag("two") };
  // the far lead made these past mission doer start: labels alone; one the page names; one that an older start gave a place for its labels; one whose place an adopt wrote
  const bare = doer("doer0014-nnnn", "two", "lead-far1"), named = doer("doer0015-oooo", "two", "lead-far1");
  writeFileSync(join(proj, "docs", "handoff", "two.md"), "# two\nDoer: doer0015-oooo (2026-12-22)\n");
  // a doer of proj/two that the far lead did not make (another parent): it cannot call by that token (lead-shim childOf)
  const notMine = doer("doer0013-mmmm", "two", "lead-old9");
  writeFileSync(join(oh, "agents", "v", `${beside.id}.json`), JSON.stringify(beside));
  writeFileSync(join(past, "agents", "v", `${gone.id}.json`), JSON.stringify(gone));
  const agents = [lead, made, beside, gone, byToken, notMine, bare, named];
  const want = { "doer0014-nnnn": "far unknown", "doer0015-oooo": "far", "doer0005-eeee": "unknown", "doer0010-jjjj": "known", "doer0011-kkkk": "no record", "doer0012-llll": "far", "doer0013-mmmm": "no record" } as const;
  const cfg = { ...loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "config.json") }), otherHome: oh };
  const c: Ctx = { cfg, cwd: proj, agentId: "", taskActor: "", now: () => 0, w: () => {}, e: () => {}, check: async () => ({ rc: 0, out: "" }), paseo: async () => { throw new Error("no Paseo here"); }, farLeadOf: (k) => (k === "proj/two" ? "lead-far1" : null) };
  expect(coreDoerFacts(c, agents)).toEqual(want);
  expect(coreDoerFacts({ ...c, cfg: { ...cfg, otherHome: "" } }, agents)["doer0010-jjjj"]).toBe("no record");
  // a tokens file that does not read is read only for a doer with no record and a parent: the others are still audited
  expect(coreDoerFacts({ ...c, farLeadOf: () => { throw new Error("bad tokens file"); } }, [lead, made, beside])).toEqual({ "doer0005-eeee": "unknown", "doer0010-jjjj": "known" });
  // by its places: one that is "old" was given for the labels, one of an adopt was not
  const crew = join(dir, "ledgers", "proj", ".two.crew"), place = (how: string) => ({ request: "r", agentId: bare.id, state: "live", serverId: "srv_far", workspaceId: "", dir: "", branch: "", reason: "", how, by: "", at: "" });
  mkdirSync(join(dir, "ledgers", "proj"), { recursive: true });
  for (const [how, is] of [["old", "far unknown"], ["adopt", "far"]] as const) { writeFileSync(crew, JSON.stringify({ version: 1, mission: "proj/two", places: [place(how)] })); expect(coreDoerFacts(c, [bare])).toEqual({ [bare.id]: is }); }
  rmSync(crew);
  // the far doer gets no line; the ones with no record do
  const gap = "doer doer001 would read only: who.ts finds no record of it in the Paseo homes here";
  const alone = (id: string, of: string) => `doer ${id} would read only: no tag, no Doer: line, and its ${of}`;
  expect(coreDoerRows({ agents, known: want }).map((r) => r.what)).toEqual([alone("doer000", "lead lead-00 made it past mission doer start"), gap, gap, alone("doer001", "parent lead-fa is not the tagged lead of proj/two")]);
  const farLeadOf = (k: string) => (k === "proj/two" ? { agentId: "lead-far1", serverId: "srv_far", name: "far" } : null);
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }) => ({ ...disk, out: () => {}, say: () => {}, err: () => {}, farLeadOf }) });
  const none = resource({ label: "test.paseo", factory: () => ({ open: async () => { throw new Error("no Paseo here"); } }) });
  // src/mission reads the other daemon's home as otherHome while it runs, and a stopped one's as pastHome (not live)
  for (const [words, w] of [[{ otherHome: oh }, want], [{ otherHome: "", pastHome: past }, { ...want, "doer0010-jjjj": "no record" }]] as const) {
    const app = mission({ cfg: { ...cfg, ...words, cacheDir: join(dir, "cache2") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: none }) });
    const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
    try {
      expect(await live.run(doerFacts, { input: agents })).toEqual(w);
      expect((await live.run(doerRows, { input: { agents, known: w } })).length).toBe(words.otherHome === "" ? 5 : 4);
    } finally { await live.close(); }
  }
});
