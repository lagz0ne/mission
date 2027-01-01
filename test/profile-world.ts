// A mission whose doer is assigned to a profile of the login layer, on the fake Paseo, with a stand-in for the kit's
// launcher. Everything else could take the doer: the rotation, its fallback, the config's doer and the lead's account.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";

import { type Opener, paseoLink } from "../cmds/link.ts";
import { loadConfig } from "../server/core/config.ts";
import { launchStore } from "../server/core/launch-store.ts";
import type { PaseoPort } from "../server/core/port.ts";
import { disk } from "../server/disk.ts";
import { keepFirstDoers } from "../server/first-doer.ts";
import { runProgram } from "../server/run-program.ts";
import { crewBook } from "../shared/crew.ts";
import { hostOf } from "../src/mission/deps.ts";
import { mission } from "../src/mission/index.ts";
import type { Host } from "../src/mission/types.ts";
import { fakePort, type FakeState, loadState } from "./fake-paseo.ts";

export const NOW = Date.parse("2026-12-31T10:00:00Z");
export const KEY = "proj/one", ID = "layer-trial", MODEL = "gpt-6.3-astra", PROVIDER = ID + "/" + MODEL;
const roots: string[] = [];
export const cleanUp = (): void => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); };

export const READY = { project: "proj", mission: "one", role: "doer", models: [MODEL, "codex-auto-review"], state: "ready" };

export function world(more: { config?: Record<string, unknown>; exec?: Host["exec"]; side?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "profile-"));
  roots.push(dir);
  const proj = join(dir, "proj"), ledgers = join(dir, "ledgers"), side = more.side ?? join(dir, "side"), file = join(dir, "config.json"), state = join(dir, "home.json");
  for (const d of [join(proj, "docs", "handoff"), join(ledgers, "proj"), join(dir, "ph", "agents")]) mkdirSync(d, { recursive: true });
  for (const s of ["one", "two"]) writeFileSync(join(proj, "docs", "handoff", s + ".md"), "# Handoff: " + s + "\n");
  const row = { model: PROVIDER };
  writeFileSync(file, JSON.stringify({
    projects: { proj }, ledgerDir: ledgers, paseoHome: join(dir, "ph"), worktrees: { proj: false }, lead: "codex/lead-model", doer: "codex/doer-model", thinking: "high",
    rotation: { accounts: ["codex", "codex-b"], fallback: ["claude"] }, reviewer: { model: "codex/rev" },
    roleStarts: { missions: { [KEY]: { doer: row } } }, ...more.config,
  }, null, 2));
  writeFileSync(state, JSON.stringify({ agents: [], workspaces: [], schedules: [], seq: 0, calls: [] } satisfies FakeState));

  // the stand-in launcher: it answers "check" and "entry" from files beside it, as the kit's answers
  const launcher = join(side, "launch");
  const entry = { enabled: true, extends: "codex", label: "Mission builder trial", command: [launcher, "run", "trial"], env: { CODEX_HOME: join(side, "profiles", "trial") } };
  if (!more.side) {
    mkdirSync(side, { recursive: true });
    writeFileSync(launcher, `#!/bin/sh
d=$(dirname "$0")
if [ -f "$d/fail" ]; then cat "$d/fail" >&2; exit 1; fi
cat "$d/$1-$2"
`);
    chmodSync(launcher, 0o755);
    writeFileSync(join(side, "check-trial"), JSON.stringify(READY));
    writeFileSync(join(side, "entry-trial"), JSON.stringify({ [ID]: entry }));
  }

  const w = {
    dir, proj, ledgers, file, side, launcher, entry,
    over: {} as Partial<PaseoPort>,
    /** what the kit says of the profile; a string: it fails with these words */
    says: (x: Record<string, unknown> | string): void => {
      if (typeof x === "string") writeFileSync(join(side, "fail"), x + "\n");
      else { rmSync(join(side, "fail"), { force: true }); writeFileSync(join(side, "check-trial"), JSON.stringify({ ...READY, ...x })); }
    },
    get: (): FakeState => loadState(state),
    set: (f: (s: FakeState) => void): void => { const s = loadState(state); f(s); writeFileSync(state, JSON.stringify(s)); },
    /** puts the kit's entry in Paseo, as "mission profile add" does */
    entered: (x: Record<string, unknown> = entry): void => w.set((s) => { (s.providerSets ??= {})[ID] = x; }),
    config: () => JSON.parse(readFileSync(file, "utf8")),
    write: (f: (c: any) => void): void => { const c = w.config(); f(c); writeFileSync(file, JSON.stringify(c, null, 2) + "\n"); },
    port: (): PaseoPort => ({
      ...fakePort(state, NOW),
      // as the daemon port lists them: not one that is turned off
      providers: async () => ["claude", "codex", "codex-b", ...((w.get().providerSets?.[ID] as { enabled?: boolean } | undefined)?.enabled === false ? [] : [ID])],
      providerBases: async () => ({ "codex-b": "codex", [ID]: "codex" }),
      moveModels: async () => [MODEL, "codex-auto-review", "doer-model", "lead-model", "rev", "claude-opus-5-6"].map((id) => ({ id, names: [], efforts: [] })),
      providerModes: async (ids) => Object.fromEntries(ids.map((id) => [id, ["auto", "auto-review", "plan"]])),
      usage: async () => [],
      startsOnce: async () => true,
      ...w.over,
    }),
    /** the calls that make something */
    made: (): string[] => w.get().calls.filter((c) => ["run", "ws-create", "wt-create"].includes(c.op)).map((c) => c.op),
    runs: () => w.get().calls.filter((c) => c.op === "run"),
    places: (slug = "one") => { const got = crewBook(launchStore, ledgers, { p: "proj", s: slug }, (l) => { throw new Error(l); }).look(); return got === "gone" ? [] : got; },
    /** the mission command (src/mission), as the human at a terminal or as agent id */
    cli: async (argv: string[], id = "", tty = true) => {
      const said = { out: "", err: "" };
      const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, controllerVersion: () => 1, ...(more.exec ? { exec: more.exec } : {}), out: (x) => { said.out += x; }, say: (l) => { said.out += l + "\n"; }, err: (x) => { said.err += x; } }) });
      const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port: w.port(), close: async () => {} }) }) });
      const cfg = loadConfig({ HOME: dir, MISSION_CONFIG: file });
      const it = mission({ cfg: { ...cfg, cacheDir: join(dir, "cache"), configFile: file }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
      const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), it] }).ready;
      let code = -1;
      try { code = await live.run(it.main, { input: { argv, agentId: id, taskActor: "", cwd: proj, tty, tool: id !== "" } }); } catch (e) { said.err += String(e); }
      await live.close();
      return { code, ...said };
    },
    keeper: () => keepFirstDoers({ cfg: () => loadConfig({ HOME: dir, MISSION_CONFIG: file }), ports: async () => ({ listed: true, close: async () => {}, ports: [{ name: "home", id: "home", port: { ...w.port(), serverId: async () => "srv-home" } }] }), exec: more.exec ?? runProgram, now: () => NOW, everyMs: 0 }),
    has: (name: string): boolean => existsSync(join(ledgers, "proj", name)),
  };
  return w;
}
export type World = ReturnType<typeof world>;
