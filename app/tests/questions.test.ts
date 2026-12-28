import { exits } from "@tinkered/cli/test";
import { createScope, type Scope } from "@tinkered/core";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";

import {
  asksQuestion,
  type Kept,
  OPEN_MOST,
  PAIRS_MOST,
  questionRules,
  questionStart,
  UNPINNED_MOST,
} from "@/questions/rules.server";

import { chatLog } from "./browser/chat-log";

// Which reply is the answer to which question of the human. A wrong pair is a fault; no pair is not.

const rulesOf = (scope: Scope.Handle) => scope.resolve(questionRules);

const held: {
  scope?: Scope.Handle;
  rules?: ReturnType<typeof rulesOf>;
  close?: () => Promise<unknown>;
} = {};

beforeAll(async () => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  held.scope = scope;
  held.rules = rulesOf(scope);
  held.close = () => scope.close();
});

afterAll(() => held.close?.());

const rules = () => {
  if (!held.rules) throw new Error("no rules");
  return held.rules;
};

type Log = ReturnType<typeof chatLog>;

/** The questions of a chat read in one go: `busy`: its last turn still runs. */
const keptOf = (
  log: Log,
  busy = false,
  before: readonly Kept[] = [],
  part = false,
  { hold = false, now = 1 } = {},
) => {
  const rows = log.page(10_000).entries.map(rules().row);
  return rules().after(before, rules().turns(rows), {
    agent: "a",
    server: "",
    epoch: "e1",
    part,
    turn: "",
    over: !busy,
    hold,
    now,
  });
};

/** Each question that shows: where it stands, and the reply that answers it ("?" a reply not known). */
const seen = (log: Log, all: readonly Kept[]) => {
  const text = (seq: number) => {
    const item: object = log.entries.find((one) => one.seqStart === seq)?.item ?? {};
    return String(Reflect.get(item, "text")).split("\n").at(-1);
  };
  return Object.fromEntries(
    rules()
      .view(all)
      .map((one) => [
        one.id.replace("mission-human-", ""),
        [
          one.pinned ? "pinned" : "unpinned",
          ...(one.answer ? [text(one.answer.seq)] : []),
          ...(one.missed ? [`? ${text(one.missed.seq)}`] : []),
        ].join(" "),
      ]),
  );
};

const view = (make: (log: Log) => void, busy = false) => {
  const log = chatLog();
  make(log);
  return seen(log, keptOf(log, busy));
};

test("a question and its answer with nothing between or after show nothing; the next question neither", () => {
  expect(
    view((log) => {
      log.ask("1", "How do I start?");
      log.call("Bash");
      log.say("Run it.");
      log.ends();
    }),
  ).toEqual({});
  expect(
    view((log) => {
      log.ask("1", "How do I start?");
      log.say("Run it.");
      log.ends();
      log.ask("2", "And how do I stop?", { turn: "t2" });
    }, true),
  ).toEqual({});
});

test("1. question, peer message, answer: pinned with no pair, and the place of the reply; with a mark it is the pair", () => {
  const ask = (mark: string) => (log: Log) => {
    log.ask("1", "How do I start the app?");
    log.peer();
    log.say(`${mark}Run it.`);
    log.ends();
  };
  expect(view(ask(""))).toEqual({ 1: "pinned ? Run it." });
  expect(view(ask("<!-- answers: how do i start the app -->\n"))).toEqual({
    1: "unpinned Run it.",
  });
});

test("2. question, answer, then a peer message: the pair is in Unpinned", () => {
  expect(
    view((log) => {
      log.ask("1", "How do I start?");
      log.say("Run it.");
      log.ends();

      log.peer({ turn: "t2" });
      log.say("Noted.", { turn: "t2" });
      log.ends("t2");
    }),
  ).toEqual({ 1: "unpinned Run it." });
});

