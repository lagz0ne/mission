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
 *  a line there starts as a mark and is none; `quiet`: its first or last line is the quiet mark. */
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

/** Which lines stand inside a fenced code block (the fence lines too). */
function fencedLines(lines: readonly string[]): boolean[] {
  const inside = lines.map(() => false);
  let fence = "";
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? "";
    if (fence === "") {
      const open = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1] ?? "";
      if (open !== "") {
        fence = open;
        inside[at] = true;
      }
      continue;
    }
    inside[at] = true;
    const ch = fence[0] ?? "";
    if (new RegExp(`^ {0,3}${ch}{${fence.length},}\\s*$`).test(line)) fence = "";
  }
  return inside;
}

/** Reads the marks of a reply and takes them off it. The quiet mark counts alone on the first line or alone on the last
 *  line with words in it; alone on a middle line it comes off but does not make the reply quiet. The answers marks stand
 *  together at the very top, one on a line, after the quiet mark when there is one. A mark in a code fence stays text.
 *  `writing`: the reply still comes, so half a mark never shows, also on the last line. */
export function topOf(whole: string, writing = false): Top {
  const top: Top = { text: whole, marks: [], broken: false, quiet: false };
  if (whole === "") return top;
  const lastLine = whole.slice(whole.lastIndexOf("\n") + 1);
  if (!whole.includes("<!--") && !(writing && half(lastLine))) return top;
  const raw = whole.split("\n");
  const lines = raw.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  const fenced = fencedLines(lines);
  const quietLines = new Set<number>();
  for (let at = 0; at < lines.length; at++) {
    if (!fenced[at] && QUIET.test(lines[at] ?? "")) quietLines.add(at);
  }

  let last = lines.length - 1;
  while (last >= 0 && (lines[last] ?? "").trim() === "") last--;
  const hasWords = lines.some((line, at) => !quietLines.has(at) && line.trim() !== "");
  top.quiet = quietLines.has(0) || (quietLines.has(last) && hasWords);
  const lastMarked = quietLines.has(last);

  const out: string[] = [];
  let topOpen = true;
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? "";
    const rawLine = raw[at] ?? "";
    if (quietLines.has(at)) continue;
    if (writing && at === lines.length - 1 && !fenced[at] && half(line)) continue;
    if (!topOpen || fenced[at]) {
      topOpen = false;
      out.push(rawLine);
      continue;
    }
    if (!START.test(line)) {
      topOpen = false;
      out.push(rawLine);
      continue;
    }

    const words = MARK.exec(line)?.[1] ?? "";
    if (wordsOf(words) !== "" && !words.includes("-->") && !words.includes("<!--")) {
      top.marks.push(words);
      continue;
    }
    // while it is written, a mark with no end yet is not broken: its end may still come, however long it is
    if (writing && at === lines.length - 1 && !line.includes("-->")) continue;
    top.broken = true;
    const rest = left(line);
    if (rest.trim() !== "") {
      out.push(rest.trimStart());
      topOpen = false;
    }
  }
  if (lastMarked) {
    while (out.length > 0 && (out.at(-1) ?? "").trim() === "") out.pop();
    const end = out.at(-1);
    if (end !== undefined && end.endsWith("\r")) out[out.length - 1] = end.slice(0, -1);
  }
  top.text = out.join("\n");
  return top;
}
