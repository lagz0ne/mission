// pin, unpin: one line that stands over the message box of a mission's chat, and its card (shared/pins.ts reads them).
// An agent pins an open question or a standing fact once, and does not say it again in each report.
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { type Operation, operation } from "@tinkered/core";

import { cardFolder, cardPath, cardsInUse, type Pin, PIN_CARD, PIN_NAME, PIN_OFF_MS, PIN_TEXT, type PinOff, PINS_MAX, pinsOf, sameLine, standing } from "../../shared/pins.ts";
import { actor, lfile, type Mission, scope, split } from "./ctx.ts";
import { caller, host } from "./deps.ts";
import { Die } from "./fail.ts";
import { append, holdLedger } from "./ledger-cmds.ts";
import { legs, readLedger } from "./ledger.ts";
import { text } from "./text.ts";
import { gate } from "./who.ts";

const PIN_USE = "usage: mission pin <project>/<slug> <pin> \"<one line>\" [--card <file>|-] [--leg <leg>] | mission pin <project>/<slug> | mission unpin <project>/<slug> <pin> (a person who pipes a card: MISSION_HUMAN=1)";

/** The most pins that are off in the list: the start texts of a lead hold it too. */
const OFF_ROWS = 5;

/** The words of a pin command after its mission: the pin, its line, and its flags. The first two are taken by their
 *  place, so a text of a tool call that looks like a flag is none. --card-text gives the card itself: the mission tool
 *  has no file to name (cmds/mcp.ts). */
export const pinWords = operation({
  label: "pins.words",
  run: (_, { input: a }: { input: readonly string[] }): { pin: string; line: string; card?: string; cardText?: string; leg?: string } => {
    const [pin = "", line, ...rest] = a, f: { card?: string; cardText?: string; leg?: string } = {};
    if (!PIN_NAME.test(pin)) throw new Die("bad pin name (use a-z 0-9 . _ -, at most 24 signs)");
    if (line === undefined || line.replace(/[\s\p{Cf}]/gu, "") === "" || /^--(card|leg)(-text)?$/.test(line)) throw new Die(`give the one line of the pin. ${PIN_USE}`);
    if (/[\r\n]/.test(line)) throw new Die("a pin is one line: put the rest in its card (--card <file>|-)");
    if (/[\p{Cc}\p{Bidi_Control}]/u.test(line)) throw new Die("the line of a pin holds a sign that does not show (a control sign, or one that turns the text): take it out");
    const n = [...line].length;
    if (n > PIN_TEXT) throw new Die(`the line of a pin is at most ${PIN_TEXT} signs (this one: ${n}): put the rest in its card (--card <file>|-)`);
    for (let i = 0; i < rest.length; i += 2) {
      const k = rest[i], v = rest[i + 1];
      if (k !== "--card" && k !== "--card-text" && k !== "--leg") throw new Die(`unknown: ${k ?? ""}`);
      if (v === undefined) throw new Die(k === "--leg" ? "give the leg after --leg" : "give a file, or - for the input, after --card");
      if (k === "--leg") f.leg = v; else if (k === "--card") f.card = v; else f.cardText = v;
    }
    if (f.card !== undefined && f.cardText !== undefined) throw new Die("give one card");
    return { pin, line, ...f };
  },
});

/** The card a command names: the text itself, a file, or the input ("-"); undefined when it names none (the old card of
 *  the pin stays). Chat text only, at most PIN_CARD bytes. */
export const pinCard = operation({
  label: "pins.card",
  depends: { host: host.required, caller },
  run: (d, { input }: { input: { card?: string; cardText?: string } }): string | undefined => {
    const h = d.host.get(), from = input.card;
    if (from === undefined && input.cardText === undefined) return undefined;
    // a lead on another host names no file here: it would read this machine's
    if (from !== undefined && d.caller.remote) throw new Die("a lead on another host gives the card as text (--card-text)");
    // no more than a card is read, of a file or of the input: some give no size, or have no end
    const got = from === undefined ? null : h.readUpTo(from === "-" ? "/dev/stdin" : posix.resolve(d.caller.cwd, from), PIN_CARD);
    if (from !== undefined && got === null) throw new Die(`the card cannot be read: ${from}`);
    const card = got?.text ?? input.cardText ?? "", bytes = got?.bytes ?? Buffer.byteLength(card, "utf8");
    if (got?.more && bytes <= PIN_CARD) throw new Die(`the card is over ${PIN_CARD} bytes (32 KB)`);
    if (bytes > PIN_CARD) throw new Die(`the card is ${bytes} bytes: at most ${PIN_CARD} (32 KB)`);
    if (card.trim() === "") throw new Die("the card is empty. Leave --card out to keep the old card; unpin the pin to drop it");
    if (card.includes("\x00")) throw new Die("the card is no text");
    return card;
  },
});