test("3 and b. two questions, answered in the other order with marks: each its own; one answered: the other stays", () => {
  const two = (log: Log) => {
    log.ask("1", "How do I start the app?");
    log.ask("2", "Where is the log file?");
  };
  expect(view(two, true)).toEqual({ 1: "pinned", 2: "pinned" });

  const one = (log: Log) => {
    two(log);
    log.say("<!-- answers: where is the log -->\nIn the state folder.");
    log.ends();
  };
  // the reply says what it answers, so it is no maybe for the other
  expect(view(one)).toEqual({ 1: "pinned", 2: "unpinned In the state folder." });
  expect(
    view((log) => {
      one(log);
      log.peer({ turn: "t2" });
      log.say("<!-- answers: how do i start the app -->\nRun it.", { turn: "t2" });
      log.ends("t2");
    }),
  ).toEqual({ 1: "unpinned Run it.", 2: "unpinned In the state folder." });
});

test("4. two questions and one reply with no mark: no pair for both, and its place", () => {
  expect(
    view((log) => {
      log.ask("1", "How do I start?");
      log.ask("2", "Where is the log?");
      log.say("Like this.");
      log.ends();
    }),
  ).toEqual({ 1: "pinned ? Like this.", 2: "pinned ? Like this." });
});

test("5. a message in the running turn, of any sender, takes the one candidate away", () => {
  for (const more of [
    (log: Log) => log.peer(),
    (log: Log) => log.ask("2", "Go on."),
    (log: Log) => log.call("heartbeat"),
    (log: Log) => log.call("task_notification"),
    (log: Log) => log.call("agent_finished"),
    (log: Log) => log.call("change_request_update"),
  ]) {
    const got = view((log) => {
      log.ask("1", "How do I start?");
      log.call("Bash");
      more(log);
      log.say("Run it.");
      log.ends();
    });
    expect(got).toEqual({ 1: "pinned ? Run it." });
  }
});

test("the no-mark rule needs a whole turn the question began, that ended well with a reply, and no older open question", () => {
  const plain = (make: (log: Log) => void) =>
    view((log) => {
      make(log);
      // something after it, so that it shows
      log.peer({ turn: "t9" });
      log.say("Noted.", { turn: "t9" });
      log.ends("t9");
    });
  // no sign of a good end: stopped, failed, or an older Paseo
  expect(plain((log) => (log.ask("1", "How?"), log.say("Half of")))).toEqual({
    1: "pinned ? Half of",
  });
  expect(
    plain((log) => (log.ask("1", "How?"), log.say("[System Error] No credit"), log.ends())),
  ).toEqual({ 1: "pinned ? Noted." });
  // work after the last reply
  expect(
    plain((log) => (log.ask("1", "How?"), log.say("I look."), log.ends(), log.call("Bash"))),
  ).toEqual({
    1: "pinned ? I look.",
  });
  // the turn was there before the question
  expect(
    plain((log) => (log.say("At work."), log.ask("1", "How?"), log.say("So."), log.ends())),
  ).toEqual({
    1: "pinned ? So.",
  });
  // Paseo has no turn for a line of an old log
  expect(
    plain((log) => {
      log.ask("1", "How?", { turn: "" });
      log.say("So.", { turn: "" });
      const last = log.entries.at(-1);
      if (last) last.turnMetrics = [{}];
    }),
  ).toEqual({ 1: "pinned ? So." });
  // an older question is open: its answer may be this one
  expect(
    plain((log) => {
      log.ask("1", "How?");
      log.peer();
      log.say("Wait.");

      log.ends();
      log.ask("2", "And where?", { turn: "t2" });
      log.say("There.", { turn: "t2" });
      log.ends("t2");
    }),
  ).toEqual({ 1: "pinned ? Wait.", 2: "pinned ? There." });

  // a turn whose start was not read
  const log = chatLog();
  log.ask("1", "How?");
  log.say("So.");
  log.ends();
  log.peer({ turn: "t2" });
  expect(seen(log, keptOf(log, true, [], true))).toEqual({ 1: "pinned ? So." });
});

