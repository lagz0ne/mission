// pair.1 (mission/mediator-2): one finder of a mission's doer, in both cores. Paseo's record (labels role=doer and the
// mission, the newest), else the page's "Doer: <id>" line; its id, status, context (as a lead's) and leg label.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createScope, resource } from "@tinkered/core";

import { type Opener, paseoLink } from "../cmds/link.ts";
import { loadConfig } from "../server/core/config.ts";
import { doerK as coreDoerK, doerOf as coreDoerOf, pageDoer } from "../server/core/pair.ts";
import type { PortAgent } from "../server/core/port.ts";
import { disk } from "../server/disk.ts";
import { hostOf } from "../src/mission/deps.ts";
import { mission } from "../src/mission/index.ts";
import { doerK as appDoerK, doerOf as appDoerOf } from "../src/mission/pair.ts";
import type { Host, PaseoPort } from "../src/mission/types.ts";

const root = mkdtempSync(join(tmpdir(), "pair-")), home = join(root, "home");
afterAll(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, "ph", "agents", "w"), { recursive: true });
mkdirSync(join(home, ".claude", "projects", "p"), { recursive: true });
writeFileSync(join(root, "config.json"), JSON.stringify({ projects: {}, ledgerDir: join(root, "ledgers"), paseoHome: join(root, "ph") }));
const cfg = loadConfig({ HOME: home, MISSION_CONFIG: join(root, "config.json") });

/** an agent as Paseo lists it, with a record and a transcript whose last answer used ctx tokens */
const agent = (id: string, labels: Record<string, string>, createdAt: string, status = "idle", ctx = 0): PortAgent => {
  writeFileSync(join(root, "ph", "agents", "w", id + ".json"), JSON.stringify({ id, labels, persistence: { sessionId: "s-" + id } }));
  if (ctx > 0) writeFileSync(join(home, ".claude", "projects", "p", "s-" + id + ".jsonl"), JSON.stringify({ type: "assistant", message: { model: "m", usage: { input_tokens: ctx - 1000, cache_read_input_tokens: 1000 } } }) + "\n");
  return { id, title: null, status, labels, metadata: {}, workspaceId: null, cwd: "/", createdAt, background: false };
};
const m = { p: "proj", s: "one" };
const lead = agent("lead0001-0000", { project: "proj", mission: "one", role: "lead" }, "2026-12-21T10:00:00Z", "running", 120_000);
const old = agent("doer0001-0000", { project: "proj", mission: "one", role: "doer", leg: "a" }, "2026-12-21T11:00:00Z", "idle", 50_000);
const newer = agent("doer0002-0000", { project: "proj", mission: "one", role: "doer", leg: "pair" }, "2026-12-21T12:00:00Z", "running", 80_000);
const other = agent("doer0003-0000", { project: "proj", mission: "two", role: "doer" }, "2026-12-21T13:00:00Z", "running");
const plain = agent("abcdef12-0000", { project: "proj", mission: "one" }, "2026-12-21T09:00:00Z", "closed", 30_000);

/** the src core's finder, run in a scope of the app as cmds/mission.ts makes it */
async function app(A: PortAgent[], page: string) {
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: () => {}, say: () => {}, err: () => {} }) });
  const port = {} as unknown as PaseoPort;
  const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port, close: async () => {} }) }) });
  const a = mission({ cfg: { ...cfg, cacheDir: join(root, "cache") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
  const live = await createScope({ capsules: [a] }).ready;
  try { return await live.run(appDoerOf, { input: { A, m, page } }); } finally { await live.close(); }
}
const both = async (A: PortAgent[], page = "") => {
  const a = coreDoerOf(cfg, A, m, page), b = await app(A, page);
  expect(b).toEqual(a);
  return a;
};

test("Paseo's record: the newest doer of this mission, with its status, context and leg", async () => {
  expect(await both([lead, old, newer, other, plain])).toEqual({ id: "doer0002-0000", status: "running", ctx: 80_000, leg: "pair", from: "paseo" });
  // the page names the old one, and the new one has its tag: Paseo's record wins
  const born = { ...newer, metadata: { mission: { key: "proj/one", role: "doer" } } }, page = "Doer: doer0001 (2026-12-21)\n";
  expect((await both([old, born], page))?.id).toBe("doer0002-0000");
  // a new one with the labels alone has no place: it does not hide the doer that has one (crew-door)
  expect((await both([old, newer], page))?.id).toBe("doer0001-0000");
  expect((await both([{ ...old, metadata: born.metadata }, newer]))?.id).toBe("doer0001-0000");
});

test("no doer in Paseo: the page's Doer: line, found in Paseo by its short id, or unknown", async () => {
  expect(await both([lead, plain], "# Mission: one\n\nLead: x.\nDoer: abcdef12 (2026-12-21). The human said so.\n")).toEqual({ id: "abcdef12-0000", status: "closed", ctx: 30_000, leg: "", from: "page" });
  expect(await both([lead], "Doer: \`ffff1234\` (2026-12-21)\n")).toEqual({ id: "ffff1234", status: "unknown", ctx: 0, leg: "", from: "page" });
});

test("none: no doer in Paseo, no line on the page (a line that only names a doer is not one)", async () => {
  expect(await both([lead, other])).toBeNull();
  expect(await both([lead], "The Doer: abcdef12 is named mid-line.\nDoer: none\n")).toBeNull();
  expect(pageDoer("Doer: 1a0340b5 (2026-12-21)")).toBe("1a0340b5");
  expect(pageDoer("doer: 1a0340b5")).toBe("");
});

test("a page id that starts two agents' ids names neither: unknown", async () => {
  const twin = agent("abcdef12-1111", { project: "proj", mission: "one" }, "2026-12-21T09:30:00Z", "idle");
  expect(await both([lead, plain, twin], "Doer: abcdef12 (2026-12-21)\n")).toEqual({ id: "abcdef12", status: "unknown", ctx: 0, leg: "", from: "page" });
});

// doer-far: a doer on a far host is listed through the port, but its record (and its transcript) is on its host
test("a doer whose record is not on this machine (a far doer): its context is not known here, so its CTX half is '-'", async () => {
  const far: PortAgent = { id: "doer0009-0000", title: null, status: "running", labels: { project: "proj", mission: "one", role: "doer" }, metadata: {}, workspaceId: null, cwd: "/", createdAt: "2026-12-22T12:00:00Z", background: false };
  const d = await both([lead, old, far]);
  expect(d).toEqual({ id: "doer0009-0000", status: "running", ctx: null, leg: "", from: "paseo" });
  expect(coreDoerK(d)).toBeNull();
  const live = createScope({});
  await live.ready;
  try { expect(await live.run(appDoerK, { input: d })).toBeNull(); } finally { await live.close(); }
  // one with a record here keeps its number
  expect(coreDoerK(await both([lead, old]))).toBe(50);
});
