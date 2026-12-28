// mission verdict (mission/mediator-2, slice crew-review): the reviewer's one write, pass or return on a commit, with why. It is a
// note on the leg: older readers read it as one, and the lead moves the leg. It counts only when the reviewer's folder stands on that
// commit as another branch has it: a changed file that git tracks, or a commit of its own, refuses it. New files that git does not
// track may be there: its scratch tests. The lead gets one message; its id is in the ledger line, so a verdict given again after a
// cut one sends no second. Mission cannot stop a reviewer from an edit; it refuses the result. A commit that the reviewer's folder made is
// refused by the log of that folder, also when another branch took it.
import { type Operation, operation } from "@tinkered/core";

import { crewBook, type Place, placeOf, reviewerLost, VERDICT_USE, verdictPlace } from "../../shared/crew.ts";
import { modelSays } from "../../shared/doer-slots.ts";
import { oneLine, readySha } from "../../shared/review.ts";
import { actor, lfile, type Mission, scope, split } from "./ctx.ts";
import { caller, cfg, host, ids, paseo } from "./deps.ts";
import { farGone } from "./doer-cmds.ts";
import { Die } from "./fail.ts";
import { leadOf } from "./lead-cmds.ts";
import { append, NOTE_MAX } from "./ledger-cmds.ts";
import { legs, readLedger } from "./ledger.ts";
import { madeCommits, ownCommits, type Site, siteHere, siteOn } from "./site.ts";
import { text } from "./text.ts";
import { gate } from "./who.ts";

/** The place an agent gives the reviewer's verdict by; none for the human. No place that reads, no verdict. lost: only the word on a
 *  file that does not read, for before the look at the caller's role: on a linked host the place is all that says it is the reviewer. */
export const verdictBy = operation({
  label: "verdict.by",
  depends: { cfg, caller, host: host.required },
  run: (d, { input: { m, lost } }: Operation.Ctx<{ m: Mission; lost?: boolean }>): Place | undefined => {
    const key = `${m.p}/${m.s}`, id = d.caller.agentId;
    if (id === "" && !d.caller.remote) return undefined;
    const places = crewBook(d.host.get().launchStore, d.cfg.ledgerDir, m, (line) => { throw new Die(line); }, "reviewer").look();
    if (lost === true) { if (places === "bad") throw new Die(reviewerLost(key, places)); return undefined; }
    const no = verdictPlace(places, id, key);
    if (no !== "") throw new Die(no);
    return typeof places === "string" ? undefined : placeOf(places, id);
  },
});