test("a question unpinned by hand blocks no later one, and a mark that names only it still brings its answer", () => {
  const log = chatLog();
  log.ask("1", "How do I start it?");
  log.peer();
  log.say("Wait.");
  log.ends();
  const off = keptOf(log).map((one) => ({ ...one, off: true }));
  expect(seen(log, off)).toEqual({ 1: "unpinned ? Wait." });

  const next = chatLog();
  next.state.seq = 10;
  next.ask("2", "And where?", { turn: "t2" });
  next.say("There.", { turn: "t2" });
  next.ends("t2");
  next.peer({ turn: "t3" });
  next.say("<!-- answers: how do i start it -->\nRun it.", { turn: "t3" });
  next.ends("t3");
  expect(seen(next, keptOf(next, false, off))).toEqual({
    1: "unpinned Run it.",
    2: "unpinned There.",
  });
  expect(
    rules()
      .view(keptOf(next, false, off))
      .map((one) => [one.pinned, one.fresh]),
  ).toEqual([
    [false, true],
    [false, true],
  ]);

  // with no mark it gets none
  const plain = chatLog();
  plain.ask("3", "Where is it?");
  const unpinned = keptOf(plain, true).map((one) => ({ ...one, off: true }));
  plain.say("Here.");
  plain.ends();
  plain.peer({ turn: "t2" });
  expect(seen(plain, keptOf(plain, false, unpinned))).toEqual({ 3: "unpinned ? Here." });
});

/** Two questions, the first unpinned with no answer; then a reply with this mark. */
const withOff = (first: string, second: string, mark: string) => {
  const log = chatLog();
  log.ask("1", first);
  log.peer();
  const off = keptOf(log, true).map((one) => ({ ...one, off: true }));
  log.ask("2", second);
  // two replies of one turn: the last one counts
  log.say(`<!-- answers: ${mark} -->\nWait.`);
  log.say(`<!-- answers: ${mark} -->\nHere.`);

  log.ends();
  log.peer({ turn: "t2" });
  return seen(log, keptOf(log, false, off));
};

test("a mark that also names an unpinned question with other words is no pair", () => {
  const start = "where do i find the log for the";
  expect(
    withOff(
      "Where do I find the log for the app?",
      "Where do I find the log for the server?",
      start,
    ),
  ).toEqual({ 1: "unpinned ? Here.", 2: "pinned ? Here." });
  // more words: it names one
  expect(
    withOff(
      "Where do I find the log for the app?",
      "Where do I find the log for the server?",
      `${start} server`,
    ),
  ).toEqual({ 1: "unpinned", 2: "unpinned Here." });
});

test("a broken mark beside right ones: those still pair", () => {
  expect(
    view((log) => {
      log.ask("1", "How do I start the app?");
      log.ask("2", "Where is the log file?");
      log.say("<!-- answers: how do i start the app -->\n<!-- answers: -->\nHere.");
      log.ends();
    }),
  ).toEqual({ 1: "unpinned Here.", 2: "pinned ? Here." });
});

test("the same question, unpinned and then asked again: the open one gets the answer", () => {
  expect(withOff("What is next?", "what is next", "what is next")).toEqual({
    1: "unpinned",
    2: "unpinned Here.",
  });
  // too long to know that the ends are the same
  const long = Array.from({ length: 80 }, (_, at) => `word${at}`).join(" ");
  const mark = long.split(" ").slice(0, 8).join(" ");
  expect(withOff(`${long} one?`, `${long} two?`, mark)).toEqual({
    1: "unpinned ? Here.",
    2: "pinned ? Here.",
  });
});

