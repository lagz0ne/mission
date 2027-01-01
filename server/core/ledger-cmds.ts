import { checkedRun, keptText, reviewTarget, shippingCount, transition } from "../../shared/review.ts";
// open, log, close, ledger, leg, road: the commands that read and write one mission's ledger.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { actor, type Ctx, die, lfile, type Mission, scope, split } from "./ctx.ts";
import { clen, cut, cutChars, groupBy, iso, last, lastLine, mdhm, pad, S, sl, sortBy } from "./jq.ts";
import { git, notLanded, notLandedLine } from "./landed.ts";
import { hasData, legs, type Leg, lstate, namedFor, pkind, proven, type Proof, readLedger, type StreamState, wordFor } from "./ledger.ts";
import { boxedBy, noBox } from "../../shared/boxed-check.ts";
import { crewSays } from "../../shared/crew-see.ts";
import { changedCheck, checkAt, type CheckFolder, checkOpening, checkTree, startedOn } from "../../shared/doer-on.ts";
import { pageText } from "./pair.ts";
import { launchStore } from "./launch-store.ts";
import { appendLines } from "./append.ts";
import { boxedCheck } from "../doer-box.ts";
import { flock } from "./lock.ts";
import { memoryText } from "./memory.ts";
import { shownOf } from "../../shared/names.ts";
import { countLine, shortRoad } from "../../shared/road-short.ts";
import { keepPrint } from "./road-print.ts";
import { gate, recordOf, whoCalls } from "./who.ts";

/** The real path of a folder, or null where it cannot be told (shared/doer-on.ts). */
const realPath = (path: string): string | null => { try { return realpathSync(path); } catch { return null; } };
const resOf = (rc: number): string => (rc === 0 ? "ok" : rc === 124 ? "timeout" : "fail");
/** One ledger line, with the bytes jq writes (it writes the sign 127 as \u007f). */
export const jline = (obj: Record<string, unknown>): string => JSON.stringify(obj).replace(/\x7f/g, "\\u007f") + "\n";
// a ledger whose last line has no end yet gets one first (./append.ts; codex round 4)
export const append = (file: string, obj: Record<string, unknown>): void => appendLines(file, jline(obj));

/** Takes the lock of a mission's ledger, the one leg takes; gives the function that lets go. A command that writes from
 *  what the ledger says reads it again under this lock, so of two at once the second sees what the first wrote. */
export function holdLedger(c: Ctx, m: Mission): Promise<() => Promise<void>> {
  mkdirSync(`${c.cfg.ledgerDir}/${m.p}`, { recursive: true });
  return flock(`${lfile(c, m)}.road.lock`, 20, () => die(`another command writes in the ledger of ${m.p}/${m.s} now. Try again.`));
}

/** mine: the caller gives this check now, so the ledger does not have it yet. notRun: it belongs in the box of a doer, and no box can be made. */
async function runCheck(c: Ctx, m: Mission, stream: string, cmd: string, pk: Proof, mine = false, opening?: CheckFolder | null, closedDw = false): Promise<{ rc: number; out: string; checkDir?: string; checkedSha?: string; notRun?: string }> {
  const secs = pk === "behavior" ? c.cfg.checkTimeoutRun : c.cfg.checkTimeout, f = lfile(c, m), lines = hasData(f) ? readLedger(f) : [];
  const x = { stream, caller: c.agentId, mine }, only = Object.keys(c.cfg.doerOnly ?? {});
  let by = boxedBy(lines, x) || (c.boxed ?? "");
  if (by === "" && only.length > 0) {
    try { by = boxedBy(lines, { ...x, started: startedOn(launchStore, c.cfg.ledgerDir, m).filter((s) => only.includes(s.on)) }); }
    catch (e) { if (x.caller !== "") return { rc: 127, out: "", notRun: `${e instanceof Error ? e.message : String(e)}: so nobody knows whether this check belongs in a box, not run` }; }
  }
  const at = checkAt(m, lines, stream, opening, () => whoCalls(c, m).role === "doer" ? c.agentId : "",
    id => checkTree(launchStore, c.cfg.ledgerDir, m, id, lines, () => recordOf(c, id), () => pageText(m), realPath),
    dir => { try { return statSync(dir).isDirectory(); } catch { return false; } }, closedDw);
  if (at.gone) {
    if (!at.fallback) return { rc: 127, out: "", notRun: at.gone };
    c.w(`  ${stream} (closed): ${at.gone}. Checking in ${at.dir}.`);
  }
  const local = async (command: string) => ({ checkDir: at.dir, ...await checkedRun(git, () => pk === "behavior" && !mine ? at.tree() : "", () => c.check(at.dir, command, secs)) });
  if (by === "") return local(cmd);
  const box = await boxedCheck(at.dir, cmd, c.cfg.doerOnly?.[by] ?? {});
  if ("why" in box) return { rc: 127, out: "", notRun: noBox(`${m.p}/${m.s}`, stream, box.why, lstate(lines).some((x) => x.stream === stream && x.open)) };
  try { return await local(box.cmd); } finally { box.end(); }
}
/** The tool writes the result of a check itself (by "mission", not by the agent). A pass in a worktree whose work is not
 *  on origin/main is marked landed: false (MT2); the line for the lead then comes back, else "". */
