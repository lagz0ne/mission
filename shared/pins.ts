// The pins of a chat (the human, 12-25: "Let's make a pinned option so agent can pin and unpin, so it doesnt need to
// keep repeating human"): one line that stands over the message box, with a card that opens. They are lines of the
// mission's ledger ({kind: "pin"} and {kind: "unpin"}), so nothing is stored twice: this reads what stands from the lines.
// The mission command (src/mission/pins.ts) and the app read them here. The card is a file beside the ledger; its line
// holds only its name. The leg a pin is about is the field ask, never leg, and the line has no stream: a reader from before
// pins takes the last line of a leg or a stream as its note.
type Line = Readonly<Record<string, unknown>>;

/** The most signs of a pin's one line, the most bytes of its card, and the most pins that stand in one chat. */
export const PIN_TEXT = 120, PIN_CARD = 32 * 1024, PINS_MAX = 5;
/** How long the list names a pin that is off. */
export const PIN_OFF_MS = 3 * 24 * 3600_000;
/** A pin's name: as a leg's. */
export const PIN_NAME = /^[a-z0-9][a-z0-9._-]{0,23}$/;
/** The file of a card: the pin, and the first 12 signs of the sha256 of the card. A changed card is a new file, so an old
 *  line still finds its own. */
const CARD_FILE = /^[a-z0-9][a-z0-9._-]{0,23}-[0-9a-f]{12}\.md$/;
/** Where the card of a pin is: in the folder <slug>.pins beside the ledger <slug>.jsonl. null for a name that is no card
 *  file: a line of a ledger can name nothing outside that folder. */
export const cardPath = (ledger: string, card: string): string | null => CARD_FILE.test(card) ? `${cardFolder(ledger)}/${card}` : null;
export const cardFolder = (ledger: string): string => `${ledger.replace(/\.jsonl$/, "")}.pins`;

/** Why a pin is off: the human or an agent took it off, or its leg left the state ask (state: what the leg is then). */
export interface PinOff { how: "human" | "agent" | "leg"; by: string; at: string; state: string }
/** A pin: its name, its line, the file name of its card ("" for none, cardPath), the leg it is about ("" for none), who wrote it last and when;
 *  off: null while it stands. */
export interface Pin { pin: string; text: string; card: string; leg: string; by: string; at: string; off: PinOff | null }
/** pins: each pin's last life, the oldest first by its last write. taken: the lines the human took off, the oldest first,
 *  whatever pin they were on; one that was pinned again after that is no longer there. */
export interface Pins { pins: Pin[]; taken: { text: string; at: string }[] }

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** What the lines say of the pins, in the order they were written. A line that is no right pin line is passed over.
 *  A pin with a leg ends when that leg leaves ask: no line says so, the leg's own line does. A pin may come just before
 *  its leg is asked, so a leg that is next or now ends it only once it was ask; done and cut end it always. */
export function pinsOf(lines: readonly Line[]): Pins {
  const all = new Map<string, Pin & { asked: boolean }>(), taken = new Map<string, { text: string; at: string }>(), road = new Map<string, string>();
  for (const l of lines) {
    const by = str(l.by), at = str(l.t);
    if (l.kind === "leg" && str(l.leg) !== "" && str(l.state) !== "") {
      const leg = str(l.leg), state = str(l.state);
      road.set(leg, state);
      for (const p of all.values()) {
        if (p.off !== null || p.leg !== leg) continue;
        if (state === "ask") p.asked = true;
        else if (p.asked || state === "done" || state === "cut") p.off = { how: "leg", by, at, state };
      }
      continue;
    }
    const pin = str(l.pin), old = all.get(pin);
    if (pin === "") continue;
    if (l.kind === "pin" && str(l.text) !== "") {
      // a change keeps the card and the leg it does not name; a pin that was off starts new
      const was = old?.off === null ? old : undefined, leg = typeof l.ask === "string" ? l.ask : was?.leg ?? "", state = road.get(leg) ?? "";
      const off: PinOff | null = state === "done" || state === "cut" ? { how: "leg", by, at, state } : null;
      taken.delete(bare(str(l.text)));
      all.delete(pin);
      all.set(pin, { pin, text: str(l.text), card: typeof l.card === "string" ? l.card : was?.card ?? "", leg, by, at, off, asked: state === "ask" });
    } else if (l.kind === "unpin" && old?.off === null) {
      old.off = { how: l.who === "human" ? "human" : "agent", by, at, state: "" };
      if (l.who === "human") taken.set(bare(old.text), { text: old.text, at });
    }
  }
  return { pins: [...all.values()].map(({ asked: _, ...p }) => p), taken: [...taken.values()] };
}

/** The cards that may still be read: of a pin that stands, or that went off less than PIN_OFF_MS ago (Undo). */
export const cardsInUse = (p: Pins, now: number): Set<string> => new Set(p.pins.filter((x) => x.off === null || !(now - Date.parse(x.off.at) > PIN_OFF_MS)).map((x) => x.card));

/** The pins that stand, the newest first. */
export const standing = (p: Pins): Pin[] => p.pins.filter((x) => x.off === null).reverse();

/** The words of a line: spaces, punctuation and big letters do not count. */
const bare = (a: string): string => a.toLowerCase().replace(/[\s\p{P}\p{Cf}]+/gu, " ").trim() || a.trim();
/** The same line, by its words. */
export const sameLine = (a: string, b: string): boolean => bare(a) === bare(b);