test("8. a mark that names none or two: no pair, the no-mark rule is off, and the place of that reply", () => {
  const asks = (text: string) =>
    view((log) => {
      log.ask("1", "How do I start the app?");
      log.say(text);
      log.ends();
      log.peer({ turn: "t2" });
    }, true);

  expect(asks("<!-- answers: where is the log -->\nRun it.")).toEqual({ 1: "pinned ? Run it." });
  expect(asks("<!-- answers: how do -->\nRun it.")).toEqual({ 1: "pinned ? Run it." });
  expect(asks("<!-- answers: -->\nRun it.")).toEqual({ 1: "pinned ? Run it." });
  expect(asks("<!-- answers: how do i start\nRun it.")).toEqual({ 1: "pinned ? Run it." });
  const long = Array.from({ length: 21 }, (_, at) => `w${at}`).join(" ");
  expect(
    view((log) => {
      log.ask("1", `${long}?`);
      log.say(`<!-- answers: ${long} -->\nRun it.`);
      log.ends();
      log.peer({ turn: "t2" });
    }, true),
  ).toEqual({ 1: "pinned ? Run it." });
  // equal starts: they differ at word 9
  const near = (mark: string) =>
    view((log) => {
      log.ask("1", "How do I move the app to the new host?");
      log.ask("2", "How do I move the app to the old host?");
      log.say(`<!-- answers: ${mark} -->\nLike this.`);
      log.ends();
    });
  expect(near("how do i move the app to the")).toEqual({
    1: "pinned ? Like this.",
    2: "pinned ? Like this.",
  });
  expect(near("how do i move the app to the old")).toEqual({
    1: "pinned",
    2: "unpinned Like this.",
  });
});

test("the same question asked twice: open twice, nothing moves; asked again after its answer, each has its own", () => {
  const mark = "<!-- answers: what is next -->\n";
  expect(
    view((log) => {
      log.ask("1", "What is next?");
      log.ask("2", "what is next");
      log.say(`${mark}The build.`);
      log.ends();
    }),
  ).toEqual({ 1: "pinned ? The build.", 2: "pinned ? The build." });
  expect(
    view((log) => {
      for (const [at, said] of ["The build.", "The test."].entries()) {
        const turn = `t${at + 1}`;
        log.ask(turn, "What is next?", { turn });
        log.peer({ turn });
        log.say(`${mark}${said}`, { turn });
        log.ends(turn);
      }
    }),
  ).toEqual({ t1: "unpinned The build.", t2: "unpinned The test." });
  // both have an answer: a third reply names none of them alone
  expect(
    view((log) => {
      for (const turn of ["t1", "t2"]) {
        log.ask(turn, "What is next?", { turn });
        log.say(`${mark}${turn}`, { turn });
        log.ends(turn);
      }
      log.peer({ turn: "t3" });
      log.say(`${mark}More.`, { turn: "t3" });
      log.ends("t3");
    }),
  ).toEqual({ t1: "unpinned t1", t2: "unpinned t2" });
});

test("three marks, one wrong: the other two pair, and the third says where to look", () => {
  expect(
    view((log) => {
      log.ask("1", "How do I start the app?");
      log.ask("2", "Where is the log file?");
      log.ask("3", "Who made this?");
      log.say(
        "<!-- answers: how do i start the app -->\n<!-- answers: where is the log file -->\n<!-- answers: who wrote this -->\nAll here.",
      );
      log.ends();
    }),
  ).toEqual({ 1: "unpinned All here.", 2: "unpinned All here.", 3: "pinned ? All here." });
});

test("of two replies in one turn the last is the answer; a later turn's reply changes no answer", () => {
  const mark = "<!-- answers: how do i start the app -->\n";
  expect(
    view((log) => {
      log.ask("1", "How do I start the app?");
      log.say(`${mark}I look.`);
      log.say(`${mark}Run it.`);
      log.say("WAITING: human");

      log.ends();
      log.ask("2", "Where is it?", { turn: "t2" });
      log.peer({ turn: "t2" });
      log.say(`${mark}Run it with bun.`, { turn: "t2" });
      log.ends("t2");
    }),
    // it names a question that has its answer, so it is no maybe for the other
  ).toEqual({ 1: "unpinned Run it.", 2: "pinned" });
});