/** Keeps a card in its file beside the ledger, before the line that names it, and gives the file's name. A card that is
 *  there already is the same text: its name says so. */
export const pinKeep = operation({
  label: "pins.keep",
  depends: { host: host.required },
  run: ({ host }, { input: { file, pin, card } }: { input: { file: string; pin: string; card: string } }): string => {
    const h = host.get(), name = `${pin}-${createHash("sha256").update(card).digest("hex").slice(0, 12)}.md`, path = cardPath(file, name);
    if (path !== null && h.read(path) !== card) h.replace(path, card);
    if (path === null || h.read(path) !== card) throw new Die("the card cannot be kept beside the ledger. Nothing is pinned");
    return name;
  },
});

/** Takes away the card files that no pin needs: not of a pin that stands, nor of one that went off in the last 3 days.
 *  Only after a line is written, under the lock of the ledger. */
export const pinTidy = operation({
  label: "pins.tidy",
  depends: { host: host.required, readLedger },
  run: (d, { input: file, clock }: Operation.Ctx<string>): void => {
    const h = d.host.get(), folder = cardFolder(file), home = h.realpath(posix.dirname(folder)), names = h.list(folder) ?? [];
    // a folder that is a link holds files of some other place: they stay
    if (names.length === 0 || home === null || h.realpath(folder) !== posix.join(home, posix.basename(folder))) return;
    const inUse = cardsInUse(pinsOf(d.readLedger.run({ input: file })), clock.currentTimeMillis());
    for (const name of names) { const path = cardPath(file, name); if (path !== null && !inUse.has(name)) h.unlink(path); }
  },
});

/** Why a pin is off, as the list says it. */
export const pinWhy = operation({
  label: "pins.why",
  run: (_, { input: { leg, off } }: { input: { leg: string; off: PinOff } }): string => off.how === "leg" ? `ended: the leg ${leg} is ${off.state}`
    : off.how === "human" ? "the human took it off" : `an agent took it off (${off.by})`,
});

/** The pins of a mission as text: those that stand, the newest first, then those that went off in the last 3 days, with
 *  who took each off and when. */
export const pinLines = operation({
  label: "pins.lines",
  depends: { host: host.required, lfile, readLedger, text, pinWhy },
  run: (d, { input: m, clock }: Operation.Ctx<Mission>): string[] => {
    const h = d.host.get(), t = d.text, now = clock.currentTimeMillis(), file = d.lfile.run({ input: m }), all = pinsOf(d.readLedger.run({ input: file })), on = standing(all), key = `${m.p}/${m.s}`;
    const off = all.pins.filter((p): p is Pin & { off: PinOff } => p.off !== null && now - Date.parse(p.off.at) <= PIN_OFF_MS).reverse().slice(0, OFF_ROWS);
    if (on.length === 0 && off.length === 0) return [`Pins of ${key}: none.`];
    const row = (p: Pin): string[] => [`  ${p.pin} · ${t.stamp(p.at)} by ${p.by}${p.leg === "" ? "" : ` · leg ${p.leg}`}${p.card === "" ? "" : h.exists(cardPath(file, p.card) ?? "") ? " · has a card" : " · its card is gone"}`, `    ${p.text}`];
    return [
      `Pins of ${key}: ${on.length} of ${PINS_MAX} stand over the message box${on.length > 1 ? ", the newest first" : ""}.`,
      ...on.flatMap(row),
      ...(off.length > 0 ? ["Off in the last 3 days:", ...off.flatMap((p) => [`  ${p.pin} · ${t.stamp(p.off.at)} ${d.pinWhy.run({ input: p })}`, `    ${p.text}`])] : []),
    ];
  },
});

/** Takes the lock of a mission's ledger for a pin command. A mission with no ledger has no chat to pin in; a project's
 *  chat may have none yet. */
export const holdPins = operation({
  label: "pins.hold",
  depends: { host: host.required, scope, lfile, holdLedger },
  run: async (d, { input: m }: Operation.Ctx<Mission>): Promise<{ file: string; free: () => Promise<void> }> => {
    d.scope.run({ input: m });
    const file = d.lfile.run({ input: m });
    if (m.s !== "reporter" && !d.host.get().exists(file)) throw new Die(`no ledger for ${m.p}/${m.s}`);
    const free = await d.holdLedger.run({ input: m });
    return { file, free };
  },
});

