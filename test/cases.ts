// The golden cases: each is a list of commands run one after the other in a new test world.
// The recorder runs them with the bash CLI; the tests run them with the new core. The outputs must be the same.
import type { FakeState } from "./fake-paseo.ts";
import { agents, askLegs, type Fx, streams, TWIN } from "./world.ts";

export interface Step { argv: string[]; agent?: string; env?: Record<string, string>; /** the folder it runs in; default the world */ cwd?: string }
export interface Case {
  name: string; steps: Step[];
  /** changes the made-up Paseo before the first step */
  setup?: (st: FakeState) => void;
  /** changes the files of the world before the first step */
  prep?: () => void;
}
const s = (...argv: string[]): Step => ({ argv });
const as = (agent: string, ...argv: string[]): Step => ({ argv, agent });

export function coreCases(fx: Fx): Case[] {
  const A = agents(fx), cases: Case[] = [];
  const [a0, a1, a2] = fx.missions.alpha, [b0] = fx.missions.beta;
  const keys = [...fx.missions.alpha.map((m) => `alpha/${m}`), ...fx.missions.beta.map((m) => `beta/${m}`), "alpha/reporter", "beta/reporter"];
  // read commands on every scrubbed ledger
  for (const k of keys) cases.push({ name: `read ${k}`.replace("/", "."), steps: [s("road", k), s("ledger", k), s("ledger", k, "--all"), s("rules", k)] });
  cases.push({ name: "news", steps: [s("news", "alpha"), s("news", "beta"), s("news", "alpha", "--since", "2026-11-29T00:00:00Z"), s("news", "beta", "--since", "2026-11-30T12:00:00Z"), s("news", "gamma")] });
  // card: each question on a road, some streams, a name nobody has
  for (const p of ["alpha", "beta"]) for (const m of fx.missions[p]) {
    const st = streams(fx, p, m), ids = [...askLegs(fx, p, m), ...st.filter((x) => x.open).slice(0, 2).map((x) => x.stream), ...st.filter((x) => !x.open).slice(0, 1).map((x) => x.stream), "zzz"];
    cases.push({ name: `card ${p}.${m}`, steps: [...new Set(ids)].map((id) => s("card", `${p}/${m}`, id)) });
  }
  // the questions the reporter tracks: ask.<mission>.<leg>
  const rep = [...new Set(fx.ledger("alpha", "reporter").map((l) => l.stream).filter((x: unknown): x is string => typeof x === "string" && x.startsWith("ask.")))];
  cases.push({ name: "card of reporter streams", steps: rep.map((x) => { const [, m, ...leg] = x.split("."); return s("card", `alpha/${m}`, leg.join(".")); }) });
  cases.push({ name: "card lint and new", steps: [
    s("card", `alpha/${a0}`, askLegs(fx, "alpha", a0)[0] ?? "x", "--lint"), s("card", `alpha/${a1}`, "bad", "--lint"), s("card", `alpha/${a1}`, "none", "--lint"),
    s("card", `alpha/${a0}`, askLegs(fx, "alpha", a0)[0] ?? "x", "--new"), s("card", `alpha/${a1}`, "q1", "--new"), s("card", `alpha/${a1}`, "q1", "--lint"), s("card", `alpha/${a1}`, "q1"),
    as(A.rep.id, "card", `alpha/${a1}`, "q2", "--new"), as(A.l0.id, "card", `alpha/${a1}`, "q3", "--new"),
    s("card", "alpha/reporter", "x"), s("card", `alpha/${a1}`, "bad name"), s("card", `alpha/${a1}`, "x", "--weird"), s("card", `alpha/${a1}`), s("card"),
  ] });
  cases.push({ name: "verify", steps: [
    ...["alpha/" + a0, "alpha/" + a1, "beta/" + b0].map((k) => s("ledger", k, "--verify")),
    as(A.l0.id, "ledger", "alpha/" + a0, "--verify"), as(A.l0.id, "ledger", "alpha/" + a2, "--verify"), s("ledger", "alpha/" + a2, "--verify", "--all"),
  ] });
  const K = "gamma/fresh";
  cases.push({ name: "write a road and streams", steps: [
    s("road", K), s("ledger", K), s("leg", K, "a", "next", "The first leg, with a text long enough to be cut at the end of the line: one two three four"),
    s("leg", K, "b", "next", "second leg … ✔ 你好 🙂"), s("leg", K, "c", "ask", "A question to the human, with a pick and a reason that is long enough to be cut"),
    s("leg", K, "a", "now"), s("road", K),
    s("open", K, "s1", "work on a", "--check", "test -f marker"), s("open", K, "s1", "again"), s("log", K, "s1", "a step. next: more"), s("log", K, "zz", "not open"),
    s("open", K, "s2", "passes now", "--check", "true"), s("open", K, "s2", "tracked", "--check", "true", "--baseline-ok", "it is true already"),
    s("open", K, "s3", "a tool step", "--check", "tool: look at the page"), s("open", K, "b.1", "on leg b by its name", "--check", "echo smoke; exit 1"),
    s("open", K, "s4", "on leg c by --leg, with a long text so that the road has to cut it somewhere", "--leg", "c", "--check", "exit 3"),
    s("open", K, "s5", "no such leg", "--leg", "nope"), s("open", K, "s6", "no check"), s("open", K, "ask-c", "the question itself"), s("open", K, "x.b", "word.leg form"),
    s("road", K), s("ledger", K), s("ledger", K, "--verify"), s("close", K, "s2", "done"), s("close", K, "s1", "done, abc1234"), s("log", K, "-", "a note of the mission"),
    s("open", K, "-", "not a stream"), s("close", K, "b.1", "passes now", "--check", "echo smoke; exit 0"), s("leg", K, "b", "done"), s("road", K), s("ledger", K, "--all"),
    s("leg", K, "d", "next", "moved behind a", "--after", "a"), s("leg", K, "zz", "next"), s("leg", K, "BAD", "next", "x"), s("leg", K, "a", "what", "x"), s("leg", K, "e", "next", "x", "--after", "nope"),
    s("leg", K, "c", "cut"), s("leg", K, "a", "done", "first leg done (abc1234)"), s("road", K), s("card", K, "c"), s("card", K, "s4"), s("card", K, "b"),
    s("log", K, "s3", "a new check", "--check", "exit 1"), s("log", K, "s3", "the same check", "--check", "exit 1"), s("close", K, "s3", "closed"), s("ledger", K, "--verify", "--all"), s("news", "gamma", "--since", "2026-12-01T00:00:00Z"),
  ] });
  cases.push({ name: "evidence and odd checks", steps: [
    s("open", "alpha/ev", "e1", "evidence that is there", "--check", "echo 'evidence: docs/e.txt'; exit 1"), s("close", "alpha/ev", "e1", "done"),
    s("open", "alpha/ev", "e2", "evidence that is not there", "--check", "echo first; echo 'evidence: nope.png'; echo last; exit 1"), s("close", "alpha/ev", "e2", "done"),
    s("open", "alpha/ev", "bs", "a backslash in the check", "--check", "test -f 'a\\.b'"), s("open", "alpha/ev", "long", "long output", "--check", "printf '%0300d\\n' 7; exit 2"),
    s("open", "alpha/ev", "uni", "output with wide signs", "--check", "printf '%s' 'ééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééé'; exit 1"),
    s("ledger", "alpha/ev", "--verify"), s("close", "alpha/ev", "long", "x"), s("close", "alpha/ev", "uni", "x"), s("ledger", "alpha/ev", "--all"),
    { argv: ["open", "alpha/ev", "slow", "a check that takes too long", "--check", "sleep 3"], env: { MISSION_CHECK_TIMEOUT: "1" } },
    { argv: ["ledger", "alpha/ev", "--verify"], env: { MISSION_CHECK_TIMEOUT: "1" } },
  ] });
  cases.push({ name: "who may write", steps: [
    as(A.l0.id, "log", "alpha/" + a0, "-", "the lead writes its own ledger"), as(A.l0.id, "log", "alpha/" + a1, "-", "not its own"), as(A.child.id, "log", "alpha/" + a0, "-", "the worker of the lead"),
    as(A.chat.id, "log", "alpha/" + a0, "-", "a chat with no labels"), as(A.orphan.id, "log", "alpha/" + a0, "-", "its parent is gone"), as("99999999-0000-4000-8000-000000000000", "log", "alpha/" + a0, "-", "nobody knows it"),
    as(A.l0.id, "leg", "alpha/" + a1, "zz", "next", "not its road"), as(A.rep.id, "news", "alpha", "--mark"), as(A.rep.id, "news", "alpha"), as(A.l0.id, "news", "alpha", "--mark"), s("news", "beta", "--mark"), s("news", "beta"),
    { argv: ["log", "alpha/" + a0, "-", "by a named actor"], env: { TASK_ACTOR: "a-script" } },
  ] });
  // what the cross-review of the core found (2026-12-01): each was a difference from the bash CLI
  const F = "gamma/found";
  cases.push({ name: "what a review found", steps: [
    s("leg", F, "a", "next", "the only leg"), s("leg", F, "a", "cut"), s("open", F, "s1", "a stream on no leg", "--check", "exit 1"), s("road", F),
    s("open", F, "nl", "a check that ends with a newline", "--check", "exit 1\n"), s("log", F, "nl", "the same check", "--check", "exit 1\n"), s("close", F, "nl", "closed"),
    s("leg", F, "b", "next", "a text that ends with a newline\n"), s("leg", F, "b", "now"),
    s("log", F, "-", "the Kelvin sign \u212A is no k, and the sign 127 \x7f is written as jq writes it"), s("card", F, "k"),
    s("card", `alpha/${a1}`, "uni", "--lint"), as(TWIN, "log", "alpha/" + a0, "-", "an agent with two records"),
    { argv: ["open", F, "slow", "a timeout with a unit", "--check", "sleep 3"], env: { MISSION_CHECK_TIMEOUT: "1s" } },
    s("ledger", F, "--all"),
  ] });
  cases.push({ name: "wrong use", steps: [
    s(), s("bogus"), s("road"), s("road", "nokey"), s("road", "zeta/x"), s("road", "beta/" + a0), s("road", "gamma/solo"), s("ledger", "gamma/solo"), s("ledger", "gamma/none"), s("ledger", "alpha/" + a0, "--bad"),
    s("news"), s("news", "--mark"), s("news", "zeta"), s("news", "alpha", "--bad"), s("rules", "gamma/solo"), s("rules", "nokey"), s("open", "alpha/" + a0, "Bad Name", "x"), s("open", "alpha/" + a0, "ok", ""),
    s("open", "alpha/" + a0, "ok", "x", "--nope", "y"), s("open", "alpha/" + a0, "ok", "x", "--baseline-ok", "why"), s("guard"),
  ] });
  return cases;
}