test("a mark with no text under it is no answer, and an empty last reply neither", () => {
  const says = (...texts: string[]) =>
    view((log) => {
      log.ask("1", "How do I start the app?");
      for (const text of texts) log.say(text);
      log.ends();
      log.peer({ turn: "t2" });
    }, true);
  const mark = "<!-- answers: how do i start the app -->";

  expect(says("I look.", mark)).toEqual({ 1: "pinned ? I look." });
  expect(says("I look.", `${mark}\n  \n`)).toEqual({ 1: "pinned ? I look." });
  expect(says(mark)).toEqual({ 1: "pinned" });
  expect(says("I look.", "<!-- quiet -->")).toEqual({ 1: "pinned ? I look." });
  expect(says("I look.", " ")).toEqual({ 1: "pinned ? I look." });
});

test("another agent's reply answers only a question asked before it, on one server", () => {
  const log = chatLog();
  log.peer();
  log.say("<!-- answers: where is the log -->\nHere.");
  log.ends();
  /** The question, asked in the chat of the lead before this one. */
  const from = (seconds: number, server = "") => {
    const old = chatLog(Date.parse("2026-12-28T10:00:00Z") + seconds * 1000);
    old.ask("1", "Where is the log?");
    old.peer();
    return keptOf(old, true).map((one) => ({ ...one, agent: "old", server }));
  };
  const got = (before: readonly Kept[]) => seen(log, keptOf(log, false, before));

  expect(got(from(-60))).toEqual({ 1: "unpinned Here." });
  // asked later, or at the same moment: not this one's answer, also no maybe
  expect(got(from(60))).toEqual({ 1: "pinned" });
  expect(got(from(1))).toEqual({ 1: "pinned" });
  // the clocks of two servers are not one clock
  expect(got(from(-60, "srv"))).toEqual({ 1: "pinned ? Here." });
});

test("an open question of another server with the same words makes a mark unclear: no pair", () => {
  const old = chatLog();
  old.ask("far", "Where is the log for the app?");
  old.peer();
  const far = keptOf(old, true).map((one) => ({ ...one, agent: "old", server: "srv" }));
  const log = chatLog(Date.parse("2026-12-28T11:00:00Z"));
  log.ask("1", "Where is the log for the server?");
  log.peer();
  log.say("<!-- answers: where is the log -->\nHere.");
  log.ends();

  expect(seen(log, keptOf(log, false, far))).toEqual({
    1: "pinned ? Here.",
    far: "pinned ? Here.",
  });
});

test("lines of an old log that all have the time they were read: no pair by time", () => {
  const old = chatLog();
  old.ask("1", "Where is the log?");
  old.peer();
  const before = keptOf(old, true).map((one) => ({ ...one, agent: "old" }));
  const log = chatLog();
  const at = Date.parse("2026-12-28T11:00:00Z");
  log.peer({ at });
  log.say("<!-- answers: where is the log -->\nHere.", { at });
  log.ends();

  expect(seen(log, keptOf(log, false, before))).toEqual({ 1: "pinned ? Here." });
});

test("turns read once more, with the questions after them known, pair as at first", () => {
  const log = chatLog();
  log.ask("1", "How?");
  log.say("So.");
  log.ask("2", "Where?", { turn: "t2" });
  log.peer({ turn: "t2" });
  const before = keptOf(log, true);
  expect(seen(log, before)).toEqual({ 1: "pinned ? So.", 2: "pinned" });

  log.ends();
  expect(seen(log, keptOf(log, true, before))).toEqual({ 1: "unpinned So.", 2: "pinned" });
});

test("no answer before the turn ends well: not while it is written, not from a stopped turn", () => {
  const mark = "<!-- answers: how do i start the app -->\n";
  const asked = (log: Log) => {
    log.ask("1", "How do I start the app?");
    log.peer();
    log.say(`${mark}Run it.`);
  };
  expect(view(asked, true)).toEqual({ 1: "pinned" });
  expect(view(asked)).toEqual({ 1: "pinned ? Run it." });
});

