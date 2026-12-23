// One append to a JSONL file (a ledger): a file whose last line has no end yet (a write cut off) gets one first, so a
// new line never runs into it (quiet-mail, codex rounds 2-4). The app's disk, the plugin's core and the mediator share it.
import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readSync } from "node:fs";
import { dirname } from "node:path";

/** Appends text (whole lines) to file, after a newline when the file's last byte is not one, or cannot be read (a blank
 *  line is skipped by every reader; two lines run together are lost: codex round 5). */
export function appendLines(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  let lead = "";
  try {
    const fd = openSync(file, "r");
    try { const n = fstatSync(fd).size, last = Buffer.alloc(1); if (n > 0 && readSync(fd, last, 0, 1, n - 1) === 1 && last[0] !== 10) lead = "\n"; } finally { closeSync(fd); }
  } catch (e) { if (!(e instanceof Error && "code" in e && e.code === "ENOENT")) lead = "\n"; }
  appendFileSync(file, lead + text);
}
