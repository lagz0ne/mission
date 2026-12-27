// A script run on a host in a Paseo terminal, with input that must not show (docs/research/controller.md part 4): the
// way start puts the mission command and a lead's token on a host. A Paseo terminal is a pty behind a
// headless xterm, so: the input goes only after the script has turned echo off and said so (no secret in the
// scrollback), as base64 lines of 76 characters (a canonical line over 4095 bytes is cut silently) with an end line,
// and the script checks a sha256 of the whole before it runs. Its output lines and exit code come back with a mark of
// this run, so nothing else on the screen passes for them. The terminal is killed at the end.
import { createHash, randomUUID } from "node:crypto";

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][0-9A-Za-z]/g;

/** sh: $1 the script, $2 the sha256 of the input, $3 the mark, the rest the script's own words. */
export const TERM_WRAP = [
  's1=$1; sum=$2; m=$3; shift 3',
  'umask 077',
  "d=$(mktemp -d) || { printf '%s-exit 90\\n' \"$m\"; sleep 30; exit 1; }",
  // the scratch folder holds the input (the token): it goes on any end, a kill too
  "trap 'rm -rf \"$d\"' EXIT HUP INT TERM",
  // no echo, or no run: the input would show on the screen
  "stty -echo 2>/dev/null || { printf '%s-exit 93\\n' \"$m\"; sleep 30; exit 1; }",
  "cr=$(printf '\\r')",
  // home says go once it watches the screen, so the ready line is seen live, not only in a replay
  'while IFS= read -r g; do g=${g%"$cr"}; [ "$g" = "$m-go" ] && break; done',
  "printf '%s-ready\\n' \"$m\"",
  ': > "$d/b"',
  'while IFS= read -r l; do l=${l%"$cr"}; [ "$l" = "$m-end" ] && break; printf \'%s\\n\' "$l" >> "$d/b"; done',
  'if base64 -d < "$d/b" > "$d/i" 2>/dev/null || base64 -D < "$d/b" > "$d/i" 2>/dev/null; then',
  "  got=$( { sha256sum \"$d/i\" 2>/dev/null || shasum -a 256 \"$d/i\"; } | cut -d' ' -f1)",
  '  if [ "$got" = "$sum" ]; then sh -c "$s1" mission-term "$@" < "$d/i" > "$d/o" 2>&1; rc=$?',
  '  else echo "the input came in damaged" > "$d/o"; rc=91; fi',
  'else echo "the input is not base64 here" > "$d/o"; rc=92; fi',
  'n=0; while IFS= read -r l || [ -n "$l" ]; do n=$((n+1)); printf \'%s %s\\n\' "$m" "$l"; done < "$d/o"',
  'rm -rf "$d"',
  // with the count of its lines: one that the terminal lost would read as an answer that never had it
  "printf '%s-exit %s %s\\n' \"$m\" \"$rc\" \"$n\"",
  'sleep 30',
].join("\n");

/** What a run gives: the script's exit code (null: no end seen) and its output. */
export interface TermOut { code: number | null; out: string }
/** Runs script on the host with input on its stdin; the words go to the script as $1... It has ms to end, else what the terminal gives. */
export type TermRun = (script: string, args: string[], input: string, ms?: number) => Promise<TermOut>;

