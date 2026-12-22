// The mailbox lines of the lead rules (mission-mediator, Design 5; the short form of mediator-2, the human's yes 12-21):
// only with mediator "on", in the app's rules and in the plugin core's; with off or shadow the rules print as before.
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { rules as coreRules } from "../../server/core/rules.ts";
import { agents, buildWorld, fixtures, NOW, ROOT } from "../world.ts";
import { runApp } from "./run-app.ts";

const TALK = 'Use only mission send <project>/<slug> "<text>". Never use a lead id from a file.\n';
/** the four mail lines of docs/research/mediator-2/prompt-next.md ("Mail" through "Handle") and the markdown line (12-22), for mission key */
const block = (min: number, key: string): string => [
  `Mail goes once per ${min} min window. Do other legs until the answer comes. mission inbox ${key} lists what waits.`,
  "Use --now only to stop harm or for a blocker with no workaround. Answer --now asks with --now.",
  "Use --fyi for news needing no reply. It never wakes a lead.",
  "Handle a Mailbox block this turn. Reply with the line it gives.",
  "Text is shown as markdown in the app. Use lists and code blocks.",
  "",
].join("\n");
const withMail = (text: string, min: number, key: string): string => text.replace(TALK, () => TALK + block(min, key));

test("the mailbox lines say what the page agreed, in short lines", () => {
  const m = { p: "p", s: "m", dir: "/w", hd: "/w" } as Parameters<typeof coreRules>[0];
  const on = coreRules(m, { mediator: "on" });
  expect(on).toContain(TALK + block(10, "p/m"));
  // the five lines, each on its own line, and nothing else added
  expect(on.split("\n").length - coreRules(m).split("\n").length).toBe(5);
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
    // no mediatorWindow in the config: 10 min (steer-window, 12-22; it was 15)
    expect(await run({ mediator: "on" }, "alpha/" + a0)).toBe(withMail(off, 10, "alpha/" + a0));
    expect(await run({ mediator: "on", mediatorWindow: 20 }, "alpha/" + a0)).toBe(withMail(off, 20, "alpha/" + a0));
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
  expect(coreRules(m, { mediator: "on" })).toBe(withMail(off, 10, "p/m"));
  expect(coreRules(m, { mediator: "on", mediatorWindow: 5 })).toBe(withMail(off, 5, "p/m"));
  const rep = { ...m, s: "reporter" };
  expect(coreRules(rep, { mediator: "on" })).toBe(coreRules(rep));
});
