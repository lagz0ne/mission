// The mediator's pure reads (src/mission/mail.ts): the notes and batches of a ledger, what a look does, the block a lead
// gets and what is only an ack. Times on a made-up clock (minutes from T).
import { expect, test } from "bun:test";

import { exits } from "@tinkered/cli/test";
import { capsule, createScope, operation } from "@tinkered/core";

import { ackOnly, mailBlock, type MailState, mailOf, NOTE_MAX, type Note, planMail } from "../../src/mission/mail.ts";
import type { Line } from "../../src/mission/types.ts";

const T = Date.parse("2026-12-17T09:00:00Z"), at = (min: number): number => T + min * 60_000, iso = (min: number): string => new Date(at(min)).toISOString().slice(0, 19) + "Z";
const msg = (id: string, min: number, cls = "fold", more: Record<string, unknown> = {}): Line => ({ t: iso(min), by: "paseo-lead-q-", kind: "msg", id, from: "q/other", cls, text: `note ${id}`, ...more });
// the probe runs each operation through one of its own: an operation belongs to the one capsule that exports it, and the
// app's capsule reaches these too (a bare export here fails the app in the same test process with CapsuleMissing)
const probe = capsule({ label: "probe.mail", exports: {
  mailOf: operation({ label: "probe.mail.of", depends: { mailOf }, run: ({ mailOf }, { input }: { input: readonly Line[] }) => mailOf.run({ input }) }),
  planMail: operation({ label: "probe.mail.plan", depends: { planMail }, run: ({ planMail }, { input }: { input: { state: MailState; mode: string } }) => planMail.run({ input }) }),
  mailBlock: operation({ label: "probe.mail.block", depends: { mailBlock }, run: ({ mailBlock }, { input }: { input: { members: readonly Note[]; now: number; to: string } }) => mailBlock.run({ input }) }),
  ackOnly: operation({ label: "probe.mail.ackOnly", depends: { ackOnly }, run: ({ ackOnly }, { input }: { input: string }) => ackOnly.run({ input }) }),
} });
const scope = async () => createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), probe] }).ready;
const look = async (lines: Line[], mode = "on") => {
  const s = await scope();
  try {
    const p = await s.run(probe.planMail, { input: { state: await s.run(probe.mailOf, { input: lines }), mode } });
    return { resend: p.resend.map((b) => b.id), members: p.members.map((n) => n.id) };
  } finally { await s.close(); }
};

test("quiet-mail: on, a look makes no new delivery, whatever the notes' age: they wait for the lead's next turn", async () => {
  const lines = [msg("a", 0), msg("f", 1, "fyi"), msg("b", 600)];
  expect(await look(lines)).toEqual({ resend: [], members: [] });
  // an open delivery (one made before quiet-mail, or by the kill switch) still goes again as it was
  const open = [...lines, { t: iso(1), by: "mission", kind: "batch", id: "B1", to: "p/m", members: ["a"], text: "x" }];
  expect(await look(open)).toEqual({ resend: ["B1"], members: [] });
});

test("off or shadow (the kill switch): every held note goes at the next look, fyi as a plain one; shadow, direct and delivered notes never", async () => {
  const lines = [msg("a", 0), msg("f", 1, "fyi"), msg("b", 2)];
  expect(await look(lines, "off")).toEqual({ resend: [], members: ["a", "f", "b"] });
  expect(await look(lines, "shadow")).toEqual({ resend: [], members: ["a", "f", "b"] });
  const never = [msg("s", 0, "fold", { shadow: true }), msg("n", 0, "now"), msg("h", 0, "human"), msg("d", 0), { t: iso(0), kind: "delivered", id: "d" }];
  for (const mode of ["on", "off"]) expect(await look(never, mode)).toEqual({ resend: [], members: [] });
});

test("a batch Paseo has not taken goes again as it was, in any mode; its notes are in no new batch", async () => {
  const lines = [msg("a", 0), msg("b", 1), { t: iso(15), by: "mission", kind: "batch", id: "B1", to: "p/m", members: ["a", "b"], text: "the block" }, msg("c", 16)];
  for (const mode of ["on", "off", "shadow"]) expect((await look(lines, mode)).resend).toEqual(["B1"]);
  expect(await look(lines, "off")).toEqual({ resend: ["B1"], members: ["c"] });
  const s = await scope();
  try { expect((await s.run(probe.mailOf, { input: lines })).open).toEqual([{ id: "B1", to: "p/m", members: ["a", "b"], text: "the block" }]); } finally { await s.close(); }
});

