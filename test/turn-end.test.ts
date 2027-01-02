// The road nudge reads the end of a lead's chat after each turn. Paseo reads it from its store in one thread, so the last
// rows are read first and the whole turn only when they may not give the same text (leg paseo-reads).
import { describe, expect, test } from "bun:test";

import { END_ROWS, type EndRead, type Entry, lastText, turnEnd } from "../server/lead-hooks.ts";

const row = (turnId: string, type: string, text = ""): Entry => ({ turnId, item: { type, text } });
const many = (n: number, turnId: string, type: string): Entry[] => Array.from({ length: n }, (_, i) => row(turnId, type, `${type} ${i}`));

/** Where Paseo's last turn starts: at another turn id, and with no id at a prompt or a switch of the provider
 *  (@getpaseo/protocol timeline-turn, continuesTimelineTurn). */
const lastTurn = (rows: Entry[]): number => {
  let i = rows.length - 1;
  for (; i > 0; i--) {
    const a = rows[i - 1]!, b = rows[i]!;
    if (a.turnId !== undefined && b.turnId !== undefined ? a.turnId !== b.turnId : ["user_message", "provider_switch"].includes(b.item.type)) break;
  }
  return i;
};
/** A chat as Paseo serves it: the last rows of it, or, with whole turns, the last turn. */
const chat = (rows: Entry[]) => {
  const asks: string[] = [];
  let served = 0;
  const read: EndRead = async ({ limit, wholeTurns }) => {
    asks.push(wholeTurns ? "whole turn" : `last ${limit}`);
    const from = wholeTurns ? lastTurn(rows) : Math.max(0, rows.length - limit);
    served += rows.length - from;
    return { agent: { labels: { role: "lead" } }, entries: rows.slice(from), hasOlder: from > 0 };
  };
  return { read, asks, served: () => served };
};
/** What the whole turn alone gives, as before. */
const whole = async (rows: Entry[], turnId: string) => lastText((await chat(rows).read({ direction: "tail", limit: 1, wholeTurns: true, projection: "projected" })).entries, turnId);
const look = async (rows: Entry[], turnId = "t") => {
  const c = chat(rows), got = await turnEnd(c.read, turnId);
  expect(got.text).toBe(await whole(rows, turnId));
  expect(got.labels).toEqual({ role: "lead" });
  return { asks: c.asks, served: c.served(), text: got.text };
};
const old = [row("s", "user_message", "go"), ...many(40, "s", "tool_call"), row("s", "assistant_message", "done")];

describe("the end of a turn is read once, and small", () => {
  test("a long turn that ends after a tool call: one read of the last rows", async () => {
    const got = await look([...old, ...many(500, "t", "tool_call"), row("t", "assistant_message", "the news"), row("t", "reasoning", "hm"), row("t", "assistant_message", "WAITING: human - x")]);
    expect(got).toEqual({ asks: [`last ${END_ROWS}`], served: END_ROWS, text: "the news\nWAITING: human - x" });
  });
  test("a short turn with no tool call, after another turn: one read", async () => {
    expect((await look([...old, row("t", "user_message", "go on"), row("t", "assistant_message", "yes")])).asks).toEqual([`last ${END_ROWS}`]);
  });
  test("a whole chat shorter than the read: one read", async () => {
    expect((await look([row("t", "user_message", "go"), row("t", "assistant_message", "yes")])).asks).toEqual([`last ${END_ROWS}`]);
  });
  test("a text longer than the rows read, with no tool call in them: the whole turn is read, and no word is lost", async () => {
    const got = await look([...old, row("t", "tool_call"), ...many(END_ROWS + 5, "t", "assistant_message")]);
    expect(got.asks).toEqual([`last ${END_ROWS}`, "whole turn"]);
    expect(got.text!.split("\n")).toHaveLength(END_ROWS + 5);
  });
  test("a command of the user inside the turn, with no turn id: the whole read, which starts there", async () => {
    for (const type of ["user_message", "provider_switch"]) {
      const untagged: Entry = { item: { type, text: "/goal pause" } };
      const got = await look([...old, row("t", "tool_call"), row("t", "assistant_message", "the road"), untagged, row("t", "assistant_message", "WAITING: jobs - x")]);
      expect(got).toMatchObject({ asks: [`last ${END_ROWS}`, "whole turn"], text: "WAITING: jobs - x" });
    }
  });
  test("a newer turn started before the read: the whole turn says so, as before", async () => {
    const got = await look([...old, row("t", "assistant_message", "x"), row("u", "user_message", "more")]);
    expect(got).toMatchObject({ asks: [`last ${END_ROWS}`, "whole turn"], text: null });
  });
});
