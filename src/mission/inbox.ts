// mission inbox <project>/<slug>: the messages to the lead of a mission that wait (docs/missions/mission-mediator.md).
import { type Operation, operation } from "@tinkered/core";

import { providerFamily } from "../../shared/provider-mode.ts";
import { agentIndex, agentRecords, lfile, split } from "./ctx.ts";
import { cfg, host } from "./deps.ts";
import { Die } from "./fail.ts";
import { readLines } from "./ledger.ts";
import { mailOf } from "./mail.ts";
import { age } from "./news-card.ts";
import { text } from "./text.ts";
import { gate } from "./who.ts";

/** Is the lead of a mission known to have no prompt hook, so its held notes do not go with its next turn? One on a linked host (only
 *  three hooks go there), and one here that is not Claude Code. id: the lead's, when the caller knows it; bases: what each
 *  profile is built on. A Claude lead in a home of its own reads as one with the hook: from here that is not seen. */
export const noPromptHook = operation({
  label: "mail.noPromptHook",
  depends: { host: host.required, text, agentIndex, agentRecords },
  run: (d, { input }: Operation.Ctx<{ key: string; id?: string; bases?: Record<string, string> }>): boolean => {
    const t = d.text;
    if (d.host.get().farLeadOf?.(input.key)) return true;
    const id = input.id ?? d.agentIndex.run().filter((x) => x.live && x.role === "lead" && `${x.project}/${x.mission}` === input.key).toSorted((a, b) => a.created.localeCompare(b.created)).at(-1)?.id7 ?? "";
    if (id === "") return false;
    const lead = d.agentRecords.run({ input: { id, exact: input.id !== undefined } }).find((r) => t.get(r.labels, "role") === "lead" && `${t.str(t.get(r.labels, "project"))}/${t.str(t.get(r.labels, "mission"))}` === input.key);
    const on = t.str(lead?.provider).split("/")[0] ?? "";
    return ["codex", "opencode", "omp", "pi"].includes(providerFamily(on, input.bases) ?? on);
  },
});

/** inbox <project>/<slug>: each msg line of its ledger that has no delivered line, the oldest first: who sent it, its
 *  class, its age and its text on one line; a note in a delivery Paseo has not taken says so. Then when the held notes
 *  go: with the lead's next turn (mediator on: quiet-mail), or at the next look of the mediator (any other mode: the
 *  kill switch sends what is held). */
export const cmdInbox = operation({
  label: "cmd.inbox",
  depends: { cfg, host: host.required, text, split, gate, lfile, readLines, age, mailOf, noPromptHook },
  run: (d, { input: a }: Operation.Ctx<string[]>): void => {
    const t = d.text, h = d.host.get(), m = d.split.run({ input: a[0] }), key = `${m.p}/${m.s}`;
    if (a.length > 1) throw new Die(`unknown: ${a[1] ?? ""}`);
    // the lead's (roles-build.3), through its mission tool
    d.gate.run({ input: { m, a: { cmd: "inbox" } } });
    const lines = d.readLines.run({ input: d.lfile.run({ input: m }) });
    // its own delivered line, or one that carried it (mail.ts mailOf)
    const done = new Set(lines.filter((l) => l.kind === "delivered").flatMap((l) => [t.S(l.id), ...(Array.isArray(l.carried) ? l.carried.map((x) => t.S(x)) : [])]));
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
    h.say(d.cfg.mediator !== "on" ? "the mediator is not on: it sends the held notes at its next look"
      : d.noPromptHook.run({ input: { key } }) ? `held notes wait: the lead of ${key} has no prompt hook, so its next turn does not take them. A --now note or the reporter's word to it takes them along, or the lead reads them with mission inbox ${key}; a held note starts no turn`
      : `held notes go with the next turn of the lead of ${key} (a Claude lead: its prompt hook), or with a --now note or the reporter's word to it; none of them starts one`);
  },
});