/** A TermRun on the host rc is a client of (a routed DaemonClient), in a terminal of the workspace in cwd. */
export function termRunOn(rc: any, o: { cwd: string; workspaceId: string; name?: string; ms?: number; screen?: (text: string) => void }): TermRun {
  return async (script, args, input, limit) => {
    const ms = limit ?? o.ms ?? 30_000, mark = `mission-term-${randomUUID().slice(0, 8)}`;
    const sum = createHash("sha256").update(input).digest("hex");
    const made = await rc.createTerminal(o.cwd, o.name ?? "mission setup", undefined, { workspaceId: o.workspaceId, command: "sh", args: ["-c", TERM_WRAP, "mission", script, sum, mark, ...args] });
    if (!made?.terminal) throw new Error("the host made no terminal: " + String(made?.error ?? "no reason"));
    const id = made.terminal.id;
    const words = new TextDecoder(), out: string[] = [];
    let text = "", sent = false, code: number | null = null, seen = "", came = 0;
    let finish: (why: string) => void = () => {};
    const done = new Promise<string>((r) => { finish = r; });
    const send = async (): Promise<void> => {
      const b64 = Buffer.from(input, "utf8").toString("base64"), lines: string[] = [];
      for (let i = 0; i < b64.length; i += 76) lines.push(b64.slice(i, i + 76));
      lines.push(`${mark}-end`);
      // a few lines a call: the pty's input queue drains as the script reads
      for (let i = 0; i < lines.length; i += 16) await rc.sendTerminalInput(id, { type: "input", data: lines.slice(i, i + 16).map((l) => l + "\r").join("") });
    };
    const line = (raw: string): void => {
      const l = raw.trim();
      if (l === `${mark}-ready` && !sent) { sent = true; send().catch((e) => finish("the input did not go: " + (e instanceof Error ? e.message : String(e)))); return; }
      // the script's own line as it printed it (only the pty's trailing blanks go)
      if (l.startsWith(`${mark} `)) { came++; out.push(raw.trimStart().slice(mark.length + 1).trimEnd()); }
      // an empty line, which is dropped but counts
      else if (l === mark) came++;
      else if (l.startsWith(`${mark}-exit `)) {
        const [rc0 = "", lines] = l.slice(mark.length + 6).split(" ");
        // the script did not come to its run (90, 93): it has no output
        if (lines === undefined && rc0 !== "90" && rc0 !== "93") finish("its end has no count of its lines");
        else if (lines !== undefined && Number(lines) !== came) finish(`${came} of the ${lines} lines of its output came`);
        else { code = Number(rc0); finish("exit"); }
      }
    };
    const owned = rc.observeTerminal(id, (e: any) => {
      const bytes = e.type === "output" ? e.data : e.replay?.type === "data" ? e.replay.data : null;
      if (!bytes) return;
      const piece = typeof bytes === "string" ? bytes : words.decode(bytes, { stream: true });
      seen = (seen + piece).slice(-300);
      o.screen?.(piece);
      const parts = (text + piece).replace(ANSI, "").split(/\r?\n|\r/);
      text = parts.pop() ?? "";
      for (const l of parts) line(l);
      // Paseo's first event replays the screen, where the last line has no line end yet
      if (text.trim() === `${mark}-ready`) { line(text.trim()); text = ""; }
    });
    owned.subscribe?.({ snapshot: () => {}, update: (m: any) => { if (m.type === "terminal_stream_exit") finish("the terminal ended" + (m.payload?.error ? ": " + m.payload.error : "")); }, error: (e: unknown) => finish("the terminal's stream failed: " + (e instanceof Error ? e.message : String(e))) });
    Promise.resolve(owned.ready).then((f: any) => {
      if (f?.error) { finish("no stream of the terminal: " + String(f.error)); return; }
      return rc.sendTerminalInput(id, { type: "input", data: `${mark}-go\r` });
    }).catch((e: unknown) => finish("no stream of the terminal: " + (e instanceof Error ? e.message : String(e))));
    const timer = setTimeout(() => finish(`no end in ${ms / 1000} s (last: ${JSON.stringify(seen.replace(ANSI, "").slice(-160))})`), ms);
    try {
      const why = await done;
      if (code === null) throw new Error(why);
      return { code, out: out.join("\n") };
    } finally {
      clearTimeout(timer);
      await Promise.resolve().then(() => owned.release?.()).catch(() => {});
      await Promise.resolve().then(() => rc.killTerminal(id)).catch(() => {});
    }
  };
}
