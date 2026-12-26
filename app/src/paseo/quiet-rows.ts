import { resource, tag } from "@tinkered/core";

import { chatDays, clock } from "./chat-time";
import { keyedRuns, lines, marksOf } from "./feed";
import { quietRules } from "./quiet";
import { subagents } from "./subagents";

const agent = tag<string>({ label: "paseo.quiet.agent" });

/** Equal endpoints stop a streaming chunk before it reaches the list. */
const boundaries = resource({
  label: "paseo.quiet.boundaries",
  config: { agent: agent.required },
  depends: (c) => ({
    part: lines.where({ agent: c.agent }),
    rules: quietRules,
    helpers: subagents.where({ agent: c.agent }),
  }),
  factory: ({ part, rules, helpers }) =>
    rules
      .turns(
        [...part.get()].sort((a, b) => a.at - b.at),
        new Set([...helpers.get()].map((one) => one.callId).filter(Boolean)),
      )
      .map((pair) => pair.join(","))
      .join(" "),
});

export type ChatRun = { key: string; day?: string; ids: string; first: number; last: number };

export type QuietRun = {
  key: string;
  day?: string;
  rows: ChatRun[];
  first: number;
  last: number;
  count: number;
  label: string;
};

const homes = resource({
  label: "paseo.quiet.keys",
  config: { agent: agent.required },
  factory: () => new Map<number, string>(),
});

/** Key by a surviving turn, even when another page joins the front of a run. A day starts a new run. */
export const chatRuns = resource({
  label: "paseo.quiet.rows",
  config: { agent: agent.required },
  depends: (c) => ({
    all: keyedRuns(c),
    ends: boundaries(c),
    days: chatDays(c),
    marks: marksOf(c),
    homes: homes(c),
    device: clock({}),
  }),
  factory: ({ all, ends, days, marks, homes, device }) => {
    const clock = device.get();
    const labels = days.get();
    const stamps = new Map(marks.get().map((m) => [m.at, m.time]));
    const span = (one: QuietRun) => {
      const begin = one.rows.find((row) => stamps.get(row.first));
      const first = begin && clock.instant(stamps.get(begin.first) ?? "");
      const last = one.rows.findLast((row) => stamps.get(row.last));
      const end = last && clock.instant(stamps.get(last.last) ?? "");
      const across = first && end && first.toDateString() !== end.toDateString();

      const times = [first, end].flatMap((date) => {
        if (!date) return [];
        const short = clock.short.format(date);
        return [across ? clock.day.format(date) + " " + short : short];
      });
      return [...new Set(times)].join(" to ");
    };
    const rows = all
      .get()
      .split(" ")
      .filter(Boolean)
      .map((run): ChatRun => {
        const [key = "", ids = ""] = run.startsWith("~") ? run.split(":") : [run, run];
        const parts = ids.split(",");
        return {
          key,
          day: labels.get(run),
          ids,
          first: Number(parts[0]),
          last: Number(parts.at(-1)),
        };
      });

    const turns = new Map<number, number>();
    for (const pair of ends.get().split(" ")) {
      const [first, last] = pair.split(",");
      if (last) turns.set(Number(first), Number(last));
    }
    // A timer or job can start with untimed steps. Lift the first message's day
    // above the fold before adjoining turns are joined. Keep later days inside.
    const liftDay = (row: ChatRun, at: number, last: number) => {
      for (let i = at; i < rows.length; i++) {
        const part = rows[i];
        if (!part || part.first > last) return;
        if (!stamps.get(part.first)) continue;

        row.day = part.day;
        if (part !== row) delete part.day;
        return;
      }
    };

    const was = homes.get();
    const result: (ChatRun | QuietRun)[] = [];
    const append = (row: ChatRun, last: number) => {
      const prev = result.at(-1);
      if (prev && "rows" in prev && !row.day) {
        prev.count++;
        prev.last = last;
        prev.rows.push(row);
        return prev;
      }
      const next: QuietRun = {
        key: "",
        day: row.day,
        rows: [row],
        first: row.first,
        last,
        count: 1,
        label: "",
      };
      result.push(next);
      return next;
    };

    let group: QuietRun | undefined;
    rows.forEach((row, at) => {
      const last = turns.get(row.first);
      if (last !== undefined) {
        liftDay(row, at, last);
        group = append(row, last);
      } else if (group && row.last <= group.last) group.rows.push(row);
      else result.push(row);
    });
    const now = new Map<number, string>();
    const used = new Set<string>();
    const name = (one: QuietRun) => {
      const keys = one.rows.filter((row) => turns.has(row.first)).map((row) => row.first);
      const key = keys.map((at) => was.get(at)).find((k) => k && !used.has(k)) ?? "q" + one.first;
      used.add(key);
      for (const at of keys) now.set(at, key);

      one.key = key;
      const range = span(one);
      one.label = [one.count + " quiet update" + (one.count === 1 ? "" : "s"), range]
        .filter(Boolean)
        .join(" · ");
    };

    for (const one of result) if ("rows" in one) name(one);

    was.clear();
    for (const [at, key] of now) was.set(at, key);
    return result;
  },
});
