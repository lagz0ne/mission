// mission inbox <project>/<slug>: the messages to the lead of a mission that wait (docs/missions/mission-mediator.md).
import { type Operation, operation } from "@tinkered/core";

import { lfile, split } from "./ctx.ts";
import { cfg, host } from "./deps.ts";
import { Die } from "./fail.ts";
import { readLines } from "./ledger.ts";
import { mailOf, mailWindows } from "./mail.ts";
import { age } from "./news-card.ts";
import { text } from "./text.ts";
import { gate } from "./who.ts";

/** inbox <project>/<slug>: each msg line of its ledger that has no delivered line, the oldest first: who sent it, its
 *  class, its age and its text on one line; a note in a delivery Paseo has not taken says so. Then when the next delivery
 *  goes: the close of the first window (mediator on), or at the next look of the mediator (any other mode: the kill
 *  switch sends what is held). */
export const cmdInbox = operation({
  label: "cmd.inbox",
  depends: { cfg, host: host.required, text, split, gate, lfile, readLines, age, mailOf, mailWindows },
  run: (d, { input: a }: Operation.Ctx<string[]>): void => {
    const t = d.text, h = d.host.get(), m = d.split.run({ input: a[0] }), key = `${m.p}/${m.s}`;
    if (a.length > 1) throw new Die(`unknown: ${a[1] ?? ""}`);
    // the lead's (roles-build.3), through its mission tool
    d.gate.run({ input: { m, a: { cmd: "inbox" } } });
    const lines = d.readLines.run({ input: d.lfile.run({ input: m }) });
    const done = new Set(lines.filter((l) => l.kind === "delivered").map((l) => t.S(l.id)));
    const st = d.mailOf.run({ input: lines }), sending = new Map(st.open.flatMap((b) => b.members.map((x) => [x, b.id] as const)));
    // a note of a delivery Paseo took is not waiting: its delivered line comes at the mediator's next look
    const taken = new Set(st.finish.flatMap((b) => b.members));
    const wait = lines.filter((l) => l.kind === "msg" && !done.has(t.S(l.id)) && !taken.has(t.S(l.id)));
    if (wait.length === 0) { h.say(`inbox ${key}: nothing waits`); return; }
    h.say(`inbox ${key}: ${wait.length} ${wait.length === 1 ? "message waits" : "messages wait"}, the oldest first`);
    for (const l of wait) {
      const b = sending.get(t.S(l.id));
      h.say(`  ${d.age.run({ input: l.t })} ago · from ${t.S(l.from)} · ${t.S(l.cls)}${b ? ` · in delivery ${b.slice(0, 8)}, not taken yet` : ""}: ${t.oneLine(l.text, 160)}`);
    }
    const held = st.pending.filter((n) => n.cls === "fold" || n.cls === "fyi");
    if (st.open.length > 0) h.say(`${st.open.length === 1 ? "a delivery waits" : `${st.open.length} deliveries wait`} for Paseo: the mediator sends it again, as it was`);
    if (held.length === 0) return;
    if (d.cfg.mediator !== "on") { if (held.some((n) => n.cls === "fold")) h.say("the mediator is not on: it sends the held fold notes at its next look; fyi notes stay"); return; }
    const w = d.mailWindows.run({ input: { notes: held, windowMs: (d.cfg.mediatorWindow ?? 10) * 60_000, urgent: st.urgent } })[0];
    h.say(w ? `next delivery to ${key}: when its window closes, ${t.iso(w.close).slice(11, 16)} UTC` : "fyi notes only: they go with the next delivery, which a fold note opens");
  },
});
