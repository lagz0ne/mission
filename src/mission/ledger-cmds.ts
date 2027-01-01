import { checkedRun, keptText, missionChanged, reviewTarget, shippingCount, transition } from "../../shared/review.ts";
// open, log, close, ledger, leg, road: the commands that read and write one mission's ledger.
import { posix } from "node:path";
import { type Operation, operation } from "@tinkered/core";

import { accountWait } from "./account-wait.ts";
import { MISSING_FILE, missingLines } from "../../shared/tools-missing.ts";
import { boxedBy, noBox } from "../../shared/boxed-check.ts";
import { changedCheck, checkAt, type CheckFolder, checkOpening, checkTree, startedOn } from "../../shared/doer-on.ts";
import { pageText } from "./doer-cap.ts";
import { crewOut } from "./crew-lines.ts";
import { actor, lfile, type Mission, scope, split } from "./ctx.ts";
import { caller, cfg, host, names } from "./deps.ts";
import { Die } from "./fail.ts";
import { hasData, type Leg, legOf, legSpan, legs, lstate, pkind, type Proof, proven, readLedger, type StreamState } from "./ledger.ts";
import { landed } from "./landed.ts";
import { text } from "./text.ts";
import type { CheckRun, FarLeadInfo, Line } from "./types.ts";
import { DONE_HINT, REVIEW_END, REVIEW_HINT } from "./texts.ts";
import { shownOf } from "../../shared/names.ts";
import { countLine, shortRoad } from "../../shared/road-short.ts";
import { gate, recordOf, whoCalls } from "./who.ts";

/** One ledger line, with the bytes jq writes (it writes the sign 127 as a six-sign escape), added to the file. */
export const append = operation({
  label: "ledger.append",
  depends: { host: host.required },
  run: ({ host }, { input }: { input: { file: string; line: Record<string, unknown>; changes?: Record<string, unknown>[] } }): void => {
    host.get().append(input.file, (input.changes ?? [input.line]).map(l => JSON.stringify(l)).join("\n").replace(/\x7f/g, "\\" + "u007f") + "\n");
  },
});

/** Takes the lock of a mission's ledger, the one leg and note take; gives the function that lets go. A command that writes
 *  from what the ledger says reads it again under this lock, so of two at once the second sees what the first wrote. */
export const holdLedger = operation({
  label: "ledger.hold",
  depends: { host: host.required, lfile },
  run: async ({ host, lfile }, { input: m }: Operation.Ctx<Mission>): Promise<() => Promise<void>> => {
    const h = host.get(), f = lfile.run({ input: m });
    h.mkdir(posix.dirname(f));
    const free = await h.flock(`${f}.road.lock`, 20);
    if (free === "busy") throw new Die(`another command writes in the ledger of ${m.p}/${m.s} now. Try again.`);
    return free;
  },
});

/** Where a check of a stream runs (mission/hosts; docs/research/hosts.md, Trust: a lead on another host runs nothing on
 *  this machine). remote: its mission has a lead on another host now (a token), there, whoever asks. notRun: no lead
 *  there now, but the mission works on another host (its last host note), or a lead on another host wrote this check
 *  (its line is by paseo-<id7>@<host>): it does not run here, and no result is written. box: a doer on a provider
 *  for doers only wrote it, or asks: in that doer's box, there (open: the stream is, now). local: in the mission folder. */
export type CheckRoute = { kind: "local" } | { kind: "box"; provider: string; open: boolean } | { kind: "remote"; far: FarLeadInfo } | { kind: "notRun"; why: string };
export const checkRoute = operation({
  label: "ledger.checkRoute",
  depends: { cfg, host: host.required, caller, lfile, hasData, readLedger, lstate },
  run: (d, { input }: { input: { m: Mission; stream: string; cmd: string; mine?: boolean } }): CheckRoute => {
    const { m, stream, cmd } = input, key = `${m.p}/${m.s}`;
    const far = d.host.get().farLeadOf?.(key) ?? null;
    if (far !== null) return { kind: "remote", far };
    const f = d.lfile.run({ input: m }), lines = d.hasData.run({ input: f }) ? d.readLedger.run({ input: f }) : [];
    let at = "", by = "";
    for (const l of lines) {
      const x = typeof l.text === "string" && l.stream === "-" && l.kind === "step" ? /^host: (\S+)/.exec(l.text) : null;
      if (x) at = x[1] === "here" ? "" : x[1] ?? "";
      // who wrote the check of the stream: the last line of it that set one. Fail closed: no compare of the text, so a
      // check a far lead wrote never runs here by a newline or a space more (Fable 12-15)
      if (l.stream === stream && typeof l.check === "string") by = String(l.by ?? "");
    }
    if (at !== "") return { kind: "notRun", why: `the lead of ${key} works on host ${at} and holds no token now: its checks run there, not here, not run` };
    // a lead on another host writes as paseo-<id7>@<host name>: any @ is one
    const wrote = by.includes("@") ? by.slice(by.lastIndexOf("@") + 1) || "?" : "";
    if (wrote !== "") return { kind: "notRun", why: `a lead on host ${wrote} wrote this check: it runs only there, not here, not run` };
    const x = { stream, caller: d.caller.agentId, mine: input.mine === true }, only = Object.keys(d.cfg.doerOnly ?? {});
    // the word of the guard and that of the start can only add the box
    let provider = boxedBy(lines, x) || (d.caller.boxed ?? "");
    if (provider === "" && only.length > 0) {
      try { provider = boxedBy(lines, { ...x, started: startedOn(d.host.get().launchStore, d.cfg.ledgerDir, m).filter((s) => only.includes(s.on)) }); }
      catch (e) { if (x.caller !== "") return { kind: "notRun", why: `${e instanceof Error ? e.message : String(e)}: so nobody knows whether this check belongs in a box, not run` }; }
    }
    return provider !== "" ? { kind: "box", provider, open: d.lstate.run({ input: lines }).some((x) => x.stream === stream && x.open) } : { kind: "local" };
  },
});

/** Runs a check of a stream where checkRoute says, with the time a check of its proof kind may take. */
export const runCheck = operation({
  label: "ledger.runCheck",
  depends: { cfg, host: host.required, checkRoute, landed, caller, lfile, readLedger, whoCalls, recordOf, pageText },
  run: async (d, { input }: { input: { m: Mission; stream: string; cmd: string; pk: Proof; mine?: boolean; opening?: CheckFolder | null; closedDw?: boolean } }): Promise<CheckRun> => {
    const h = d.host.get(), secs = input.pk === "behavior" ? d.cfg.checkTimeoutRun : d.cfg.checkTimeout;
    const r = d.checkRoute.run({ input: { m: input.m, stream: input.stream, cmd: input.cmd, mine: input.mine === true } });
    const m = input.m, lines = d.readLedger.run({ input: d.lfile.run({ input: m }) });
    const at = checkAt(m, lines, input.stream, input.opening, () => d.whoCalls.run({ input: m }).role === "doer" ? d.caller.agentId : "",
      id => checkTree(h.launchStore, d.cfg.ledgerDir, m, id, lines, () => d.recordOf.run({ input: id }), () => d.pageText.run({ input: m })),
      dir => (r.kind !== "local" && r.kind !== "box") || h.isDir(dir), input.closedDw);
    if (at.gone) {
      if (!at.fallback) return { rc: 127, out: "", notRun: at.gone, refused: true };
      h.say(`  ${input.stream} (closed): ${at.gone}. Checking in ${at.dir}.`);
    }
    const local = async (cmd: string) => ({ checkDir: at.dir, ...await checkedRun(d.landed.git, () => input.pk === "behavior" && !input.mine ? at.tree() : "", () => h.check(at.dir, cmd, secs)) });
    switch (r.kind) {
      case "local": return local(input.cmd);
      case "box": {
        const box = await h.boxed?.(at.dir, input.cmd, d.cfg.doerOnly?.[r.provider] ?? {}) ?? { why: "this command line makes none" };
        if ("why" in box) return { rc: 127, out: "", notRun: noBox(`${input.m.p}/${input.m.s}`, input.stream, box.why, r.open), refused: true };
        try { return await local(box.cmd); } finally { box.end(); }
      }
      case "remote": return h.checkOn ? h.checkOn(r.far, input.cmd, secs) : { rc: 127, out: "", notRun: `this command line reaches no other host (the lead is on host ${r.far.name}), not run` };
      case "notRun": return { rc: 127, out: "", notRun: r.why };
    }
  },
});

