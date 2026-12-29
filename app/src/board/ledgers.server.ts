import { watch } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { parseNames } from "@repo/shared/names.ts";
import { cardPath, PIN_CARD, pinsOf, standing } from "@repo/shared/pins.ts";
import { transition } from "@repo/shared/review.ts";
import { accountWait } from "@repo/src/mission/account-wait.ts";
import { host } from "@repo/src/mission/deps.ts";
import { append } from "@repo/src/mission/ledger-cmds.ts";
import { legOf, legs, legSpan, lstate, MAIL_KINDS, readLedger } from "@repo/src/mission/ledger.ts";
import { text } from "@repo/src/mission/text.ts";
import type { Line } from "@repo/src/mission/types.ts";
import { capsule, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import {
  boardApi,
  type ChatPins,
  type FormerName,
  formerNames,
  landedMax,
  leg,
  type Leg,
  type LegState,
  legStates,
  type Mission,
  missions,
  type Pin,
  pins,
  pinsApi,
} from "./contract";
import { readAskKey, readPinKey } from "./question-key";

// The ledgers, read through the mission tools of the repo (`../src/mission`): the same reader and
// the same road as the command line. Two writes: the human's answer to an ask, as `mission note`, and a pin the human
// takes off, as `mission unpin`.

/** The folder of the ledgers: one folder per project, one `<slug>.jsonl` per mission. */
const ledgerDir = tag<string>({ label: "ledgers.dir" });

/** A state the ledger wrote, as one of the five; a word the board does not know shows as next. */
export const stateOf = operation({
  label: "ledgers.stateOf",
  input: z.string(),
  run: (_, { input }): LegState => legStates.find((s) => s === input) ?? "next",
});

/** The state a mission's strip shows: an ask first, then now, then next; done when all are done. */
export const leadState = operation({
  label: "ledgers.leadState",
  input: z.array(z.object({ state: z.enum(legStates) })),
  run: (_, { input }): LegState => {
    const live = input.filter((l) => l.state !== "cut");
    const order = ["ask", "now", "next"] as const;
    const first = order.find((s) => live.some((l) => l.state === s));
    if (first) return first;
    return live.length > 0 ? "done" : "next";
  },
});

/** The leg a mission's row shows and its line; `said` is what a lead wrote last on the now leg. */
export const focusOf = operation({
  label: "ledgers.focus",
  input: z.object({ legs: z.array(leg), said: z.string() }),
  run: (_, { input }) => {
    const asks = input.legs.filter((l) => l.state === "ask");
    const now = input.legs.find((l) => l.state === "now");
    const last = input.legs.findLast((l) => l.state !== "cut");

    if (asks[0]) return { leg: asks[0].leg, text: asks[0].text, more: asks.length - 1 };
    if (now) return { leg: now.leg, text: input.said || now.text, more: 0 };
    return { leg: last?.leg ?? "", text: last?.text ?? "", more: 0 };
  },
});

/** One mission from its ledger: the road (`legs` of the mission tools) and the last line a lead wrote. */
/**
 * What landed on a mission, the newest first: each stream its lead closed (not the Done-when reviews, `dw.<n>`) with
 * what it opened for and its check at close, and each leg marked done (the last time it was).
 */
export const landedOf = operation({
  label: "ledgers.landed",
  depends: { lstate, text },
  run: ({ lstate, text: t }, { input }: { input: readonly Line[] }) => {
    const ships = lstate
      .run({ input })
      .filter((s) => !s.open && !s.stream.startsWith("dw."))
      .map((s) => ({
        at: s.at,
        kind: "ship" as const,
        leg: s.leg || s.stream.split(".")[0] || "",
        title: t.txt(input.findLast((l) => l.kind === "open" && l.stream === s.stream)?.text),
        text: t.txt(s.last),
        result: s.res,
        proof: s.res_proof || s.proof,
      }));

    const done = input
      .filter((l) => l.kind === "leg" && l.state === "done" && typeof l.leg === "string")
      .map((l) => ({
        at: t.S(l.t),
        kind: "leg" as const,
        leg: t.S(l.leg),
        title: t.S(l.leg),
        text: t.txt(l.text),
        result: "",
        proof: "",
      }));
    const lastDone = [...new Map(done.map((one) => [one.leg, one])).values()];

    // each retire, with what it parked and freed (`mission retire` writes it last, on the mission's own stream)
    const retires = input
      .filter((l) => l.kind === "step" && l.stream === "-" && t.S(l.text).startsWith(retiredWord))
      .map((l) => ({
        at: t.S(l.t),
        kind: "retire" as const,
        leg: "",
        title: "Retired",
        text: t.S(l.text).slice(retiredWord.length),
        result: "",
        proof: "",
      }));

    return [...ships, ...lastDone, ...retires]
      .sort((a, b) => (a.at < b.at ? 1 : -1))
      .slice(0, landedMax);
  },
});

/**
 * Its open streams, each with its leg (its own, else the stream's first part), who opened it (the open line's `by`)
 * and when it last moved: what a doer's row reads to name the leg it holds (pair-phone).
 */
export const openOf = operation({
  label: "ledgers.open",
  depends: { lstate, legOf, text },
  run: (
    { lstate, legOf, text: t },
    { input }: { input: { lines: readonly Line[]; legs: readonly string[] } },
  ) =>
    lstate
      .run({ input: input.lines })
      .filter((s) => s.open)
      .map((s) => ({
        stream: s.stream,
        // as the ledger finds it (ledger.homeOf), on the road with no cut leg: its own leg, by name, then by word; else none
        leg:
          input.legs.find((leg) => leg === s.leg) ||
          input.legs.find((leg) => legOf.run({ input: { stream: s.stream, leg, by: "name" } })) ||
          input.legs.find((leg) => legOf.run({ input: { stream: s.stream, leg, by: "word" } })) ||
          "",
        by: t.S(input.lines.findLast((l) => l.kind === "open" && l.stream === s.stream)?.by),
        at: s.at,
      })),
});

/** The words `mission retire` starts its last line with. */
const retiredWord = "retired: ";

/** A ledger's host step (mission start --host): "host: <name> (<checkout> there; gen <n>)", or "host: here". A name may
 *  hold spaces (a label): all of it before the checkout. */
const hostWord = /^host: (\S.*?)(?: \(.* there; gen \d+\))?$/;

/** The linked host the mission's lead runs on: its last host step's name; "here" for none, or a step that says so. */
export const hostOf = operation({
  label: "ledgers.host",
  depends: { text },
  run: ({ text: t }, { input }: { input: readonly Line[] }) => {
    const step = input.findLast(
      (l) => l.kind === "step" && l.stream === "-" && hostWord.test(t.S(l.text)),
    );
    return hostWord.exec(step ? t.S(step.text) : "")?.[1] ?? "here";
  },
});

/**
 * When the mission was retired, if it still is: its last retire, with no line of a lead after it ("" when it runs, or
 * never retired). `mission start` writes no line; its new lead's first line ends the retire.
 */
export const retiredOf = operation({
  label: "ledgers.retired",
  depends: { text },
  run: ({ text: t }, { input }: { input: readonly Line[] }) => {
    const retire = input.findLast(
      (l) => l.kind === "step" && l.stream === "-" && t.S(l.text).startsWith(retiredWord),
    );
    if (!retire) return "";

    const since = t.S(retire.t);
    const led = input.some(
      (l) => typeof l.by === "string" && l.by !== "human" && l.by !== "mission" && t.S(l.t) > since,
    );
    return led ? "" : since;
  },
});

/**
 * When an ask was answered: the newest human: note on its leg after it was last asked (`asked`, the leg's last line),
 * as the board writes one (answerOf), or a lead or the chat passes one on; none, no field. The leg asked again (a new
 * since, or a follow-up ask line) is open again.
 */
export const answeredOf = operation({
  label: "ledgers.answered",
  depends: { text },
  run: (
    { text: t },
    { input }: { input: { lines: readonly Line[]; leg: string; asked: string } },
  ) => {
    const said = input.lines.findLast(
      (l) =>
        l.kind === "note" &&
        l.leg === input.leg &&
        /^human:/i.test(t.S(l.text)) &&
        t.S(l.t) > input.asked,
    );
    return said ? { answered: t.S(said.t) } : {};
  },
});

const lineSaid = z.record(z.string(), z.unknown());

/**
 * The lines of a ledger as the board shows them. A line cut in the middle (a full disk, a stop in a write) is passed
 * over: the mission tools stop on it, but one such line must not take every mission off the board.
 */
const boardLines = operation({
  label: "ledgers.lines",
  input: z.string(),
  depends: { host: host.required },
  run: ({ host }, { input }): Line[] =>
    (host.get().read(input) ?? "").split("\n").flatMap((text) => {
      try {
        const said = lineSaid.safeParse(JSON.parse(text));
        const mail = said.success && MAIL_KINDS.includes(String(said.data.kind));
        return said.success && !mail ? [said.data] : [];
      } catch {
        return [];
      }
    }),
});

export const missionOf = operation({
  label: "ledgers.mission",
  input: z.object({ project: z.string(), slug: z.string(), file: z.string() }),
  depends: {
    dir: ledgerDir,
    host: host.required,
    accountWait,
    boardLines,
    legs,
    text,
    stateOf,
    leadState,
    focusOf,
    landedOf,
    retiredOf,
    hostOf,
    openOf,
    answeredOf,
  },
  run: (d, { input }) => {
    const lines = d.boardLines.run({ input: input.file });
    const road: Leg[] = d.legs.run({ input: lines }).map((l) => ({
      leg: l.leg,
      state: d.stateOf.run({ input: l.state }),
      text: l.text == null ? "" : d.text.S(l.text),
      textAt: l.at,
      since: l.since,
      // an ask with its answer on the leg (b-answered): when it came; it stays an ask until its lead moves it on
      ...(l.state === "ask" ? d.answeredOf.run({ input: { lines, leg: l.leg, asked: l.at } }) : {}),
      // depth (12-14): the leg it is under and the legs it waits on, when there are any
      ...(l.under == null ? {} : { under: l.under }),
      ...(l.waits.length === 0 ? {} : { waits: l.waits }),
    }));
    // the last line said by a lead, as the board of the command line counts it (not the tool's own lines)
    const last = lines
      .filter((l) => l.by !== "mission" && l.by != null && typeof l.t === "string")
      .map((l) => d.text.S(l.t))
      .reduce((a, b) => (b > a ? b : a), "");

    // what a lead wrote last on the now leg: a line of the leg, or of one of its streams (`<leg>.<x>`)
    const now = road.find((l) => l.state === "now")?.leg;
    const said = lines
      .filter(
        (l) =>
          l.by !== "mission" &&
          l.kind !== "pin" &&
          (l.leg === now || String(l.stream).split(".")[0] === now),
      )
      .map((l) => d.text.txt(l.text))
      .findLast((t) => t !== "");
    // how it runs, as its ledger says (new-new): a long run; the main checkout, when that is the last word on where
    const steps = lines
      .filter((l) => l.kind === "step" && l.stream === "-")
      .map((l) => d.text.S(l.text));
    const main =
      steps.findLast((s) => s === "checkout: main" || /^worktree( made| gone)?: /.test(s)) ===
      "checkout: main";
    const away = d.hostOf.run({ input: lines });
    // the road a stream may be on: no cut leg (as ledger.homeOf)
    const open = d.openOf.run({
      input: { lines, legs: road.filter((one) => one.state !== "cut").map((one) => one.leg) },
    });

    return {
      project: input.project,
      slug: input.slug,
      legs: road,
      accountWait: d.accountWait.run({
        input: {
          raw: d.host.get().read(`${d.dir}/.account-waits.json`),
          key: `${input.project}/${input.slug}`,
        },
      }),
      state: d.leadState.run({ input: road }),
      last,
      focus: d.focusOf.run({ input: { legs: road, said: said ?? "" } }),
      landed: d.landedOf.run({ input: lines }),
      retired: d.retiredOf.run({ input: lines }),
      ...(steps.includes("run: long") ? { long: true } : {}),
      ...(main ? { main: true } : {}),
      ...(away === "here" ? {} : { host: away }),
      ...(open.length === 0 ? {} : { open }),
    };
  },
});

/** The missions of one project folder, by slug; the reporter's ledger is no mission. */
export const projectOf = operation({
  label: "ledgers.project",
  input: z.string(),
  depends: { dir: ledgerDir, host: host.required, missionOf },
  run: ({ dir, host, missionOf }, { input }) => {
    const folder = `${dir}/${input}`;
    const slugs = (host.get().list(folder) ?? [])
      .filter((n) => n.endsWith(".jsonl") && n !== "reporter.jsonl")
      .map((n) => n.slice(0, -".jsonl".length))
      .sort();
    return {
      name: input,
      missions: slugs.map((slug) =>
        missionOf.run({ input: { project: input, slug, file: `${folder}/${slug}.jsonl` } }),
      ),
    };
  },
});

/** The board: each project folder with its missions, and every leg that waits on the human. */
export const readBoard = operation({
  label: "ledgers.read",
  input: boardApi["board.read"].input,
  depends: { dir: ledgerDir, host: host.required, projectOf },
  run: ({ dir, host, projectOf }) => {
    const h = host.get();
    const names = (h.list(dir) ?? [])
      .filter((n) => !n.startsWith("_") && h.isDir(`${dir}/${n}`))
      .sort();
    const projects = names.map((name) => projectOf.run({ input: name }));
    // a retired mission's asks wait for its next lead, not on the human
    const asks = projects.flatMap((p) =>
      p.missions
        .filter((m) => m.retired === "")
        .flatMap((m) =>
          m.legs
            .filter((l) => l.state === "ask")
            .map((l) => ({
              project: m.project,
              slug: m.slug,
              leg: l.leg,
              text: l.text,
              since: l.since,
              ...(l.answered === undefined ? {} : { answered: l.answered }),
            })),
        ),
    );
    return { projects, asks };
  },
});

/** One mission in full: each leg with its goal, last word, notes and streams, as `mission leg show`. */
export const detailOf = operation({
  label: "ledgers.detail",
  input: boardApi["mission.read"].input,
  depends: {
    dir: ledgerDir,
    host: host.required,
    boardLines,
    legs,
    legSpan,
    hostOf,
    lstate,
    legOf,
    text,
    stateOf,
  },
  run: (d, { input }) => {
    const there =
      d.host.get().list(`${d.dir}/${input.project}`)?.includes(`${input.slug}.jsonl`) ?? false;
    if (!there || input.slug === "reporter") return { kind: "missing" } as const;

    const lines = d.boardLines.run({ input: `${d.dir}/${input.project}/${input.slug}.jsonl` });
    const streams = d.lstate.run({ input: lines }).map((x) => ({
      leg: x.leg,
      stream: x.stream,
      open: x.open,
      at: x.at,
      last: d.text.txt(x.last),
      check: x.check,
      proof: x.proof,
      result: x.res,
      resultAt: x.res_at,
    }));
    const road = d.legs.run({ input: lines }).map((g) => {
      const span = d.legSpan.run({ input: { lines, leg: g.leg } });
      return {
        leg: g.leg,
        state: d.stateOf.run({ input: g.state }),
        goal: d.text.txt(lines[span.seg]?.text ?? g.text),
        text: d.text.txt(g.text),
        since: g.since,
        ...(g.under == null ? {} : { under: g.under }),
        ...(g.waits.length === 0 ? {} : { waits: g.waits }),
        notes: span.notes.map((n) => ({ at: d.text.txt(n.t), text: d.text.txt(n.text) })).reverse(),
        streams: streams
          .filter((x) =>
            d.legOf.run({ input: { stream: x.stream, leg: g.leg, by: "mine", streamLeg: x.leg } }),
          )
          .map(({ leg: _leg, ...x }) => x),
      };
    });

    const away = d.hostOf.run({ input: lines });
    return {
      kind: "found",
      project: input.project,
      slug: input.slug,
      legs: road,
      ...(away === "here" ? {} : { host: away }),
    } as const;
  },
});

/**
 * The human's answer to an ask, kept on its leg as `mission note` keeps a note: the same line, by
 * human, its text `human: <answer>`. The leg must be on the road and not cut, as for the command.
 */
export const answerOf = operation({
  label: "ledgers.answer",
  input: boardApi["ask.answer"].input,
  depends: {
    dir: ledgerDir,
    host: host.required,
    readLedger,
    legs,
    retiredOf,
    append,
    text,
    answeredOf,
  },
  run: async (d, { input, clock }) => {
    const file = `${d.dir}/${input.project}/${input.slug}.jsonl`;
    const missing = {
      kind: "refused",
      why: `no leg ${input.leg} on the road of ${input.project}/${input.slug}`,
    } as const;
    if (input.slug === "reporter" || !d.host.get().exists(file)) return missing;

    // the lock `mission note` and `mission leg` take: the road read here is the road written on
    const free = await d.host.get().flock(`${file}.road.lock`, 20);
    if (free === "busy") return { kind: "refused", why: "the road is busy. Try again." } as const;

    try {
      const lines = d.readLedger.run({ input: file });
      const { since } = input;
      const text = `human: ${input.text}`;
      // A lost acknowledgement can come back as a retry after the leg has already moved on.
      const recorded = () =>
        since !== undefined &&
        lines.some(
          (one) =>
            one.kind === "note" &&
            one.by === "human" &&
            one.leg === input.leg &&
            one.text === text &&
            d.text.S(one.t) >= since,
        );
      if (recorded()) return { kind: "noted" } as const;

      const road = d.legs.run({ input: lines });
      const current = road.find((one) => one.leg === input.leg && one.state !== "cut");
      if (!current) return missing;

      const conflict = () => {
        const { since: asked = current.at, answered } = input;
        if (current.state === "ask" && current.at !== asked) {
          return "The question changed. Check it before trying again.";
        }

        if (answered === undefined) return undefined;
        const { answered: latest = "" } = d.answeredOf.run({
          input: { lines, leg: input.leg, asked },
        });
        if (latest !== answered) return "Another answer came first. Check it before trying again.";
        return undefined;
      };
      const why = conflict();
      if (why) return { kind: "refused", why } as const;

      const line: Line = {
        t: d.text.iso(clock.currentTimeMillis()),
        by: "human",
        kind: "note",
        leg: input.leg,
        text,
      };
      // an answer sends the leg back to its doer, and what rests on it back to its lead, as the command does. A
      // retired mission has no doer to go on, and a line in a doer's name would end the retire (retiredOf): the note
      // alone waits there for its next lead.
      const changes = d.retiredOf.run({ input: lines })
        ? [line]
        : transition(
            lines,
            road,
            line,
            "human",
            "",
            () => false,
            (why) => {
              throw new Error(why);
            },
          );
      d.append.run({ input: { file, line, changes } });
      return { kind: "noted" } as const;
    } finally {
      await free();
    }
  },
});

/** A line of a pin in a ledger. Most ledgers have none: their lines are not parsed for it. */
const hasPin = /"kind":\s*"pin"/;

/** The text of a pin's card, from its file beside the ledger; null when it is gone, too big, or no card file at all. */
const cardOf = operation({
  label: "ledgers.card",
  input: z.object({ file: z.string(), card: z.string() }),
  depends: { host: host.required },
  run: ({ host }, { input }) => {
    const path = cardPath(input.file, input.card);
    return path === null || host.get().size(path) > PIN_CARD ? null : host.get().read(path);
  },
});

/** The pins that stand in one chat, the newest first, as the mission command reads them (shared/pins.ts). */
export const pinsIn = operation({
  label: "ledgers.pins",
  input: z.string(),
  depends: { host: host.required, boardLines, cardOf },
  run: ({ host, boardLines, cardOf }, { input: file }): Pin[] => {
    if (!hasPin.test(host.get().read(file) ?? "")) return [];

    return standing(pinsOf(boardLines.run({ input: file }))).map(({ off: _, card, ...one }) => {
      if (card === "") return { ...one, card };
      const text = cardOf.run({ input: { file, card } });
      return text === null ? { ...one, card: "", gone: true } : { ...one, card: text };
    });
  },
});

/** The ask and pin keys a check names, when they read. */
const standsKeysOf = operation({
  label: "ledgers.stands.keys",
  input: boardApi["question.stands"].input,
  depends: { readAskKey, readPinKey },
  run: ({ readAskKey, readPinKey }, { input }) => {
    const ask = input.ask === undefined ? undefined : readAskKey.run({ input: input.ask });
    const pin = input.pin === undefined ? undefined : readPinKey.run({ input: input.pin });

    return { ask, pin };
  },
});

/** Whether a key the check names did not read. */
const standsMissingOf = operation({
  label: "ledgers.stands.missing",
  input: z.object({
    asked: z.boolean(),
    ask: z.boolean(),
    pinned: z.boolean(),
    pin: z.boolean(),
  }),
  run: (_, { input }) => (input.asked && !input.ask) || (input.pinned && !input.pin),
});

/** Whether the check names neither an ask nor a pin. */
const standsNoneOf = operation({
  label: "ledgers.stands.none",
  input: z.object({ ask: z.boolean(), pin: z.boolean() }),
  run: (_, { input }) => !input.ask && !input.pin,
});

/** Whether the ask a waited reply names still stands, read fresh under the road lock. */
const askStandOf = operation({
  label: "ledgers.stands.ask",
  input: z.object({ project: z.string(), slug: z.string(), leg: z.string(), since: z.string() }),
  depends: { dir: ledgerDir, host: host.required, readLedger, legs },
  run: async (d, { input }) => {
    if (input.slug === "reporter") return "missing" as const;

    const file = `${d.dir}/${input.project}/${input.slug}.jsonl`;
    if (!d.host.get().exists(file)) return "missing" as const;

    const free = await d.host.get().flock(`${file}.road.lock`, 20);
    if (free === "busy") throw new Error("the road is busy");

    try {
      const lines = d.readLedger.run({ input: file });
      const road = d.legs.run({ input: lines });
      const one = road.find((leg) => leg.leg === input.leg);
      if (one?.state !== "ask") return "missing" as const;

      return one.at === input.since ? ("stands" as const) : ("newer" as const);
    } finally {
      await free();
    }
  },
});

/** Whether the pin a waited reply names still stands, read fresh under the road lock. */
const pinStandOf = operation({
  label: "ledgers.stands.pin",
  input: z.object({ project: z.string(), slug: z.string(), name: z.string(), at: z.string() }),
  depends: { dir: ledgerDir, host: host.required, pinsIn },
  run: async (d, { input }) => {
    const file = `${d.dir}/${input.project}/${input.slug}.jsonl`;
    if (!d.host.get().exists(file)) return false;

    const free = await d.host.get().flock(`${file}.road.lock`, 20);
    if (free === "busy") throw new Error("the road is busy");

    try {
      return d.pinsIn
        .run({ input: file })
        .some((one) => one.pin === input.name && one.at === input.at);
    } finally {
      await free();
    }
  },
});

/** Whether the ask or pin a waited reply names still stands, read fresh under the road lock. */
export const standsOf = operation({
  label: "ledgers.stands",
  input: boardApi["question.stands"].input,
  depends: {
    keysOf: standsKeysOf,
    missingOf: standsMissingOf,
    noneOf: standsNoneOf,
    askStand: askStandOf,
    pinStand: pinStandOf,
  },
  run: async (d, { input }) => {
    const keys = d.keysOf.run({ input });
    const missing = d.missingOf.run({
      input: {
        asked: input.ask !== undefined,
        ask: keys.ask !== undefined,
        pinned: input.pin !== undefined,
        pin: keys.pin !== undefined,
      },
    });
    if (missing) return { kind: "changed", newer: false } as const;

    const none = d.noneOf.run({
      input: { ask: keys.ask !== undefined, pin: keys.pin !== undefined },
    });
    if (none) return { kind: "stands" } as const;

    if (keys.ask) {
      const state = await d.askStand.run({ input: keys.ask });
      if (state === "missing") return { kind: "changed", newer: false } as const;
      if (state === "newer") return { kind: "changed", newer: true } as const;
    }

    if (keys.pin) {
      const there = await d.pinStand.run({ input: keys.pin });
      if (!there) return { kind: "changed", newer: false } as const;
    }

    return { kind: "stands" } as const;
  },
});

/**
 * The human takes a pin off: the same line as `mission unpin`, by human. The pin goes as they saw it (`at`): one an agent
 * changed since stays, as they have not read it. One that is off already, or is not there, is off: nothing is written.
 */
export const unpinOf = operation({
  label: "ledgers.unpin",
  input: pinsApi["pin.off"].input,
  depends: { dir: ledgerDir, host: host.required, pinsIn, append, text },
  run: async (d, { input, clock }) => {
    const file = `${d.dir}/${input.project}/${input.slug}.jsonl`;
    if (!d.host.get().exists(file)) return { kind: "off" } as const;

    // the lock `mission pin` takes: the pin read here is the one the line takes off
    const free = await d.host.get().flock(`${file}.road.lock`, 20);
    if (free === "busy") return { kind: "refused", why: "the ledger is busy. Try again." } as const;

    try {
      const pin = d.pinsIn.run({ input: file }).find((one) => one.pin === input.pin);
      if (!pin) return { kind: "off" } as const;
      if (pin.at !== input.at) return { kind: "changed" } as const;

      const t = d.text.iso(clock.currentTimeMillis());
      const line: Line = { t, by: "human", kind: "unpin", pin: input.pin, who: "human" };
      d.append.run({ input: { file, line } });
      return { kind: "off" } as const;
    } finally {
      await free();
    }
  },
});

/**
 * The old names of the missions, from names.json beside the ledgers, as the mission command reads it. The command stops
 * on a file that is not right; the board goes on with no names.
 */
export const formerNamesOf = operation({
  label: "ledgers.formerNames",
  depends: { dir: ledgerDir, host: host.required },
  run: ({ dir, host }): FormerName[] => {
    const h = host.get();
    try {
      return Object.entries(parseNames(h.read(`${dir}/names.json`))).map(([name, { key }]) => {
        const [project = "", slug = ""] = name.split("/");
        const [toProject = "", toSlug = ""] = key.split("/");
        return {
          project,
          slug,
          to: { project: toProject, slug: toSlug },
          own: h.exists(`${dir}/${name}.jsonl`),
        };
      });
    } catch {
      return [];
    }
  },
});

/** The files of the ledger folder itself that the board reads. */
const boardFiles = new Set([".account-waits.json", "names.json"]);

/** A lead writes lines in bursts: a ledger is read again this long after its last change. */
const settle = 150;

/**
 * Keeps the live board's `missions` and `pins` as the ledgers are: all of them once the server starts, then
 * each ledger a moment after it changes. A folder that comes or goes reads them all again.
 */
export const follow = resource({
  label: "ledgers.follow",
  depends: {
    dir: ledgerDir,
    host: host.required,
    readBoard,
    missionOf,
    pinsIn,
    formerNamesOf,
    missions: missions.controller,
    pins: pins.controller,
    names: formerNames.controller,
  },
  factory: (
    { dir, host, readBoard, missions, missionOf, pinsIn, pins, formerNamesOf, names },
    { defer, closing },
  ) => {
    const waiting = new Map<string, ReturnType<typeof setTimeout>>();
    const self = {
      /** Setting an identical row would make every tab request the whole board again. */
      put: (one: Mission) => {
        const before = missions.of({ project: one.project, slug: one.slug }).get();
        if (!isDeepStrictEqual(before, one)) missions.set(one);
      },
      /** The pins of one chat; with none, it has no member. */
      pin: (project: string, slug: string) => {
        const now = pinsIn.run({ input: `${dir}/${project}/${slug}.jsonl` });
        const before = pins.of({ project, slug }).get();
        if (now.length === 0) {
          if (before) pins.delete({ project, slug });
          return;
        }

        const one: ChatPins = { project, slug, pins: now };
        if (!isDeepStrictEqual(before, one)) pins.set(one);
      },
      /** The old names, as names.json and the ledgers are now. */
      named: () => {
        const now = formerNamesOf.run();
        for (const { project, slug } of names.get()) {
          const stays = now.some((one) => one.project === project && one.slug === slug);
          if (!stays) names.delete({ project, slug });
        }

        for (const one of now) {
          const before = names.of({ project: one.project, slug: one.slug }).get();
          if (!isDeepStrictEqual(before, one)) names.set(one);
        }
      },
      /** Every mission of the folder; one that left it leaves the board. */
      all: () => {
        self.named();
        const projects = readBoard.run({ input: {} }).projects;
        const found = projects.flatMap((p) => p.missions);
        const kept = new Set(found.map((m) => `${m.project}/${m.slug}`));

        for (const gone of missions.get()) {
          if (!kept.has(`${gone.project}/${gone.slug}`)) {
            missions.delete({ project: gone.project, slug: gone.slug });
          }
        }
        for (const one of found) self.put(one);

        // each chat with a ledger, a Project chat too; and one whose ledger went
        const chats = [
          ...found,
          ...projects.map((one) => ({ project: one.name, slug: "reporter" })),
          ...pins.get(),
        ];
        for (const { project, slug } of chats) self.pin(project, slug);
      },
      /** One ledger, or its mission gone with its file. The reporter's holds pins, and no mission. */
      one: (project: string, slug: string) => {
        self.pin(project, slug);
        if (slug === "reporter") return;

        // a ledger that comes or goes changes what its name does
        self.named();
        const there = host.get().list(`${dir}/${project}`)?.includes(`${slug}.jsonl`) ?? false;
        if (!there) return missions.delete({ project, slug });

        self.put(
          missionOf.run({ input: { project, slug, file: `${dir}/${project}/${slug}.jsonl` } }),
        );
      },
      /**
       * Whether a change can change the board. A ledger's (it has a slug) can. The folder also
       * holds agent profiles, evidence and state files, and those change all the time: a read of every ledger for each
       * kept the server busy. The board (readBoard) reads the project folders, their ledgers, the account waits and the
       * names, so of the rest only a folder that comes, a project that goes and those two files count. No name can be any of them:
       * Bun gives undefined, not null, for a change of the ledger folder itself.
       */
      counts: (name: string | null | undefined, slug: string) => {
        if (slug !== "") return true;
        if (name === null || name === undefined) return true;
        if (boardFiles.has(name)) return true;
        if (name.includes("/") || name.startsWith("_")) return false;
        return (
          host.get().isDir(`${dir}/${name}`) || missions.get().some((one) => one.project === name)
        );
      },
      /** What changed, as the watch names it: a ledger reads itself again; else all are read, when it counts. */
      changed: (_event: string, name: string | null | undefined) => {
        const [, project = "", slug = ""] = /^([^/_][^/]*)\/([^/]+)\.jsonl$/.exec(name ?? "") ?? [];
        if (!self.counts(name, slug)) return;

        const key = slug === "" ? "" : `${project}/${slug}`;

        clearTimeout(waiting.get(key));
        waiting.set(
          key,
          setTimeout(() => {
            waiting.delete(key);
            // the scope closes: its reads refuse before the timers below are cleared
            if (closing.aborted) return;
            if (key === "") self.all();
            else self.one(project, slug);
          }, settle),
        );
      },
    };

    // A folder that is not there yet has nothing to watch: the board stays empty.
    if (host.get().isDir(dir)) {
      const watcher = watch(dir, { recursive: true }, self.changed);
      defer(() => watcher.close());
    }
    // The first read writes the cell, so it runs after this build.
    self.changed("start", null);
    defer(() => {
      for (const timer of waiting.values()) clearTimeout(timer);
    });
    return self;
  },
});

/**
 * The ledgers on the server. The cmd gives the folder and the host of the mission tools, and
 * fills the board's calls: `board.api({ implement: { "board.read": ledgers.read, "mission.read": ledgers.detail } })`.
 * From its start it keeps the live board (`board.live`) as the ledgers change.
 */
export const ledgers = capsule({
  label: "ledgers",
  config: { dir: ledgerDir.required, host: host.required },
  exports: {
    read: readBoard,
    detail: detailOf,
    stands: standsOf,
    answer: answerOf,
    unpin: unpinOf,
    follow,
  },
  hooks: {
    async start({ next, load }) {
      const done = await next();
      await load(follow, { role: "worker", explain: "Keeps the live board as the ledgers change" });
      return done;
    },
  },
});
