// Golden cases of the commands of road-loop (note, leg show, the done gate). The bash CLI has no such commands, so the
// recorder (scripts/golden-record-loop.ts) records them from the Tinker app; each was read by hand. A step with
// bash: true is a read command the bash CLI has: the recorder also runs it with bash and stops when bash prints
// something else, so a ledger with notes still reads the same with the bash CLI (the way back).
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Case, Step } from "./cases.ts";
import { agents, type Fx, NOW, ROOT } from "./world.ts";

export interface LoopStep extends Step { bash?: boolean }
export interface LoopCase extends Case { steps: LoopStep[] }
const s = (...argv: string[]): LoopStep => ({ argv });
const b = (...argv: string[]): LoopStep => ({ argv, bash: true });
const as = (agent: string, ...argv: string[]): LoopStep => ({ argv, agent });

export function loopCases(fx: Fx): LoopCase[] {
  const A = agents(fx), [a0, a1] = fx.missions.alpha, cases: LoopCase[] = [];
  const K = "gamma/loop";
  cases.push({ name: "note", steps: [
    s("leg", K, "a", "next", "the first leg"), s("leg", K, "b", "next", "the second leg"), s("leg", K, "a", "now"),
    s("note", K, "a", "a fact: the cache lives in cfg.cacheDir, never in the ledger folder"),
    s("note", K, "a", "commit abc1234; the card layout is in docs/x.md\na second line … ✔ 你好 🙂"),
    s("note", K, "b", "a note on a leg that is next"),
    s("note", K, "zz", "no such leg"), s("note", K, "a", ""), s("note", K, "a", "  "), s("note", K), s("note", K, "a", "x", "more"),
    s("note", K, "a", "x".repeat(1001)), s("note", K, "a", "é".repeat(1000)), s("note", K, "a", "\u{200b}\n"), s("note", "gamma"), s("note", "zeta/x", "a", "x"),
    as(A.l0.id, "note", "alpha/" + a1, "zz", "not its road"), as(A.l0.id, "note", "alpha/" + a0, "zz", "its road, no such leg"),
    b("road", K), b("road", K, "--all"), b("ledger", K), b("ledger", K, "--all"), b("ledger", K, "--verify"),
    s("open", K, "s1", "work on a", "--check", "exit 1"), s("log", K, "s1", "a step"), b("road", K), b("ledger", K), s("card", K, "a"), b("card", K, "s1"),  // the card of a shows its notes (recall, the human's word 12-09); bash does not
    b("news", "gamma", "--since", "2026-12-01T00:00:00Z"), b("status", K),
  ] });
  const S = "gamma/show", big = (n: number) => `note ${n}: ` + "the fact in words ".repeat(50).slice(0, 880);
  cases.push({ name: "leg show", steps: [
    s("leg", S, "a", "next", "the first leg, with a goal\non two lines"), s("leg", S, "b", "next", "the second leg"), s("leg", S, "c", "next", "a leg to cut"),
    s("leg", "show", S, "a"), s("leg", S, "a", "now"), s("leg", "show", S, "a"),
    s("note", S, "a", "a fact: the cache key is mtime ctime size ino\na file: src/mission/ctx.ts\ncommit abc1234"),
    s("open", S, "a.1", "the first slice", "--check", "bun test test/x.test.ts; exit 1"), s("open", S, "s2", "on a by --leg", "--leg", "a", "--check", "exit 0", "--baseline-ok", "true already"),
    s("open", S, "b.1", "on leg b", "--check", "exit 1"), s("open", S, "a.3", "a todo", "--check", "tool: look at the page"), s("open", S, "a.4", "no check"),
    s("log", S, "a.1", "a step with a very long text: " + "word ".repeat(40)), s("close", S, "s2", "done (def5678)"), s("leg", "show", S, "a"), s("leg", "show", S, "b"),
    ...Array.from({ length: 12 }, (_, i) => s("note", S, "a", big(i + 2))), s("leg", "show", S, "a"),
    s("leg", S, "a", "done", "the first leg is done (abc1234)"), s("leg", "show", S, "a"), s("leg", S, "c", "cut"), s("leg", "show", S, "c"), s("note", S, "c", "a note on a cut leg"),
    s("note", S, "b", "中文的事实".repeat(190)), s("note", S, "b", "a short fact"), s("note", S, "b", "中文的事实".repeat(190)), s("leg", "show", S, "b"), s("leg", "show", S, "a", "--all"),
    s("leg", "show", S, "zz"), s("leg", "show", S), s("leg", "show"), s("leg", "show", S, "a", "more"), s("leg", "show", S, "a", "--all", "more"), s("leg", "show", "gamma/none", "a"),
    b("road", S), b("ledger", S, "--all"),
  ] });
  // what the cross-review of leg show found (2026-12-02)
  const V = "gamma/review", wide = "中文的事实".repeat(600), late = { FAKE_EPOCH: "1796097700" };
  cases.push({ name: "leg show review", steps: [
    s("leg", V, "a", "next", wide), s("leg", V, "a", "now", wide + " now sharper"),
    ...Array.from({ length: 30 }, (_, k) => s("open", V, `a.${k}-${"long-name-".repeat(3)}`, "汉字的流".repeat(40), "--leg", "a", "--check", "echo " + "检查".repeat(60) + "; exit 1")),
    s("leg", "show", V, "a"),
    s("note", V, "a", "a note in the now run"), s("leg", V, "a", "now", "the same leg set to now again"), s("leg", "show", V, "--all", "a"),
    s("leg", V, "b", "next", "noted while next"), s("note", V, "b", "a note while b is next"), s("leg", V, "b", "now"), s("leg", "show", V, "b"),
    s("leg", V, "c", "next", "plan A"), s("note", V, "c", "a note of plan A"), s("open", V, "c.1", "a stream of plan A", "--check", "exit 1"), s("close", V, "c.1", "closed in plan A"),
    s("leg", V, "c", "cut"), { argv: ["leg", V, "c", "next", "plan B"], env: late }, { argv: ["leg", "show", V, "c"], env: late },
    s("open", V, "fix-typo", "a stream on no leg", "--check", "exit 1"), s("leg", "show", V, "a"), s("leg", "show", V, "b"),
  ] });
  // the done hint (Done when 2): one line when the leg has no note since it went now; never a refusal
  const H = "gamma/hint";
  cases.push({ name: "done hint", steps: [
    s("leg", H, "a", "next", "no note at all"), s("leg", H, "a", "now"), s("leg", H, "a", "done"),
    s("leg", H, "b", "next", "a note while now"), s("leg", H, "b", "now"), s("note", H, "b", "a fact of b"), s("leg", H, "b", "done", "b is done (abc1234)"),
    s("leg", H, "c", "next", "a note while next, never now"), s("note", H, "c", "a fact of c"), s("leg", H, "c", "done"),
    s("leg", H, "d", "next", "a note before now only"), s("note", H, "d", "an early fact of d"), s("leg", H, "d", "now"), s("leg", H, "d", "done"),
    s("leg", H, "e", "done", "straight to done"),
    s("leg", H, "f", "next", "plan A"), s("note", H, "f", "a fact of plan A"), s("leg", H, "f", "cut"), s("leg", H, "f", "next", "plan B"), s("leg", H, "f", "done"),
    s("leg", H, "b", "done", "b again, its note still counts"), s("leg", H, "g", "done"),
    // from the cross-review: done right after a cut, a leg that left now before done, done twice
    s("leg", H, "h", "next", "plan A of h"), s("note", H, "h", "a fact of plan A of h"), s("leg", H, "h", "cut"), s("leg", H, "h", "done", "h done in a new life"),
    s("leg", H, "i", "next", "i"), s("note", H, "i", "an early fact of i"), s("leg", H, "i", "now"), s("leg", H, "i", "ask", "i waits"), s("leg", H, "i", "done"),
    s("leg", H, "d", "done", "d again: still no note since now"),
    s("leg", H, "j", "next", "j"), s("leg", H, "j", "now"), s("leg", H, "j", "now", "j now again"), s("note", H, "j", "a fact of j"), s("leg", H, "j", "ask", "j waits"), s("leg", H, "j", "done"),
    b("road", H, "--all"), b("ledger", H, "--all"),
  ] });
  // note-kinds (the human's yes 12-04): leg <x> now prints its 2 newest notes; leg show with no leg is the now leg's card
  const N = "gamma/push";
  cases.push({ name: "notes push", steps: [
    s("leg", N, "a", "next", "the first leg"), s("leg", N, "b", "next", "the second leg"),
    s("leg", N, "b", "now"), s("leg", "show", N),
    s("note", N, "a", "found: the cache key is T12 in src/cache.ts (abc1234)"), s("leg", N, "a", "now"),
    s("note", N, "a", "dead end: a second cache in src/old.ts is not the cause\nit was never read"), s("note", N, "a", "human: keep the key short (09:05)"),
    s("leg", N, "a", "next", "back to next"), s("leg", N, "a", "now", "now again"), s("leg", "show", N), s("leg", "show", N, "--all"),
    // two legs now: the card of the one that went now last (from the cross-review)
    s("leg", N, "b", "now", "b again"), s("leg", "show", N), s("leg", N, "a", "now", "a again"),
    s("leg", N, "a", "cut"), s("leg", N, "a", "now", "a new life: no notes"),
    s("leg", N, "a", "done", "done"), s("leg", N, "b", "done", "done"), s("leg", "show", N), s("rules", N),
    b("road", N, "--all"),
  ] });
  // depth (the human's yes 12-14): a leg under a leg, one level; the legs under a leg follow it; refusals say the fix
  const D = "gamma/depth";
  cases.push({ name: "depth under", steps: [
    s("leg", D, "a", "next", "the parent"), s("leg", D, "b", "next", "on the trunk"),
    s("leg", D, "c", "next", "under a", "--under", "a"), s("leg", D, "d", "next", "also under a", "--under", "a"), s("road", D, "--all"),
    s("leg", D, "e", "next", "under c", "--under", "c"), s("leg", D, "a", "now", "the parent", "--under", "b"),
    s("leg", D, "f", "next", "under itself", "--under", "f"), s("leg", D, "f", "next", "no parent", "--under", "nope"), s("leg", D, "f", "next", "x", "--under"),
    s("leg", D, "c", "now"), s("leg", D, "d", "next", "also under a", "--under", ""), s("road", D, "--all"),
    s("leg", D, "c", "next", "back on the trunk", "--under", ""), s("leg", D, "a", "now", "the parent", "--under", "b"), s("road", D, "--all"),
    b("ledger", D), b("ledger", D, "--all"),
  ] });
  // depth and cuts (the cross-review, 12-14): a parent with legs under it is not cut; a leg used again after a cut starts
  // on the trunk; --after orders legs on one branch
  const C = "gamma/depth-cut";
  cases.push({ name: "depth cuts", steps: [
    s("leg", C, "a", "next", "the parent"), s("leg", C, "b", "next", "on the trunk"), s("leg", C, "c", "next", "under a", "--under", "a"),
    s("leg", C, "a", "cut"), s("leg", C, "c", "cut"), s("road", C, "--all"), s("leg", C, "a", "next", "the parent", "--under", "b"),
    s("leg", C, "c", "next", "back, on the trunk"), s("road", C, "--all"),
    s("leg", C, "d", "next", "under b", "--under", "b"), s("leg", C, "e", "next", "x", "--under", "b", "--after", "c"), s("leg", C, "e", "next", "x", "--after", "d"),
    s("leg", C, "e", "next", "under b, after a", "--under", "b", "--after", "a"), s("road", C, "--all"),
  ] });
  // depth: the road as a git tree: the fork, the rail, the merge, the parent's tally (--all); the short road has no lanes
  const T = "gamma/depth-road";
  cases.push({ name: "depth road", steps: [
    s("leg", T, "ledger", "done", "a1b2c3d: mission leg takes --under"), s("leg", T, "cli", "done", "b2c3d4e: road draws the rails"),
    s("leg", T, "brief", "now", "the brief as a git tree"),
    s("leg", T, "groups", "done", "c3d4e5f: Blockers, In progress, Finished", "--under", "brief"),
    s("leg", T, "tint", "now", "each icon tinted in its own hue, with a text long enough to be cut at the end", "--under", "brief"),
    s("leg", T, "a-long-leg-name", "next", "the last three done, the rest folded", "--under", "brief"),
    s("leg", T, "look", "ask", "rails or an indented tree? pick: rails, as git log --graph draws them; the answer moves fence", "--under", "brief"),
    s("leg", T, "fence", "next", "the chat road block draws the rails", "--waits", "look"),
    s("open", T, "tint.1", "the chats test fails before", "--check", "exit 1"), s("road", T, "--all"), s("road", T),
    s("leg", T, "look", "done", "the human: rails"), s("leg", T, "tint", "done", "d4e5f6a"), s("leg", T, "a-long-leg-name", "done", "e5f6a7b"),
    s("leg", T, "brief", "done", "f6a7b8c"), s("road", T, "--all"),
    s("leg", T, "fence", "now"), s("leg", T, "x1", "done", "x1"), s("leg", T, "x2", "done", "x2"), s("leg", T, "x3", "done", "x3"), s("leg", T, "x4", "done", "x4"),
    s("road", T), s("road", T, "--all"), s("leg", "show", T, "brief"),
  ] });
  // the short road counts old done legs, of a branch too; a parent that shows keeps the tally
  const F = "gamma/depth-fold", at = (min: number, ...argv: string[]): LoopStep => ({ argv, env: { FAKE_EPOCH: String(NOW / 1000 + min * 60) } });
  cases.push({ name: "depth fold", steps: [
    at(0, "leg", F, "a", "done", "a"), at(0, "leg", F, "b", "done", "b"), at(0, "leg", F, "p", "next", "the parent"),
    at(1, "leg", F, "k1", "done", "k1", "--under", "p"), at(1, "leg", F, "k2", "done", "k2", "--under", "p"),
    at(3, "leg", F, "p", "done", "the parent, done"), at(4, "leg", F, "c", "done", "c"), at(5, "leg", F, "d", "done", "d"), at(5, "leg", F, "e", "next", "e"),
    at(6, "road", F), at(6, "road", F, "--all"),
    // an ask that has legs under it keeps its tally (the cross-review, 12-14)
    at(7, "leg", F, "q", "ask", "pick?"), at(7, "leg", F, "kq", "done", "x", "--under", "q"), at(7, "road", F),
  ] });
  // waits, as beads' blocks (depth, 12-14): any legs, more than one; the blocked leg shows ⊘, the leg it waits on says
  // what it holds; a cycle is refused; a wait on an ask reads as before
  const W = "gamma/depth-waits";
  cases.push({ name: "depth waits", steps: [
    s("leg", W, "api", "now", "the api"), s("leg", W, "db", "next", "the schema"), s("leg", W, "look", "ask", "which look? pick: rails"),
    s("leg", W, "ui", "next", "the screens", "--waits", "api,db"), s("leg", W, "docs", "next", "the docs", "--waits", "ui,look"), s("road", W, "--all"),
    s("leg", W, "api", "next", "the api", "--waits", "docs"), s("leg", W, "db", "next", "the schema", "--waits", "db"), s("leg", W, "db", "next", "x", "--waits", "api,nope"),
    s("leg", W, "db", "next", "x", "--waits"), s("leg", W, "ui", "now"), s("leg", W, "docs", "now"),
    s("leg", W, "api", "done", "a1b2c3d"), s("leg", W, "db", "done", "b2c3d4e"), s("road", W, "--all"),
    s("leg", W, "docs", "next", "the docs", "--waits", ""), s("road", W, "--all"), s("leg", "show", W, "ui"),
    // the cross-review (12-14): names trimmed and once; a cut leg waits on nothing when it comes back and is out of the
    // cycle check; more than two show as +N
    s("leg", W, "docs", "next", "the docs", "--waits", "ui, ui"), s("leg", W, "x1", "next", "x1", "--waits", "docs"), s("leg", W, "x1", "cut"),
    s("leg", W, "docs", "next", "the docs", "--waits", "ui"), s("leg", W, "x1", "next", "back, waits on nothing"),
    s("leg", W, "a-leg-with-a-long-name", "next", "one"), s("leg", W, "another-long-leg-name", "next", "two"),
    s("leg", W, "z", "now", "a leg that waits on three legs with long names and a text long enough to be cut", "--waits", "a-leg-with-a-long-name,another-long-leg-name,docs"),
    s("road", W, "--all"), s("road", W),
    // the card names the parent, the legs under it, what it waits on and what it holds; a parent done early hints
    s("leg", "show", W, "docs"), s("leg", W, "p", "next", "a parent"), s("leg", W, "k1", "now", "under p", "--under", "p"), s("leg", W, "k2", "done", "under p", "--under", "p"),
    s("leg", "show", W, "p"), s("leg", "show", W, "k1"), s("leg", W, "p", "done", "the parent, early"),
  ] });
  // the mailbox (mission-mediator, leg deliver; quiet-mail 12-23): with mediator on, a lead's plain or --fyi send is held in
  // the ledger and Paseo is not called; --now and the human's word go direct, with what is held; an ack is refused;
  // mission inbox shows what is held
  const M = "alpha/" + a0;
  cases.push({ name: "mailbox", prep: () => {
    // Existing peer mail must still reach the peer, even though new mail goes to the manager.
    appendFileSync(join(ROOT, "ledgers", M + ".jsonl"), JSON.stringify({ t: new Date(NOW - 60000).toISOString().slice(0,19) + "Z", by: "paseo-2222222",
      kind: "msg", id: "legacy-note", from: "alpha/" + a1, cls: "fold", text: "legacy build evidence" }) + "\n");
    const f = join(ROOT, "config.json");
    writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), mediator: "on" }, null, 1));
  }, steps: [
    as(A.l1.id, "send", M, "the build is green on main"), as(A.l1.id, "send", M, "the cache moved to cfg.cacheDir", "--fyi"),
    as(A.l1.id, "send", M, "thanks!"), as(A.l1.id, "send", M, "ok, 1f71269d is on main"), s("inbox", M),
    as(A.l1.id, "send", M, "stop the deploy", "--now"), s("send", M, "from the human"), as(A.rep.id, "send", M, "confirm build evidence", "--ask"), as(A.l1.id, "send", M, "x", "--fyi", "--now"),
    s("inbox", M), s("inbox", "alpha/" + a1), b("road", M), b("status", M),
  ] });
  return cases;
}