function addResult(c: Ctx, m: Mission, stream: string, cmd: string, pk: Proof, when: string, at: number, r: { rc: number; out: string; checkDir?: string; checkedSha?: string }): string {
  let ev = last(r.out.split("\n").filter((l) => /^evidence: ./.test(l)))?.slice(10) ?? "";
  if (ev.startsWith("~")) ev = c.cfg.home + ev.slice(1);
  if (ev !== "" && !ev.startsWith("/")) ev = `${r.checkDir || m.dir}/${ev}`;
  let sha = "";
  try { if (ev !== "" && statSync(ev).isFile()) sha = createHash("sha256").update(readFileSync(ev)).digest("hex").slice(0, 16); } catch { /* no file: "missing" */ }
  const why = r.rc === 0 && m.wt ? notLanded(r.checkDir || m.wt, cmd, ev) : "";
  append(lfile(c, m), {
    t: iso(c.now()), by: "mission", ran_by: actor(c), stream, kind: "result", res: resOf(r.rc), rc: r.rc, proof: pk, ran: cmd, when, ...(at ? { shippingCount: at } : {}),
    out: cutChars(lastLine(r.out), 160), ...(ev !== "" ? { evidence: ev, sha256: sha !== "" ? sha : "missing" } : {}), ...(r.checkedSha ? { checkedSha: r.checkedSha } : {}), ...(why !== "" ? { landed: false } : {}),
  });
  return why !== "" ? notLandedLine(r.checkDir || m.wt || "", why) : "";
}

/** The note of the mission and its open streams, the newest first. null: no ledger. */
export function ledgerShow(c: Ctx, m: Mission): string[] | null {
  if (!hasData(lfile(c, m))) return null;
  const lines = readLedger(lfile(c, m)), out: string[] = [];
  const note = last(lines.filter((l) => l.stream === "-" && l.kind === "step"));
  if (note) out.push(`- note (${S(sl(note.t, 5, 16))} by ${S(note.by)}): ${S(note.text)}`);
  for (const x of lstate(lines)) {
    if (!x.open) continue;
    let s = `- ${x.stream} (since ${S(sl(x.opened, 5, 16))}, last ${S(sl(x.at, 5, 16))} by ${S(x.by)}): ${S(x.last)}`;
    if (x.check !== "") s += `\n    check [${x.proof}]: ${x.check}${x.res !== "" ? ` · last run: ${x.res} ${S(sl(x.res_at, 5, 16))}` : ""}`;
    out.push(s);
  }
  return out;
}