/** The tool writes the result of a check itself (by "mission", not by the agent). A pass in a worktree whose work is not
 *  on origin/main is marked landed: false (MT2); the line for the lead then comes back, else "". */
export const addResult = operation({
  label: "ledger.addResult",
  depends: { cfg, host: host.required, text, actor, lfile, append, landed },
  run: async ({ cfg, host, text: t, actor, lfile, append, landed }, { input, clock }: Operation.Ctx<{ m: Mission; stream: string; cmd: string; pk: Proof; when: string; at: number; r: CheckRun }>): Promise<string> => {
    const { m, r } = input;
    let ev = t.last(r.out.split("\n").filter((l) => /^evidence: ./.test(l)))?.slice(10) ?? "";
    if (ev.startsWith("~")) ev = cfg.home + ev.slice(1);
    if (ev !== "" && !ev.startsWith("/")) ev = `${r.checkDir || m.dir}/${ev}`;
    // the hash of the bytes of the file (a screenshot is no text), as sha256sum gives it; a check that ran on another host
    // names a file there: where, and the hash taken there
    let sha = ev !== "" ? host.get().sha256(ev)?.slice(0, 16) ?? "" : "";
    if (r.evidence) { ev = r.evidence.path; sha = r.evidence.sha256?.slice(0, 16) ?? ""; }
    const why = r.rc === 0 && m.wt ? await landed.notLanded(r.checkDir || m.wt, input.cmd, ev) : "";
    append.run({ input: { file: lfile.run({ input: m }), line: {
      t: t.iso(clock.currentTimeMillis()), by: "mission", ran_by: actor.run(), stream: input.stream, kind: "result", res: r.rc === 0 ? "ok" : r.rc === 124 ? "timeout" : "fail", rc: r.rc,
      proof: input.pk, ran: input.cmd, when: input.when, ...(input.at ? { shippingCount: input.at } : {}), out: t.cutChars(t.lastLine(r.out), 160), ...(ev !== "" ? { evidence: ev, sha256: sha !== "" ? sha : "missing" } : {}),
      ...(r.checkedSha ? { checkedSha: r.checkedSha } : {}), ...(why !== "" ? { landed: false } : {}),
    } } });
    return why !== "" ? landed.notLandedLine(r.checkDir || m.wt || "", why) : "";
  },
});

/** The note of the mission and its open streams, the newest first. null: no ledger. */
export const ledgerShow = operation({
  label: "ledger.show",
  depends: { text, lfile, hasData, readLedger, lstate },
  run: ({ text: t, lfile, hasData, readLedger, lstate }, { input: m }: { input: Mission }): string[] | null => {
    const f = lfile.run({ input: m });
    if (!hasData.run({ input: f })) return null;
    const lines = readLedger.run({ input: f }), out: string[] = [];
    const note = t.last(lines.filter((l) => l.stream === "-" && l.kind === "step"));
    if (note) out.push(`- note (${t.S(t.sl(t.S(note.t), 5, 16))} by ${t.S(note.by)}): ${t.S(note.text)}`);
    for (const x of lstate.run({ input: lines })) {
      if (!x.open) continue;
      let s = `- ${x.stream} (since ${t.S(t.sl(x.opened, 5, 16))}, last ${t.S(t.sl(x.at, 5, 16))} by ${t.S(x.by)}): ${t.S(x.last)}`;
      if (x.check !== "") s += `\n    check [${x.proof}]: ${x.check}${x.res !== "" ? ` · last run: ${x.res} ${t.S(t.sl(x.res_at, 5, 16))}` : ""}`;
      out.push(s);
    }
    return out;
  },
});

type Kind = "open" | "step" | "close";
/** open, log and close: one line in the ledger of a stream, and the check of the stream run where it must. */
export const ladd = operation({
  label: "ledger.add",
  depends: { host: host.required, text, split, lfile, readLedger, legs, lstate, scope, gate, pkind, runCheck, addResult, append, actor, holdLedger, cfg, caller, recordOf, pageText },
  run: async (d, { input, clock }: Operation.Ctx<{ kind: Kind; argv: string[] }>): Promise<void> => {
    const t = d.text, a = input.argv, kind = input.kind, m = d.split.run({ input: a[0] });
    const stream = a[1], txt = a[2] ?? "", rest = a.slice(3);
    if (stream === undefined) throw new Die("give <stream>");
    if (stream !== "-" && !/^[a-z0-9][a-z0-9._-]{0,39}$/.test(stream)) throw new Die("stream name: a-z 0-9 . _ - (such as t577, slice-6.6, design)");
    if (txt === "") throw new Die("give the text");
    let chk = "", leg = "", bok = "";
    for (let i = 0; i < rest.length; i += 2) {
      const v = rest[i + 1];
      if (rest[i] === "--check") { if (!v) throw new Die("give the command"); chk = v; }
      else if (rest[i] === "--leg") { if (!v) throw new Die("give the leg"); leg = v; }
      else if (rest[i] === "--baseline-ok") { if (!v) throw new Die("give why the state is true already"); bok = v; }
      else throw new Die(`unknown: ${rest[i]}`);
    }
    if (bok !== "" && chk === "") throw new Die("--baseline-ok goes with --check");
    const f = d.lfile.run({ input: m });
    if (leg !== "" && !d.legs.run({ input: d.readLedger.run({ input: f }) }).some((l) => l.leg === leg)) throw new Die(`no leg ${leg} on the road. Add it: mission leg ${m.p}/${m.s} ${leg} next "<what>"`);
    d.scope.run({ input: m });
    const refresh = d.host.get().refreshDoer;
    if (refresh) {
      if (stream === "-") throw new Die("a remote doer uses note for a mission update");
      await refresh();
    }
    /** May the ledger as it is now take this line? Gives the check the stream has. */
    let checkDoer = "";
    const look = (): string => {
      const row = d.lstate.run({ input: d.readLedger.run({ input: f }) }).find((x) => x.stream === stream), on = row?.leg ?? "";
      // the level gate (roles-build.2): a log goes on any stream; open and close, for a doer, only on a leg it took
      checkDoer = d.gate.run({ input: { m, a: { cmd: kind === "step" ? "log" : kind, leg: leg || on, streamLeg: on, flags: kind === "step" ? [...(refresh ? ["--leg"] : []), ...(chk !== "" ? ["--check"] : []), ...(leg !== "" ? ["--leg"] : [])] : [] } } }).role === "doer" ? d.caller.agentId : "";
      if (stream === "-") {
        if (kind !== "step") throw new Die(`stream - is the mission note. Use: mission log ${m.p}/${m.s} - "<text>"`);
        return "";
      }
      if (kind === "open" && row?.open) throw new Die(`${stream} is open already. Use: mission log ${m.p}/${m.s} ${stream} "..."`);
      if (kind !== "open" && !row?.open) throw new Die(`${stream} is not open. Use: mission open ${m.p}/${m.s} ${stream} "..." --check "..."`);
      const has = (row?.check ?? "").replace(/\n+$/, "");  // bash reads it with $(...), which drops the newlines at the end
      if (refresh && kind === "close" && has) throw new Die("a checked stream must close on the host of its check");
      return has;
    };
    let cur = look(), pk: Proof | "" = "", base = "", offline = "";
    const opening = kind === "open" && !refresh ? {
      checkDir: checkTree(d.host.get().launchStore, d.cfg.ledgerDir, m, checkDoer, d.readLedger.run({ input: f }),
        () => d.recordOf.run({ input: checkDoer }), () => d.pageText.run({ input: m })),
      ...(checkDoer ? { checkDoer } : {}),
    } : undefined;
    if (stream !== "-" && chk !== "" && kind !== "close" && (kind === "open" || chk !== cur)) {
      pk = d.pkind.run({ input: chk });
      if (pk === "todo") base = "todo";
      else {
        const r = await d.runCheck.run({ input: { m, stream, cmd: chk, pk, mine: true, opening } }), rc = r.rc;
        if (r.refused) throw new Die(r.notRun ?? "");
        // not run (its host is offline): no baseline; the line says so
        if (r.notRun) { offline = r.notRun; } else base = rc === 0 ? "ok" : rc === 124 ? "timeout" : "fail";
        if (base === "ok" && bok === "") throw new Die(`the check passes now, before the work, so it proves nothing about ${stream}. Give a check that fails now and passes when the work is done (best: one that runs the tests or the app). The state is true already and you only track it: add --baseline-ok "<why>".`);
      }
    }
    // the check above can take minutes, so it runs with no lock; what the ledger says is read again under it
    const free = await d.holdLedger.run({ input: m });
    try {
      await refresh?.();
      cur = look();
      d.append.run({ input: { file: f, line: {
        t: t.iso(clock.currentTimeMillis()), by: d.actor.run(), stream, kind, text: txt, ...(chk !== "" ? { check: chk } : {}), ...(leg !== "" ? { leg } : {}),
        ...(base !== "" ? { proof: pk, baseline: base } : offline !== "" ? { proof: pk } : {}), ...(bok !== "" ? { baseline_why: bok } : {}), ...opening,
      } } });
    } finally { await free(); }
    const tail = offline !== "" ? ` (check: ${pk}, ${offline})` : base === "" ? "" : base === "todo" ? " (check: todo, a step you do)" : base === "ok" ? ` (check: ${pk}, passes now, baseline ok: ${bok})`
      : base === "timeout" ? ` (check: ${pk}, timed out now, so it is not sure it fails first)` : ` (check: ${pk}, fails first: yes)`;
    d.host.get().out(`ledger ${m.p}/${m.s}: ${kind} ${stream}${tail}\n`);
    if (kind === "close" && stream !== "-") {
      const run = chk !== "" ? chk : cur;
      if (run !== "" && !run.startsWith("tool:")) {
        const at = shippingCount(d.readLedger.run({ input: f }));
        const k = d.pkind.run({ input: run }), r = await d.runCheck.run({ input: { m, stream, cmd: run, pk: k } });
        if (r.notRun) { d.host.get().out(`check at close [${k}]: ${r.notRun}. No result is written${r.refused ? "" : `: run it when the host is back (mission ledger ${m.p}/${m.s} --verify)`}.\n`); return; }
        const nl = await d.addResult.run({ input: { m, stream, cmd: run, pk: k, when: "close", at, r } });
        d.host.get().out(`check at close [${k}]: ${r.rc === 0 ? "ok" : r.rc === 124 ? "timeout" : "fail"}${r.rc === 0 ? "" : ". The work is not proven done. Not expected: open the stream again."}\n`);
        if (nl !== "") d.host.get().out(nl + "\n");
      }
    }
  },
});

