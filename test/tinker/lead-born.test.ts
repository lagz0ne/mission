// A lead started before the tag (the go-live blocker, 12-22: mission/app's install put who.ts live early, and its old
// leads read only). A lead with no tag counts as born when it is its mission's only open lead here: labelled role=lead
// and the mission (what mission status shows for LEAD), not archived, not closed. Two such leads: neither, until one is
// kept and tagged (mission doctor --fix). A doer that lead made counts too. mission doctor lists each live lead who.ts
// would not know (a dry run). Both cores say the same.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";

import { paseoLink } from "../../cmds/link.ts";
import { loadConfig } from "../../server/core/config.ts";
import type { Ctx } from "../../server/core/ctx.ts";
import { leadFacts as coreLeadFacts, leadRows as coreLeadRows } from "../../server/core/doctor.ts";
import type { PortAgent } from "../../server/core/port.ts";
import { roleOf as coreRoleOf, whoIs as coreWhoIs } from "../../server/core/who.ts";
import { disk } from "../../server/disk.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { leadFacts, leadRows } from "../../src/mission/doctor.ts";
import { mission } from "../../src/mission/index.ts";
import { roleOf, whoIs } from "../../src/mission/who.ts";

const ag = (id: string, labels: Record<string, string>, metadata: Record<string, unknown> = {}, more: Record<string, unknown> = {}): PortAgent =>
  ({ id, title: null, status: "running", labels, metadata, workspaceId: null, cwd: "/x", createdAt: "2026-12-20T00:00:00Z", background: false, ...more });
const lead = (id: string, s: string, metadata: Record<string, unknown> = {}, more: Record<string, unknown> = {}): PortAgent => ag(id, { project: "proj", mission: s, role: "lead" }, metadata, more);

type Facts = Parameters<typeof coreRoleOf>[0];
test("roleOf: a lead with no tag is the lead when it is the only open one; a tag of another mission, or a doer's tag, is not", async () => {
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  const both = async (f: Facts) => { const core = coreRoleOf(f); expect(await live.run(roleOf, { input: f })).toEqual(core); return core; };
  try {
    const old = lead("old-0001", "one"), base: Facts = { key: "proj/one", id: "old-0001", tty: false, record: old, doers: [] };
    expect(await both({ ...base, sole: true })).toEqual({ level: 2, role: "lead", why: "the lead of proj/one" });
    expect((await both({ ...base, sole: false })).level).toBe(0);
    expect((await both({ ...base, sole: true, record: lead("old-0001", "one", { mission: { key: "proj/two" } }) })).level).toBe(0);
    expect((await both({ ...base, sole: true, record: lead("old-0001", "one", { mission: { role: "doer" } }) })).level).toBe(0);
    expect((await both({ ...base, sole: true, record: lead("old-0001", "two") })).level).toBe(0);
    // its doer, made with create_agent: the parent counts as the lead when it is the only open one
    const made = ag("doer-0001", { project: "proj", mission: "one", role: "doer", "paseo.parent-agent-id": "old-0001" });
    const d: Facts = { ...base, id: "doer-0001", record: made, parent: old };
    expect(await both({ ...d, parentSole: true })).toEqual({ level: 1, role: "doer", why: "a doer of proj/one, made by its lead" });
    expect((await both({ ...d, parentSole: false })).level).toBe(0);
  } finally { await live.close(); }
});

