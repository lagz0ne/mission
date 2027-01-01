// The ledger: one append-only JSONL file for each mission. These operations read it; none rewrites a line.
import { operation, resource } from "@tinkered/core";

import { host } from "./deps.ts";
import { text } from "./text.ts";
import type { Line } from "./types.ts";

export type Proof = "none" | "todo" | "behavior" | "fact" | "proxy";
export interface StreamState {
  stream: string; open: boolean; opened: string; by: unknown; kind: string; last: unknown; at: string; bys: string[];
  check: string; proof: Proof; leg: string; res: string; res_at: string; res_proof: string;
}
export interface Leg { leg: string; state: string; text: unknown; at: string; after: string | null; since: string; waits: string[]; under: string | null }

/** [[ -s file ]] */
export const hasData = operation({
  label: "ledger.hasData",
  depends: { host: host.required },
  run: ({ host }, { input }: { input: string }): boolean => host.get().size(input) > 0,
});

/** The kinds of the mediator's lines (docs/missions/mission-mediator.md): a message to the lead of the mission, and its
 *  delivery. They are not the mission's work: every read of the ledger leaves them out, but mission inbox. */
export const MAIL_KINDS: readonly string[] = ["msg", "batch", "delivered", "void"];

/** Every line of a ledger, the mediator's too; none when it has no data. A line that is not JSON throws, as jq fails. */
export const readLines = operation({
  label: "ledger.readLines",
  depends: { host: host.required, hasData },
  run: ({ host, hasData }, { input }: { input: string }): Line[] => {
    if (!hasData.run({ input })) return [];
    const out: Line[] = [];
    for (const l of (host.get().read(input) ?? "").split("\n")) {
      if (l.trim() === "") continue;
      const v: unknown = JSON.parse(l);
      const o: Line = {};
      if (v !== null && typeof v === "object" && !Array.isArray(v)) for (const [k, x] of Object.entries(v)) o[k] = x;
      out.push(o);
    }
    return out;
  },
});

/** The lines of a ledger, with no line of the mediator (MAIL_KINDS); none when it has no data. */
export const readLedger = operation({
  label: "ledger.read",
  depends: { readLines },
  run: ({ readLines }, { input }: { input: string }): Line[] => readLines.run({ input }).filter((l) => !(typeof l.kind === "string" && MAIL_KINDS.includes(l.kind))),
});