/** The whole id of the commit a verdict is on, after the look at the folder it was made in; and the model that gives it. */
export const verdictTree = operation({
  label: "verdict.tree",
  depends: { caller, paseo: paseo.required, farGone, siteHere, siteOn, ownCommits, madeCommits, verdictBy },
  run: async (d, { input: { m, sha } }: Operation.Ctx<{ m: Mission; sha: string }>): Promise<{ full: string; model: string }> => {
    const key = `${m.p}/${m.s}`, c = d.caller, id = c.agentId;
    const commit = async (on: Site, dir: string): Promise<string> => {
      const full = ((await on.git(dir, ["rev-parse", "--verify", "--quiet", `${sha}^{commit}`])) ?? "").trim();
      if (!/^[0-9a-f]{40,64}$/.test(full)) throw new Die(`${sha} is no commit that ${dir} knows: git fetch there, or give the right sha`);
      return full;
    };
    // the human gives one from any folder: there is no reviewer's tree to look at
    if (id === "" && !c.remote) return { full: await commit(await d.siteHere.run({ input: {} }), m.dir), model: "" };
    const p = d.verdictBy.run({ input: { m } }), all = await d.paseo.get().open(), gone = (): Die => new Die(d.farGone.run({ input: { key, name: c.remote?.name ?? "" } }));
    const P = c.remote ? await all.host?.(c.remote.host).catch(() => undefined) : all;
    if (P === undefined) throw gone();
    // one that was adopted works in a folder Mission did not make: the place does not name it
    const me = (await P.agents("all").catch((e: unknown) => { throw c.remote ? gone() : e; })).find((a) => a.id === id), at = p !== undefined && p.dir !== "" ? p.dir : me?.cwd ?? "";
    if (at === "") throw new Die(`Paseo lists no agent ${id.slice(0, 7)}: its folder is not known`);
    const on = c.remote ? d.siteOn.run({ input: { P, serverId: c.remote.host, name: c.remote.name, cwd: at, workspaceId: p?.workspaceId || me?.workspaceId || "" } }) : await d.siteHere.run({ input: { P } });
    try {
      const dir = ((await on.git(at, ["rev-parse", "--show-toplevel"])) ?? "").trim();
      if (dir === "") throw new Die(`${at} is no git checkout: a verdict is on a commit`);
      const full = await commit(on, dir), head = ((await on.git(dir, ["rev-parse", "--verify", "HEAD"])) ?? "").trim(), now = ((await on.git(dir, ["symbolic-ref", "-q", "--short", "HEAD"])) ?? "").trim();
      const given = p?.branch ?? "", own = async (rev: string): Promise<number> => (await d.ownCommits.run({ input: { on, dir, rev, br: given || now, ...(given === "" ? { remote: false } : {}) } })) ?? 1;
      const changed = await on.git(dir, ["status", "--porcelain", "--untracked-files=no", "--ignore-submodules=none"]), files = (changed ?? "").split("\n").filter((l) => l !== "");
      const go = `git -C ${dir} switch ${given ? `-C ${given}` : "--detach"} ${full.slice(0, 12)}`;
      if (changed === null) throw new Die(`git cannot read the status of ${dir}: no verdict`);
      if (files.length > 0) throw new Die(`${dir} has ${files.length} changed ${files.length === 1 ? "file" : "files"} that git tracks (${files.slice(0, 3).map((l) => l.slice(3)).join(", ")}${files.length > 3 ? ", …" : ""}): a reviewer changes no code. Put them back, test the commit as it is, and give the verdict again`);
      if (await own(full) > 0) throw new Die(`${full.slice(0, 12)} is on no branch but the reviewer's: a verdict is on a commit of the mission's work. git fetch in ${dir} when it is new; when the work moved on, review the new commit`);
      const made = await d.madeCommits.run({ input: { on, dir } });
      if (made === null) throw new Die(`git cannot read the log of ${dir}: no verdict`);
      if (made.has(full)) throw new Die(`${full.slice(0, 12)} was made in ${dir}: a reviewer gives no verdict on its own commit, whatever branch has it. Give the lead your findings in your last message`);
      if (head !== full) { const n = await own(head); throw new Die(n > 0 ? `${dir} has ${n} ${n === 1 ? "commit" : "commits"} that no other branch has: a reviewer commits nothing. Put it on the commit (${go}), test that, and give the verdict again` : `${dir} stands on ${head.slice(0, 12)}, not on ${full.slice(0, 12)}: ${go}, test that, and give the verdict again`); }
      return { full, model: me === undefined ? "" : modelSays(me) };
    } finally { await on.close(); }
  },
});