// the world on disk: the records of this Paseo home, as whoIs and the doctor read them
const dir = mkdtempSync(join(tmpdir(), "lead-born-")), proj = join(dir, "proj"), ph = join(dir, "ph");
afterAll(() => rmSync(dir, { recursive: true, force: true }));
mkdirSync(join(proj, "docs", "handoff"), { recursive: true });
mkdirSync(join(ph, "agents", "w"), { recursive: true });
writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { proj }, ledgerDir: join(dir, "ledgers"), paseoHome: ph }));
mkdirSync(join(dir, "ledgers", "proj"), { recursive: true });
// each old lead steered a leg of its mission while it led (leg next); old-0501 wrote only a note (anyone may), after the
// retire, and labelled itself
const wrote: Record<string, string[]> = { one: ["old-0101"], two: ["old-0201", "old-0202"], three: ["old-0301"], four: ["new-0401", "old-0402"], five: [], six: [], seven: ["sam-0701"] };
for (const s of ["one", "two", "three", "four", "five", "six", "seven"]) {
  writeFileSync(join(proj, "docs", "handoff", s + ".md"), `# ${s}\n`);
  writeFileSync(join(dir, "ledgers", "proj", s + ".jsonl"), (wrote[s] ?? []).map((id) => JSON.stringify({ t: "2026-12-20T00:00:00Z", by: `paseo-${id.slice(0, 7)}`, kind: "leg", leg: "a", state: "next", text: "a" }) + "\n").join("")
    + (s === "five" ? JSON.stringify({ t: "2026-12-22T00:00:00Z", by: "paseo-old-050", stream: "-", kind: "note", text: "note: I lead" }) + "\n" : ""));
}
const world = [
  // proj/one: one old lead, no tag; and a doer it made
  lead("old-0101", "one"), ag("doer-0101", { project: "proj", mission: "one", role: "doer", "paseo.parent-agent-id": "old-0101" }),
  // proj/two: two old leads, no tag on either
  lead("old-0201", "two"), lead("old-0202", "two"),
  // proj/three: one old lead; the other is archived, and one more is closed
  lead("old-0301", "three"), lead("arc-0302", "three", {}, { archivedAt: "2026-12-21T00:00:00Z" }), lead("cls-0303", "three", {}, { lastStatus: "closed" }),
  // proj/four: a tagged lead and an old one with no tag: the tagged one is known, the old one is not the only one
  lead("new-0401", "four", { mission: { key: "proj/four", project: "proj", slug: "four" } }), lead("old-0402", "four"),
  // proj/five: the only open lead, no tag, and no line of it in the ledger
  lead("old-0501", "five"),
  // proj/six: a lead tagged for its mission, as a doer
  lead("dt-00601", "six", { mission: { key: "proj/six", project: "proj", slug: "six", role: "doer" } }), lead("nk-00602", "six", { mission: { project: "proj", slug: "six" } }),
  // proj/seven: the only open lead, it steered a leg; but its 7 chars are another agent's too (a worker, archived): no proof
  lead("sam-0701", "seven"), ag("sam-0709", { project: "proj", mission: "one" }, {}, { archivedAt: "2026-12-21T00:00:00Z" }),
];
for (const a of world) writeFileSync(join(ph, "agents", "w", `${a.id}.json`), JSON.stringify({ archivedAt: null, ...a }));

test("whoIs and the doctor: the only open lead with no tag is known, and its doer; two are not, and the doctor lists them", async () => {
  const cfg = loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "config.json") });
  const c: Ctx = { cfg, cwd: proj, agentId: "", taskActor: "", now: () => 0, w: () => {}, e: () => {}, check: async () => ({ rc: 0, out: "" }), paseo: async () => { throw new Error("no Paseo here"); } };
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }) => ({ ...disk, out: () => {}, say: () => {}, err: () => {} }) });
  const none = resource({ label: "test.paseo", factory: () => ({ open: async () => { throw new Error("no Paseo here"); } }) });
  const app = mission({ cfg: { ...cfg, cacheDir: join(dir, "cache") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: none }) });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
  try {
    const level = async (s: string, id: string): Promise<number> => {
      const m = { p: "proj", s }, core = coreWhoIs(c, m, { id, tty: false });
      expect(await live.run(whoIs, { input: { m, id, tty: false } })).toEqual(core);
      return core.level;
    };
    expect([await level("one", "old-0101"), await level("one", "doer-0101"), await level("two", "old-0201"), await level("two", "old-0202"),
      await level("three", "old-0301"), await level("four", "new-0401"), await level("four", "old-0402"), await level("five", "old-0501"), await level("seven", "sam-0701")]).toEqual([2, 1, 0, 0, 2, 2, 0, 0, 0]);
    // a caller on a linked host: what its command says of the reviewer's label narrows it, in both cores; alone it says nothing
    for (const [more, role] of [[{ farDoer: true }, "doer"], [{ farDoer: true, farReviewer: true }, "reviewer"], [{ farReviewer: true }, "lead"]] as const) {
      const m = { p: "proj", s: "one" }, x = { id: "far-0999", tty: false, remote: "proj/one", ...more }, core = coreWhoIs(c, m, x);
      expect(await live.run(whoIs, { input: { m, ...x } })).toEqual(core);
      expect(core.role).toBe(role);
    }
    // the doctor: Paseo's live list
    writeFileSync(join(ph, "agents", "w", "chat-0998.json"), JSON.stringify({ id: "chat-0998", labels: {} }));
    // old-0999 has no record here, chat-0998's record does not say it is a lead (Paseo's list does): who.ts reads the record
    const agents = [...world.filter((a) => a.id !== "arc-0302" && a.id !== "cls-0303" && a.id !== "sam-0709"), lead("old-0999", "one"), lead("chat-0998", "two")];
    // an untagged lead is left out: the audit's own line lists it, and --fix tags it
    const known = { "new-0401": "known", "dt-00601": "unknown", "nk-00602": "unknown" } as const;
    expect(coreLeadFacts(c, agents)).toEqual(known);
    expect(await live.run(leadFacts, { input: agents })).toEqual(known);
    const row = (id: string) => ({ level: "warn", key: "proj/six", what: `lead ${id} would not lead proj/six: its tag of proj/six is not a lead's (a doer's role, or no key)`, use: "retire it, then start a lead: mission start proj/six" });
    const want = [row("dt-0060"), row("nk-0060")];
    expect(coreLeadRows({ agents, known })).toEqual(want);
    expect(await live.run(leadRows, { input: { agents, known } })).toEqual(want);
  } finally { await live.close(); }
});
