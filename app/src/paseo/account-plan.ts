import { operation } from "@tinkered/core";

import type { Work } from "./account-move-contract";
import type { RetireRow, Taker } from "./account-retire";

// What happens to each piece of work when its account goes (the human, 12-25: "system should yell me their state"):
// what is alive moves to another account, the rest is archived. The human changes a row with a tap; a row that works or
// waits for them only moves.

const DAY = 24 * 3_600_000;

/** What the words and the picks are read against: the retired missions ("<project>/<slug>"), and the time. */
export type Seen = { retired: readonly string[]; now: number };

/** Its own mission, when that one is retired. */
const retiredOwn = operation({
  label: "accounts.plan.retired",
  run: (_, { input: { row, seen } }: { input: { row: Work; seen: Seen } }) =>
    row.missions.some((one) => one.role !== "started" && seen.retired.includes(one.key)),
});

/** Whether it is alive: it works, asks, has a mission that is not retired, or was used in the last 24 hours. */
const alive = operation({
  label: "accounts.plan.alive",
  depends: { retiredOwn },
  run: ({ retiredOwn }, { input }: { input: { row: Work; seen: Seen } }) => {
    const { row, seen } = input;
    if (row.state === "works" || row.state === "asks") return true;
    if (row.missions.some((one) => !seen.retired.includes(one.key))) return true;
    if (row.heartbeat || retiredOwn.run({ input })) return false;

    // not known when: it is never called old
    const used = Date.parse(row.at);
    return Number.isNaN(used) || seen.now - used < DAY;
  },
});

/** A row's state in plain words: "Working now", "Lead of create/tool-max", "At rest · 3 d". */
export const wordOf = operation({
  label: "accounts.plan.word",
  depends: { retiredOwn },
  run: ({ retiredOwn }, { input }: { input: { row: Work; seen: Seen } }): string => {
    const { row, seen } = input;
    if (row.state === "works") return "Working now";
    if (row.state === "asks") return "Waits for you";

    const has = row.missions.find((one) => !seen.retired.includes(one.key));
    if (has) return { lead: "Lead of ", doer: "Doer of ", started: "Started " }[has.role] + has.key;
    if (retiredOwn.run({ input })) return "Mission retired";

    const minutes = Math.max(0, Math.floor((seen.now - Date.parse(row.at)) / 60_000));
    const age = () => {
      if (Number.isNaN(minutes)) return "";
      if (minutes < 60) return " · " + minutes + " min";
      return minutes < 2880
        ? " · " + Math.floor(minutes / 60) + " h"
        : " · " + Math.floor(minutes / 1440) + " d";
    };
    return (row.state === "closed" ? "Closed" : "At rest") + age();
  },
});

/** The accounts that can take every one of these rows, each on its own server; the one with most room first. */
export const targetsOf = operation({
  label: "accounts.plan.targets",
  run: (
    _,
    { input }: { input: { rows: readonly RetireRow[]; takers: readonly Taker[] } },
  ): { key: string; name: string; room: number | null }[] => {
    const servers = [...new Set(input.rows.map((row) => row.server))];
    const by = Map.groupBy(input.takers, (one) => one.key);
    return [...by.values()]
      .filter((mine) => servers.every((server) => mine.some((one) => one.server === server)))
      .flatMap(([one]) => (one ? [{ key: one.key, name: one.name, room: one.room }] : []))
      .toSorted((a, b) => (b.room ?? -1) - (a.room ?? -1));
  },
});

/** What each row does: the human's pick, else by whether it is alive. Archiving a chat takes the ones it started. */
export const picksOf = operation({
  label: "accounts.plan.picks",
  depends: { alive },
  run: (
    { alive },
    { input: { rows, seen } }: { input: { rows: readonly RetireRow[]; seen: Seen } },
  ): RetireRow[] => {
    const wants = rows.map((row) => {
      const only = row.state === "works" || row.state === "asks";
      const pick = only || (row.want ? row.want === "move" : alive.run({ input: { row, seen } }));
      return { ...row, only, pick: pick ? ("move" as const) : ("archive" as const) };
    });

    const moves = new Set(
      wants.filter((row) => row.pick === "move").map((row) => row.server + "/" + row.id),
    );
    // a chat it started moves: an archive would take that one too
    return wants.map((row) =>
      row.under.some((id) => moves.has(row.server + "/" + id))
        ? { ...row, only: true, pick: "move" }
        : row,
    );
  },
});

/** The one button's words: "Move 2, archive 6 and remove". */
export const planWords = operation({
  label: "accounts.plan.words",
  run: (
    _,
    { input: { rows, end } }: { input: { rows: readonly RetireRow[]; end: string } },
  ): string => {
    const moves = rows.filter((row) => row.pick === "move").length;
    const parts = [
      ...(moves ? ["move " + moves] : []),
      ...(rows.length > moves ? ["archive " + (rows.length - moves)] : []),
    ];
    const said = parts.length ? parts.join(", ") + " and " + end : end;
    return said.charAt(0).toUpperCase() + said.slice(1);
  },
});

/** The rows that move. */
export const movesOf = operation({
  label: "accounts.plan.moves",
  run: (_, { input: rows }: { input: readonly RetireRow[] }) =>
    rows.filter((row) => row.pick === "move"),
});