test("a mark answers no question asked after it", () => {
  expect(
    view((log) => {
      log.ask("1", "Start it?");
      log.say("<!-- answers: where is the log file -->\nHere.");
      log.ask("2", "Where is the log file?");
      log.say("I look.");
      log.ends();
    }),
  ).toEqual({ 1: "pinned ? Here.", 2: "pinned" });
});

test("12. the mark lower down, in code or in a quote does nothing", () => {
  for (const text of [
    "```\n<!-- answers: how do i start the app -->\n```",
    "So:\n<!-- answers: how do i start the app -->",
  ]) {
    const got = view((log) => {
      log.ask("1", "How do I start the app?");
      log.peer();
      log.say(text);
      log.ends();
    });
    expect(Object.values(got)[0]).toMatch(/^pinned \?/);
  }
});

test("signs, short questions and Vietnamese, made of one sign or of two", () => {
  const pairs = (question: string, mark: string) =>
    view((log) => {
      log.ask("1", question);
      log.peer();
      log.say(`<!-- answers: ${mark} -->\nYes.`);
      log.ends();
    })[1] === "unpinned Yes.";

  expect(pairs(`Is "a<b>" --> \`x\` right, or not?`, "is a b x right or not")).toBe(true);
  expect(pairs("Why?", "why")).toBe(true);
  expect(pairs("Why not?", "why")).toBe(false);
  expect(
    pairs(
      "Khi n\u{e0}o xong vi\u{1ec7}c n\u{e0}y?",
      "khi na\u{300}o xong vie\u{323}\u{302}c na\u{300}y",
    ),
  ).toBe(true);
  expect(pairs("Khi n\u{e0}o xong vi\u{1ec7}c n\u{e0}y?", "khi nao xong viec nay")).toBe(false);
  // no word in it: only the no-mark rule can pair it
  expect(pairs("??", "")).toBe(false);
  expect(
    view((log) => {
      log.ask("1", "??");
      log.say("Yes.");
      log.ends();
      log.peer({ turn: "t2" });
    }, true),
  ).toEqual({ 1: "unpinned Yes." });
});

test("what is a question", () => {
  const asks = (input: string) => held.scope?.run(asksQuestion, { input });
  for (const text of [
    "Is it done?",
    "is it done",
    "xong ch\u{1b0}a？",
    "\u{647}\u{644}\u{61f}",
    "Ok good.\n\nWhat about the rest?",
    "what's next",
    "Can you look",
  ]) {
    expect(asks(text), text).toBe(true);
  }
  for (const text of [
    "Go on.",
    "Do it",
    "do that now",
    "Whatever.",
    "See https://x.y/a?b=c",
    "Run `a ? b : c`",
    "```\nwhy?\n```",
    "Q59 Which menu?: A",
    "/compact what?",
    "",
  ]) {
    expect(asks(text), text).toBe(false);
  }
});

/** This many questions, the oldest first, each in a turn of its own and answered if `paired`. */
const many = (count: number, paired: boolean) => {
  const log = chatLog();
  for (let at = 1; at <= count; at++) {
    const turn = `t${at}`;
    log.ask(`${at}`, `What is number ${at}?`, { turn });
    if (paired) log.say(`<!-- answers: what is number ${at} -->\n${at}`, { turn });
    if (paired) log.ends(turn);
  }
  return log;
};

const ids = (all: readonly Kept[]) => all.map((one) => one.id.replace("mission-human-", ""));

test("a chat keeps its newest pairs, by when each got its answer; an open question that gets one stays to read", () => {
  // all of one step stay; the next step drops the oldest
  const pairs = keptOf(many(PAIRS_MOST + 1, true));
  expect(pairs).toHaveLength(PAIRS_MOST + 1);
  const quiet = chatLog();
  expect(ids(keptOf(quiet, false, pairs, false, { now: 2 }))[0]).toBe("2");

  // the oldest question of all gets its answer last: the first pair goes, not this one
  const log = chatLog();
  log.ask("open", "Where is the oldest open one?");
  log.peer();
  const open = keptOf(log, true);
  log.say("<!-- answers: where is the oldest open one -->\nHere.");
  log.ends();
  const before = pairs.slice(1).map((one) => ({ ...one, agent: "other" }));
  const all = keptOf(log, false, [...open, ...before], false, { now: 2 });
  expect(all).toHaveLength(PAIRS_MOST);
  expect(all.find((one) => one.id === "mission-human-open")?.answer).toBeTruthy();
});