const BEHAVIOR = /(^|[^a-z0-9])(vitest|jest|pytest|playwright|agent-browser|curl|go test|cargo test|vp test|vp run test)([^a-z0-9]|$)|(bun|npm|pnpm|yarn)( run)? (test|smoke|e2e|ship|check:tests)|design[-:]proof|verify-[a-z0-9-]+\//;
// smoke and e2e count only as the command that runs, not as a word anywhere: grep -q smoke package.json and
// test -f test/e2e/a.ts only show that a word or a file exists (Fable 12-08). A check is cut into its commands (quoted
// text dropped first); a command runs smoke when its program, or the script a runner is given, has the word.
const LEAD = new Set(["if", "then", "do", "else", "elif", "while", "until", "!", "time", "env", "exec", "nohup", "{"]);
const RUNNER = new Set(["bash", "sh", "zsh", "node", "bun", "deno", "tsx", "python", "python3", "make", "just", "npx", "bunx", "npm", "pnpm", "yarn", "docker", "podman"]);
const SUB = new Set(["run", "exec", "compose", "x", "dlx"]);
/** The words of a command from its program on: without the assignments, shell words and timeout before it. */
const program = (w: string[]): string[] => {
  let i = 0;
  for (;;) {
    const x = w[i] ?? "";
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(x) || LEAD.has(x)) i++;
    else if (x === "timeout") i += /^\d/.test(w[i + 1] ?? "") ? 2 : 1;
    else return w.slice(i);
  }
};
/** The commands of a text, each from its program on. */
const commands = (text: string): string[][] => text
  .split(/\n|\\n|;|&&|\|\||\||\(|\)|`|\$\(/).map((cmd) => program(cmd.trim().split(/\s+/).filter((x) => x !== "")));
/** Whether a check runs smoke or e2e as a command (see above). */
const smoke = resource({
  label: "ledger.smoke",
  factory: () => ({
    runs: (check: string): boolean => commands(check.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, " ")).some((w) => {
      const prog = w[0] ?? "";
      if (/smoke|e2e/.test(prog) && !prog.includes("=")) return true;
      if (!RUNNER.has(prog.replace(/.*\//, ""))) return false;
      let j = 1;
      while (j < w.length && ((w[j] ?? "").startsWith("-") || SUB.has(w[j] ?? ""))) j++;
      const sub = w[j] ?? "";
      return /smoke|e2e/.test(sub) && !sub.includes("=");
    }),
  }),
});
// Python's own unittest counts only when a command runs it, read as smoke is: python -m unittest, or a script named as a
// test (test_*.py, *_test.py). Also in podman run and docker run, as the command after their options and the image. An
// option that takes a value and is not listed here leaves the check a proxy: its value is read as the image.
/** For Python's unittest a quoted word keeps its place, as a word that says nothing: else the word after it would be read
 *  as the script, or an image as the value of an option. So does an escaped sign (a written \n too), and $(pwd); a
 *  continued line is joined, and a comment and a here-document's lines are dropped. */
const HIDDEN = "?";
const plain = (check: string): string => check
  .replace(/(?<!<)<<-?[ \t]*\\?(["']?)([A-Za-z_][\w-]*)\1|'[^']*'|"(?:[^"\\]|\\[\s\S])*"|\$\(pwd\)|\\\r?\n|\\.|(?<![^\s;&|()])#[^\n]*/g,
    (x, _, end?: string) => (end ? "<<" + end : x.startsWith("#") ? "" : x.endsWith("\n") ? " " : HIDDEN))
  // the lines of a here-document are what a command reads, not commands
  .replace(/(?<!<)<<([A-Za-z_][\w-]*)([^\n]*)(?:\n(?!\t*\1(?:\n|$)).*)*(?:\n\t*\1(?=\n|$))?/g, HIDDEN + "$2");
const PYTHON = /^(.*\/)?python(\d+(\.\d+)*)?$/;
const TESTFILE = /^(.*\/)?(test_[^/]*|[^/]*_test)\.py$/;
/** The options of podman run and docker run whose value is the next word. */
const VALUED = new Set(["-a", "-c", "-e", "-h", "-l", "-m", "-p", "-u", "-v", "-w", "--add-host", "--annotation", "--arch", "--attach", "--cap-add", "--cap-drop", "--cgroupns",
  "--cidfile", "--cpu-shares", "--cpus", "--cpuset-cpus", "--device", "--dns", "--entrypoint", "--env", "--env-file", "--expose", "--gpus", "--group-add", "--hostname",
  "--ipc", "--label", "--log-driver", "--log-opt", "--memory", "--memory-swap", "--mount", "--name", "--net", "--network", "--os", "--pid", "--pids-limit", "--platform",
  "--publish", "--pull", "--restart", "--secret", "--security-opt", "--shm-size", "--stop-timeout", "--sysctl", "--timeout", "--tmpfs", "--ulimit", "--user", "--userns",
  "--uts", "--volume", "--volumes-from", "--workdir"]);
/** The command that podman run or docker run starts in the container; --entrypoint is its first word. */
const inside = (w: string[]): string[] => {
  let entry: string[] = [];
  for (let i = 2; i < w.length; i++) {
    const x = w[i]!;
    if (!x.startsWith("-")) return [...entry, ...w.slice(i + 1)];
    if (x.startsWith("--")) {
      const eq = x.indexOf("="), name = eq < 0 ? x : x.slice(0, eq);
      const value = eq >= 0 ? x.slice(eq + 1) : VALUED.has(x) ? w[++i] ?? "" : "";
      // with --help nothing starts
      if (name === "--help") return [];
      if (name === "--entrypoint") entry = [value];
    } else {
      // short options in one word: the first that takes a value has the rest of the word, or else the next word
      const k = [...x].findIndex((c, n) => n > 0 && VALUED.has("-" + c));
      if (k === x.length - 1) i++;
    }
  }
  return [];
};
/** With --help a script or unittest prints and runs no test. */
const helps = (args: string[]): boolean => args.some((a) => a === "-h" || a === "--help");
/** What python was given: -m unittest, or a test script. Never -c, nor a script on standard input. */
const pythonTests = (args: string[]): boolean => {
  for (let i = 0; i < args.length; i++) {
    const x = args[i]!;
    if (x === "-") return false;
    if (!x.startsWith("-")) return TESTFILE.test(x) && !helps(args.slice(i + 1));
    // of the long options only this one goes on to run something: --help, --version and any other print or are refused
    // after -- comes the script
    if (x === "--") return TESTFILE.test(args[i + 1] ?? "") && !helps(args.slice(i + 2));
    if (x.startsWith("--")) { if (x !== "--check-hash-based-pycs") return false; i++; continue; }
    for (let k = 1; k < x.length; k++) {
      // -c runs its own text; -V, -h and -? only print
      if ("cVh?".includes(x[k]!)) return false;
      if (x[k] === "m") return (x.slice(k + 1) || args[i + 1]) === "unittest" && !helps(args.slice(i + 1));
      if (x[k] === "W" || x[k] === "X") { if (k === x.length - 1) i++; break; }
    }
  }
  return false;
};
/** Whether a check runs Python's own unittest (see above). */
const unittest = resource({
  label: "ledger.unittest",
  factory: () => {
    const runs = (w: string[]): boolean => {
      const prog = w[0] ?? "";
      if (PYTHON.test(prog)) return pythonTests(w.slice(1));
      return /^(.*\/)?(docker|podman)$/.test(prog) && w[1] === "run" && runs(program(inside(w)));
    };
    return { runs: (check: string): boolean => commands(plain(check)).some(runs) };
  },
});
const FACT = /git (log|merge-base|cat-file|rev-parse|branch --contains|tag --contains)|(^|[^a-z0-9])gh /;
/** The proof kind of a check: behavior (runs tests or the app), fact (git state), proxy (a file or a word exists), todo (tool: step). */
export const pkind = operation({
  label: "ledger.pkind",
  depends: { smoke, unittest },
  run: ({ smoke, unittest }, { input }: { input: string }): Proof => {
    if (input === "") return "none";
    if (input.startsWith("tool:")) return "todo";
    if (BEHAVIOR.test(input) || smoke.runs(input) || unittest.runs(input)) return "behavior";
    if (FACT.test(input)) return "fact";
    return "proxy";
  },
});

const NOT_STREAM = ["leg", "seen", "sent"];
/** One row for each stream, the newest first. */
export const lstate = operation({
  label: "ledger.lstate",
  depends: { text, pkind },
  run: ({ text: t, pkind }, { input }: { input: readonly Line[] }): StreamState[] => {
    const rows: StreamState[] = [];
    const sel = input.filter((l) => l.stream !== "-" && l.stream != null && !NOT_STREAM.includes(t.S(l.kind)));
    for (const g of t.groupBy(sel, (l) => l.stream)) {
      const rs = g.filter((l) => l.kind === "result"), e = g.filter((l) => l.kind !== "result");
      const l = e[e.length - 1];
      if (!l) continue;
      const o = t.last(e.filter((x) => x.kind === "open")), r = t.last(rs);
      const c = t.last(e.filter((x) => x.check != null && x.check !== "").map((x) => t.S(x.check))) ?? "";
      const same = r != null && r.ran === c;
      const first = e[0];
      rows.push({
        stream: t.S(l.stream), open: l.kind !== "close", opened: t.S((o && o.t) || first?.t), by: l.by, kind: t.S(l.kind), last: l.text, at: t.S(l.t),
        bys: t.unique(e.map((x) => t.S(x.by))), check: c, proof: pkind.run({ input: c }),
        leg: t.S(t.last(e.map((x) => x.leg).filter((x) => x != null && x !== false)) ?? ""),
        res: same ? t.S(r.res) : "", res_at: same ? t.S(r.t) : "", res_proof: same ? (r.landed === false ? "unlanded" : t.S(r.proof)) : "",
      });
    }
    return t.sortBy(rows, (r) => r.at).reverse();
  },
});

/** The legs of the road in order: first use sets the place, --after moves a leg behind another, and the legs under a leg
 *  (--under, depth 1) follow it, in their own order. */
export const legs = operation({
  label: "ledger.legs",
  depends: { text },
  run: ({ text: t }, { input }: { input: readonly Line[] }): Leg[] => {
    const L = input.filter((l) => l.kind === "leg");
    const ids: string[] = [];
    for (const l of L) { const id = t.S(l.leg); if (!ids.includes(id)) ids.push(id); }
    const all: Leg[] = [];
    for (const id of ids) {
      const e = L.filter((l) => t.S(l.leg) === id), z = e[e.length - 1];
      if (!z) continue;
      let i = -1;
      for (let k = 0; k < e.length; k++) if (e[k]?.state !== z.state) i = k;
      const after = e.map((x) => x.after).find((x) => x != null && x !== false);
      // the legs this leg waits on (leg six, 12-08; any legs, a,b: depth 12-14): the last --waits wins, --waits "" clears it
      // the leg it is under (depth, 12-14): the last --under of this life wins, --under "" takes it out; a leg used again
      // after a cut starts on the trunk, and waits on nothing
      const cut = z.state === "cut" ? -1 : e.map((x) => x.state).lastIndexOf("cut");
      const wl = e.slice(cut + 1).reverse().find((x) => typeof x.waits === "string"), waits = wl ? t.S(wl.waits).split(",").filter((x) => x !== "") : [];
      const ul = e.slice(cut + 1).reverse().find((x) => typeof x.under === "string"), under = ul && ul.under !== "" ? t.S(ul.under) : null;
      all.push({ leg: id, state: t.S(z.state), text: z.text, at: t.S(z.t), after: after == null ? null : t.S(after), since: t.S(i === -1 ? e[0]?.t : e[i + 1]?.t), waits, under });
    }
    let cur = all;
    for (const m of all.filter((x) => x.after != null)) {
      const r = cur.filter((x) => x.leg !== m.leg), i = r.findIndex((x) => x.leg === m.after);
      if (i !== -1) cur = [...r.slice(0, i + 1), m, ...r.slice(i + 1)];
    }
    // a leg under a leg on the trunk follows it; else (its parent cut, gone, or under a leg itself) it stays where it is
    const top = (x: Leg): boolean => x.under == null
      || !cur.some((p) => p.leg === x.under && p.state !== "cut" && (p.under == null || !cur.some((q) => q.leg === p.under && q.state !== "cut")));
    if (cur.every(top)) return cur;
    return cur.filter(top).flatMap((p) => [p, ...cur.filter((c) => !top(c) && c.under === p.leg)]);
  },
});

/** A stream belongs to a leg by its --leg, or by its name: <leg>, <leg>.x, ask.<leg>.x, ask-<leg>, <word>.<leg>[.x]. */
export const legOf = operation({
  label: "ledger.legOf",
  run: (_, { input }: { input: { stream: string; leg: string; by: "name" | "word" | "mine"; streamLeg?: string } }): boolean => {
    const { stream, leg } = input;
    const named = stream === leg || stream.startsWith(leg + ".") || stream.startsWith("ask." + leg + ".") || stream === "ask-" + leg;
    const word = new RegExp("^[a-z]+\\." + leg.replace(/\./g, "\\.") + "(\\.|$)").test(stream);
    if (input.by === "name") return named;
    if (input.by === "word") return word;
    const own = input.streamLeg ?? "";
    return own === leg || (own === "" && (named || word));
  },
});

/** A done leg is proven when a check that runs the tests or the app passed on one of its streams. */
export const proven = operation({
  label: "ledger.proven",
  depends: { legOf },
  run: ({ legOf }, { input }: { input: { st: readonly StreamState[]; leg: string } }): boolean =>
    input.st.some((x) => legOf.run({ input: { stream: x.stream, leg: input.leg, by: "mine", streamLeg: x.leg } }) && x.res === "ok" && x.res_proof === "behavior"),
});

/** One leg's present life in the ledger: a leg name used again after a cut starts a new life. seg: the index of the
 *  first line of this life; run: the index of the line where its state now began; notes: its notes, oldest first;
 *  fresh: the notes after the leg became now (when it is now), else the notes of this life; sinceNow: the notes after it
 *  last became now in this life, whatever its state is now (all its notes when it never was now): the done hint.
 *  Line order, not time, so two lines of the same second keep their order. */
export const legSpan = operation({
  label: "ledger.legSpan",
  depends: { text },
  run: ({ text: t }, { input }: { input: { lines: readonly Line[]; leg: string } }): { seg: number; run: number; state: string; notes: Line[]; fresh: number; sinceNow: number } => {
    const { lines, leg } = input;
    let seg = -1, run = -1, state = "", cut = false, lastNow = -1;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (!l || l.kind !== "leg" || l.leg !== leg) continue;
      const s = t.S(l.state);
      if (seg === -1 || (cut && s !== "cut")) { seg = i; lastNow = -1; }
      if (s !== state || seg === i) { run = i; if (s === "now") lastNow = i; }
      state = s; cut = s === "cut";
    }
    const from = state === "now" ? run : seg, since = lastNow !== -1 ? lastNow : seg, notes: Line[] = [];
    let fresh = 0, sinceNow = 0;
    for (let i = seg + 1; seg !== -1 && i < lines.length; i++) {
      const l = lines[i];
      if (!l || l.kind !== "note" || l.leg !== leg) continue;
      notes.push(l);
      if (i > from) fresh++;
      if (i > since) sinceNow++;
    }
    return { seg, run, state, notes, fresh, sinceNow };
  },
});
