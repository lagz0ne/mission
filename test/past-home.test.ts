// Retire after the live daemon stops (src/mission/ctx.ts agentFiles, cfg.pastHome): a moved mission's ledger names
// leads that ran on the other daemon, and dirtyOf reads each author's agent record. While that daemon runs its agents
// folder is read (otherHome); once it stops, retire ended with exit 1 and no word, as an author with no record does
// (mission/embed, 12-16). cmds/mission.ts gives the folder as pastHome (server/daemon-port.ts pastHomeOf) while it is
// there and the daemon does not run; its records count for authors and gens, never as live leads.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";

import { disk } from "../server/disk.ts";
import { type Opener, paseoLink } from "../cmds/link.ts";
import { loadConfig } from "../server/core/config.ts";
import { pastHomeOf } from "../server/daemon-port.ts";
import { hostOf } from "../src/mission/deps.ts";
import { mission } from "../src/mission/index.ts";
import type { Host } from "../src/mission/types.ts";
import { fakePort } from "./fake-paseo.ts";

const NOW = Date.parse("2026-12-16T03:00:00Z"), OLD = "0ld1ead0-0000-4000-8000-000000000001";

/** a mission gamma/solo whose ledger the lead before the move wrote; that lead's record is in the other daemon's home
 *  only (archived by the move, or not); the config names that home as given */
async function run(argv: string[], beside: "past" | "other" | "none", archived: boolean, again = false): Promise<{ code: number; out: string; err: string }> {
  const dir = mkdtempSync(join(tmpdir(), "past-home-")), proj = join(dir, "proj"), other = join(dir, "live");
  try {
    for (const d of [join(proj, "docs", "handoff"), join(dir, "home", ".paseo", "agents"), join(dir, "led", "gamma"), join(other, "agents", "proj")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(proj, "docs", "handoff", "solo.md"), "# Handoff: solo\n");
    writeFileSync(join(proj, "a.txt"), "a\n");
    const git = (...a: string[]) => spawnSync("git", ["-C", proj, "-c", "user.name=t", "-c", "user.email=t@invalid", ...a], { encoding: "utf8" });
    git("init", "-q", "-b", "main"); git("add", "."); git("commit", "-q", "-m", "one");
    const by = `paseo-${OLD.slice(0, 7)}`;
    writeFileSync(join(dir, "led", "gamma", "solo.jsonl"), [
      { t: "2026-12-15T09:00:00Z", by, stream: "s1", kind: "open", text: "before the move" },
      { t: "2026-12-15T09:01:00Z", by, kind: "claim", files: ["a.txt"] },
    ].map((l) => JSON.stringify(l) + "\n").join(""));
    writeFileSync(join(other, "agents", "proj", `${OLD}.json`), JSON.stringify({ id: OLD, createdAt: "2026-12-15T08:00:00Z", ...(archived ? { archivedAt: "2026-12-15T16:00:00Z" } : {}), labels: { role: archived ? "retired" : "lead", project: "gamma", mission: "solo", gen: "2" }, persistence: { sessionId: "" } }));
    writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { gamma: proj }, ledgerDir: join(dir, "led") }));
    const state = join(dir, "paseo.json");
    writeFileSync(state, JSON.stringify({ agents: [], workspaces: [], schedules: [], seq: 0, calls: [] }));
    const said = { out: "", err: "" };
    const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: (x) => { said.out += x; }, say: (l) => { said.out += l + "\n"; }, err: (x) => { said.err += x; } }) });
    const port = fakePort(state, NOW);
    const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port, close: async () => {} }) }) });
    const cfg = loadConfig({ HOME: join(dir, "home"), MISSION_CONFIG: join(dir, "config.json") });
    const words = beside === "past" ? { pastHome: other } : beside === "other" ? { otherHome: other } : {};
    const app = mission({ cfg: { ...cfg, cacheDir: join(dir, "cache"), configFile: join(dir, "config.json"), ...words }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
    const once = async (): Promise<number> => {
      const live = await createScope({ clock: makeTestClock({ now: NOW }), capsules: [app] }).ready;
      const code = await live.run(app.main, { input: { argv, agentId: "", taskActor: "", cwd: proj } });
      await live.close();
      return code;
    };
    if (again) {
      // a first run writes the agents cache; dated later, its entries are trusted (the 2 s rule), so the second run reads them
      await once();
      said.out = ""; said.err = "";
      const later = new Date(Date.now() + 10_000);
      utimesSync(join(dir, "cache", "agents.json"), later, later);
    }
    const code = await once();
    return { code, out: said.out, err: said.err };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

describe("retire after the other daemon stopped", () => {
  test("it reads the old lead's record from the stopped daemon's home", async () => {
    const r = await run(["retire", "gamma/solo"], "past", true);
    expect(r).toMatchObject({ code: 0 });
    expect(r.out).toContain("retired");
  });
  test("with no past home the old lead has no record: retire names it and runs on (the human's yes 12-16; the bash CLI ended with a silent exit 1)", async () => {
    const r = await run(["retire", "gamma/solo"], "none", true);
    expect(r).toMatchObject({ code: 0 });
    expect(r.err).toContain("has no agent record here");
    expect(r.out).toContain("retired");
  });
});

describe("a lead left unarchived in the stopped daemon's home (Fable 12-16)", () => {
  test("is no live lead: who calls its claim free; while that daemon runs (otherHome) it is live", async () => {
    const past = await run(["who", "a.txt"], "past", false), running = await run(["who", "a.txt"], "other", false);
    expect(running.out).toContain("(lead 0ld1ead, live)");
    expect(past.out).toContain("a.txt: free (gamma/solo claims a.txt, but has no lead)");
  });
  test("the same from the agents cache", async () => {
    expect((await run(["who", "a.txt"], "past", false, true)).out).toContain("but has no lead");
    expect((await run(["who", "a.txt"], "other", false, true)).out).toContain("(lead 0ld1ead, live)");
  });
  test("who @paseo-<id> says it is on the stopped daemon, not live", async () => {
    const past = await run(["who", "@paseo-0ld1ead"], "past", false), running = await run(["who", "@paseo-0ld1ead"], "other", false);
    expect(past.out).toContain("@paseo-0ld1ead: not archived, on the Paseo daemon in ");
    expect(past.out).toContain("which has stopped. Its tasks and claims are free");
    expect(running.out).toContain("@paseo-0ld1ead: live (");
  });
});

describe("pastHomeOf (server/daemon-port.ts)", () => {
  const has = (p: string) => p === "/m/live/agents";
  test("the other home while it is stopped and its agents folder is there", () => {
    expect(pastHomeOf("/m/live", "", undefined, has)).toBe("/m/live");
  });
  test("none while it runs, with no folder, with no other home, or with PASEO_HOST", () => {
    expect(pastHomeOf("/m/live", "/m/live", undefined, has)).toBe("");
    expect(pastHomeOf("/m/gone", "", undefined, has)).toBe("");
    expect(pastHomeOf("", "", undefined, has)).toBe("");
    expect(pastHomeOf("/m/live", "", "ws://far:6767", has)).toBe("");
  });
});
