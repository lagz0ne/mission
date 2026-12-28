// The mark an agent writes at the top of a reply to say which question of the human it answers, one line for each:
// <!-- answers: the first words of the question -->. The app matches by it and never shows it. It is no consent of the
// human and no proof of anything: no agent, hook or permission rule may read it as such.
// The app reads it here (app/src/questions); the mission command can use the same compare rule. No imports, so both can.

/** The most words a mark may have, and the fewest when it is not the whole question. */
export const MARK_MOST = 20, MARK_LEAST = 3;

/** The words of a text, as a mark and a question are compared: small letters, with letters, their accents and numbers kept
 *  and one space for all other signs. "Don't" is two words, "don t"; "ma" and "má" are not the same. */
export const wordsOf = (text: string): string => text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();

/** Does this mark name this question? Both are wordsOf. The mark is whole words from the start of the question: 3 to 20 of
 *  them, or all of a question that has fewer. */
export function names(mark: string, question: string): boolean {
  const many = mark === "" ? 0 : mark.split(" ").length;
  if (many === 0 || many > MARK_MOST || (many < MARK_LEAST && mark !== question)) return false;
  return `${question} `.startsWith(`${mark} `);
}

/** The top of a reply: `text` is what a person reads, with no mark in it; `marks` the words of each right mark; `broken`:
 *  a line there starts as a mark and is none; `quiet`: its first line is the quiet mark. */
export interface Top { text: string; marks: string[]; broken: boolean; quiet: boolean }

const QUIET = /^<!-- quiet -->[ \t]*$/, MARK = /^<!-- answers: (\S(?:.*\S)?) -->[ \t]*$/;
/** A line that starts as a mark, right or not, and one such mark with its end. */
const START = /^[ \t]*<!--\s*answers\s*:/i, WHOLE = /^[ \t]*<!--\s*answers\s*:.*?-->/i;

/** What a broken mark's line leaves to read: all the agent wrote after the end of the mark. With no end, the line is a mark
 *  as long as it could be one; a longer one is the agent's own text, and loses only the sign it starts with. */
function left(line: string): string {
  let rest = line;
  while (WHOLE.test(rest)) rest = rest.replace(WHOLE, "");
  if (!START.test(rest)) return rest;
  const open = rest.replace(START, "");
  return wordsOf(open).split(" ").length > MARK_MOST ? open.trimStart() : "";
}

/** Could this unfinished line still become a mark? Then it waits: half a mark never shows. */
function half(line: string): boolean {
  const near = line.toLowerCase().replace(/\s+/g, "");
  return near !== "" && ["<!--quiet-->", "<!--answers:"].some((mark) => mark.startsWith(near));
}

/** Reads the marks at the very top of a reply, and takes them off it. They stand together, one on a line, after the quiet
 *  mark when there is one. A line like them lower down, in code or in a quote, is text. `writing`: the reply still comes. */
export function topOf(whole: string, writing = false): Top {
  const top: Top = { text: whole, marks: [], broken: false, quiet: false };
  for (let first = true; top.text !== ""; first = false) {
    const end = top.text.indexOf("\n"), line = (end < 0 ? top.text : top.text.slice(0, end)).replace(/\r$/, "");
    const after = end < 0 ? "" : top.text.slice(end + 1);
    if (writing && end < 0 && half(line)) return { ...top, text: "" };
    if (QUIET.test(line)) {
      top.quiet ||= first;
      top.text = after;
      continue;
    }
    if (!START.test(line)) return top;

    const words = MARK.exec(line)?.[1] ?? "";
    if (wordsOf(words) !== "" && !words.includes("-->") && !words.includes("<!--")) {
      top.marks.push(words);
      top.text = after;
      continue;
    }
    // while it is written, a mark with no end yet is not broken: its end may still come, however long it is
    if (writing && end < 0 && !line.includes("-->")) return { ...top, text: "" };
    top.broken = true;
    const rest = left(line);
    if (rest.trim() !== "") return { ...top, text: rest.trimStart() + (end < 0 ? "" : `\n${after}`) };
    top.text = after;
  }
  return top;
}
