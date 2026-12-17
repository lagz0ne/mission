// The mailbox lines of the lead rules (mission-mediator, Design 5): only with mediator "on", in the app's rules and in
// the plugin core's; with off or shadow the rules print as before.
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { rules as coreRules } from "../../server/core/rules.ts";
import { RULES_MAIL as CORE_MAIL } from "../../server/core/texts.ts";
import { RULES_MAIL } from "../../src/mission/texts.ts";
import { agents, buildWorld, fixtures, NOW, ROOT } from "../world.ts";
import { runApp } from "./run-app.ts";

const TALK = 'Talk to another lead only with: mission send <project>/<slug> "<text>". Never use an agent id from a file.\n';
const block = (min: number): string => RULES_MAIL.replace("MIN", String(min));
const withMail = (text: string, min: number): string => text.replace(TALK, () => TALK + block(min));

test("the mailbox lines say what the page agreed, in short lines", () => {
  expect(block(15)).toBe([
    '  Messages to another lead go through the mailbox: mission send <project>/<slug> "<text>" waits and goes with that lead\'s next delivery (one a window, 15 min).',
    "  --now only when waiting a window costs more than a turn: a stop (the receiver is about to do harm) or a blocker you cannot work around. The answer to a --now ask is --now.",
    "  --fyi for a note that needs no answer (a status, a thanks): it never wakes a lead.",
    "  A Mailbox block that reaches you: act on it in that turn. Answer with the line it gives. mission inbox <project>/<slug> lists what waits.",
    "",
  ].join("\n"));
  expect(CORE_MAIL).toBe(RULES_MAIL);
});

test("mission rules: off and shadow as before; on adds the mailbox lines to a lead's rules, with the window of the config", async () => {
  buildWorld();
  const [a0] = fixtures().missions.alpha, f = join(ROOT, "config.json"), base = readFileSync(f, "utf8");
  const run = async (words: Record<string, unknown>, key: string) => {
    writeFileSync(f, JSON.stringify({ ...JSON.parse(base), ...words }, null, 1));
    const r = await runApp({ argv: ["rules", key], agent: agents(fixtures()).l0.id }, NOW);
    expect(r.code).toBe(0);
    return r.stdout;
  };
  try {
    const off = await run({}, "alpha/" + a0);
    expect(off).toContain(TALK);
    expect(off).not.toContain("Mailbox");
    expect(await run({ mediator: "off" }, "alpha/" + a0)).toBe(off);
    expect(await run({ mediator: "shadow" }, "alpha/" + a0)).toBe(off);
    expect(await run({ mediator: "on" }, "alpha/" + a0)).toBe(withMail(off, 15));
    expect(await run({ mediator: "on", mediatorWindow: 20 }, "alpha/" + a0)).toBe(withMail(off, 20));
    // a reporter's rules are its own: no lines here
    const rep = await run({}, "alpha/reporter");
    expect(await run({ mediator: "on" }, "alpha/reporter")).toBe(rep);
  } finally { writeFileSync(f, base); }
});

test("the plugin core's rules: the same lines with on, none with off, shadow or no config", () => {
  const m = { p: "p", s: "m", dir: "/w", hd: "/w" } as Parameters<typeof coreRules>[0];
  const off = coreRules(m);
  expect(coreRules(m, { mediator: "off" })).toBe(off);
  expect(coreRules(m, { mediator: "shadow" })).toBe(off);
  expect(off).not.toContain("Mailbox");
  expect(coreRules(m, { mediator: "on" })).toBe(withMail(off, 15));
  expect(coreRules(m, { mediator: "on", mediatorWindow: 5 })).toBe(withMail(off, 5));
  const rep = { ...m, s: "reporter" };
  expect(coreRules(rep, { mediator: "on" })).toBe(coreRules(rep));
});
