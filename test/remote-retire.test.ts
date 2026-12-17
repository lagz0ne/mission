// Retire of a mission a lead on another host wrote to (src/mission/lead-cmds.ts dirtyOf): its ledger lines say
// paseo-<id7>@<host>, and no agent file of it is here. Its edits are in its own checkout, not this one, so retire skips
// it and runs on, as for any mission (mission/embed found the break, 12-15). A made-up Paseo with no agents.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";

import { disk } from "../server/disk.ts";
import { type Opener, paseoLink } from "../cmds/link.ts";
import { loadConfig } from "../server/core/config.ts";
import { hostOf } from "../src/mission/deps.ts";
import { mission } from "../src/mission/index.ts";
import type { Host } from "../src/mission/types.ts";
import { fakePort } from "./fake-paseo.ts";

const NOW = Date.parse("2026-12-15T10:00:00Z");

async function retireWith(by: string): Promise<{ code: number; out: string; err: string }> {
  const dir = mkdtempSync(join(tmpdir(), "remote-retire-")), proj = join(dir, "proj");
  try {
    for (const d of [join(proj, "docs", "handoff"), join(dir, "home", ".paseo", "agents"), join(dir, "led", "gamma")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(proj, "docs", "handoff", "solo.md"), "# Handoff: solo\n");
    const git = (...a: string[]) => spawnSync("git", ["-C", proj, "-c", "user.name=t", "-c", "user.email=t@invalid", ...a], { encoding: "utf8" });
    git("init", "-q", "-b", "main"); git("add", "."); git("commit", "-q", "-m", "one");
    writeFileSync(join(dir, "led", "gamma", "solo.jsonl"), `${JSON.stringify({ t: "2026-12-15T09:00:00Z", by, stream: "s1", kind: "open", text: "from B" })}\n`);
    writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { gamma: proj }, ledgerDir: join(dir, "led") }));
    const state = join(dir, "paseo.json");
    writeFileSync(state, JSON.stringify({ agents: [], workspaces: [], schedules: [], seq: 0, calls: [] }));
    const said = { out: "", err: "" };
    const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: (x) => { said.out += x; }, say: (l) => { said.out += l + "\n"; }, err: (x) => { said.err += x; } }) });
    const port = fakePort(state, NOW);
    const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port, close: async () => {} }) }) });
    const cfg = loadConfig({ HOME: join(dir, "home"), MISSION_CONFIG: join(dir, "config.json") });
    const app = mission({ cfg: { ...cfg, cacheDir: join(dir, "cache"), configFile: join(dir, "config.json") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
    const live = await createScope({ clock: makeTestClock({ now: NOW }), capsules: [app] }).ready;
    const code = await live.run(app.main, { input: { argv: ["retire", "gamma/solo"], agentId: "", taskActor: "", cwd: dir } });
    await live.close();
    return { code, out: said.out, err: said.err };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("retire runs on when a ledger line is a remote lead's", async () => {
  expect(await retireWith("paseo-remote-@hostb")).toMatchObject({ code: 0 });
});

// A lead of a home before a move (its ledger line has no @host) has no agent file at the new home: retire skips it with
// one line that names it, and runs on (the bash CLI ended there with exit 1 and no word; the human's yes 12-16, A)
test("retire runs on past a lead with no agent record here, and names it", async () => {
  const r = await retireWith("paseo-oldlead");
  expect(r.code).toBe(0);
  expect(r.err).toContain("oldlead");
  expect(r.out).toContain("retired gamma/solo");
});
