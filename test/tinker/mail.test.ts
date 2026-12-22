// The mediator's pure reads (src/mission/mail.ts): the notes and batches of a ledger, the windows, what a look does, and
// the block a lead gets. Times on a made-up clock (minutes from T).
import { expect, test } from "bun:test";

import { exits } from "@tinkered/cli/test";
import { capsule, createScope, operation } from "@tinkered/core";

import { mailBlock, type MailState, mailOf, mailWindows, NOTE_MAX, type Note, planMail, type Word } from "../../src/mission/mail.ts";
import type { Line } from "../../src/mission/types.ts";

const T = Date.parse("2026-12-17T09:00:00Z"), at = (min: number): number => T + min * 60_000, iso = (min: number): string => new Date(at(min)).toISOString().slice(0, 19) + "Z";
const W = 15 * 60_000;
const msg = (id: string, min: number, cls = "fold", more: Record<string, unknown> = {}): Line => ({ t: iso(min), by: "paseo-lead-q-", kind: "msg", id, from: "q/other", cls, text: `note ${id}`, ...more });
// the probe runs each operation through one of its own: an operation belongs to the one capsule that exports it, and the
// app's capsule reaches these too (a bare export here fails the app in the same test process with CapsuleMissing)
const probe = capsule({ label: "probe.mail", exports: {
  mailOf: operation({ label: "probe.mail.of", depends: { mailOf }, run: ({ mailOf }, { input }: { input: readonly Line[] }) => mailOf.run({ input }) }),
  mailWindows: operation({ label: "probe.mail.windows", depends: { mailWindows }, run: ({ mailWindows }, { input }: { input: { notes: readonly Note[]; windowMs: number; urgent?: readonly Word[] } }) => mailWindows.run({ input }) }),
  planMail: operation({ label: "probe.mail.plan", depends: { planMail }, run: ({ planMail }, { input }: { input: { state: MailState; now: number; windowMs: number; mode: string; idle?: boolean } }) => planMail.run({ input }) }),
  mailBlock: operation({ label: "probe.mail.block", depends: { mailBlock }, run: ({ mailBlock }, { input }: { input: { members: readonly Note[]; now: number; to: string } }) => mailBlock.run({ input }) }),
} });
const scope = async () => createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), probe] }).ready;
const look = async (lines: Line[], min: number, mode = "on", idle = false) => {
  const s = await scope();
  try {
    const state = await s.run(probe.mailOf, { input: lines });
    const p = await s.run(probe.planMail, { input: { state, now: at(min), windowMs: W, mode, idle } });
    return { resend: p.resend.map((b) => b.id), members: p.members.map((n) => n.id) };
  } finally { await s.close(); }
};

/** the times of the windows: each also carries the place of its first note and of the word that closed it (Window seq, end) */
const whole = (ws: readonly { open: number; close: number; early: boolean }[]) => ws.map((w) => ({ open: w.open, close: w.close, early: w.early }));

test("a window opens at the first held fold note and closes 15 min later; a later note opens the next one", async () => {
  const lines = [msg("a", 0), msg("b", 10), msg("c", 16), msg("d", 40)];
  const s = await scope();
  try {
    const st = await s.run(probe.mailOf, { input: lines });
    expect(whole(await s.run(probe.mailWindows, { input: { notes: st.pending, windowMs: W } }))).toEqual([{ open: at(0), close: at(15), early: false }, { open: at(16), close: at(31), early: false }, { open: at(40), close: at(55), early: false }]);
  } finally { await s.close(); }
  expect(await look(lines, 14)).toEqual({ resend: [], members: [] });
  // the look after the close: the notes up to the close; c came after it and waits for its own window
  expect(await look(lines, 17)).toEqual({ resend: [], members: ["a", "b"] });
  const sent = [...lines, { t: iso(17), by: "mission", kind: "batch", id: "B1", to: "p/m", members: ["a", "b"], text: "x" }, { t: iso(17), kind: "delivered", id: "a", batch: "B1" }, { t: iso(17), kind: "delivered", id: "b", batch: "B1" }];
  expect(await look(sent, 30)).toEqual({ resend: [], members: [] });
  expect(await look(sent, 31)).toEqual({ resend: [], members: ["c"] });
});

