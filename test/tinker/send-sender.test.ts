// A script runs `mission send <key> <text>` with no PASEO_AGENT_ID, no MISSION_HUMAN and no terminal (a cron job, a hook;
// mission/app's queue did, until it was retired in 5743704d; live-7b, the lead 12-22). send needs no level, so it goes: as the
// human's word (from human, cls human, sent at once), yet with no terminal it is no "send at once" for the mailbox and
// closes no steer window (notty; src/mission/lead-cmds.ts). The human at a terminal closes it. Over the golden world,
// mediator on.
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { buildWorld, fixtures, NOW, ROOT } from "../world.ts";
import { runApp } from "./run-app.ts";

const [a0] = fixtures().missions.alpha, M = "alpha/" + a0, file = join(ROOT, "ledgers", "alpha", a0 + ".jsonl");
const LEAD = "22222222-2222-4222-8222-222222222222";
const msgs = (): Record<string, unknown>[] => readFileSync(file, "utf8").split("\n").filter((l) => l.includes('"kind":"msg"')).map((l) => JSON.parse(l));
const mediatorOn = (): void => { const f = join(ROOT, "config.json"); writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), mediator: "on" }, null, 1)); };

/** a lead's note held in the window, then the send: what the ledger and the inbox say */
async function sendAfterHeld(tty: boolean): Promise<{ code: number; stderr: string; stdout: string; line: Record<string, unknown> | undefined; inbox: string }> {
  buildWorld(); mediatorOn();
  const held = await runApp({ argv: ["send", M, "the build is green on main"], agent: LEAD }, NOW, { tty: false });
  expect([held.code, held.stderr]).toEqual([0, ""]);
  const r = await runApp({ argv: ["send", M, "resume: the human answered"] }, NOW, { tty });
  const i = await runApp({ argv: ["inbox", M] }, NOW, { tty: true });
  return { ...r, line: msgs().find((m) => m.text === "resume: the human answered"), inbox: i.stdout };
}

test("a send with no agent id, no MISSION_HUMAN and no terminal goes as the human's word, and closes no window", async () => {
  const r = await sendAfterHeld(false);
  expect([r.code, r.stderr]).toEqual([0, ""]);
  expect(r.stdout).toContain("Message sent");
  expect(r.line).toMatchObject({ by: "human", from: "human", cls: "human", notty: true });
  // the lead's held note still waits for its window: 10 minutes from 04:00
  expect(r.inbox).toContain("1 message waits");
  expect(r.inbox).toContain("when its window closes, 04:10 UTC");
});

test("the same send by the human at a terminal closes the window", async () => {
  const r = await sendAfterHeld(true);
  expect([r.code, r.stderr]).toEqual([0, ""]);
  expect(r.line).toMatchObject({ from: "human", cls: "human" });
  expect(r.line?.notty).toBeUndefined();
  expect(r.inbox).toContain("when its window closes, 04:00 UTC");
});
