// lifecycle-check: the invariants of a mission's life, read from the ledgers and the Paseo agent records (road-loop, 12-08).
import { describe, expect, test } from "bun:test";

import { lifecycle, type Rec } from "../scripts/lifecycle-check.ts";

const rec = (id: string, key: string, o: Partial<{ role: string; gen: string; created: string; archived: string | null; status: string }> = {}): Rec => {
  const [project = "", mission = ""] = key.split("/");
  return { id, createdAt: o.created ?? "2026-12-01T00:00:00Z", archivedAt: o.archived === undefined ? null : o.archived, lastStatus: o.status ?? "idle",
    updatedAt: o.created ?? "2026-12-01T00:00:00Z", labels: { project, mission, role: o.role ?? "lead", ...(o.gen === undefined ? { gen: "1" } : o.gen === "" ? {} : { gen: o.gen }) } };
};
const retired = (t: string) => ({ t, by: "human", stream: "-", kind: "step", text: "retired: 0 open streams parked; claims freed: none" });
const NOW = Date.parse("2026-12-08T00:00:00Z");
const rules = (f: ReturnType<typeof lifecycle>) => f.map((x) => `${x.key} ${x.rule} ${x.level}`);

describe("lifecycle check", () => {
  test("a live mission with one lead and a retired one that agree: nothing found", () => {
    const recs = [rec("aaaaaaa1", "p/live", { status: "running" }), rec("bbbbbbb1", "p/old", { role: "retired", archived: "2026-12-02T00:00:00Z" })];
    expect(lifecycle({ "p/live": [], "p/old": [retired("2026-12-02T00:00:00Z")] }, recs, NOW)).toEqual([]);
  });
  test("two leads that are not archived", () => {
    const recs = [rec("aaaaaaa1", "p/two"), rec("aaaaaaa2", "p/two", { gen: "2", created: "2026-12-02T00:00:00Z", status: "closed" })];
    expect(rules(lifecycle({ "p/two": [] }, recs, NOW))).toContain("p/two one-lead fail");
  });
  test("gen goes back to 1 after a start", () => {
    const recs = [rec("aaaaaaa1", "p/g", { role: "retired", archived: "2026-12-02T00:00:00Z" }), rec("aaaaaaa2", "p/g", { created: "2026-12-03T00:00:00Z" })];
    const f = lifecycle({ "p/g": [retired("2026-12-02T00:00:00Z")] }, recs, NOW);
    expect(rules(f)).toEqual(["p/g gen-unique fail"]);
    expect(f[0]?.text).toContain("gen 1 taken by more than one lead");
  });
  test("a record with no gen is skipped, not counted as a repeat", () => {
    const recs = [rec("aaaaaaa1", "p/n", { gen: "", role: "retired", archived: "2026-12-02T00:00:00Z" }), rec("aaaaaaa2", "p/n", { created: "2026-12-03T00:00:00Z" })];
    expect(rules(lifecycle({ "p/n": [retired("2026-12-02T00:00:00Z")] }, recs, NOW))).toEqual([]);
  });
  test("adopt: an older chat that became gen 3 after two retires is no fail", () => {
    const recs = [rec("aaaaaaa1", "p/ad", { role: "retired", archived: "2026-12-01T10:00:00Z" }), rec("aaaaaaa3", "p/ad", { gen: "3", created: "2026-12-02T00:00:00Z" }),
      rec("aaaaaaa2", "p/ad", { gen: "2", role: "retired", created: "2026-12-03T00:00:00Z", archived: "2026-12-04T00:00:00Z" })];
    const lines = [retired("2026-12-04T00:00:00Z"), { t: "2026-12-05T00:00:00Z", by: "paseo-aaaaaaa3", stream: "-", kind: "step", text: "adopted" }];
    expect(rules(lifecycle({ "p/ad": lines }, recs, NOW))).toEqual([]);
  });
  test("adopt that only ran a verify after the retire (ran_by) began after it: no half retire", () => {
    const recs = [rec("aaaaaaa1", "p/v", { role: "retired", archived: "2026-12-02T00:00:00Z" }), rec("aaaaaaa2", "p/v", { gen: "2", created: "2026-11-30T00:00:00Z" })];
    const lines = [retired("2026-12-02T00:00:00Z"), { t: "2026-12-03T00:00:00Z", by: "mission", ran_by: "paseo-aaaaaaa2", stream: "x", kind: "result", res: "ok" }];
    expect(rules(lifecycle({ "p/v": lines }, recs, NOW))).toEqual([]);
  });
  test("an older chat that adopted after the retire, then archived by hand with role lead: fail", () => {
    const recs = [rec("bbbbbbb2", "p/h", { gen: "2", created: "2026-11-30T00:00:00Z", archived: "2026-12-04T00:00:00Z" }), rec("aaaaaaa1", "p/h", { role: "retired", created: "2026-12-01T00:00:00Z", archived: "2026-12-02T00:00:00Z" })];
    const lines = [retired("2026-12-02T00:00:00Z"), { t: "2026-12-03T00:00:00Z", by: "paseo-bbbbbbb", stream: "-", kind: "step", text: "took over" }];
    const f = lifecycle({ "p/h": lines }, recs, NOW);
    expect(rules(f)).toEqual(["p/h retired-agree fail"]);
    expect(f[0]?.text).toContain("no retire: bbbbbbb kept role lead");
  });
  test("retired in Paseo only: legacy; archived outside retire: fail", () => {
    const recs = [rec("aaaaaaa1", "p/legacy", { role: "retired", archived: "2026-11-29T00:00:00Z" }), rec("bbbbbbb1", "p/hand", { archived: "2026-12-02T00:00:00Z" })];
    expect(rules(lifecycle({ "p/legacy": [], "p/hand": [] }, recs, NOW))).toEqual(["p/legacy retired-agree legacy", "p/hand retired-agree fail"]);
  });
  test("the ledger says retired but the lead is still there: a retire that died half way", () => {
    const recs = [rec("aaaaaaa1", "p/half", { status: "closed" })];
    const f = lifecycle({ "p/half": [retired("2026-12-02T00:00:00Z")] }, recs, NOW);
    expect(rules(f)).toEqual(["p/half retired-agree fail"]);
  });
  test("a closed lead that nobody retired: warn with its age", () => {
    const recs = [rec("aaaaaaa1", "p/closed", { status: "closed", created: "2026-12-07T00:00:00Z" })];
    const f = lifecycle({ "p/closed": [] }, recs, NOW);
    expect(rules(f)).toEqual(["p/closed closed-lead warn"]);
    expect(f[0]?.text).toContain("24 h");
  });
  test("claims held while no lead is live", () => {
    const recs = [rec("aaaaaaa1", "p/c", { role: "retired", archived: "2026-12-02T00:00:00Z" })];
    const lines = [{ t: "2026-12-01T00:00:00Z", by: "x", kind: "claim", files: ["src/a.ts", "src/b.ts"] }, { t: "2026-12-01T01:00:00Z", by: "x", kind: "free", files: ["src/a.ts"] }, retired("2026-12-02T00:00:00Z")];
    const f = lifecycle({ "p/c": lines }, recs, NOW);
    expect(rules(f)).toEqual(["p/c claims fail"]);
    expect(f[0]?.text).toContain("src/b.ts");
  });
});