test("an idle lead: every held note once the fold notes are quiet 20 s, no window; fyi alone waits; off ignores idle", async () => {
  const lines = [msg("a", 0), msg("f", 0.1, "fyi"), msg("b", 0.2)];
  // b came 6 s ago: still quiet time; 20 s after b: all three, fyi too
  expect(await look(lines, 0.3, "on", true)).toEqual({ resend: [], members: [] });
  expect(await look(lines, 0.2 + 20 / 60, "on", true)).toEqual({ resend: [], members: ["a", "f", "b"] });
  // a busy lead at that time: the window still holds them
  expect(await look(lines, 0.2 + 20 / 60, "on", false)).toEqual({ resend: [], members: [] });
  expect(await look([msg("f", 0, "fyi")], 60, "on", true)).toEqual({ resend: [], members: [] });
  // the window closed long ago, and a new part came 5 s back: an idle lead gets nothing yet (the window would split the
  // reply), then all of it once the parts are quiet 20 s
  const late = [msg("a", 0), msg("b", 30 - 5 / 60)];
  expect(await look(late, 30, "on", false)).toEqual({ resend: [], members: ["a"] });
  expect(await look(late, 30, "on", true)).toEqual({ resend: [], members: [] });
  expect(await look(late, 30 - 5 / 60 + 21 / 60, "on", true)).toEqual({ resend: [], members: ["a", "b"] });
  // an open delivery goes first, idle or not
  const open = [...lines, { t: iso(1), by: "mission", kind: "batch", id: "B1", to: "p/m", members: ["a"], text: "x" }];
  expect((await look(open, 5, "on", true)).resend).toEqual(["B1"]);
  expect(await look(lines, 0.3, "off", true)).toEqual({ resend: [], members: ["a", "b"] });
});

test("fyi opens no window and rides with the next delivery; shadow notes, direct notes and delivered ones never go", async () => {
  const fyiOnly = [msg("f", 0, "fyi"), msg("g", 30, "fyi")];
  for (const min of [15, 60, 600]) expect(await look(fyiOnly, min)).toEqual({ resend: [], members: [] });
  expect(await look([...fyiOnly, msg("a", 50)], 65)).toEqual({ resend: [], members: ["f", "g", "a"] });
  // an fyi after the close waits for the next delivery
  expect(await look([msg("a", 0), msg("f", 20, "fyi")], 21)).toEqual({ resend: [], members: ["a"] });
  const never = [msg("s", 0, "fold", { shadow: true }), msg("n", 0, "now"), msg("h", 0, "human"), msg("d", 0), { t: iso(0), kind: "delivered", id: "d" }];
  expect(await look(never, 60)).toEqual({ resend: [], members: [] });
  expect(await look(never, 60, "off")).toEqual({ resend: [], members: [] });
});

test("a batch Paseo has not taken goes again as it was, in any mode; its notes are in no new batch", async () => {
  const lines = [msg("a", 0), msg("b", 1), { t: iso(15), by: "mission", kind: "batch", id: "B1", to: "p/m", members: ["a", "b"], text: "the block" }, msg("c", 16)];
  for (const mode of ["on", "off", "shadow"]) expect((await look(lines, 20, mode)).resend).toEqual(["B1"]);
  expect(await look(lines, 20)).toEqual({ resend: ["B1"], members: [] });
  const s = await scope();
  try { expect((await s.run(probe.mailOf, { input: lines })).open).toEqual([{ id: "B1", to: "p/m", members: ["a", "b"], text: "the block", from: 0 }]); } finally { await s.close(); }
});