test("of more than 100 open questions the oldest go to Unpinned, and stay there to read", () => {
  const log = many(OPEN_MOST + 3, false);
  const all = keptOf(log, true);
  expect(all).toHaveLength(OPEN_MOST + 3);
  expect(ids(all.filter((one) => one.off))).toEqual(["1", "2", "3"]);
  expect(seen(log, all)[3]).toBe("unpinned");
  expect(seen(log, all)[4]).toBe("pinned");

  // Unpinned is full, all moved there before: the one that comes now stays, though its question is the oldest
  const old = all.slice(3);
  const off = old.map((one) => ({ ...one, id: `off-${one.id}`, off: true, left: 1 }));
  expect(off).toHaveLength(UNPINNED_MOST);
  const more = chatLog(Date.parse("2026-12-28T12:00:00Z"));
  more.ask("new", "And one more?", { turn: "t200" });
  const next = keptOf(more, true, [...old, ...off], false, { now: 2 });
  expect(next.find((one) => one.id === "mission-human-4")).toMatchObject({ off: true, left: 2 });
  expect(next.filter((one) => one.off)).toHaveLength(UNPINNED_MOST);
  expect(next.some((one) => one.id === "off-mission-human-4")).toBe(false);
});

test("a long question keeps its start in whole words, enough for the longest mark", () => {
  const words = Array.from({ length: 80 }, (_, at) => `word${at}`).join(" ");
  const { scope } = held;
  if (!scope) throw new Error("no scope");
  const { text, cut } = scope.run(questionStart, { input: words });

  expect(cut).toBe(true);
  expect(text.length).toBeLessThanOrEqual(240);
  expect(words.startsWith(`${text} `)).toBe(true);
  expect(scope.run(questionStart, { input: "Why\n\n not?" })).toEqual({
    text: "Why not?",
    cut: false,
  });
});

test("a rewind takes its questions, and opens the ones its replies answered", () => {
  const log = chatLog();
  log.ask("1", "How do I start the app?");
  log.peer();
  log.say("Wait.");
  log.ends();
  const back = log.ask("2", "Where is it?", { turn: "t2" });
  log.say("<!-- answers: how do i start the app -->\nRun it.", { turn: "t2" });
  log.ends("t2");
  const all = keptOf(log);

  expect(seen(log, all)).toEqual({ 1: "unpinned Run it.", 2: "pinned" });
  const after = rules().rewound(all, { agent: "a", server: "", epoch: "e1" }, back, 100);
  expect(seen(log, after)).toEqual({ 1: "pinned" });
  expect(rules().rewound(all, { agent: "b", server: "", epoch: "e1" }, back, 100)).toEqual(all);
  // the same numbers in another epoch are other lines
  expect(rules().rewound(all, { agent: "a", server: "", epoch: "e2" }, back, 100)).toEqual(all);
});

test("lines numbered anew: a mark still finds the question asked before, and a question read again takes its new place", () => {
  const log = chatLog();
  log.ask("1", "How do I start the app?");
  log.peer();
  const before = keptOf(log).map((one) => ({ ...one, epoch: "e0", seq: 900 }));
  const next = chatLog();
  next.peer({ turn: "t2" });
  next.say("<!-- answers: how do i start the app -->\nRun it.", { turn: "t2" });
  next.ends("t2");
  expect(seen(next, keptOf(next, false, before))).toEqual({ 1: "unpinned Run it." });

  const [again] = keptOf(log, false, before);
  expect([again?.epoch, again?.seq]).toEqual(["e1", 1]);
});
