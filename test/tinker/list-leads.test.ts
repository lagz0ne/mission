// The CLI and the plugin must show the same missions even when the local clone has no handoff.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";

import { type Opener, paseoLink } from "../../cmds/link.ts";
import { runCli } from "../../server/core/cli.ts";
import { loadConfig } from "../../server/core/config.ts";
import type { PaseoPort } from "../../server/core/port.ts";
import { disk } from "../../server/disk.ts";
import { manyPort } from "../../server/many-port.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission } from "../../src/mission/index.ts";
import type { Host } from "../../src/mission/types.ts";
import { type FakeAgent, fakePort } from "../fake-paseo.ts";

const root = mkdtempSync(join(tmpdir(), "list-leads-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const cfg = loadConfig({ HOME: root });
const now = Date.parse("2026-10-01T00:00:00Z");
function lead(id: string, project: string, mission: string): FakeAgent {
  return { id, labels: { project, mission, role: "lead" }, status: "idle", createdAt: new Date(now).toISOString(),
    archivedAt: null, title: null, metadata: {}, workspaceId: null, cwd: root, background: false };
}
function daemon(name: string, agents: FakeAgent[], fail?: string) {
  const file = join(root, name);
  writeFileSync(file, JSON.stringify({ agents, fail: { read: fail } }));
  return fakePort(file, now);
}

async function list(port: PaseoPort, projects: Record<string, string>) {
  const plugin = await runCli(["list"], { cfg: { ...cfg, projects }, paseo: async () => port, check: async () => { throw new Error("unexpected check"); } });
  const said = { stdout: "", stderr: "" };
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk,
    out: (t) => { said.stdout += t; }, say: (l) => { said.stdout += l + "\n"; }, err: (t) => { said.stderr += t; } }) });
  const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port, close: async () => {} }) }) });
  const app = mission({ cfg: { ...cfg, projects, cacheDir: join(root, "cache") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
  const live = await createScope({ clock: makeTestClock({ now }), capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
  try {
    const code = await live.run(app.main, { input: { argv: ["list"], agentId: "", taskActor: "", cwd: root } });
    expect({ ...said, code }).toEqual(plugin);
    return plugin;
  } finally { await live.close(); }
}

test("list unions handoffs with home and linked leads, including background leads, once per project and slug", async () => {
  const handoffs = join(root, "docs", "handoff");
  mkdirSync(handoffs, { recursive: true });
  for (const file of ["README.md", ".hidden.md", "both.md", "file.md"]) writeFileSync(join(handoffs, file), "");
  const seen = lead("1111111-a", "alpha", "both");
  const home = daemon("home", [seen, lead("2222222-b", "alpha", "local"), lead("3333333-c", "", "missing"),
    { ...lead("4444444-d", "alpha", "archived"), archivedAt: new Date(now).toISOString() }]);
  const far = daemon("far", [seen, { ...lead("5555555-e", "alpha", "both"), status: "running" },
    { ...lead("6666666-f", "beta", "both"), background: true }, lead("7777777-g", "other", "remote"),
    { ...seen, id: "8888888-h", labels: { project: "beta", mission: "worker", role: "worker" } }, lead("9999999-i", "beta", "")]);
  const { port } = manyPort(home, [{ name: "linked", port: far, strict: false, serverId: "linked" }]);
  const result = await list(port, { alpha: root, beta: join(root, "clone") });
  expect(result.code).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout.trim().split("\n").map((line) => line.trim().split(/\s+/))).toEqual([
    ["alpha", "both", "5555555,1111111"], ["alpha", "file", "-"], ["alpha", "local", "2222222"],
    ["beta", "both", "6666666"], ["other", "remote", "7777777"],
  ]);
});

test("list discovers leads even with no handoff files and deduplicates full IDs before shortening", async () => {
  const one = lead("1234567-first", "beta", "remote");
  const result = await list(daemon("only", [one, one, { ...one, id: "1234567-second" }]), {});
  expect(result.stdout.trim().split(/\s+/)).toEqual(["beta", "remote", "1234567,1234567"]);
});

test("list reports a failed agent read even when there are no handoffs", async () => {
  const result = await list(daemon("offline", [], "offline"), {});
  expect(result.stderr).toBe("Error: offline\n");
  expect(result.stdout).toBe("");
});

test("list matches names containing spaces and keeps distinct mission keys even when their padded columns coincide", async () => {
  const project = join(root, "spaced"), handoffs = join(project, "docs", "handoff");
  mkdirSync(handoffs, { recursive: true });
  writeFileSync(join(handoffs, "daily sync.md"), "");
  const port = daemon("spaces", [
    lead("1111111-a", "my team", "daily sync"), lead("2222222-b", "my team", "daily sync "),
    lead("3333333-c", "my team", "bad\nline"), lead("4444444-d", "bad\tname", "daily sync"),
    lead("5555555-e", "my team", "   "),
  ]);
  const result = await list(port, { "my team": project });
  expect(result.stdout).toBe("my team daily sync                   1111111\nmy team daily sync                   2222222\n");
});
