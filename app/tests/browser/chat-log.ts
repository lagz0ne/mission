import type { TimelinePage } from "@/paseo/daemon";

// An agent's chat as Paseo keeps it, for the tests of the human's questions: lines with a number, a turn and a time, read
// in pages; a turn that ended well has turnMetrics on its last reply; a rewind takes lines out and says so.

type Entry = {
  item: object;
  turnId?: string;
  timestamp: string;
  seqStart: number;
  seqEnd: number;
  turnMetrics?: object[];
};

type Cursor = { epoch: string; seq: number };

export type Said = { turn?: string; at?: number };

export function chatLog(start = Date.parse("2026-12-28T10:00:00Z")) {
  const entries: Entry[] = [];
  const gone: { seq: number; retireFromSeq: number }[] = [];
  const state = { seq: 0, now: start, epoch: "e1", reads: 0, down: false };
  const add = (item: object, { turn = "t1", at }: Said = {}) => {
    state.seq++;
    state.now = at ?? state.now + 1000;
    entries.push({
      item,
      ...(turn ? { turnId: turn } : {}),
      timestamp: new Date(state.now).toISOString(),
      seqStart: state.seq,
      seqEnd: state.seq,
    });
    return state.seq;
  };
  const placeOf = (seq = 0) => (seq ? { epoch: state.epoch, seq } : null);
  /** The lines after a place, the oldest first. */
  const newer = (limit: number, seq: number) => {
    const all = entries.filter((one) => one.seqEnd > seq);
    const shown = all.slice(0, limit);
    const hasNewer = shown.length < all.length;
    const last = (hasNewer ? shown.at(-1)?.seqEnd : undefined) ?? state.seq;
    return {
      entries: shown,
      retirements: gone.filter((one) => one.seq > seq && one.seq <= last),
      startCursor: placeOf(shown[0]?.seqStart),
      endCursor: placeOf(last),
      reset: false,
      hasOlder: false,
      hasNewer,
    };
  };
  /** The newest lines, or the ones before a place. */
  const older = (limit: number, before?: Cursor) => {
    const all = entries.filter((one) => !before || one.seqStart < before.seq);
    const shown = all.slice(-limit);
    return {
      entries: shown,
      retirements: [],
      startCursor: placeOf(shown[0]?.seqStart),
      endCursor: placeOf(state.seq),
      hasOlder: shown.length < all.length,
      hasNewer: false,
    };
  };
  const tool = (name: string) => ({
    type: "tool_call",
    name,
    status: "completed",
    error: null,
    callId: `${name}-${state.seq}`,
    detail: { type: "plain_text", text: "ok" },
  });
  const log = {
    entries,
    state,
    /** The human's message, its id as the app makes one. */
    ask: (id: string, text: string, said?: Said) =>
      add({ type: "user_message", text, clientMessageId: `mission-human-${id}` }, said),
    /** A message of another sender: a lead's send. */
    peer: (said?: Said) =>
      add({ type: "user_message", text: "(from the lead of x/y) Ready." }, said),
    call: (name: string, said?: Said) => add(tool(name), said),
    say: (text: string, said?: Said) => add({ type: "assistant_message", text }, said),
    /** More of the last line, as a reply that is written grows. */
    grow: (text: string) => {
      const last = entries.at(-1);
      if (!last) return;
      last.item = { type: "assistant_message", text };
      state.seq++;
      last.seqEnd = state.seq;
    },
    /** The turn ended well: Paseo says so on its last reply. */
    ends: (turn = "t1") => {
      const last = entries.findLast(
        (one) => one.turnId === turn && Reflect.get(one.item, "type") === "assistant_message",
      );
      if (last) last.turnMetrics = [{ label: "Model", value: "m" }];
    },
    /** The human went back to before this line: it and all after it leave. */
    rewind: (from: number) => {
      entries.splice(0, entries.length, ...entries.filter((one) => one.seqStart < from));
      state.seq++;
      gone.push({ seq: state.seq, retireFromSeq: from });
    },
    page: (limit: number, after?: Cursor, before?: Cursor): TimelinePage => {
      state.reads++;
      if (state.down) throw new Error("Paseo is down");

      const lost = after !== undefined && (after.epoch !== state.epoch || after.seq > state.seq);
      const page =
        after && !lost ? newer(limit, after.seq) : { ...older(limit, before), reset: lost };
      return JSON.parse(JSON.stringify(page));
    },
  };

  return log;
}