type Kind = "open" | "step" | "close";
async function ladd(c: Ctx, m: Mission, kind: Kind, st: string | undefined, text: string, rest: string[]): Promise<void> {
  if (st === undefined) die("give <stream>");
  const stream = st as string;
  if (stream !== "-" && !/^[a-z0-9][a-z0-9._-]{0,39}$/.test(stream)) die("stream name: a-z 0-9 . _ - (such as t577, slice-6.6, design)");
  if (text === "") die("give the text");
  let chk = "", leg = "", bok = "";
  for (let i = 0; i < rest.length; i += 2) {
    const v = rest[i + 1];
    if (rest[i] === "--check") chk = v || die("give the command");
    else if (rest[i] === "--leg") leg = v || die("give the leg");
    else if (rest[i] === "--baseline-ok") bok = v || die("give why the state is true already");
    else die(`unknown: ${rest[i]}`);
  }
  if (bok !== "" && chk === "") die("--baseline-ok goes with --check");
  const f = lfile(c, m);
  if (leg !== "" && !legs(readLedger(f)).some((l) => l.leg === leg)) die(`no leg ${leg} on the road. Add it: mission leg ${m.p}/${m.s} ${leg} next "<what>"`);
  scope(c, m);
  /** May the ledger as it is now take this line? Gives the check the stream has. */
  let checkDoer = "";
  const look = (): string => {
    const row = lstate(readLedger(f)).find((x) => x.stream === stream), on = row?.leg ?? "";
    // the level gate (roles-build.2): a note goes on any leg; open and close, for a doer, only on a leg it took
    checkDoer = gate(c, m, { cmd: kind === "step" ? "log" : kind, leg: leg || on, streamLeg: on, flags: kind === "step" ? [...(chk !== "" ? ["--check"] : []), ...(leg !== "" ? ["--leg"] : [])] : [] }).role === "doer" ? c.agentId : "";
    if (stream === "-") return kind === "step" ? "" : die(`stream - is the mission note. Use: mission log ${m.p}/${m.s} - "<text>"`);
    if (kind === "open" && row?.open) die(`${stream} is open already. Use: mission log ${m.p}/${m.s} ${stream} "..."`);
    if (kind !== "open" && !row?.open) die(`${stream} is not open. Use: mission open ${m.p}/${m.s} ${stream} "..." --check "..."`);
    return (row?.check ?? "").replace(/\n+$/, "");  // bash reads it with $(...), which drops the newlines at the end
  };
  let cur = look(), pk: Proof | "" = "", base = "";
  const opening = kind === "open" ? {
    checkDir: checkTree(launchStore, c.cfg.ledgerDir, m, checkDoer, readLedger(f), () => recordOf(c, checkDoer), () => pageText(m), realPath),
    ...(checkDoer ? { checkDoer } : {}),
  } : undefined;
  if (stream !== "-" && chk !== "" && kind !== "close" && (kind === "open" || chk !== cur)) {
    pk = pkind(chk);
    if (pk === "todo") base = "todo";
    else {
      const r = await runCheck(c, m, stream, chk, pk, true, opening);
      if (r.notRun !== undefined) die(r.notRun);
      base = resOf(r.rc);
      if (base === "ok" && bok === "") die(`the check passes now, before the work, so it proves nothing about ${stream}. Give a check that fails now and passes when the work is done (best: one that runs the tests or the app). The state is true already and you only track it: add --baseline-ok "<why>".`);
    }
  }
  // the check above can take minutes, so it runs with no lock; what the ledger says is read again under it
  const free = await holdLedger(c, m);
  try {
    cur = look();
    append(f, {
      t: iso(c.now()), by: actor(c), stream, kind, text, ...(chk !== "" ? { check: chk } : {}), ...(leg !== "" ? { leg } : {}),
      ...(base !== "" ? { proof: pk, baseline: base } : {}), ...(bok !== "" ? { baseline_why: bok } : {}), ...opening,
    });
  } finally { await free(); }
  const tail = base === "" ? "" : base === "todo" ? " (check: todo, a step you do)" : base === "ok" ? ` (check: ${pk}, passes now, baseline ok: ${bok})`
    : base === "timeout" ? ` (check: ${pk}, timed out now, so it is not sure it fails first)` : ` (check: ${pk}, fails first: yes)`;
  c.w(`ledger ${m.p}/${m.s}: ${kind} ${stream}${tail}`);
  if (kind === "close" && stream !== "-") {
    const run = chk !== "" ? chk : cur;
    if (run !== "" && !run.startsWith("tool:")) {
      const at = shippingCount(readLedger(f)), k = pkind(run), r = await runCheck(c, m, stream, run, k);
      if (r.notRun !== undefined) { c.w(`check at close [${k}]: ${r.notRun}. No result is written.`); return; }
      const nl = addResult(c, m, stream, run, k, "close", at, r);
      c.w(`check at close [${k}]: ${resOf(r.rc)}${r.rc === 0 ? "" : ". The work is not proven done. Not expected: open the stream again."}`);
      if (nl !== "") c.w(nl);
    }
  }
}
export const cmdOpen = (c: Ctx, a: string[]): Promise<void> => ladd(c, split(c, a[0]), "open", a[1], a[2] ?? "", a.slice(3));
export const cmdLog = (c: Ctx, a: string[]): Promise<void> => ladd(c, split(c, a[0]), "step", a[1], a[2] ?? "", a.slice(3));
export const cmdClose = (c: Ctx, a: string[]): Promise<void> => ladd(c, split(c, a[0]), "close", a[1], a[2] ?? "", a.slice(3));