/** ledger <project/slug> [--verify] [--all] */
export const cmdLedger = operation({
  label: "cmd.ledger",
  depends: { host: host.required, text, split, lfile, hasData, readLedger, lstate, ledgerShow, scope, gate, pkind, runCheck, addResult, holdLedger },
  run: async (d, { input: a }: { input: string[] }): Promise<void> => {
    const t = d.text, h = d.host.get(), m = d.split.run({ input: a[0] });
    let verify = false, all = false;
    for (const x of a.slice(1)) { if (x === "--verify") verify = true; else if (x === "--all") all = true; else throw new Die(`unknown: ${x}`); }
    const f = d.lfile.run({ input: m });
    if (!d.hasData.run({ input: f })) { h.say(`no ledger for ${m.p}/${m.s} yet (${f})`); return; }
    h.say(`ledger ${m.p}/${m.s}, open streams:`);
    for (const l of d.ledgerShow.run({ input: m }) ?? []) h.say(l);
    if (verify) {
      h.say(""); h.say("checks:");
      let mayWrite = true;
      // a caller below the lead runs the checks and writes no result; an agent's shell is sent to the mission tool
      try { d.scope.run({ input: m }); d.gate.run({ input: { m, a: { cmd: "ledger", state: "--verify" } } }); } catch (e) { if (e instanceof Die && e.message.startsWith("an agent's shell")) throw e; mayWrite = false; }
      // the open streams, and the dw.<n> streams closed too: a Done-when item stays proven only while its check passes
      const snapshot = d.readLedger.run({ input: f }), at = shippingCount(snapshot);
      for (const x of d.lstate.run({ input: snapshot }).filter((x) => (x.open || DW.test(x.stream)) && x.check !== "")) {
        // every check runs as written, as open and close run it (the human, 12-15: the bash CLI passed it through jq @tsv
        // and "read -r", which doubled a backslash, so a check that passed at close failed at verify)
        const dwx = DW.test(x.stream), chk = x.check;
        if (chk.startsWith("tool:")) { h.say(`  ${x.stream}${x.open ? "" : " (closed)"}: DO ${chk.startsWith("tool: ") ? chk.slice(6) : chk}`); continue; }
        const stale = changedCheck(d.readLedger.run({ input: f }), snapshot.length, x.stream);
        if (stale) { h.say("  " + stale); continue; }
        const opening = checkOpening(snapshot, x.stream);
        const pk = d.pkind.run({ input: chk }), r = await d.runCheck.run({ input: { m, stream: x.stream, cmd: chk, pk, opening, closedDw: !x.open && dwx } });
        if (r.notRun) { h.say(`  ${x.stream}${x.open ? "" : " (closed)"}: ${r.notRun} [${pk}]`); continue; }
        let nl = "";
        if (mayWrite) {
          const free = await d.holdLedger.run({ input: m });
          try {
            const changed = changedCheck(d.readLedger.run({ input: f }), snapshot.length, x.stream);
            if (changed) { h.say("  " + changed); continue; }
            nl = await d.addResult.run({ input: { m, stream: x.stream, cmd: chk, pk, when: "verify", at, r } });
          } finally { await free(); }
        }
        h.say(`  ${x.stream}${x.open ? "" : " (closed)"}: ${r.rc === 0 ? "ok" : r.rc === 124 ? "TIMEOUT" : `FAIL(${r.rc})`} [${pk}] ${t.cutChars(t.lastLine(r.out), 160)}`);
        if (nl !== "") h.say(`    ${nl}`);
        if (dwx && !mayWrite) h.say(`    not written: this ledger is not yours, so the review of ${m.p}/${m.s} keeps its last result`);
      }
      const open = d.lstate.run({ input: d.readLedger.run({ input: f }) }).filter((x) => x.open);
      const kinds = t.groupBy(open.filter((x) => x.check !== "").map((x) => x.proof), (x) => x).map((g) => `${g.length} ${g[0] ?? ""}`).join(", ");
      if (kinds !== "") h.say(`proof: ${kinds}`);
      if (open.some((x) => x.proof === "proxy")) h.say("A proxy check shows that a file or a word exists, not that the work runs. Prefer a check that runs the tests or the app.");
    }
    if (all) {
      h.say(""); h.say("closed (last 10):");
      for (const x of d.lstate.run({ input: d.readLedger.run({ input: f }) }).filter((x) => !x.open).slice(0, 10)) h.say(`- ${x.stream} closed ${t.S(t.sl(x.at, 5, 16))} by ${t.S(x.by)}: ${t.S(x.last)}`);
    }
  },
});

