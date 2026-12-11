import { capsule, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { host } from "@repo/src/mission/deps.ts";
import { legs, readLedger } from "@repo/src/mission/ledger.ts";
import { text } from "@repo/src/mission/text.ts";

import { boardApi, type Leg, type LegState, legStates } from "./contract";

// The ledgers, read through the mission tools of the repo (`../src/mission`): the same reader and
// the same road as the command line. Read only: nothing here writes a ledger.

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

/** One mission from its ledger: the road (`legs` of the mission tools) and the last line a lead wrote. */
export const missionOf = operation({
  label: "ledgers.mission",
  input: z.object({ project: z.string(), slug: z.string(), file: z.string() }),
  depends: { readLedger, legs, text, stateOf, leadState },
  run: (d, { input }) => {
    const lines = d.readLedger.run({ input: input.file });
    const road: Leg[] = d.legs.run({ input: lines }).map((l) => ({
      leg: l.leg,
      state: d.stateOf.run({ input: l.state }),
      text: l.text == null ? "" : d.text.S(l.text),
      since: l.since,
    }));
    // the last line said by a lead, as the board of the command line counts it (not the tool's own lines)
    const last = lines
      .filter((l) => l.by !== "mission" && l.by != null && typeof l.t === "string")
      .map((l) => d.text.S(l.t))
      .reduce((a, b) => (b > a ? b : a), "");
    return { project: input.project, slug: input.slug, legs: road, state: d.leadState.run({ input: road }), last };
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
      missions: slugs.map((slug) => missionOf.run({ input: { project: input, slug, file: `${folder}/${slug}.jsonl` } })),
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
    const names = (h.list(dir) ?? []).filter((n) => !n.startsWith("_") && h.isDir(`${dir}/${n}`)).sort();
    const projects = names.map((name) => projectOf.run({ input: name }));
    const asks = projects.flatMap((p) =>
      p.missions.flatMap((m) =>
        m.legs
          .filter((l) => l.state === "ask")
          .map((l) => ({ project: m.project, slug: m.slug, leg: l.leg, text: l.text, since: l.since })),
      ),
    );
    return { projects, asks };
  },
});

/**
 * The ledgers on the server. The cmd gives the folder and the host of the mission tools, and
 * fills the board's call with `read`: `board.api({ implement: { "board.read": ledgers.read } })`.
 */
export const ledgers = capsule({
  label: "ledgers",
  config: { dir: ledgerDir.required, host: host.required },
  exports: { read: readBoard },
});