test("a void line ends a batch: its notes Paseo did not take wait again, in their order; one it took stays delivered", async () => {
  const s = await scope();
  try {
    const lines = [msg("a", 0), msg("b", 1), msg("c", 2), { t: iso(16), by: "mission", kind: "batch", id: "B1", to: "p/m", members: ["a", "b"], text: "x" }, { t: iso(16), by: "mission", kind: "delivered", id: "a", batch: "B1" }, { t: iso(20), by: "human", kind: "void", id: "B1" }] as Line[];
    const st = await s.run(probe.mailOf, { input: lines });
    expect([st.open, st.pending.map((n) => n.id)]).toEqual([[], ["b", "c"]]);
  } finally { await s.close(); }
});

test("a batch with a delivered line of its own is taken: it is no open delivery, and its other notes are to finish, not to send", async () => {
  const s = await scope();
  try {
    const lines = [msg("a", 0), msg("b", 1), { t: iso(16), by: "mission", kind: "batch", id: "B1", to: "p/m", members: ["a", "b"], text: "x" }, { t: iso(16), by: "mission", kind: "delivered", id: "a", batch: "B1" }] as Line[];
    const st = await s.run(probe.mailOf, { input: lines });
    expect([st.open, st.finish.map((b) => b.id), st.pending]).toEqual([[], ["B1"], []]);
  } finally { await s.close(); }
});

test("the block: the count by class, then each note first in first out, with its age and class; one line for the block: reply only if it unblocks work (quiet-mail)", async () => {
  const s = await scope();
  try {
    const n = (id: string, min: number, from: string, cls: string, text: string) => ({ id, at: at(min), from, cls, text });
    const text = await s.run(probe.mailBlock, { input: { to: "p/m", now: at(140), members: [n("a", 0, "q/other", "fold", "I touch src/a.ts"), n("b", 125, "tick", "fold", "build done\nall green"), n("c", 139, "q/far", "fyi", "fyi only")] } });
    expect(text).toBe([
      "Mailbox: 3 notes (2 fold, 1 fyi)",
      "Text is shown as markdown.",
      "q/other, 2 h 20 min ago: I touch src/a.ts",
      "tick, 15 min ago: build done",
      "  all green",
      "q/far, 1 min ago, fyi: fyi only",
      'Reply only if it unblocks work: mission send <its sender> "...". No acks.',
    ].join("\n"));
    expect(await s.run(probe.mailBlock, { input: { to: "p/m", now: at(1), members: [n("a", 0, "q/other", "fold", "x")] } })).toBe('Mailbox: 1 note (1 fold)\nText is shown as markdown.\nq/other, 1 min ago: x\nReply only if it unblocks work: mission send <its sender> "...". No acks.');
    // no note from a mission (a tick, a script): no reply line
    expect(await s.run(probe.mailBlock, { input: { to: "p/m", now: at(1), members: [n("a", 0, "tick", "fold", "x")] } })).toBe("Mailbox: 1 note (1 fold)\nText is shown as markdown.\ntick, 1 min ago: x");
    // a long note (a patch sent as mail, 12-21): its head, then how much is cut and whom to ask; a note at the limit stays whole
    const long = "d".repeat(NOTE_MAX + 500), edge = "e".repeat(NOTE_MAX);
    expect(await s.run(probe.mailBlock, { input: { to: "p/m", now: at(1), members: [n("a", 0, "q/other", "fold", long), n("b", 0, "q/other", "fold", edge)] } })).toBe([
      "Mailbox: 2 notes (2 fold)",
      "Text is shown as markdown.",
      `q/other, 1 min ago: ${"d".repeat(NOTE_MAX)}`,
      "  [cut: 500 more characters of this note; ask q/other for a commit or a file]",
      `q/other, 1 min ago: ${edge}`,
      'Reply only if it unblocks work: mission send <its sender> "...". No acks.',
    ].join("\n"));
    // characters are code points: an emoji at the edge stays whole, and one past it is cut whole and counted as one
    const smile = "😀", fits = "f".repeat(NOTE_MAX - 1) + smile, over = fits + smile;
    expect(await s.run(probe.mailBlock, { input: { to: "p/m", now: at(1), members: [n("a", 0, "tick", "fold", fits), n("b", 0, "tick", "fold", over)] } })).toBe([
      "Mailbox: 2 notes (2 fold)",
      "Text is shown as markdown.",
      `tick, 1 min ago: ${fits}`,
      `tick, 1 min ago: ${fits}`,
      "  [cut: 1 more characters of this note; ask tick for a commit or a file]",
    ].join("\n"));
    // to a reporter: its plain send is the human's word, so the reply it is shown is its own (--ask); a lead of another
    // project hears from it through that project's reporter, as mission send allows
    expect(await s.run(probe.mailBlock, { input: { to: "p/reporter", now: at(1), members: [n("a", 0, "q/other", "fold", "x"), n("b", 0, "tick", "fold", "y"), n("c", 0, "p/x", "fold", "z"), n("d", 0, "q/reporter", "fold", "w")] } }))
      .toBe([
        "Mailbox: 4 notes (4 fold)",
      "Text is shown as markdown.",
        "q/other, 1 min ago: x",
        "tick, 1 min ago: y",
        "p/x, 1 min ago: z",
        "q/reporter, 1 min ago: w",
        'Reply only if it unblocks work: mission send <its sender> "..." --ask (a lead of another project: through its reporter). No acks.',
      ].join("\n"));
  } finally { await s.close(); }
});