/** verdict <project/slug> <leg> pass|return <sha> "<why>" */
export const cmdVerdict = operation({
  label: "cmd.verdict",
  depends: { caller, host: host.required, paseo: paseo.required, ids, text, split, scope, gate, lfile, readLedger, legs, append, actor, leadOf, verdictTree, verdictBy },
  run: async (d, { input: a, clock }: Operation.Ctx<readonly string[]>): Promise<void> => {
    const [k, leg = "", word = "", sha = "", given = "", ...more] = a, h = d.host.get(), why = oneLine(given);
    if (k === undefined || leg === "" || (word !== "pass" && word !== "return") || !/^[0-9a-f]{7,64}$/i.test(sha)) throw new Die(`usage: ${VERDICT_USE}`);
    if (more[0] !== undefined) throw new Die(`unknown: ${more[0]}`);
    if ((why.replaceAll("<why>", "").match(/\p{L}/gu) ?? []).length < 2) throw new Die(`give the reason: ${VERDICT_USE}`);
    const m = d.split.run({ input: k }), key = `${m.p}/${m.s}`, act = { m, a: { cmd: "verdict", leg } };
    d.scope.run({ input: m });
    d.verdictBy.run({ input: { m, lost: true } });
    d.gate.run({ input: act });
    const { full, model } = await d.verdictTree.run({ input: { m, sha } }), said = `verdict: ${word} ${full.slice(0, 12)}: ${why}`;
    if ([...said].length > NOTE_MAX) throw new Die(`a verdict is at most ${NOTE_MAX} signs with its commit: the worst findings here, the full report in your last message`);
    const f = d.lfile.run({ input: m });
    if (!h.exists(f)) throw new Die(`no leg ${leg} on the road`);
    const free = await h.flock(`${f}.road.lock`, 20);
    if (free === "busy") throw new Die("the road is busy. Try again.");
    let id = "", at = "", ready = "", old = false;
    try {
      d.gate.run({ input: act });
      // a stop may have come since: its place is gone with it
      d.verdictBy.run({ input: { m } });
      const lines = d.readLedger.run({ input: f }), g = d.legs.run({ input: lines }).find((l) => l.leg === leg), by = d.actor.run();
      if (!g) throw new Die(`no leg ${leg} on the road`);
      if (g.state === "cut") throw new Die(`leg ${leg} is cut: it takes no verdict`);
      ready = readySha(lines, leg);
      // the last one on this leg, given again: a cut call, or a message that did not go
      const last = lines.findLast((l) => l.kind === "note" && l.leg === leg && typeof l.verdict === "string");
      old = last?.by === by && last.sha === full && last.text === said && typeof last.msg === "string";
      id = old ? d.text.S(last?.msg) : d.ids.next();
      at = old ? d.text.S(last?.t) : d.text.iso(clock.currentTimeMillis());
      if (!old) d.append.run({ input: { file: f, line: { t: at, by, kind: "note", leg, text: said, verdict: word, sha: full, msg: id } } });
      h.out(`verdict ${key}: ${leg} ${word} ${full.slice(0, 12)}${old ? " (given before)" : ""}\n`);
    } finally { await free(); }
    try {
      const P = await d.paseo.get().open(), to = await d.leadOf.run({ input: m });
      if (!(old && await P.messageSeen?.(to, id, at).catch(() => false))) {
        const got = await P.send(to, `Verdict on ${leg} of ${key}: ${word} ${full.slice(0, 12)}, by ${d.caller.agentId === "" ? "the human" : `the reviewer ${d.caller.agentId.slice(0, 7)}${model === "" ? "" : ` (${model})`}`}: ${why}\n${ready === "" ? `The leg has no "ready for check" yet.` : full.startsWith(ready) ? `It is the commit of the leg's last "ready for check".` : `It is not the commit of the leg's last "ready for check": that is ${ready.slice(0, 12)}.`}\nIt is a note on the leg. The leg stays as it is until you move it.${d.caller.agentId === "" ? "" : " The full report is the reviewer's last message."}`, { steer: false, from: d.caller.agentId, ...(d.caller.remote ? { fromHost: d.caller.remote.host } : {}), messageId: id });
        if (got.deliveryStatus === "rejected" || got.deliveryStatus === "failed") throw new Error(got.deliveryStatus);
      }
      h.say(d.caller.agentId === "" ? "the lead knows" : "the lead knows: end your turn with the full report");
    } catch (e) { throw new Die(`the verdict is in the ledger, but the lead did not get the word (${e instanceof Error ? e.message : String(e)}). Give the same verdict again: it writes no second line`); }
  },
});