/** A stream that proves item n of Done when: dw.<n>, n from 1. */
const DW = /^dw\.[1-9]\d*$/;
/** A handoff that holds the mission page itself (mediator-2: the first message puts the page at its top). */
const INLINE = /^## (?:Done when|Each round)\b/m;

/** The mission page: the handoff file itself when it holds the page (a "## Done when" or "## Each round" heading), else
 *  the page it names ("Mission page: `docs/missions/x.md`"); its text ("" when it cannot be read) and the first line of
 *  each item of its Done when, cut to 110 signs. */
export const missionPage = operation({
  label: "ledger.missionPage",
  depends: { host: host.required, text },
  run: (d, { input: m }: Operation.Ctx<Mission>): { path: string; text: string; items: string[] } => {
    const h = d.host.get(), t = d.text;
    const hf = `docs/handoff/${m.s}.md`, ho = h.read(`${m.hd}/${hf}`) ?? "";
    const own = m.hd !== "" && INLINE.test(ho), hit = own ? null : /Mission page: `([^`\n]*)`/.exec(ho);
    // a page in the checkout only: a path from the root of it, none that leaves it (the handoff file is a lead's text)
    const raw = hit?.[1] ?? "", norm = posix.normalize(raw), inside = raw !== "" && !raw.startsWith("/") && norm !== ".." && !norm.startsWith("../");
    const path = own ? hf : inside ? raw : "", text = own ? ho : path !== "" && m.hd !== "" ? (h.read(`${m.hd}/${path}`) ?? "") : "";
    const sec = (text.split(/^## Done when[^\n]*$/m)[1] ?? "").split(/^## /m)[0] ?? "";
    // the list items at the start of a line (- * 1. 1)), none in a fenced block
    const body = sec.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "");
    const items = [...body.matchAll(/^(?:[-*] |\d+[.)] )(.*)$/gm)].filter((x) => !/^[-*_\s]*$/.test(x[1] ?? "")).map((x) => t.cut(t.txt(x[1] ?? ""), 110));
    return { path, text, items };
  },
});

/** leg <project/slug> <leg> done|now|next|ask|cut "<what>" [--after <leg>] [--waits <leg>[,<leg>]] [--under <leg>] */
export const cmdLeg = operation({
  label: "cmd.leg",
  depends: { host: host.required, text, split, lfile, readLedger, legs, legSpan, lstate, proven, scope, gate, append, actor, caller, cfg, missionPage, landed },
  run: async (d, { input: a, clock }: Operation.Ctx<string[]>): Promise<void> => {
    const t = d.text, m = d.split.run({ input: a[0] });
    const id = a[1], state = a[2];
    if (id === undefined) throw new Die("give <leg>, such as p6");
    if (state === undefined) throw new Die("give done, now, next, ask or cut");
    let txt = a[3] ?? "", after = "", waits: string | undefined, under: string | undefined;
    if (!/^[a-z0-9][a-z0-9._-]{0,23}$/.test(id)) throw new Die("leg name: a-z 0-9 . _ - (such as p6, slice-6, s1)");
    if (!/^(done|now|next|ask|cut)$/.test(state)) throw new Die("state: done (shipped), now (in work), next (not started), ask (waits on the human) or cut (off the road)");
    const rest = a.slice(4);
    for (let i = 0; i < rest.length; i += 2) {
      if (rest[i] !== "--after" && rest[i] !== "--waits" && rest[i] !== "--under") throw new Die(`unknown: ${rest[i]}`);
      const v = rest[i + 1];
      if (rest[i] === "--waits") { if (v === undefined) throw new Die("give the legs it waits on (a,b; \"\" to clear)"); waits = v; continue; }
      if (rest[i] === "--under") { if (v === undefined) throw new Die("give the leg it is under (\"\" to take it out)"); under = v; continue; }
      if (!v) throw new Die("give the leg");
      after = v;
    }
    const f = d.lfile.run({ input: m }), lines = d.readLedger.run({ input: f }), all = d.legs.run({ input: lines });
    if (txt === "") txt = keptText(lines, id, state, all.filter((l) => l.leg === id).map((l) => t.S(l.text)).join("\n").replace(/\n+$/, ""));
    if (txt === "") throw new Die("give the text: what this leg is, short");
    if (after !== "" && !all.some((l) => l.leg === after)) throw new Die(`no leg ${after} on the road`);
    // waits (depth, 12-14, as beads' blocks): any legs on the road, never the leg itself, and no cycle
    const wn = waits === undefined ? [] : t.unique(waits.split(",").map((x) => x.trim()).filter((x) => x !== ""));
    if (waits !== undefined) waits = wn.join(",");
    if (wn.includes(id)) throw new Die("a leg cannot wait on itself");
    const nw0 = wn.find((x) => !all.some((l) => l.leg === x && l.state !== "cut"));
    if (nw0 !== undefined) throw new Die(`no leg ${nw0} on the road`);
    if (wn.length > 0) {
      const on = new Map(all.filter((l) => l.state !== "cut").map((l) => [l.leg, l.waits]));
      on.set(id, wn);
      // a path from a leg it waits on back to it: the shortest, breadth first
      const from = new Map<string, string>(wn.map((x) => [x, id])), todo = [...wn];
      while (todo.length > 0 && !from.has(id + "\n")) {
        const x = todo.shift() ?? "";
        for (const y of on.get(x) ?? []) {
          if (y === id) { from.set(id + "\n", x); break; }
          if (!from.has(y)) { from.set(y, x); todo.push(y); }
        }
      }
      // from.get(y) = the leg that waits on y on the way; the cycle reads from id forward
      const back = from.get(id + "\n");
      if (back !== undefined) {
        const path = [back];
        for (let x = from.get(back); x !== undefined && x !== id; x = from.get(x)) path.unshift(x);
        throw new Die(`a cycle: ${[id, ...path, id].join(" waits on ")}`);
      }
    }
    // depth 1 (depth, 12-14): a leg goes under a leg on the trunk, and a leg with legs under it stays on the trunk
    const kids = all.filter((l) => l.under === id && l.state !== "cut").map((l) => l.leg);
    if (under !== undefined && under !== "") {
      const p = all.find((l) => l.leg === under && l.state !== "cut");
      if (under === id) throw new Die("a leg cannot be under itself");
      if (!p) throw new Die(`no leg ${under} on the road`);
      if (p.under != null && all.some((l) => l.leg === p.under && l.state !== "cut")) throw new Die(`depth is 1: ${under} is under ${p.under}. Put ${id} under ${p.under}: --under ${p.under}`);
      if (kids.length > 0) throw new Die(`depth is 1: ${kids.join(", ")} ${kids.length === 1 ? "is" : "are"} under ${id}, so ${id} stays on the trunk. Take them out first: --under ""`);
    }
    if (state === "cut" && kids.length > 0) throw new Die(`${kids.join(", ")} ${kids.length === 1 ? "is" : "are"} under ${id}: cut ${kids.length === 1 ? "it" : "them"} or take ${kids.length === 1 ? "it" : "them"} out first (--under "")`);
    // --after orders legs on one branch: the trunk, or the legs under one leg
    if (after !== "") {
      const me = all.find((l) => l.leg === id), mine = under !== undefined ? (under === "" ? null : under) : (me?.under ?? null), theirs = all.find((l) => l.leg === after)?.under ?? null;
      if (mine !== theirs) throw new Die(`--after orders legs on one branch: ${after} is ${theirs === null ? "on the trunk" : `under ${theirs}`}, ${id} ${mine === null ? "is on the trunk" : `goes under ${mine}`}`);
    }
    d.scope.run({ input: m });
    // a leg that is not on the road yet is added: the lead's (roles.md), whatever its state
    const act = { cmd: "leg", state, leg: id, text: a[3] ?? "", flags: [...(all.some((l) => l.leg === id) ? [] : ["add"]), ...(after !== "" ? ["--after"] : []), ...(waits !== undefined ? ["--waits"] : []), ...(under !== undefined ? ["--under"] : [])] };
    const line = { t: t.iso(clock.currentTimeMillis()), by: d.actor.run(), kind: "leg", leg: id, state, text: txt, ...(after !== "" ? { after } : {}), ...(waits !== undefined ? { waits } : {}), ...(under !== undefined ? { under } : {}) };
    // All road edits share the take lock. A cut, assignment or correction invalidates a waiting writer.
    d.gate.run({ input: { m, a: act } });
    d.host.get().mkdir(posix.dirname(f));
    const free = await d.host.get().flock(`${f}.road.lock`, 20);
    if (free === "busy") throw new Die(`another take of a leg of ${m.p}/${m.s} runs now. Try again.`);
    let notice = "";
    try {
      await d.host.get().refreshDoer?.();
      const role = d.gate.run({ input: { m, a: act } }).role;
      const current = d.readLedger.run({ input: f });
      if (current.length !== lines.length) throw new Die("the leg changed while waiting. Read the road and try again.");
      const review = await reviewTarget(d.landed.git, m.dir, role, txt, () => !!d.host.get().farLeadOf?.(`${m.p}/${m.s}`), d.caller.farDoer);
      const { target } = review;
      notice = review.notice;
      const changes = transition(current, all, line, role, d.caller.agentId, work =>
        d.proven.run({ input: { st: d.lstate.run({ input: work }).filter(x => !x.open), leg: id } }), why => { throw new Die(why); }, d.cfg.mediator === "on", target);
      d.append.run({ input: { file: f, line, changes } });
    } finally { await free(); }
    d.host.get().out(`road ${m.p}/${m.s}: ${id} ${state}${under ? `, under ${under}` : ""}\n`);
    if (notice) d.host.get().say(notice);
    // a leg that goes now: its 2 newest notes of this life, so the lead starts from what it learned (note-kinds, 12-04)
    if (state === "now") {
      const ns = d.legSpan.run({ input: { lines: [...lines, line], leg: id } }).notes;
      if (ns.length > 0) d.host.get().out([`notes on ${id} (${ns.length}, newest first${ns.length > 2 ? `; all: mission leg show ${m.p}/${m.s} ${id}` : ""}):`,
        ...ns.slice(-2).reverse().map((l) => `  ${t.stamp(t.S(l.t))} ${t.oneLine(t.txt(l.text), 200)}`)].join("\n") + "\n");
    }
    // a leg that starts while the ask it waits on is open: the last responsible moment to ask again (leg six, 12-08)
    if (state === "now") {
      const me = d.legs.run({ input: [...lines, line] }).find((l) => l.leg === id), ws = all.filter((l) => me?.waits.includes(l.leg));
      for (const ak of ws.filter((l) => l.state === "ask")) {
        const a = t.askedAgo(ak.since, clock.currentTimeMillis());
        d.host.get().out(`${id} waits on ${ak.leg} (ask${a === "" ? "" : `, asked ${a} ago`}): recheck the current ask with mission card. Doers route blockers through the lead. The question:\n  ${t.oneLine(t.txt(ak.text), 400)}\n`);
      }
      // a leg that starts while a leg it waits on is not done (depth, 12-14): say so, once
      const open = ws.filter((l) => l.state === "now" || l.state === "next");
      if (open.length > 0) d.host.get().out(`${id} waits on ${open.map((l) => `${l.leg} (${l.state})`).join(", ")}: not done yet. Start it only if that is right; else: mission leg ${m.p}/${m.s} ${id} next\n`);
    }
    // with the done line, so a done right after a cut starts a new life (whose notes are none)
    if (state === "done" && d.legSpan.run({ input: { lines: [...lines, line], leg: id } }).sinceNow === 0) d.host.get().out(DONE_HINT.replace(/KEY|LEG/g, (w) => (w === "KEY" ? `${m.p}/${m.s}` : id)));
    // a parent done while legs under it are not (depth, 12-14): one hint, never a refusal
    const open2 = all.filter((l) => l.under === id && l.leg !== id && l.state !== "done" && l.state !== "cut");
    if (state === "done" && open2.length > 0) d.host.get().out(`hint: ${open2.map((l) => `${l.leg} (${l.state})`).join(", ")} under ${id} ${open2.length === 1 ? "is" : "are"} not done; the road shows ${id} done with ${all.filter((l) => l.under === id && l.state === "done").length} of ${all.filter((l) => l.under === id && l.state !== "cut").length}\n`);
    // the road is at its end: back to the mission page (the Done-when review)
    // only a leg that was on the road goes done here: a leg written as done when it is added (a road written after the
    // work) asks for no review at each line
    const open = d.legs.run({ input: [...lines, line] }).filter((l) => l.state === "now" || l.state === "next" || l.state === "ask");
    const was = all.find((l) => l.leg === id)?.state ?? "";
    if (((state === "done" && was !== "" && was !== "done" && open.length === 0) || (state === "now" && id === "end")) && m.s !== "reporter") {
      const pg = d.missionPage.run({ input: m }), key = `${m.p}/${m.s}`, h = d.host.get();
      // a long run (its ledger says "run: long") whose page holds "## Each round": a round is done, not the mission
      const long = lines.some((l) => l.kind === "step" && l.stream === "-" && l.text === "run: long");
      if (long && state === "done" && /^## Each round\b/m.test(pg.text)) {
        h.out(`the round is done: report it, then start the next round as ## Each round in ${pg.path} says\n`);
      } else if (pg.items.length === 0) {
        const why = pg.path === "" ? `docs/handoff/${m.s}.md names no mission page (a line: Mission page: \`docs/missions/${m.s}.md\`)`
          : pg.text === "" ? `${pg.path} cannot be read` : `${pg.path} has no items under ## Done when`;
        h.out(`the road is at its end, but there is no Done when to review: ${why}. Write it, then: mission leg ${key} end now\n`);
      } else {
        h.out(REVIEW_HINT.replace(/KEY|PAGE/g, (w) => (w === "KEY" ? key : pg.path)));
        // each item with the last result of its stream dw.<n>: what code says, before anyone judges
        const all2 = [...lines, line], dw = new Map(d.lstate.run({ input: all2 }).filter((x) => DW.test(x.stream)).map((x) => [Number(x.stream.slice(3)), x]));
        const said = (s: string): string => t.S(t.last(lines.filter((l) => l.stream === s && l.kind === "open"))?.text ?? "");
        const mark = (n: number): string => {
          const x = dw.get(n);
          if (!x) return `·  no stream dw.${n}`;
          const at = `${t.stamp(x.res_at)}${x.open ? "" : ", closed"}`;
          if (x.check === "") return `·  dw.${n} has no check`;
          if (x.proof === "todo") return `·  dw.${n} is a step you do (tool:): no run proves it`;
          if (x.res === "") return `·  dw.${n} not run since its check was set: --verify`;
          if (x.res === "ok" && x.res_proof === "behavior") return `✔  dw.${n} ok ${x.res_proof} ${at}`;
          if (x.res === "ok") return `✔? dw.${n} ok ${x.res_proof} ${at}: ${x.res_proof === "unlanded" ? "the work was not on origin/main yet" : `${x.res_proof === "fact" ? "git state" : "a file or a word exists"}, not a run of the tests or the app`}`;
          return `✖  dw.${n} ${x.res} ${at}`;
        };
        // an item and its stream by their words, not only by place (Fable 12-08): the same text first, then the most words
        // shared both ways (more than half of each side's words), the place breaking a tie. An item with no words to
        // compare (CI ok) keeps its place. A stream that names another item does not count for this one.
        const STOP = new Set(["the", "and", "for", "with", "are", "its", "that", "this", "from", "has", "have", "not", "all", "any", "one", "can", "when", "into", "each",
          "should", "must", "does", "then", "there", "will", "was", "were", "been", "also", "only", "just", "more", "than", "them", "they", "our", "your", "you"]);
        const n = pg.items.length, NONWORD = /[^\p{L}\p{N}]+/gu;
        const words = (s: string): string[] => [...new Set(s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [])].filter((w) => !STOP.has(w));
        const score = (item: string, i: number, k: number): number => {
          const s = said(`dw.${k}`), place = k === i + 1 ? 0.001 : 0;
          const ni = item.toLowerCase().replace(NONWORD, " ").trim();
          if (ni !== "" && ni === s.toLowerCase().replace(NONWORD, " ").trim()) return 2 + place;
          const wi = words(item), ws = words(s);
          if (wi.length === 0 || ws.length === 0) return place > 0 ? place : 0;
          const both = wi.filter((x) => ws.includes(x)).length;
          return both * 2 > wi.length && both * 2 > ws.length ? both / new Set([...wi, ...ws]).size + place : 0;
        };
        const pairs = pg.items.flatMap((x, i) => [...dw.keys()].map((k) => ({ i, k, s: score(x, i, k) }))).filter((p) => p.s > 0).sort((a, b) => b.s - a.s || a.i - b.i);
        const of: (number | undefined)[] = pg.items.map(() => undefined), used = new Set<number>();
        for (const p of pairs) if (of[p.i] === undefined && !used.has(p.k)) { of[p.i] = p.k; used.add(p.k); }
        const ok = of.filter((k) => k !== undefined && dw.get(k)?.res === "ok" && dw.get(k)?.res_proof === "behavior").length;  // as proven on the road
        const row = (x: string, i: number): string[] => {
          const k = of[i], at = `  ${i + 1}. ${t.cut(x, 70)}  `;
          if (k === undefined) return dw.has(i + 1) ? [`${at}?  dw.${i + 1} names another item: close it and open it again with this item's words (the check can stay)`, `       dw.${i + 1}: ${t.oneLine(t.txt(said(`dw.${i + 1}`)), 70)}`] : [`${at}${mark(i + 1)}`];
          return [`${at}${mark(k)}${k === i + 1 ? "" : ` (the item moved: its stream is dw.${k})`}`, `       dw.${k}: ${t.oneLine(t.txt(said(`dw.${k}`)), 70)}`];
        };
        // the stream's own words under its item
        const rows = pg.items.slice(0, 20).flatMap(row);
        const stray = [...dw.keys()].filter((k) => !used.has(k) && (k > n || of[k - 1] !== undefined)).sort((a, b) => a - b).map((k) => `dw.${k}`);
        h.out([`Done when: ${ok} of ${n} items proven by a check that runs the tests or the app`, ...rows, ...(n > 20 ? [`  … ${n - 20} more`] : []),
          ...(stray.length > 0 ? [`  ${stray.join(", ")}: matches no item on the page (it has ${n}): renumbered?`] : [])].join("\n") + "\n");
        h.out(REVIEW_END.replaceAll("KEY", key));
      }
    }
  },
});