// The bash CLI passes each check through jq @tsv and "read -r": a backslash comes out doubled, and a tab ends up as
// the two signs \t. --verify runs the check in that form. Kept, so the output and the ledger lines stay the same.
const viaTsv = (s: string): string => s.replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r");

/** ledger <project/slug> [--verify] [--all] */
export async function cmdLedger(c: Ctx, a: string[]): Promise<void> {
  const m = split(c, a[0]);
  let verify = false, all = false;
  for (const x of a.slice(1)) { if (x === "--verify") verify = true; else if (x === "--all") all = true; else die(`unknown: ${x}`); }
  const f = lfile(c, m);
  if (!hasData(f)) { c.w(`no ledger for ${m.p}/${m.s} yet (${f})`); return; }
  c.w(`ledger ${m.p}/${m.s}, open streams:`);
  for (const l of ledgerShow(c, m) ?? []) c.w(l);
  if (verify) {
    c.w(""); c.w("checks:");
    let mayWrite = true;
    try { scope(c, m); gate(c, m, { cmd: "ledger", state: "--verify" }); } catch { mayWrite = false; }
    const snapshot = readLedger(f), at = shippingCount(snapshot);
    for (const x of lstate(snapshot).filter((x) => (x.open || /^dw\.[1-9]\d*$/.test(x.stream)) && x.check !== "")) {
      const chk = viaTsv(x.check), label = x.stream + (x.open ? "" : " (closed)");
      if (chk.startsWith("tool:")) { c.w(`  ${label}: DO ${chk.startsWith("tool: ") ? chk.slice(6) : chk}`); continue; }
      const stale = changedCheck(readLedger(f), snapshot.length, x.stream);
      if (stale) { c.w("  " + stale); continue; }
      const pk = pkind(chk), r = await runCheck(c, m, x.stream, chk, pk, false, checkOpening(snapshot, x.stream), !x.open);
      if (r.notRun !== undefined) { c.w(`  ${label}: ${r.notRun} [${pk}]`); continue; }
      let nl = "";
      if (mayWrite) {
        const free = await holdLedger(c, m);
        try {
          const changed = changedCheck(readLedger(f), snapshot.length, x.stream);
          if (changed) { c.w("  " + changed); continue; }
          nl = addResult(c, m, x.stream, chk, pk, "verify", at, r);
        } finally { await free(); }
      }
      c.w(`  ${label}: ${r.rc === 0 ? "ok" : r.rc === 124 ? "TIMEOUT" : `FAIL(${r.rc})`} [${pk}] ${cutChars(lastLine(r.out), 160)}`);
      if (nl !== "") c.w(`    ${nl}`);
    }
    const open = lstate(readLedger(f)).filter((x) => x.open);
    const kinds = groupBy(open.filter((x) => x.check !== "").map((x) => x.proof), (x) => x).map((g) => `${g.length} ${g[0]}`).join(", ");
    if (kinds !== "") c.w(`proof: ${kinds}`);
    if (open.some((x) => x.proof === "proxy")) c.w("A proxy check shows that a file or a word exists, not that the work runs. Prefer a check that runs the tests or the app.");
  }
  if (all) {
    c.w(""); c.w("closed (last 10):");
    for (const x of lstate(readLedger(f)).filter((x) => !x.open).slice(0, 10)) c.w(`- ${x.stream} closed ${S(sl(x.at, 5, 16))} by ${S(x.by)}: ${S(x.last)}`);
  }
}

