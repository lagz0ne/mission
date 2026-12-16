import { resource } from "@tinkered/core";

// An ask as the human skims it (the human, 12-13: "The current ui is a little bit hard to skim"). A lead writes an
// ask as one run of text: what it found, the question, then labelled parts: "Pick:", options "A:" "B:", "Reason:",
// "Cost:", "Until then:". Read so, the question stands out, the context steps back, and each part is a row of its own
// with the pick marked. A text with no labels stays one paragraph.

/** One sentence before the labels; `asked` for the question (a sentence with "?", or after "ASK:"). */
export type Said = { text: string; asked: boolean };

/** A labelled part: its label as the lead wrote it, its text, and whether it is the pick. */
export type Part = { label: string; text: string; pick: boolean };

export type AskParts = { said: Said[]; parts: Part[] };

/** An option letter where a label may start; the text has options when it has two letters, or one the pick names. */
const letter = /(?:^|[.;!?)] |, |\n)([A-F])(?: \(my pick\))?:\s/g;

/**
 * The option the lead picks: the letter alone that "Pick:" names (a stop, a dash of any length, a bracket or the line's end after it:
 * "pick: A new table" picks no option), or the one marked "(my pick)". "Pick" starts a word: "Nitpick: A" or
 * "cherry-pick: B)" names no option.
 */
const picked = /(?<=(?:^|[^\w-])(?:[Pp]ick|PICK): )[A-F](?=[.,;:!?)]|$| [-–—] | \()|[A-F](?= \(my pick\):)/m;

/** Reads an ask into what it said and its labelled parts. */
export const askText = resource({
  label: "board.askText",
  factory: () => {
    return {
      parts: (text: string): AskParts => {
        // each line's spaces as one, its line breaks kept: a label at a line's start starts a part
        const flat = text
          .split(/\r?\n/)
          .map((line) => line.replace(/\s+/g, " ").trim())
          .filter((line) => line !== "")
          .join("\n");
        const letters = new Set(Array.from(flat.matchAll(letter), (one) => one[1]));
        const named = picked.exec(flat)?.[0];
        // named: undefined when the pick names no letter, and "undefined" is no letter
        const lettered = letters.size > 1 || letters.has(String(named));
        // split keeps the label: [head, label, text, label, text, ...]
        // the labels a part starts with, after the start or the end of a sentence or clause, or at the start of a line
        // (the human, 12-16: "The current one doesn't have line break between question and pick"; a lead writes
        // "pick:" too). An option letter counts only beside another option letter, or when the pick names it
        // (lettered), wherever it stands: "E: Unable to locate…" from a log is no option. The text's spaces are single
        // within a line, so a clause ends at one space.
        const label = new RegExp(
          "(?:^|(?<=[.;!?)] |, |\\n))" +
            `(ASK|[Pp]ick|PICK|Reason|Costs?|Cost of no|Until then|Until the answer|Other|Or|Why${lettered ? "|[A-F]" : ""})` +
            "(?: \\(my pick\\))?:\\s+",
          "g",
        );
        const [head = "", ...rest] = flat.split(label);
        const marked = Array.from({ length: Math.floor(rest.length / 2) }, (_, i) => {
          // the part's text, its spaces as one and the spaces, commas and semicolons at its end cut: walked back once
          const one = (rest[i * 2 + 1] ?? "").replace(/\s+/g, " ");
          let end = one.length;
          while (end > 0 && " ,;".includes(one.charAt(end - 1))) end--;
          return { label: rest[i * 2] ?? "", text: one.slice(0, end) };
        });

        // "ASK:" parts the context (before it) from the question (after it); else a sentence with "?" asks, and
        // when none does, all of it is the question
        const asked = marked.find((one) => one.label === "ASK")?.text;
        // a line break in the head is a wrap, not a sentence's end: only labels start at a line
        const sentences = head
          .replace(/\n/g, " ")
          .trim()
          .split(/(?<=[.?!])\s+(?=[A-Z0-9"'(`])/)
          .filter((one) => one !== "");
        const any = asked !== undefined || sentences.some((one) => one.includes("?"));

        return {
          said: [
            ...sentences.map((one) => ({
              text: one,
              asked: asked === undefined && (!any || one.includes("?")),
            })),
            ...(asked === undefined ? [] : [{ text: asked, asked: true }]),
          ],
          parts: marked
            .filter((one) => one.label !== "ASK")
            .map((one) => ({
              label: one.label,
              text: one.text,
              pick: one.label.toLowerCase() === "pick" || one.label === named,
            })),
        };
      },
    };
  },
});