/** note <project/slug> <leg> "<text>": a fact the next session needs (a fact, a file path, a commit, what an image or a
 *  binary shows), kept on a leg of the road. A ledger line with no stream: stream and road readers pass over it. */
export const cmdNote = operation({
  label: "cmd.note",
  depends: { host: host.required, text, split, lfile, readLedger, legs, scope, gate, append, actor, caller },
  run: async (d, { input: a, clock }: Operation.Ctx<string[]>): Promise<void> => {
    const t = d.text, m = d.split.run({ input: a[0] });
    const id = a[1], txt = a[2] ?? "";
    if (id === undefined) throw new Die("give <leg>, such as p6");
    if (txt.replace(/[\s\p{Cf}]/gu, "") === "") throw new Die("give the note: a fact, a file path, a commit, or what an image or a binary shows");
    if (a.length > 3) throw new Die(`unknown: ${a[3]}`);
    if ([...txt].length > NOTE_MAX) throw new Die(`a note is at most ${NOTE_MAX} signs: put long output in a file and note its path`);
    d.scope.run({ input: m });
    const f = d.lfile.run({ input: m });
    if (!d.host.get().exists(f)) throw new Die(`no leg ${id} on the road`);
    const free = await d.host.get().flock(`${f}.road.lock`, 20);
    if (free === "busy") throw new Die("the road is busy. Try again.");
    try {
      await d.host.get().refreshDoer?.();
      const role = d.gate.run({ input: { m, a: { cmd: "note", leg: id } } }).role;
      const lines = d.readLedger.run({ input: f });
      const g = d.legs.run({ input: lines }).find((l) => l.leg === id);
      if (!g) throw new Die(`no leg ${id} on the road`);
      if (g.state === "cut") throw new Die(`leg ${id} is cut: put the note on a leg of the road`);
      const line = { t: t.iso(clock.currentTimeMillis()), by: d.actor.run(), kind: "note", leg: id, text: txt };
      const changes = transition(lines, d.legs.run({ input: lines }), line, role, d.caller.agentId, () => false, why => { throw new Die(why); });
      d.append.run({ input: { file: f, line, changes } });
      const n = lines.filter((l) => l.kind === "note" && l.leg === id).length + 1;
      d.host.get().out(`note ${m.p}/${m.s}: ${id} (${n} ${n === 1 ? "note" : "notes"})\n`);
      const changed = missionChanged(txt);
      if ((role === "lead" || role === "human") && !changed && /^decided: mission changed/i.test(txt))
        d.host.get().say("Saved as a note. No legs reopened. To change the goal, use decided: mission changed: <new goal>");
      const reset = changed ? changes.filter(l => l.kind === "leg" && l.review === "recheck").length : 0;
      if (reset) d.host.get().say(`Mission changed: ${reset} done legs go back for a recheck.`);
    } finally { await free(); }
  },
});

