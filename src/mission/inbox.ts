// mission inbox <project>/<slug>: the messages to the lead of a mission that wait (docs/missions/mission-mediator.md).
import { type Operation, operation } from "@tinkered/core";

import { lfile, split } from "./ctx.ts";
import { host } from "./deps.ts";
import { Die } from "./fail.ts";
import { readLines } from "./ledger.ts";
import { age } from "./news-card.ts";
import { text } from "./text.ts";

/** inbox <project>/<slug>: each msg line of its ledger that has no delivered line, the oldest first: who sent it, its
 *  class, its age and its text on one line. */
export const cmdInbox = operation({
  label: "cmd.inbox",
  depends: { host: host.required, text, split, lfile, readLines, age },
  run: (d, { input: a }: Operation.Ctx<string[]>): void => {
    const t = d.text, h = d.host.get(), m = d.split.run({ input: a[0] }), key = `${m.p}/${m.s}`;
    if (a.length > 1) throw new Die(`unknown: ${a[1] ?? ""}`);
    const lines = d.readLines.run({ input: d.lfile.run({ input: m }) });
    const done = new Set(lines.filter((l) => l.kind === "delivered").map((l) => t.S(l.id)));
    const wait = lines.filter((l) => l.kind === "msg" && !done.has(t.S(l.id)));
    if (wait.length === 0) { h.say(`inbox ${key}: nothing waits`); return; }
    h.say(`inbox ${key}: ${wait.length} ${wait.length === 1 ? "message waits" : "messages wait"}, the oldest first`);
    for (const l of wait) h.say(`  ${d.age.run({ input: l.t })} ago · from ${t.S(l.from)} · ${t.S(l.cls)}: ${t.oneLine(l.text, 160)}`);
  },
});