/** pin <project>/<slug> [<pin> "<one line>" [--card <file>|-] [--leg <leg>]]: pins, or changes the pin of that name;
 *  with the mission alone, the list */
export const cmdPin = operation({
  label: "cmd.pin",
  depends: { host: host.required, text, split, readLedger, legs, gate, append, actor, pinWords, pinCard, pinKeep, pinTidy, pinLines, holdPins },
  run: async (d, { input: a, clock }: Operation.Ctx<string[]>): Promise<void> => {
    const h = d.host.get(), m = d.split.run({ input: a[0] }), key = `${m.p}/${m.s}`;
    if (a.length === 1) { h.out(d.pinLines.run({ input: m }).join("\n") + "\n"); return; }
    const w = d.pinWords.run({ input: a.slice(1) }), card = d.pinCard.run({ input: w });
    const { file, free } = await d.holdPins.run({ input: m });
    try {
      await h.refreshDoer?.();
      const who = d.gate.run({ input: { m, a: { cmd: "pin" } } }).role;
      const lines = d.readLedger.run({ input: file }), all = pinsOf(lines), on = standing(all), was = on.find((p) => p.pin === w.pin), took = all.taken.find((x) => sameLine(x.text, w.line)), last = all.pins.find((p) => p.pin === w.pin)?.off;
      if (w.leg) {
        const g = d.legs.run({ input: lines }).find((l) => l.leg === w.leg);
        if (!g) throw new Die(`no leg ${w.leg} on the road`);
        if (g.state === "done" || g.state === "cut") throw new Die(`leg ${w.leg} is ${g.state}: a pin on it would end at once`);
      }
      if (who !== "human" && took) throw new Die(`The human took this off at ${d.text.stamp(took.at)} UTC. Pin it again only with a new fact.`);
      if (!was && on.length >= PINS_MAX) throw new Die(`${on.length} pins stand: ${on.map((p) => p.pin).join(", ")}. Take one off first: mission unpin ${key} <pin>`);
      const kept = card === undefined ? undefined : d.pinKeep.run({ input: { file, pin: w.pin, card } });
      if (was && was.text === w.line && (kept === undefined || kept === was.card) && (w.leg === undefined || w.leg === was.leg)) { h.out(`pin ${key}: ${w.pin} stands as it is\n`); return; }
      d.append.run({ input: { file, line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), kind: "pin", pin: w.pin, text: w.line, ...(w.leg !== undefined ? { ask: w.leg } : {}), ...(kept !== undefined ? { card: kept } : {}) } } });
      h.out(`pin ${key}: ${w.pin}${was ? " changed" : ""}${(kept ?? was?.card ?? "") === "" ? " (no card)" : ""}, ${on.length + (was ? 0 : 1)} of ${PINS_MAX} stand\n${who !== "human" && last?.how === "human" ? `The human took the last one off at ${d.text.stamp(last.at)} UTC.\n` : ""}`);
      d.pinTidy.run({ input: file });
    } finally { await free(); }
  },
});

/** unpin <project>/<slug> <pin>: takes a pin off; the line says if the human or an agent did */
export const cmdUnpin = operation({
  label: "cmd.unpin",
  depends: { host: host.required, text, split, readLedger, gate, append, actor, pinTidy, holdPins },
  run: async (d, { input: a, clock }: Operation.Ctx<string[]>): Promise<void> => {
    const h = d.host.get(), m = d.split.run({ input: a[0] }), key = `${m.p}/${m.s}`, pin = a[1] ?? "";
    if (!PIN_NAME.test(pin)) throw new Die(`give the pin. ${PIN_USE}`);
    if (a.length > 2) throw new Die(`unknown: ${a[2] ?? ""}`);
    const { file, free } = await d.holdPins.run({ input: m });
    try {
      await h.refreshDoer?.();
      const who = d.gate.run({ input: { m, a: { cmd: "unpin" } } }).role;
      const old = pinsOf(d.readLedger.run({ input: file })).pins.find((p) => p.pin === pin);
      if (!old) throw new Die(`no pin ${pin} on ${key}`);
      if (old.off !== null) throw new Die(`the pin ${pin} is off already, since ${d.text.stamp(old.off.at)} UTC`);
      d.append.run({ input: { file, line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), kind: "unpin", pin, who: who === "human" ? "human" : "agent" } } });
      h.out(`unpin ${key}: ${pin}\n`);
      d.pinTidy.run({ input: file });
    } finally { await free(); }
  },
});