/** leg <project/slug> <leg> done|now|next|ask|cut "<what>" [--after <leg>] */
export async function cmdLeg(c: Ctx, a: string[]): Promise<void> {
  const m = split(c, a[0]);
  const id = a[1] ?? die("give <leg>, such as p6"), state = a[2] ?? die("give done, now, next, ask or cut");
  let text = a[3] ?? "", after = "", waits: string | undefined;
  if (!/^[a-z0-9][a-z0-9._-]{0,23}$/.test(id)) die("leg name: a-z 0-9 . _ - (such as p6, slice-6, s1)");
  if (!/^(done|now|next|ask|cut)$/.test(state)) die("state: done (shipped), now (in work), next (not started), ask (waits on the human) or cut (off the road)");
  const rest = a.slice(4);
  for (let i = 0; i < rest.length; i += 2) {
    if (rest[i] === "--after") after = rest[i + 1] || die("give the leg");
    else if (rest[i] === "--waits") waits = rest[i + 1] ?? die('give the ask leg it waits on ("" to clear)');
    else die(`unknown: ${rest[i]}`);
  }
  const f = lfile(c, m), lines = readLedger(f), all = legs(lines);
  if (text === "") text = keptText(lines, id, state, all.filter((l) => l.leg === id).map((l) => S(l.text)).join("\n").replace(/\n+$/, ""));
  if (text === "") die("give the text: what this leg is, short");
  if (after !== "" && !all.some((l) => l.leg === after)) die(`no leg ${after} on the road`);
  if (waits !== undefined && waits !== "") { if (waits === id) die("a leg cannot wait on itself"); if (!all.some((l) => l.leg === waits)) die(`no leg ${waits} on the road`); }
  scope(c, m);
  // a leg that is not on the road yet is added: the lead's (roles.md), whatever its state
  const act = { cmd: "leg", state, leg: id, text: a[3] ?? "", flags: [...(all.some((l) => l.leg === id) ? [] : ["add"]), ...(after !== "" ? ["--after"] : []), ...(waits !== undefined ? ["--waits"] : [])] };
  const line = { t: iso(c.now()), by: actor(c), kind: "leg", leg: id, state, text, ...(after !== "" ? { after } : {}), ...(waits !== undefined ? { waits } : {}) };
  // Serialize the whole transition with other road edits and corrections.
  gate(c, m, act);
  mkdirSync(`${c.cfg.ledgerDir}/${m.p}`, { recursive: true });
  const free = await flock(`${f}.road.lock`, 20, () => die(`another take of a leg of ${m.p}/${m.s} runs now. Try again.`));
  let notice = "";
  try {
    const role = gate(c, m, act).role, current = readLedger(f);
    if (current.length !== lines.length) die("the leg changed while waiting. Read the road and try again.");
    const review = await reviewTarget(git, m.dir, role, text, () => !!c.farLeadOf?.(`${m.p}/${m.s}`), c.farDoer);
    const { target } = review;
    notice = review.notice;
    const changes = transition(current, all, line, role, c.agentId, work => proven(lstate(work).filter(x => !x.open), id), die, c.cfg.mediator === "on", target);
    appendLines(f, changes.map(jline).join(""));
  } finally { await free(); }
  c.w(`road ${m.p}/${m.s}: ${id} ${state}`);
  if (notice) c.w(notice);
  // leg six (12-08): a --waits on a leg that is no ask moves nothing; a leg that starts while its ask is open brings it back
  const wk = waits ? all.find((l) => l.leg === waits) : undefined;
  if (wk && wk.state !== "ask") c.w(`note: ${wk.leg} is ${wk.state}, not ask: the road shows what an answer moves only under an ask`);
  if (state === "now") {
    const me = legs([...readLedger(f)]).find((l) => l.leg === id), ak = me?.waits ? all.find((l) => l.leg === me.waits) : undefined;
    if (ak?.state === "ask") {
      const ago = askedAgo(ak.since, c.now()), q = Array.from(txt(ak.text).replace(/\s*\n\s*/g, " / "));
      c.w(`${id} waits on ${ak.leg} (ask${ago === "" ? "" : `, asked ${ago} ago`}): recheck the current ask with mission card. Doers route blockers through the lead. The question:\n  ${q.length > 400 ? q.slice(0, 399).join("") + "…" : q.join("")}`);
    }
  }
}