test("quiet-mail: an ack is only thanks, ok, got it, noted and the like, or emoji, at any length, with markdown or signs around; a fact, a sha, a path or a question makes it no ack (codex round 1)", async () => {
  const s = await scope();
  try {
    for (const t of ["thanks", "Thanks!", "thank you very much", "ok", "OK.", "ok, thanks", "got it", "Got it, thanks!", "noted", "ack", "roger", "sounds good", "great, thanks", "👍", "understood.", "**thanks**", "👍🏻", "🙏🏽 thanks", "ok ".repeat(9), "_noted_", "`ok`", "Thanks, got it — noted.", "thanks👍", "ok,thanks", "thank-you", "ok—thanks"]) expect([t, await s.run(probe.ackOnly, { input: t })]).toEqual([t, true]);
    for (const t of ["ok, 1f71269d is on main", "thanks: src/a.ts is yours", "ok?", "got it, I rebase now", "noted: the check is red", "done", "yes", "will do", "", "noted: a.ok", "ok src/x.ts", "thank-you-note.md", "thanks, ./ok", "noted: /a", "ok？", "ok ¿", "OK❓", "OK⁉", "ok؟", "noted: `.ack`"]) expect([t, await s.run(probe.ackOnly, { input: t })]).toEqual([t, false]);
  } finally { await s.close(); }
});

test("a long ledger keeps one second's order: 3,000 mail lines, and lines written after, move no place (codex round 5)", async () => {
  const s = await scope();
  try {
    // 2,997 old mail lines (a note and its delivered line each), then two fold notes and a word of the human in one second
    const old = Array.from({ length: 2997 }, (_, i): Record<string, unknown> => (i % 2 === 0 ? msg(`o${i}`, -60, "now") : { t: iso(-60), kind: "delivered", id: `o${i - 1}` }));
    const tail = [msg("a", 3), msg("h", 3, "human"), { t: iso(3), kind: "delivered", id: "h" }, msg("b", 3)];
    // lines that are not mail, and mail written after, change nothing before them
    const more = [...old, ...tail, { t: iso(3), kind: "step", text: "work" }, msg("n", 3, "now"), { t: iso(3), kind: "delivered", id: "n" }];
    const st = await s.run(probe.mailOf, { input: more });
    expect(st.pending.filter((n) => n.cls === "fold").map((n) => [n.id, n.seq])).toEqual([["a", 2997], ["b", 3000]]);
  } finally { await s.close(); }
});