/** The most signs one note may have; the leg card holds about 8000. */
export const NOTE_MAX = 1000;

const MARK: Record<string, string> = { now: "▶ ", next: "○ ", ask: "? " };
// jq (Oniguruma): its word boundary knows letters that are not ASCII, and $ is also the place before a last newline
const WORD = /(?<![\p{L}\p{N}_])(by|from) the (human|person)(,|:|(?=\n?$)| [0-9(]| on | in )|(?<![\p{L}\p{N}_])(the )?(human|person)( [0-9]|,|:| (picked|agreed|accepted|closed|said|chose|answered|decided)(?![\p{L}\p{N}_]))/iu;

/** A done leg that is the human's word: an ask leg, or a text that says the human decided. */
export const humanWord = operation({
  label: "ledger.humanWord",
  depends: { text },
  run: ({ text: t }, { input: g }: { input: Leg }): boolean => /^ask([-.]|$)/.test(g.leg) || WORD.test(t.txt(g.text)),
});

/** The leg an open stream belongs to: its --leg, its name, its word.leg form, or the leg that is now. */
export const homeOf = operation({
  label: "ledger.homeOf",
  depends: { legOf },
  run: ({ legOf }, { input }: { input: { x: StreamState; R: readonly Leg[]; cur: string } }): string => {
    const { x, R, cur } = input;
    if (x.leg !== "" && R.some((l) => l.leg === x.leg)) return x.leg;
    return R.find((l) => legOf.run({ input: { stream: x.stream, leg: l.leg, by: "name" } }))?.leg
      ?? R.find((l) => legOf.run({ input: { stream: x.stream, leg: l.leg, by: "word" } }))?.leg ?? cur;
  },
});

/** The road as text. all: the legs from the start to Done when, and the open streams on each leg. Else the short road (the human, 12-25):
 *  the asks, what is now, the last 3 done, and a count for the rest (shared/road-short.ts). */
export const roadLines = operation({
  label: "ledger.road",
  depends: { cfg, accountWait, crewOut, host: host.required, text, lfile, readLedger, legs, lstate, homeOf, proven, humanWord, names },
  run: (d, { input, clock }: Operation.Ctx<{ m: Mission; all: boolean; lines?: Line[] }>): string[] => {
    const t = d.text, { m, all } = input;
    const lines = input.lines ?? d.readLedger.run({ input: d.lfile.run({ input: m }) }), every = d.legs.run({ input: lines }), R = every.filter((l) => l.state !== "cut");
    if (every.length === 0) return [`no road for ${m.p}/${m.s} yet. Write it, from the start to the end: mission leg ${m.p}/${m.s} <leg> done|now|next|ask "<what>"`];
    const st = d.lstate.run({ input: lines }), O = st.filter((x) => x.open), cur = R.find((l) => l.state === "now")?.leg ?? "";
    const homes = new Map(O.map((x) => [x.stream, d.homeOf.run({ input: { x, R, cur } })]));
    const pv = new Set(R.filter((l) => l.state === "done" && d.proven.run({ input: { st, leg: l.leg } })).map((l) => l.leg));
    const hw = new Set(R.filter((l) => l.state === "done" && !pv.has(l.leg) && d.humanWord.run({ input: l })).map((l) => l.leg));
    // depth (12-14): the leg each leg is under on this road (a leg on the trunk, as in legs), and the legs under each
    const par = new Map(R.filter((g) => g.under != null && R.some((p) => p.leg === g.under && (p.under == null || !R.some((q) => q.leg === p.under)))).map((g) => [g.leg, t.S(g.under)]));
    const kids = new Map<string, Leg[]>();
    for (const g of R) { const p = par.get(g.leg); if (p !== undefined) kids.set(p, [...(kids.get(p) ?? []), g]); }
    // a long run (new-new): its ledger says "run: long". Its road ends in its rounds, not Done when
    const long = lines.some((l) => l.kind === "step" && l.stream === "-" && l.text === "run: long");
    const w = Math.min(20, Math.max(6, ...R.map((l) => t.clen(l.leg) + (par.has(l.leg) ? 2 : 0)))), ind = " ".repeat(6 + w), indK = "  │" + " ".repeat(3 + w);
    const plain = every.map((l) => ({ ...l, text: t.txt(l.text) }));
    const step = (x: StreamState): string => `· ${t.pad(x.stream, 12)} ${t.pad(t.cut(t.txt(x.last), 40), 41)} [${x.check === "" ? "no check" : x.proof === "todo" ? "todo" : x.res !== "" ? `${x.res} ${x.proof}` : `${x.proof}, not run`}]`;
    const ps = `${m.p}/${m.s}`;
    // the name people see (names.json as main checked it, rename), with the key after it
    const shown = shownOf(d.names, ps);
    const shownHead = shown === ps ? ps : `${shown} (${ps})`;
    // how long an ask has waited, from when the leg became ask (leg six, 12-08)
    const asked = (g: Leg): string => { const a = t.askedAgo(g.since, clock.currentTimeMillis()); return a === "" ? "" : ` · asked ${a} ago`; };
    const ho = d.host.get().read(`${m.hd}/docs/handoff/${m.s}.md`) ?? "", hit = /Mission page: `([^`\n]*)`/.exec(ho);
    const mp = INLINE.test(ho) ? `docs/handoff/${m.s}.md` : hit?.[1] ? hit[1] : "the mission page";
    const out: string[] = [
      `${shownHead} · road · ${t.mdhm(clock.currentTimeMillis())} UTC`,
      countLine(plain, { long, proven: pv, word: hw }),
      ...d.crewOut.run({ input: m }),
      "",
    ];
    const wait = d.accountWait.run({ input: { raw: d.host.get().read(`${d.cfg.ledgerDir}/.account-waits.json`), key: ps } });
    if (wait) out.push(wait, "");
    const [toolless = null, ...tokens] = [MISSING_FILE, ".lead-tokens.json", ".doer-tokens.json"].map((f) => d.host.get().read(`${d.cfg.ledgerDir}/${f}`));
    const tools = missingLines(toolless, tokens, ps);
    if (tools.length > 0) out.push(...tools, "");
    const short = all ? null : shortRoad(plain, O.map((x) => ({ stream: x.stream, home: homes.get(x.stream) ?? "", line: step(x) })),
      { key: ps, proven: pv, word: hw, asked: (since) => { const a = t.askedAgo(since, clock.currentTimeMillis()); return a === "" ? "" : ` · asked ${a} ago`; } }, { clen: t.clen, cut: t.cut, pad: t.pad, wrap: t.wrapWords });
    if (short !== null) out.push(...short.lines);
    for (const g of short === null ? R : []) {
      const mark = g.state === "done" ? (pv.has(g.leg) ? "✔ " : d.humanWord.run({ input: g }) ? "✔☺" : "✔?") : t.S(MARK[g.state] ?? null);
      // a leg under a leg runs on the rail (│), its name 2 signs shorter so its text stays in the column
      const up = par.get(g.leg), ks = kids.get(g.leg) ?? [], at = up === undefined ? ind : indK, nw = up === undefined ? w : w - 2;
      // a leg that waits on legs that are not done (an ask: as before, under the ask) is blocked (depth, 12-14)
      const bl = g.state === "done" ? [] : g.waits.filter((x) => R.some((l) => l.leg === x && (l.state === "now" || l.state === "next")));
      const tl = (ks.length === 0 ? "" : ` · ${ks.filter((k) => k.state === "done").length} of ${ks.length}`) + (bl.length === 0 ? "" : ` · ${t.cut(`⊘ waits on ${bl.join(", ")}`, 28)}`);
      out.push(`${up === undefined ? "  " : "  │ "}${mark} ${t.pad(t.cut(g.leg, nw), nw)} `
        + (g.state === "ask" ? "◀ waits on you" + asked(g) + tl : g.state === "now" ? t.pad(t.cut(t.txt(g.text), Math.max(8, 60 - w - t.clen(tl))) + tl, 61 - w) + "◀ now" : t.cut(t.txt(g.text), Math.max(8, 76 - w - t.clen(tl))) + tl));
      if (g.state === "ask") {
        // the words in lines of at most 78 - w signs
        const wrapped = [""];
        for (const x of t.txt(g.text).split(" ").filter((y) => y !== "")) {
          const l = wrapped[wrapped.length - 1] ?? "";
          if (t.clen(l) === 0) wrapped[wrapped.length - 1] = x;
          else if (t.clen(l) + 1 + t.clen(x) > 78 - w) wrapped.push(x);
          else wrapped[wrapped.length - 1] = l + " " + x;
        }
        for (const l of wrapped.filter((y) => y !== "")) out.push(at + l);
        // the legs its answer moves (--waits; leg six, 12-08)
        const sh = R.filter((l) => l.waits.includes(g.leg) && l.state !== "done");
        if (sh.length > 0) for (const l of t.wrapWords(`shapes: ${sh.map((x) => `${x.leg} (${x.state})`).join(", ")}`, 78 - w)) out.push(at + l);
      }
      // what a leg that is not done yet holds (depth, 12-14, as beads' blocks)
      const hb = g.state === "now" || g.state === "next" ? R.filter((l) => l.waits.includes(g.leg) && l.state !== "done") : [];
      if (hb.length > 0) for (const l of t.wrapWords(`blocks: ${hb.map((x) => `${x.leg} (${x.state})`).join(", ")}`, 78 - w)) out.push(at + l);
      for (const x of O) {
        if (homes.get(x.stream) === g.leg) out.push(at + step(x));
      }
      // the branch forks under its parent and merges after its last leg (git log --graph, as tig draws it)
      if (ks.length > 0) out.push("  ├─╮");
      const sib = up === undefined ? [] : kids.get(up) ?? [];
      if (sib.length > 0 && sib[sib.length - 1]?.leg === g.leg) out.push("  ├─╯");
    }
    const we = short?.width ?? w;
    out.push(long ? `  ◎  ${t.pad("rounds", we)} Long run: round after round, in ${mp}` : `  ◎  ${t.pad("end", we)} Done when, in ${mp}`);
    if (R.some((l) => l.state === "done")) out.push("  ✔ = a run passed · ✔? = done, no run proves it · ✔☺ = the human's word");
    const lost = O.filter((x) => homes.get(x.stream) === "").map((x) => x.stream);
    if (lost.length > 0) out.push("", `open, on no leg: ${lost.join(", ")}`);
    return out;
  },
});

/** "7/12 ▶p3,p4": the road in one word, for status. */
export const roadShort = operation({
  label: "ledger.roadShort",
  run: (_, { input }: { input: readonly Leg[] }): string => {
    const R = input.filter((l) => l.state !== "cut");
    if (R.length === 0) return "-";
    const now = R.filter((l) => l.state === "now").map((l) => l.leg).join(",");
    return `${R.filter((l) => l.state === "done").length}/${R.length} ▶${now === "" ? "-" : now}`;
  },
});

/** The most tokens of a leg card, counted rough: 4 ASCII signs or 1 other sign make a token. The notes fill what the
 *  rest leaves, the newest first; then the streams give way. */
export const CARD_MAX = 2000;

/** leg show <project/slug> <leg> [--all]: the leg card, what a fresh session needs to do the leg: its goal, state, notes and
 *  streams with their checks. It only reads. */
export const cmdLegShow = operation({
  label: "cmd.legShow",
  depends: { host: host.required, text, split, lfile, readLedger, legs, lstate, homeOf, legOf, legSpan },
  run: (d, { input: argv }: Operation.Ctx<string[]>): void => {
    const all = argv.includes("--all"), a = argv.filter((x) => x !== "--all");
    const t = d.text, m = d.split.run({ input: a[0] });
    if (a.length > 2) throw new Die(`unknown: ${a[2]}`);
    const ps = `${m.p}/${m.s}`, lines = d.readLedger.run({ input: d.lfile.run({ input: m }) });
    const every = d.legs.run({ input: lines });
    // no leg named: the now leg (the compact hook shows it, so a lead gets its notes back by itself); of several, the one
    // that went now last, by line order
    const nows = new Set(every.filter((l) => l.state === "now").map((l) => l.leg));
    const last = lines.findLast((l) => l.kind === "leg" && l.state === "now" && nows.has(t.S(l.leg)));
    const id = a[1] ?? (last ? t.S(last.leg) : undefined);
    if (id === undefined) throw new Die("no leg is now: give <leg>, such as p6");
    const g = every.find((l) => l.leg === id);
    if (!g) throw new Die(`no leg ${id} on the road`);
    const R = every.filter((l) => l.state !== "cut"), cur = R.find((l) => l.state === "now")?.leg ?? "", i = R.findIndex((l) => l.leg === id);
    const span = d.legSpan.run({ input: { lines, leg: id } }), first = lines[span.seg];
    const head: string[] = [`leg ${ps} ${id} · ${g.state} since ${t.stamp(g.since)} UTC` + (i === -1 ? " · off the road" : ` · ${i + 1} of ${R.length} on the road`)];
    const prev = i > 0 ? R[i - 1] : undefined, next = i !== -1 ? R[i + 1] : undefined;
    if (prev || next) head.push([prev ? `before it: ${prev.leg} (${prev.state})` : "", next ? `after it: ${next.leg} (${next.state})` : ""].filter((x) => x !== "").join(" · "));
    // depth (12-14): its parent, the legs under it, what it waits on and what it holds; none of them: no line
    const up = R.find((l) => l.leg === g.under), kids = R.filter((l) => l.under === id), wo = R.filter((l) => g.waits.includes(l.leg)), hb = g.state === "now" || g.state === "next" ? R.filter((l) => l.waits.includes(id) && l.state !== "done") : [];
    if (up) head.push(`under: ${up.leg} (${up.state})`);
    for (const [k, xs] of [[`legs under it (${kids.filter((l) => l.state === "done").length} of ${kids.length} done)`, kids], ["waits on", wo], ["blocks", hb]] as const) {
      if (xs.length > 0) head.push(t.cut(`${k}: ${xs.map((l) => `${l.leg} (${l.state})`).join(", ")}`, 300));
    }
    head.push(`Goal: ${t.indent(t.cut(t.txt(first?.text ?? g.text), 600))}`);
    if (first && t.txt(first.text) !== t.txt(g.text)) head.push(`Last word: ${t.indent(t.cut(t.txt(g.text), 300))}`);
    // the streams of this leg: by --leg, by name or word (as the road proves a leg); a closed one only of this life
    const st = d.lstate.run({ input: lines }), born = span.seg > lines.findIndex((l) => l.kind === "leg" && l.leg === id) ? t.S(first?.t) : "";
    const mine = st.filter((x) => d.legOf.run({ input: { stream: x.stream, leg: id, by: "mine", streamLeg: x.leg } }) && (x.open || x.opened >= born));
    const loose = id === cur ? st.filter((x) => x.open && !mine.includes(x) && d.homeOf.run({ input: { x, R, cur } }) === cur && !R.some((l) => d.legOf.run({ input: { stream: x.stream, leg: l.leg, by: "mine", streamLeg: x.leg } }))) : [];
    const units: string[][] = [...mine.filter((x) => x.open), ...mine.filter((x) => !x.open).slice(0, 5)].map((x) => [
      `  · ${t.cut(x.stream, 30)} ${x.open ? "open" : "closed"} ${t.stamp(x.at)}: ${t.oneLine(x.last, 120)}`,
      ...(x.check !== "" ? [`      check [${x.proof === "todo" ? "todo" : x.res !== "" ? `${x.res} ${x.proof} ${t.stamp(x.res_at)}` : `${x.proof}, not run`}]: ${t.oneLine(x.check, 160)}`] : []),
    ]);
    const foot = [
      ...(loose.length > 0 ? [`Open, on no leg (the road shows them on the now leg): ${t.oneLine(loose.map((x) => x.stream).join(", "), 200)}`] : []),
      g.state === "cut" ? "The leg is cut: it is off the road." : span.fresh === 0 && g.state === "now" ? `No note since it became now: add what the next session needs before done: mission note ${ps} ${id} "<text>"` : `Add a fact: mission note ${ps} ${id} "<text>"`,
    ];
    const notes = [...span.notes].reverse();
    // the heads of the notes and the streams, measured in their longest form
    const heads = [`Notes (${notes.length}, newest first; the newest ${notes.length} fit the card, all: mission leg show ${ps} ${id} --all):`, `Streams (${mine.length}, ${mine.length} shown; all open ones: mission road ${ps} --all):`];
    // the streams give way when the card is too big: they leave the notes room for up to 1000 tokens
    const keep = Math.min(1000, t.tokens(notes.map((l) => `  12-01 04:00 ${t.txt(l.text)}`).join("\n")));
    let su = units;
    while (!all && su.length > 0 && t.tokens([...head, ...heads, ...su.flat(), ...foot].join("\n")) > CARD_MAX - keep) su = su.slice(0, -1);
    let room = all ? Infinity : CARD_MAX - t.tokens([...head, ...heads, ...su.flat(), ...foot].join("\n")) - 1;
    const nl: string[] = [];
    let shown = 0;
    for (const l of notes) {
      const body = t.txt(l.text).split("\n"), rows = [`  ${t.stamp(t.S(l.t))} ${body[0] ?? ""}`, ...body.slice(1).map((x) => `      ${x}`)];
      const size = t.tokens(rows.join("\n")) + 1;
      if (size > room) break;
      room -= size; shown++; nl.push(...rows);
    }
    const out = [...head, `Notes (${notes.length}, newest first${shown < notes.length ? `; the newest ${shown} fit the card, all: mission leg show ${ps} ${id} --all` : ""}):`, ...(nl.length > 0 ? nl : ["  none"]),
      `Streams (${mine.length}${mine.length > su.length ? `, ${su.length} shown; all open ones: mission road ${ps} --all` : ""}):`, ...(su.length > 0 ? su.flat() : ["  none"]), ...foot];
    d.host.get().out(out.join("\n") + "\n");
  },
});