test("off (the kill switch): every held fold note goes at the next look, whatever its window; fyi stay", async () => {
  const lines = [msg("a", 0), msg("f", 1, "fyi"), msg("b", 2)];
  expect(await look(lines, 3, "off")).toEqual({ resend: [], members: ["a", "b"] });
  expect(await look(lines, 3, "shadow")).toEqual({ resend: [], members: ["a", "b"] });
  expect(await look([msg("f", 1, "fyi")], 3, "off")).toEqual({ resend: [], members: [] });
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

test("the block: the count by class, then each note first in first out, with its age, class and how to answer a lead", async () => {
  const s = await scope();
  try {
    const n = (id: string, min: number, from: string, cls: string, text: string) => ({ id, at: at(min), from, cls, text });
    const text = await s.run(probe.mailBlock, { input: { to: "p/m", now: at(140), members: [n("a", 0, "q/other", "fold", "I touch src/a.ts"), n("b", 125, "tick", "fold", "build done\nall green"), n("c", 139, "q/far", "fyi", "fyi only")] } });
    expect(text).toBe([
      "Mailbox: 3 notes (2 fold, 1 fyi)",
      "Text is shown as markdown.",
      "q/other, 2 h 20 min ago: I touch src/a.ts",
      '  answer: mission send q/other "..."',
      "tick, 15 min ago: build done",
      "  all green",
      "q/far, 1 min ago, fyi: fyi only",
      '  answer: mission send q/far "..."',
    ].join("\n"));
    expect(await s.run(probe.mailBlock, { input: { to: "p/m", now: at(1), members: [n("a", 0, "q/other", "fold", "x")] } })).toBe('Mailbox: 1 note (1 fold)\nText is shown as markdown.\nq/other, 1 min ago: x\n  answer: mission send q/other "..."');
    // a long note (a patch sent as mail, 12-21): its head, then how much is cut and whom to ask; a note at the limit stays whole
    const long = "d".repeat(NOTE_MAX + 500), edge = "e".repeat(NOTE_MAX);
    expect(await s.run(probe.mailBlock, { input: { to: "p/m", now: at(1), members: [n("a", 0, "q/other", "fold", long), n("b", 0, "q/other", "fold", edge)] } })).toBe([
      "Mailbox: 2 notes (2 fold)",
      "Text is shown as markdown.",
      `q/other, 1 min ago: ${"d".repeat(NOTE_MAX)}`,
      "  [cut: 500 more characters of this note; ask q/other for a commit or a file]",
      '  answer: mission send q/other "..."',
      `q/other, 1 min ago: ${edge}`,
      '  answer: mission send q/other "..."',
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
    // to a reporter: its plain send is the human's word, so the answer it is shown is its own (--ask); a lead of another
    // project hears from it through that project's reporter, as mission send allows
    expect(await s.run(probe.mailBlock, { input: { to: "p/reporter", now: at(1), members: [n("a", 0, "q/other", "fold", "x"), n("b", 0, "tick", "fold", "y"), n("c", 0, "p/x", "fold", "z"), n("d", 0, "q/reporter", "fold", "w")] } }))
      .toBe([
        "Mailbox: 4 notes (4 fold)",
      "Text is shown as markdown.",
        "q/other, 1 min ago: x", '  answer: mission send q/reporter "..." --ask',
        "tick, 1 min ago: y",
        "p/x, 1 min ago: z", '  answer: mission send p/x "..." --ask',
        "q/reporter, 1 min ago: w", '  answer: mission send q/reporter "..." --ask',
      ].join("\n"));
  } finally { await s.close(); }
});

// steer-window (the human, 12-22 02:5x: "the 10 mins can also be enforced by human to speed things up")
test("the human's word closes the first window at once: its held notes go early; later ones wait", async () => {
  const lines = [msg("a", 0), msg("b", 2), msg("h", 3, "human"), { t: iso(3), kind: "delivered", id: "h" }, msg("c", 4)];
  const s = await scope();
  try {
    const st = await s.run(probe.mailOf, { input: lines });
    expect(st.urgent).toEqual([{ at: at(3), seq: 2 }]);
    const p = await s.run(probe.planMail, { input: { state: st, now: at(3.2), windowMs: W, mode: "on" } });
    expect({ members: p.members.map((n) => n.id), early: p.early }).toEqual({ members: ["a", "b"], early: true });
    // with no word from the human, the window holds them; at its close they go, not early
    const calm = await s.run(probe.mailOf, { input: [msg("a", 0), msg("b", 2)] });
    expect(calm.urgent).toEqual([]);
    expect((await s.run(probe.planMail, { input: { state: calm, now: at(3.2), windowMs: W, mode: "on" } })).members).toEqual([]);
    expect((await s.run(probe.planMail, { input: { state: calm, now: at(15), windowMs: W, mode: "on" } })).early).toBe(false);
  } finally { await s.close(); }
  // c came after the word: it waits for its own window
  const sent = [...lines, { t: iso(3.2), by: "mission", kind: "batch", id: "B1", to: "p/m", members: ["a", "b"], text: "x" }, { t: iso(3.2), kind: "delivered", id: "a", batch: "B1" }, { t: iso(3.2), kind: "delivered", id: "b", batch: "B1" }];
  expect(await look(sent, 5)).toEqual({ resend: [], members: [] });
  expect(await look(sent, 19)).toEqual({ resend: [], members: ["c"] });
});

test("a lead's --now note does not close it (send at once is the human's: roles.md); a shadow word does not (it went at once, with the mediator in shadow)", async () => {
  expect(await look([msg("a", 0), msg("n", 1, "now"), { t: iso(1), kind: "delivered", id: "n" }], 1.1)).toEqual({ resend: [], members: [] });
  expect(await look([msg("a", 0), msg("n", 1, "human", { shadow: true }), { t: iso(1), kind: "delivered", id: "n" }], 1.1)).toEqual({ resend: [], members: [] });
});

test("each word of the human closes the window it falls in, the first one too; a note in the same second as a word waits (codex)", async () => {
  // fold at 0, the human at 3 and at 11, the first look at 12: the first window closed early at 3
  const two = [msg("a", 0), msg("h1", 3, "human"), { t: iso(3), kind: "delivered", id: "h1" }, msg("b", 5), msg("h2", 11, "human"), { t: iso(11), kind: "delivered", id: "h2" }, msg("c", 11.5)];
  const s = await scope();
  try {
    const p = await s.run(probe.planMail, { input: { state: await s.run(probe.mailOf, { input: two }), now: at(12), windowMs: W, mode: "on" } });
    expect({ members: p.members.map((n) => n.id), early: p.early }).toEqual({ members: ["a"], early: true });
    // a fold note in the same second as the word may have come after it: it is not in the early batch
    const same = [msg("a", 0), msg("h", 3, "human"), { t: iso(3), kind: "delivered", id: "h" }, msg("z", 3)];
    const q = await s.run(probe.planMail, { input: { state: await s.run(probe.mailOf, { input: same }), now: at(3.1), windowMs: W, mode: "on" } });
    expect(q.members.map((n) => n.id)).toEqual(["a"]);
    // a word in the same second as the window's first note closes nothing early: the window holds, as for any note
    const first = [msg("h", 0, "human"), { t: iso(0), kind: "delivered", id: "h" }, msg("a", 0)];
    const r = await s.run(probe.planMail, { input: { state: await s.run(probe.mailOf, { input: first }), now: at(1), windowMs: W, mode: "on" } });
    expect({ members: r.members.map((n) => n.id), early: r.early }).toEqual({ members: [], early: false });
  } finally { await s.close(); }
});

test("a word of the human that did not go (no delivered line) closes nothing; one just after the close still keeps the batch out of its turn (codex)", async () => {
  expect(await look([msg("a", 0), msg("h", 3, "human")], 3.2)).toEqual({ resend: [], members: [] });
  const s = await scope();
  try {
    // fold at 0, the window closes at 15, the human speaks at 15:03, the look is at 15:08: the batch goes, behind that turn
    const late = [msg("a", 0), msg("h", 15.05, "human"), { t: iso(15.05), kind: "delivered", id: "h" }];
    const p = await s.run(probe.planMail, { input: { state: await s.run(probe.mailOf, { input: late }), now: at(15.13), windowMs: W, mode: "on" } });
    expect({ members: p.members.map((n) => n.id), early: p.early }).toEqual({ members: ["a"], early: true });
    // the windows mission send and mission inbox show know the early close: b, after the word, opens its own
    const st = await s.run(probe.mailOf, { input: [msg("a", 0), msg("h", 3, "human"), { t: iso(3), kind: "delivered", id: "h" }, msg("b", 4)] });
    expect(whole(await s.run(probe.mailWindows, { input: { notes: st.pending, windowMs: W, urgent: st.urgent } }))).toEqual([{ open: at(0), close: at(3), early: true }, { open: at(4), close: at(19), early: false }]);
  } finally { await s.close(); }
});

test("one second, the ledger's order: a word after the window's first note closes it, a note after the word waits; a word before it closes nothing; a script's word closes nothing (codex round 4)", async () => {
  const s = await scope();
  try {
    const plan = async (lines: Record<string, unknown>[], min: number) => {
      const p = await s.run(probe.planMail, { input: { state: await s.run(probe.mailOf, { input: lines }), now: at(min), windowMs: W, mode: "on" } });
      return { members: p.members.map((n) => n.id), early: p.early };
    };
    const word = (id: string, min: number, more: Record<string, unknown> = {}) => [msg(id, min, "human", more), { t: iso(min), kind: "delivered", id }];
    expect(await plan([msg("a", 3), ...word("h", 3), msg("b", 3)], 3.1)).toEqual({ members: ["a"], early: true });
    expect(await plan([...word("h", 3), msg("a", 3)], 3.1)).toEqual({ members: [], early: false });
    expect(await plan([msg("a", 0), msg("b", 3), ...word("h", 3)], 3.1)).toEqual({ members: ["a", "b"], early: true });
    // a script's word (no terminal): no "send at once", yet the batch at the close keeps out of the turn it started
    expect(await plan([msg("a", 0), ...word("h", 3, { notty: true })], 3.1)).toEqual({ members: [], early: false });
    expect(await plan([msg("a", 0), ...word("h", 3, { notty: true })], 15)).toEqual({ members: ["a"], early: true });
    // a word on its way (no delivered line yet) closes nothing, and keeps the batch out of its turn too
    expect(await plan([msg("a", 0), msg("h", 3, "human")], 15)).toEqual({ members: ["a"], early: true });
  } finally { await s.close(); }
});

test("a long ledger keeps one second's order: 3,000 mail lines, and lines written after, move no place; a look in the word's own second sends (codex round 5)", async () => {
  const s = await scope();
  try {
    const plan = async (lines: Record<string, unknown>[], min: number) => {
      const p = await s.run(probe.planMail, { input: { state: await s.run(probe.mailOf, { input: lines }), now: at(min), windowMs: W, mode: "on" } });
      return { members: p.members.map((n) => n.id), early: p.early };
    };
    // 2,997 old mail lines (a note and its delivered line each), then a fold note, the human's word and its delivered line
    // in one second: the word comes after the note, so it closes its window; a note in that second after the word waits
    const old = Array.from({ length: 2997 }, (_, i): Record<string, unknown> => (i % 2 === 0 ? msg(`o${i}`, -60, "now") : { t: iso(-60), kind: "delivered", id: `o${i - 1}` }));
    const tail = [msg("a", 3), msg("h", 3, "human"), { t: iso(3), kind: "delivered", id: "h" }];
    expect(old.length + tail.length).toBe(3000);
    expect(await plan([...old, ...tail], 3)).toEqual({ members: ["a"], early: true });
    expect(await plan([...old, ...tail, msg("b", 3)], 3)).toEqual({ members: ["a"], early: true });
    // lines that are not mail, and mail written after, change nothing before them
    const more = [...old, ...tail, { t: iso(3), kind: "step", text: "work" }, msg("n", 3, "now"), { t: iso(3), kind: "delivered", id: "n" }];
    expect(await plan(more, 3)).toEqual({ members: ["a"], early: true });
    const st = await s.run(probe.mailOf, { input: more });
    expect(st.urgent).toEqual([{ at: at(3), seq: 2998 }]);
    expect(st.pending.filter((n) => n.cls === "fold").map((n) => [n.id, n.seq])).toEqual([["a", 2997]]);
  } finally { await s.close(); }
});