/** How long ago a time was, short: 5m, 3h, 2d; "" under a minute, for no time or one in the future (leg six, 12-08). */
export function askedAgo(since: string, now: number): string {
  const ms = now - Date.parse(since);
  if (Number.isNaN(ms) || ms < 0) return "";
  const m = Math.floor(ms / 60000);
  return m < 1 ? "" : m < 60 ? `${m}m` : m < 2880 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
}

/** The mission page: the handoff file itself when it holds the page (a "## Done when" or "## Each round" heading, as
 *  mediator-2's first message puts it at the top), else the page the handoff names. */
function missionPage(m: Mission): string {
  try {
    const ho = readFileSync(`${m.hd}/docs/handoff/${m.s}.md`, "utf8"), hit = /Mission page: `([^`\n]*)`/.exec(ho);
    if (/^## (?:Done when|Each round)\b/m.test(ho)) return `docs/handoff/${m.s}.md`;
    return hit && hit[1] !== "" ? hit[1] : "the mission page";
  } catch { return "the mission page"; }
}
const MARK: Record<string, string> = { now: "▶ ", next: "○ ", ask: "? " };
const ptag = (x: StreamState): string => (x.check === "" ? "no check" : x.proof === "todo" ? "todo" : x.res !== "" ? `${x.res} ${x.proof}` : `${x.proof}, not run`);
/** jq: (.text // "") */
const txt = (v: unknown): string => (v == null || v === false ? "" : S(v));
/** The words of a text in lines of at most n signs (a word longer than n gets a line of its own). */
export function wrap(s: string, n: number): string[] {
  const out = [""];
  for (const w of s.split(" ").filter((x) => x !== "")) {
    const l = out[out.length - 1];
    if (clen(l) === 0) out[out.length - 1] = w;
    else if (clen(l) + 1 + clen(w) > n) out.push(w);
    else out[out.length - 1] = l + " " + w;
  }
  return out.filter((x) => x !== "");
}
// jq (Oniguruma): \b knows letters that are not ASCII, and $ is also the place before a last newline
const WORD = /(?<![\p{L}\p{N}_])(by|from) the (human|person)(,|:|(?=\n?$)| [0-9(]| on | in )|(?<![\p{L}\p{N}_])(the )?(human|person)( [0-9]|,|:| (picked|agreed|accepted|closed|said|chose|answered|decided)(?![\p{L}\p{N}_]))/iu;
/** A done leg that is the human's word: an ask leg, or a text that says the human decided. */
const word = (g: Leg): boolean => /^ask([-.]|$)/.test(g.leg) || WORD.test(txt(g.text));

/** What status and road say of a mission's agents: its doers beyond the first, and those that hold no place (shared/crew-see.ts). */
export const crewOut = (c: Ctx, m: { p: string; s: string }): string[] => crewSays(launchStore, c.cfg.ledgerDir, m, c.now());
/** The road as text. all: the legs from the start to Done when, and the open streams on each leg. Else the short road (the human, 12-25):
 *  the asks, what is now, the last 3 done, and a count for the rest (shared/road-short.ts). */
export function roadLines(c: Ctx, m: Mission, all = false, lines = readLedger(lfile(c, m))): string[] {
  const every = legs(lines), R = every.filter((l) => l.state !== "cut");
  if (every.length === 0) return [`no road for ${m.p}/${m.s} yet. Write it, from the start to the end: mission leg ${m.p}/${m.s} <leg> done|now|next|ask "<what>"`];
  const st = lstate(lines), O = st.filter((x) => x.open), cur = R.find((l) => l.state === "now")?.leg ?? "";
  const home = (x: StreamState): string => {
    if (x.leg !== "" && R.some((l) => l.leg === x.leg)) return x.leg;
    return R.find((l) => namedFor(x.stream, l.leg))?.leg ?? R.find((l) => wordFor(x.stream, l.leg))?.leg ?? cur;
  };
  const done = (l: Leg): boolean => l.state === "done";
  const pv = new Set(R.filter((l) => done(l) && proven(st, l.leg)).map((l) => l.leg)), hw = new Set(R.filter((l) => done(l) && !pv.has(l.leg) && word(l)).map((l) => l.leg));
  const plain = every.map((l) => ({ ...l, text: txt(l.text), waits: (l.waits ?? "").split(",").filter((x) => x !== "") }));
  const step = (x: StreamState): string => `· ${pad(x.stream, 12)} ${pad(cut(txt(x.last), 40), 41)} [${ptag(x)}]`;
  // a long run (new-new): its ledger says "run: long"; its road ends in its rounds, not in Done when
  const long = lines.some((l) => l.kind === "step" && l.stream === "-" && l.text === "run: long");
  const w = Math.min(20, Math.max(6, ...R.map((l) => clen(l.leg)))), ind = " ".repeat(6 + w);
  const ps = `${m.p}/${m.s}`;
  // the name people see (names.json as runCli checked it, rename), with the key after it
  const shown = shownOf(c.names ?? {}, ps);
  // how long an ask has waited, from when the leg became ask (leg six, 12-08)
  const asked = (since: string): string => { const a = askedAgo(since, c.now()); return a === "" ? "" : ` · asked ${a} ago`; };
  const out: string[] = [
    `${shown === ps ? ps : `${shown} (${ps})`} · road · ${mdhm(c.now())} UTC`,
    countLine(plain, { long, proven: pv, word: hw }),
    ...crewOut(c, m),
    "",
  ];
  const short = all ? null : shortRoad(plain, O.map((x) => ({ stream: x.stream, home: home(x), line: step(x) })), { key: ps, proven: pv, word: hw, asked }, { clen, cut, pad, wrap });
  if (short !== null) out.push(...short.lines);
  for (const g of short === null ? R : []) {
    const mark = done(g) ? (pv.has(g.leg) ? "✔ " : hw.has(g.leg) ? "✔☺" : "✔?") : S(MARK[g.state] ?? null);
    out.push(`  ${mark} ${pad(cut(g.leg, w), w)} `
      + (g.state === "ask" ? "◀ waits on you" + asked(g.since) : g.state === "now" ? pad(cut(txt(g.text), 60 - w), 61 - w) + "◀ now" : cut(txt(g.text), 76 - w)));
    if (g.state === "ask") {
      for (const l of wrap(txt(g.text), 78 - w)) out.push(ind + l);
      // the legs its answer moves (--waits; leg six, 12-08)
      const sh = R.filter((l) => l.waits === g.leg && !done(l));
      if (sh.length > 0) for (const l of wrap(`shapes: ${sh.map((x) => `${x.leg} (${x.state})`).join(", ")}`, 78 - w)) out.push(ind + l);
    }
    for (const x of O) if (home(x) === g.leg) out.push(ind + step(x));
  }
  const we = short?.width ?? w;
  out.push(long ? `  ◎  ${pad("rounds", we)} Long run: round after round, in ${missionPage(m)}` : `  ◎  ${pad("end", we)} Done when, in ${missionPage(m)}`);
  if (R.some(done)) out.push("  ✔ = a run passed · ✔? = done, no run proves it · ✔☺ = the human's word");
  const lost = O.filter((x) => home(x) === "").map((x) => x.stream);
  if (lost.length > 0) out.push("", `open, on no leg: ${lost.join(", ")}`);
  return out;
}
/** road <project/slug> [--all] */
export async function cmdRoad(c: Ctx, a: string[]): Promise<void> {
  // --memory (the lead's yes 12-22 16:0x): the recall of the mission alone (server/core/memory.ts), --all with it: every
  // note, no budget; plain road as it was
  if (a.slice(1).includes("--memory")) { const m = split(c, a[0]); for (const l of memoryText(`${m.p}/${m.s}`, readLedger(lfile(c, m)), c.now(), a.slice(1).includes("--all"))) c.w(l); return; }
  const m = split(c, a[0]), lines = readLedger(lfile(c, m)), out = roadLines(c, m, a.slice(1).includes("--all"), lines);
  keepPrint(c, { key: `${m.p}/${m.s}`, head: out[0] ?? "", lines });
  for (const l of out) c.w(l);
}

/** "7/12 ▶p3,p4": the road in one word, for status. */
export function roadShort(all: readonly Leg[]): string {
  const R = all.filter((l) => l.state !== "cut");
  if (R.length === 0) return "-";
  const now = R.filter((l) => l.state === "now").map((l) => l.leg).join(",");
  return `${R.filter((l) => l.state === "done").length}/${R.length} ▶${now === "" ? "-" : now}`;
}
