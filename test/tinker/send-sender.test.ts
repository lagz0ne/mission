// A script runs `mission send <key> <text>` with no PASEO_AGENT_ID, no MISSION_HUMAN and no terminal (a cron job, a hook;
// mission/app's queue did, until it was retired in 5743704d; live-7b, the lead 12-22). send needs no level, so it goes: as the
// human's word (from human, cls human, sent at once; notty: no terminal). Like the human at a terminal, it carries the
// lead's held notes with it (quiet-mail, 12-23: src/mission/lead-cmds.ts). Over the golden world, mediator on.
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { buildWorld, fixtures, NOW, ROOT } from "../world.ts";
import { runApp } from "./run-app.ts";

const [a0] = fixtures().missions.alpha, M = "alpha/" + a0, file = join(ROOT, "ledgers", "alpha", a0 + ".jsonl");
// Use a different project so the note is held here. Same-project notes now go to the manager.
const LEAD = "44444444-4444-4444-8444-444444444444";
const msgs = (): Record<string, unknown>[] => readFileSync(file, "utf8").split("\n").filter((l) => l.includes('"kind":"msg"')).map((l) => JSON.parse(l));
const mediatorOn = (): void => { const f = join(ROOT, "config.json"); writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), mediator: "on" }, null, 1)); };

/** a lead's note held for the lead's next turn, then the send: what the ledger and the inbox say */
async function sendAfterHeld(tty: boolean): Promise<{ code: number; stderr: string; stdout: string; line: Record<string, unknown> | undefined; inbox: string }> {
  buildWorld(); mediatorOn();
  const held = await runApp({ argv: ["send", M, "the build is green on main"], agent: LEAD }, NOW, { tty: false });
  expect([held.code, held.stderr]).toEqual([0, ""]);
  const r = await runApp({ argv: ["send", M, "resume: the human answered"] }, NOW, { tty });
  const i = await runApp({ argv: ["inbox", M] }, NOW, { tty: true });
  return { ...r, line: msgs().find((m) => m.text === "resume: the human answered"), inbox: i.stdout };
}

test("a send with no agent id, no MISSION_HUMAN and no terminal goes as the human's word; the held note waits, as the human's steer joins a running turn (quiet-mail)", async () => {
  const r = await sendAfterHeld(false);
  expect([r.code, r.stderr]).toEqual([0, ""]);
  expect(r.stdout).toContain("Message sent");
  expect(r.line).toMatchObject({ by: "human", from: "human", cls: "human", notty: true });
  expect(r.inbox).toContain(`inbox ${M}: 1 message waits`);
});

test("the same send by the human at a terminal: no notty mark, and the held note waits too", async () => {
  const r = await sendAfterHeld(true);
  expect([r.code, r.stderr]).toEqual([0, ""]);
  expect(r.line).toMatchObject({ from: "human", cls: "human" });
  expect(r.line?.notty).toBeUndefined();
  expect(r.inbox).toContain(`inbox ${M}: 1 message waits`);
});
