// mission inbox <p/s> (mission-mediator, leg inbox): the msg lines of a ledger with no delivered line, the oldest
// first. Through the app scope on a fake clock; test/send-mediator.test.ts writes the lines with mission send.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";

import { disk } from "../../server/disk.ts";
import { type Opener, paseoLink } from "../../cmds/link.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission } from "../../src/mission/index.ts";
import type { Config, Host } from "../../src/mission/types.ts";

const NOW = Date.parse("2026-12-17T09:00:00Z");
const base: Config = { projects: {}, ledgerDir: "/l", lead: "claude/claude-opus-5-5", mode: "", thinking: "", reporterThinking: "", ctxMax: 1,
  checkTimeout: "1", checkTimeoutRun: "1", home: "/h", paseoHome: "/p", claudeHome: "/c", cacheDir: "/k", worktrees: {} };
const root = mkdtempSync(join(tmpdir(), "inbox-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

/** mission <argv> over a ledger of p/m with this text, at now; it opens no Paseo */
async function inboxOf(ledger: string | null, now: number, argv = ["inbox", "p/m"]) {
  const d = join(root, String(n++)), proj = join(d, "proj"), ledgers = join(d, "ledgers");
  mkdirSync(join(ledgers, "p"), { recursive: true }); mkdirSync(proj, { recursive: true });
  if (ledger !== null) writeFileSync(join(ledgers, "p", "m.jsonl"), ledger);
  const said = { out: "", err: "" };
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: (t) => { said.out += t; }, say: (l) => { said.out += l + "\n"; }, err: (t) => { said.err += t; } }) });
  const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => { throw new Error("inbox opens no Paseo"); } }) });
  const app = mission({ cfg: { ...base, projects: { p: proj }, ledgerDir: ledgers, paseoHome: join(d, "ph"), home: d, cacheDir: join(d, "cache") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
  const live = await createScope({ clock: makeTestClock({ now }), capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
  try { return { code: await live.run(app.main, { input: { argv, agentId: "", taskActor: "", cwd: proj } }), said }; } finally { await live.close(); }
}
const msg = (id: string, text: string, cls = "fold", from = "q/other") => JSON.stringify({ t: "2026-12-17T09:00:00Z", by: "paseo-lead-q-", kind: "msg", id, from, cls, text, shadow: true });
const delivered = (id: string) => JSON.stringify({ t: "2026-12-17T09:00:01Z", by: "paseo-lead-q-", kind: "delivered", id });

test("mission inbox: what waits, the oldest first, with its age, sender, class and text on one line; what Paseo took is gone", async () => {
  const ledger = [msg("a", "old one", "fyi"), msg("b", "taken"), delivered("b"), JSON.stringify({ t: "2026-12-17T09:01:00Z", by: "x", kind: "step", stream: "-", text: "a note" }),
    msg("c", "two\nlines", "human", "human")].join("\n") + "\n";
  const r = await inboxOf(ledger, NOW + 185 * 60_000);
  expect(r.code).toBe(0);
  expect(r.said.out).toBe("inbox p/m: 2 messages wait, the oldest first\n  3 h 5 min ago · from q/other · fyi: old one\n  3 h 5 min ago · from human · human: two / lines\n");
  expect((await inboxOf(msg("a", "x"), NOW + 12 * 60_000)).said.out).toBe("inbox p/m: 1 message waits, the oldest first\n  12 min ago · from q/other · fold: x\n");
});

test("mission inbox: nothing waits, with every msg delivered, an empty ledger or none; a wrong word fails", async () => {
  for (const l of [[msg("a", "x"), delivered("a")].join("\n") + "\n", "", null]) {
    const r = await inboxOf(l, NOW);
    expect([r.code, r.said.out, r.said.err]).toEqual([0, "inbox p/m: nothing waits\n", ""]);
  }
  const bad = await inboxOf("", NOW, ["inbox", "p/m", "--all"]);
  expect([bad.code, bad.said.out, bad.said.err]).toEqual([1, "", "mission: unknown: --all\n"]);
  const nokey = await inboxOf("", NOW, ["inbox"]);
  expect([nokey.code, nokey.said.err]).toEqual([1, "mission: use <project>/<slug>, such as create/film-to-markets\n"]);
});
