// The golden cases of the commands that talk to Paseo. They run against the made-up Paseo of the test world.
import type { Case, Step } from "./cases.ts";
import { agents, askLegs, type Fx, NOW, ROOT } from "./world.ts";

const s = (...argv: string[]): Step => ({ argv });
const as = (agent: string, ...argv: string[]): Step => ({ argv, agent });
/** the step runs some minutes after the start of the case */
const later = (min: number, st: Step, env: Record<string, string> = {}): Step => ({ ...st, env: { ...st.env, ...env, FAKE_EPOCH: String(NOW / 1000 + min * 60) } });

export function paseoCases(fx: Fx): Case[] {
  const A = agents(fx), [a0, a1, a2, a3] = fx.missions.alpha.map((m) => "alpha/" + m), [b0, b1] = fx.missions.beta.map((m) => "beta/" + m);
  const m2 = fx.missions.alpha[2], [q0] = askLegs(fx, "alpha", m2), flag = `${ROOT}/ledgers/_reporter/alpha/decisions/${m2}.zz.md`;
  return [
    { name: "status", steps: [s("status"), s("status", a0), s("status", a2), s("status", b1), s("status", "gamma/solo"), s("status", "zeta/x"), s("status", "nokey")] },
    { name: "list", steps: [s("list")] },
    { name: "board", steps: [s("board"), s("board", "alpha"), s("board", "beta"), s("board", "gamma"), s("board", "zeta")] },
    // the parts of the board that need a story: an answer, a line of the lead after it, a message with no line after it, checks that fail
    // step 4: the bash CLI ran it as the lead l2, which mission start never tagged; such a lead reads only now
    // (roles-build.2, the human's yes 12-22 04:2x), so the human writes that line (golden-delta.ts roled)
    { name: "board of a day", steps: [
      later(1, as(A.rep.id, "open", "alpha/reporter", `ask.${m2}.${q0}`, "the question of the lead, as a card")), later(2, as(A.rep.id, "close", "alpha/reporter", `ask.${m2}.${q0}`, "answered: A")),
      later(3, s("board", "alpha")), later(4, s("open", a2, `ask-${q0}`, "the lead read the answer and goes on with A")), later(5, s("board", "alpha")),
      later(6, as(A.rep.id, "send", a2, "the human asks: when is it done?")), later(6, as(A.rep.id, "send", a2, "which leg is next?", "--ask")), later(7, s("board", "alpha")), later(7, s("board")),
      later(8, s("open", a2, "slow", "a check that takes too long", "--check", "sleep 3"), { MISSION_CHECK_TIMEOUT: "1" }),
      later(8, s("open", a2, "flip", "a check that passes now and fails later", "--check", `test ! -f ${flag}`, "--baseline-ok", "the card is not there yet")),
      later(9, s("ledger", a2, "--verify"), { MISSION_CHECK_TIMEOUT: "1" }), later(10, as(A.rep.id, "card", a2, "zz", "--new")),
      later(11, s("ledger", a2, "--verify"), { MISSION_CHECK_TIMEOUT: "1" }), later(12, s("board", "alpha")), later(12, s("status", a2)),
      { argv: ["board", "alpha"], env: { MISSION_CTX_MAX: "200000", FAKE_EPOCH: String(NOW / 1000 + 200 * 60) } },
    ] },
    { name: "doctor", steps: [s("doctor")] },
    { name: "doctor fix", steps: [s("doctor", "--fix"), s("doctor"), s("status"), s("doctor", "--fix")] },
    { name: "send", steps: [
      s("send", a0, "a word from the human"), as(A.l1.id, "send", a0, "from another lead"), s("send", a1, "to a lead that is idle"),
      as(A.rep.id, "send", a1, "the human says: go on"), as(A.rep.id, "send", a0, "which option do you pick?", "--ask"), as(A.rep.id, "--ask", "send", a0, "wrong place for the flag"),
      as(A.rep.id, "send", b0, "not my project"), as(A.rep.id, "send", "beta/reporter", "to a reporter that is not there"), as(A.child.id, "send", "alpha/reporter", "a worker answers"),
      s("send", "gamma/solo", "nobody leads it"), s("send", a0), s("send", a0, ""), s("send", b1, "to a closed lead"), s("send", "nokey", "x"), s("board", "alpha"),
    ] },
    { name: "start", steps: [
      s("start", a0), s("start", "gamma/solo"), s("start", "gamma/solo"), s("start", a3), s("start", "gamma/none"), s("start"), s("status"), s("doctor"), s("board", "gamma"),
    ] },
    { name: "new", steps: [
      s("new", "gamma/idea", "build the thing"), s("new", "gamma/idea", "once more"), s("new", "alpha/gone", "a workspace from before metadata, found by its name"),
      s("new", b1, "after a lead that is closed"), s("new", "gamma/nogoal"), s("new", a2, "it has a lead"), s("status"), s("list"), s("doctor"),
      { argv: ["new", "gamma/tuned", "other settings"], env: { MISSION_LEAD: "codex/a-model", MISSION_MODE: "full-access", MISSION_THINKING: "low" } },
    ] },
    { name: "retire", steps: [s("retire", a1), s("retire", a0), s("retire", "gamma/solo"), s("retire", b0), s("retire", a2), s("status"), s("doctor"), s("retire")] },
    { name: "adopt", steps: [
      s("adopt", "gamma/solo"), as(A.solo.id, "adopt", "gamma/solo"), as(A.chat.id, "adopt", "gamma/shared"), as(A.chat.id, "adopt", a0), as(A.child.id, "adopt", a3),
      as(A.l1.id, "adopt", a1), as(A.orphan.id, "adopt", b1), as(A.nameless.id, "adopt", b0), as(A.solo.id, "adopt"), s("status"), s("doctor"),
    ] },
    // bash pads with printf, which counts bytes: a name with signs of two bytes gets fewer spaces
    { name: "a name with signs of two bytes", setup: (st) => { st.agents.find((x) => x.id === A.l1.id)!.labels.mission = "été"; }, steps: [s("status"), s("list")] },
    // Paseo says no: the bash CLI ends with the line of the paseo CLI, or goes on where it has a word of its own
    { name: "Paseo fails a message, a start and a change of a lead", setup: (st) => { st.fail = { send: "the agent is gone", run: "no such provider", update: "the daemon said no" }; }, steps: [
      s("send", a0, "a word"), as(A.l1.id, "send", a0, "from a lead"), s("start", "gamma/solo"), s("new", "gamma/idea", "a goal"), s("retire", a1), as(A.solo.id, "adopt", "gamma/solo"),
      s("doctor", "--fix"), s("status"),
    ] },
    { name: "Paseo fails metadata, a workspace and a schedule", setup: (st) => { st.fail = { "agent-meta": "metadata is closed", "ws-create": "no room", "ws-meta": "no tag", pause: "the schedule is stuck" }; }, steps: [
      s("start", "gamma/solo"), s("new", "alpha/gone", "a workspace from before metadata"), s("retire", a1), s("retire", a0), as(A.solo.id, "adopt", "gamma/solo"), s("doctor", "--fix"), s("status"), s("doctor"),
    ] },
    { name: "Paseo fails an archive", setup: (st) => { st.fail = { archive: "the agent is busy", "ws-archive": "the workspace is not empty" }; }, steps: [s("retire", a1), s("retire", b0), s("retire", "gamma/solo"), s("status")] },
    { name: "Paseo cannot be read", setup: (st) => { st.fail = { read: "the daemon is not there" }; }, steps: [
      s("status"), s("status", a0), s("list"), s("doctor"), s("doctor", "--fix"), s("board"), s("board", "alpha"), s("send", a0, "a word"), s("retire", a1), s("road", a0),
      // not here: start, new and adopt. There the bash CLI goes on after a read that failed (see the handoff file, Differences).
    ] },
    // a Paseo in disorder: what the doctor is for
    { name: "doctor of a mess", setup: (st) => {
      const find = (id: string) => st.agents.find((x) => x.id === id)!;
      // a second, older lead of the first mission
      st.agents.push({ ...find(A.l0.id), id: "ffffffff-ffff-4fff-8fff-ffffffffffff", status: "idle", createdAt: "2026-11-20T08:00:00.000Z", labels: { ...A.l0.labels, gen: "7" } });
      find(A.lb.id).workspaceId = "wks_0000000000000000";             // its workspace is gone
      find(A.l1.id).workspaceId = A.l0.workspaceId;                    // it sits in the workspace of another mission
      st.workspaces.push({ id: "wks_eeeeeeeeeeeeeeee", name: `m: ${m2}`, dir: `${ROOT}/proj/alpha`, createdAt: "2026-11-26T07:00:00.000Z", metadata: {}, background: false, archivedAt: null });
      find(A.l2.id).workspaceId = "wks_eeeeeeeeeeeeeeee";              // alone in a workspace with a name from before metadata
      find(A.rep.id).title = "the reporter, renamed by hand";
      find(A.chat.id).labels = { role: "lead", mission: "half" };      // a lead with half of its labels
      find(A.orphan.id).labels = { role: "lead", project: "alpha" };
      find(A.solo.id).labels = { role: "lead", project: "zeta", mission: "far", gen: "" };
    }, steps: [
      s("doctor"), s("status"), s("board"), s("board", "alpha"), s("list"), s("send", a0, "to two leads"), s("start", a0), s("retire", "zeta/far"),
      s("doctor", "--fix"), s("doctor"), s("status"), as(A.nameless.id, "adopt", a0),
    ] },
    { name: "reporter", steps: [
      s("reporter"), s("reporter", "zeta"), s("reporter", "alpha"), s("reporter", "beta"), s("reporter", "beta"), s("retire", "alpha/reporter"), s("reporter", "alpha"),
      { argv: ["reporter", "gamma"], env: { MISSION_REPORTER_THINKING: "medium" } }, s("status"),
    ] },
  ];
}
