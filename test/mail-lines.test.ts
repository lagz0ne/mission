// The mediator's lines (msg, delivered: docs/missions/mission-mediator.md) are not the mission's work: a ledger with them
// reads as one without them, in every command that reads a ledger (the road, the ledger and its verify, the board, the
// news, the card, a leg, the claims). Through the real app scope over the golden world (test/tinker/run-app.ts).
import { expect, test } from "bun:test";
import { appendFileSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Step } from "./cases.ts";
import type { Ran } from "./golden-run.ts";
import { readLedger } from "../server/core/ledger.ts";
import { runApp } from "./tinker/run-app.ts";
import { buildWorld, NOW, ROOT, settle } from "./world.ts";

const LEAD = "11111111-1111-4111-8111-111111111111";
const STEPS: string[][] = [
  ["claim", "alpha/levuh-r", "src/a.ts"],
  ["road", "alpha/levuh-r"], ["road", "alpha/levuh-r", "--all"], ["ledger", "alpha/levuh-r"], ["ledger", "alpha/levuh-r", "--all"], ["ledger", "alpha/levuh-r", "--verify"],
  ["ledger", "beta/juted", "--verify"], ["board", "alpha"], ["board"], ["status"], ["news", "alpha", "--since", "2026-11-01T00:00:00Z"], ["news", "beta", "--since", "2026-11-01T00:00:00Z"],
  ["card", "alpha/levuh-r", "n0"], ["card", "alpha/muke-zamur", "n0"], ["leg", "show", "alpha/levuh-r", "n0"], ["who"], ["who", "src"],
];

/** the steps in a new golden world; mail: first a msg, a batch and a delivered line at the end of each ledger, its time kept */
async function readAll(mail: boolean): Promise<Ran[]> {
  buildWorld();
  if (mail) for (const p of readdirSync(join(ROOT, "ledgers"))) {
    if (!statSync(join(ROOT, "ledgers", p)).isDirectory()) continue;
    for (const f of readdirSync(join(ROOT, "ledgers", p)).filter((x) => x.endsWith(".jsonl"))) {
      const file = join(ROOT, "ledgers", p, f), st = statSync(file), t = new Date(NOW - 60_000).toISOString().slice(0, 19) + "Z";
      // a text that names missions, legs, a stream and files, as a card and who search for them
      const text = "alpha/levuh-r n0: levuh-r.n0 muke-zamur n0 done; see src/a.ts and docs/x.md";
      appendFileSync(file, `${JSON.stringify({ t, by: "paseo-2222222", kind: "msg", id: `m-${f}`, from: "alpha/muke-zamur", cls: "fold", text, shadow: true })}\n`
        // a batch quotes the note: a card or who search must not find it there either
        + `${JSON.stringify({ t, by: "mission", kind: "batch", id: `b-${f}`, to: `${p}/${f.slice(0, -6)}`, members: [`m-${f}`], text: `Mailbox: 1 note (1 fold)\nalpha/muke-zamur, 1 min ago: ${text}` })}\n`
        + `${JSON.stringify({ t, by: "paseo-2222222", kind: "delivered", id: `m-${f}`, paseo: "pm-1" })}\n`);
      utimesSync(file, st.atime, st.mtime);
    }
  }
  const out: Ran[] = [];
  // who reads the claims of the project it runs in
  for (const argv of STEPS) { const st: Step = { argv, cwd: join(ROOT, "proj", "alpha"), ...(argv[0] === "claim" ? { agent: LEAD } : {}) }; out.push(await runApp(st, NOW)); settle(); }
  return out;
}

test("a ledger with msg, batch and delivered lines reads as without them", async () => {
  const plain = await readAll(false), mail = await readAll(true);
  for (let i = 0; i < STEPS.length; i++) {
    const what = STEPS[i]?.join(" ");
    expect({ what, ...mail[i] }).toEqual({ what, ...plain[i] });
  }
  // the steps read something: no step is an error of its own
  expect(plain.map((r, i) => (r.stdout === "" ? `${STEPS[i]?.join(" ")}: ${r.stderr}` : "")).filter((x) => x !== "")).toEqual([]);
}, 120_000);

test("the plugin's core reads a ledger with msg, batch and delivered lines as without them", () => {
  buildWorld();
  const file = join(ROOT, "ledgers", "alpha", "levuh-r.jsonl"), before = readLedger(file);
  writeFileSync(file, readFileSync(file, "utf8") + `${JSON.stringify({ t: "2026-12-01T03:59:00Z", by: "paseo-2222222", kind: "msg", id: "m1", from: "alpha/muke-zamur", cls: "fold", text: "hi", shadow: true })}\n`
    + `${JSON.stringify({ t: "2026-12-01T03:59:00Z", by: "mission", kind: "batch", id: "b1", to: "alpha/levuh-r", members: ["m1"], text: "Mailbox: 1 note (1 fold)\nalpha/muke-zamur, 1 min ago: hi" })}\n`
    + `${JSON.stringify({ t: "2026-12-01T03:59:00Z", by: "paseo-2222222", kind: "delivered", id: "m1" })}\n`);
  expect(before.length).toBeGreaterThan(0);
  expect(readLedger(file)).toEqual(before);
});
