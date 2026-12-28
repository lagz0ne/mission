import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { makeTestClock, preset } from "@tinkered/core/testing";
import { expect, onTestFinished, test } from "vite-plus/test";

import { chatKey, questions } from "@/board/contract";
import { link, paseoServer, type Told } from "@/paseo/bridge.server";
import { fsModule } from "@/paseo/own.server";
import { moveQuestions, questionDisk, questionServer, seeAnswer } from "@/questions/keeper.server";
import { UNPINNED_MOST } from "@/questions/rules.server";

import { chatLog } from "./browser/chat-log";
import { fakeLink } from "./browser/paseo-side";

// The human's questions on the server: read from the chats with no tab open, kept in the state folder, the same after a
// restart, a compaction, a new account and a new lead.

type Log = ReturnType<typeof chatLog>;

const began = Date.parse("2026-12-28T10:00:00Z");

type Row = { id: string; status: string; provider: string; labels: Record<string, string> };

/** An agent, as the daemon lists it: the lead of x/y, or what `labels` says. */
const agent = (id: string, status = "idle", labels: Record<string, string> = {}): Row => ({
  id,
  status,
  provider: "claude",
  labels: { role: "lead", project: "x", mission: "y", ...labels },
});

type Entry = Extract<Told, { kind: "upsert" }>["entry"];

const entryOf = (row: Row, updatedAt: string): Entry =>
  JSON.parse(
    JSON.stringify({
      agent: {
        ...row,
        title: row.id,
        workspaceId: "w",
        cwd: "/repo",
        createdAt: "2026-12-28T09:00:00Z",
        updatedAt,
        pendingPermissions: [],
      },
      project: { projectName: "x" },
    }),
  );

const host = {
  serverId: "srv",
  label: "far",
  targetDescription: "ssh://far",
  status: "online",
  enabled: true,
};

/**
 * A server on these chats, by "<server> <agent>", from a minute before they begin. `dir`: its state folder, which
 * outlives it.
 */
async function server(
  logs: Record<string, Log>,
  dir: string,
  now = began - 60_000,
  more: ReturnType<typeof preset>[] = [],
) {
  const clock = makeTestClock({ now });
  const asked: string[] = [];
  const far: { tell?: (told: Told) => void } = {};
  const work = { pending: 0 };
  const track = async <T>(one: Promise<T>): Promise<T> => {
    work.pending++;
    try {
      return await one;
    } finally {
      work.pending--;
    }
  };
  const realFs = await import("node:fs/promises");
  const tracked = new Set<PropertyKey>(["readFile", "mkdir", "writeFile", "rename", "rm"]);
  const fs = new Proxy(realFs, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      if (tracked.has(key) && typeof value === "function") {
        return (...args: unknown[]) => track(Promise.resolve(Reflect.apply(value, target, args)));
      }
      return value;
    },
  });
  const fake = fakeLink([], false, {
    hosts: async () => ({ self: { label: "home" }, hosts: [host] }),
    watchHost: (_server, listener) => {
      far.tell = listener;
      listener({ kind: "all", entries: [] });
      return () => undefined;
    },
    timeline: async (id, limit, after, before, on = "") => {
      return track(
        (async () => {
          asked.push(`${on} ${id}`);
          const log = logs[`${on} ${id}`];
          if (!log) throw new Error("no such chat");
          return log.page(limit, after, before);
        })(),
      );
    },
  });
  const scope = await createScope({
    clock,
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      paseoServer({ url: "ws://test/ws", env: {} }),
      questionServer({ env: { APP_STATE_DIR: dir } }),
    ],
    presets: [preset(link, async () => fake.link), preset(fsModule, async () => fs), ...more],
  }).ready;
  const moves = { count: 0 };
  /** What the daemon of a server says of an agent. */
  const tell = (told: Told, on = "") => (on === "" ? fake.tell(told) : far.tell?.(told));
  /** The rests after a read go by, and what waits is read. */
  const rest = async () => {
    const settled = async () => {
      const limit = Date.now() + 5000;
      for (;;) {
        await new Promise((done) => setTimeout(done, 1));
        if (work.pending === 0) {
          await new Promise((done) => setTimeout(done, 0));
          if (work.pending === 0) return;
        }
        if (Date.now() > limit) throw new Error("the read or store did not settle");
      }
    };
    for (let at = 0; at < 5; at++) {
      await new Promise((done) => setTimeout(done, 12));
      await settled();
      clock.advance(2000);
    }
  };
  // the mirrors have what the daemons list: no agent yet
  await rest();
  let open = true;
  const close = async () => {
    if (open) await scope.close();
    open = false;
  };
  onTestFinished(close);

  return {
    scope,
    clock,
    asked,
    rest,
    close,
    /** The agent moves: its row changes, and its chat is read. */
    moves: async (one: Row, on = "") => {
      const at = new Date(now + ++moves.count * 1000).toISOString();
      tell({ kind: "upsert", entry: entryOf(one, at) }, on);
      await rest();
      return at;
    },
    tell,
    shows: (chat = "x/y") =>
      Object.fromEntries(
        (scope.controller(questions).of({ chat }).get()?.questions ?? []).map((one) => [
          one.id.replace("mission-human-", ""),
          [
            one.pinned ? "pinned" : "unpinned",
            ...(one.answer ? [to(one.answer)] : []),
            ...(one.missed ? [`? ${to(one.missed)}`] : []),
            ...(one.fresh ? ["new"] : []),
          ].join(" "),
        ]),
      ),
  };
}

type App = Awaited<ReturnType<typeof server>>;

const to = (one: { agent: string; seq: number }) => `${one.agent}:${one.seq}`;

const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), "questions-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const markOf = (words: string) => `<!-- answers: ${words} -->\n`;

/** A question, a peer's message, and a marked answer (its number 3 lines on). */
const pairIn = (log: Log, id: string, turn: string) => {
  log.ask(id, `Where is part ${id}?`, { turn });
  log.peer({ turn });
  log.say(`${markOf(`where is part ${id}`)}Here.`, { turn });
  log.ends(turn);
};

test("the first start pins nothing old; what is asked after it is kept, with no tab open", async () => {
  const log = chatLog(began - 3_600_000);
  log.ask("old", "How do I start?");
  log.peer();
  log.say("Later.");
  log.ends();
  const dir = folder();
  const app = await server({ " lead": log }, dir);
  await app.moves(agent("lead"));
  expect(app.shows()).toEqual({});

  log.ask("new", "And where is it?", { turn: "t2", at: began + 5000 });
  log.peer({ turn: "t2" });
  await app.moves(agent("lead", "running"));
  expect(app.shows()).toEqual({ new: "pinned" });
  log.say(`${markOf("and where is it")}Here.`, { turn: "t2" });
  await app.moves(agent("lead", "running"));
  // the reply is there, its turn still runs
  expect(app.shows()).toEqual({ new: "pinned" });
  log.ends("t2");
  await app.moves(agent("lead"));
  expect(app.shows()).toEqual({ new: "unpinned lead:6 new" });
});

test("a chat whose agent did not move since the first start is not read: a read can start a closed agent", async () => {
  const log = chatLog(began - 3_600_000);
  const app = await server({ " lead": log, " other": log }, folder());
  app.tell({ kind: "upsert", entry: entryOf(agent("other", "closed"), "2026-12-28T09:00:00Z") });
  await app.rest();
  expect(app.asked).toEqual([]);

  await app.moves(agent("lead"));
  expect(new Set(app.asked)).toEqual(new Set([" lead"]));
});

test("a closed agent is never read, also when its lines were read before: Paseo could start it. It is read as it wakes", async () => {
  const log = chatLog(began);
  log.ask("one", "Where is it?");
  log.peer();
  const app = await server({ " lead": log }, folder());
  await app.moves(agent("lead", "closed"));
  expect(app.asked).toEqual([]);
  expect(app.shows()).toEqual({});

  await app.moves(agent("lead", "running"));
  expect(app.shows()).toEqual({ one: "pinned" });
  log.say(`${markOf("where is it")}Here.`);
  log.ends();
  const before = app.asked.length;
  await app.moves(agent("lead", "closed"));
  expect(app.asked).toHaveLength(before);
  // what it said last is not known yet, and not lost
  expect(app.shows()).toEqual({ one: "pinned" });

  await app.moves(agent("lead"));
  expect(app.shows()).toEqual({ one: "unpinned lead:3 new" });
});

test("a read of many pages stops when its agent closes or leaves, and is not tried again", async () => {
  for (const leaves of [
    (app: App) =>
      app.tell({ kind: "upsert", entry: entryOf(agent("lead", "closed"), "2026-12-28T10:30:00Z") }),
    (app: App) => app.tell({ kind: "remove", id: "lead" }),
  ]) {
    const log = chatLog();
    const app = await server({ " lead": log }, folder());
    log.ask("1", "How do I start the app?");
    for (let at = 0; at < 900; at++) log.call("Bash");
    const { page } = log;
    log.page = (...where) => {
      if (app.asked.length === 2) leaves(app);
      return page(...where);
    };

    await app.moves(agent("lead", "running"));
    for (let at = 0; at < 4; at++) await app.rest();
    expect(app.asked).toHaveLength(2);
  }
});

test("two leads of one chat: no reply is matched until both were read once; a closed one holds nothing", async () => {
  for (const closes of [false, true]) {
    const [old, now] = [chatLog(), chatLog(began + 60_000)];
    old.ask("old", "Where is the log for the app?");
    old.peer();
    now.ask("now", "Where is the log for the server?");
    now.peer();
    now.say(`${markOf("where is the log for the")}Here.`);
    now.ends();

    // the old lead's chat can not be read yet
    old.state.down = true;
    const app = await server({ " old": old, " now": now }, folder());
    await app.moves(agent("old"));
    await app.moves(agent("now"));
    expect(app.shows()).toEqual({ now: "pinned" });

    old.state.down = false;
    if (closes) {
      await app.moves(agent("old", "closed"));
      expect(app.shows()).toEqual({ now: "unpinned now:3 new" });
    } else {
      app.clock.advance(30_000);
      await app.rest();
      await app.rest();
      expect(app.shows()).toEqual({ now: "pinned ? now:3", old: "pinned ? now:3" });
    }
  }
});

test("two leads of one chat: a move of one that is not read yet, or could not be, holds the other's match", async () => {
  const [old, now] = [chatLog(), chatLog(began + 60_000)];
  const app = await server({ " old": old, " now": now }, folder());
  await app.moves(agent("old"));
  await app.moves(agent("now"));

  // both were read once; now the old lead has a question, and its chat can not be read
  old.ask("old", "Where is the log for the app?");
  old.peer();
  old.state.down = true;
  await app.moves(agent("old"));
  now.ask("now", "Where is the log for the server?");
  now.peer();
  now.say(`${markOf("where is the log for the")}Here.`);
  now.ends();
  await app.moves(agent("now"));
  expect(app.shows()).toEqual({ now: "pinned" });

  old.state.down = false;
  app.clock.advance(30_000);
  await app.rest();
  await app.rest();
  expect(app.shows()).toEqual({ now: "pinned ? now:3", old: "pinned ? now:3" });
});

test("a question unpinned by hand stays when Unpinned is full, and Undo brings it back; one that is gone is said", async () => {
  const log = chatLog();
  const app = await server({ " lead": log }, folder());
  // the oldest question of all, then as many as Unpinned keeps
  log.ask("first", "What is the first one?");
  for (let at = 1; at < UNPINNED_MOST; at++) log.ask(`${at}`, `What is number ${at}?`);
  await app.moves(agent("lead", "running"));
  const move = async (names: string[], off: boolean) => {
    app.clock.advance(1000);
    const ids = names.map((one) => `mission-human-${one}`);
    return app.scope.run(moveQuestions, { input: { chat: "x/y", ids, off } });
  };
  const rest = Array.from({ length: UNPINNED_MOST - 1 }, (_, at) => `${at + 1}`);
  expect(await move(rest, true)).toEqual({ kind: "kept" });
  log.ask("last", "And the last one?");
  await app.moves(agent("lead", "running"));
  expect(await move(["last"], true)).toEqual({ kind: "kept" });
  expect(app.shows().first).toBe("pinned");
  expect(await move(["first"], true)).toEqual({ kind: "kept" });

  log.peer();
  await app.moves(agent("lead", "running"));
  expect(Object.keys(app.shows())).toHaveLength(UNPINNED_MOST);
  expect(app.shows().first).toBe("unpinned");
  expect(app.shows()[1]).toBeUndefined();
  expect(await move(["first"], false)).toEqual({ kind: "kept" });
  expect(app.shows().first).toBe("pinned");
  expect(await move(["1"], false)).toEqual({
    kind: "refused",
    why: "A question is not kept any more",
  });
  await app.moves(agent("lead", "running"));
  expect(app.shows().first).toBe("pinned");
});

test("an agent that left and is back is read from the kept place: no lines of before are kept in memory", async () => {
  const log = chatLog();
  const app = await server({ " lead": log }, folder());
  log.ask("1", "How do I start the app?");
  log.peer();
  log.call("Bash");
  await app.moves(agent("lead", "running"));
  const from: (number | undefined)[] = [];
  const { page } = log;
  log.page = (limit, after, before) => {
    from.push(after?.seq);
    return page(limit, after, before);
  };

  await app.moves(agent("lead", "running"));
  expect(from.splice(0)).toEqual([2]);
  app.tell({ kind: "remove", id: "lead" });
  await app.rest();
  await app.moves(agent("lead", "running"));
  expect(from.splice(0)).toEqual([0]);
  await app.moves(agent("lead", "closed"));
  await app.moves(agent("lead", "running"));
  expect(from).toEqual([0]);
});

test("the end of a turn that comes after the second look still counts, at the agent's next move, also after a restart", async () => {
  for (const again of [false, true]) {
    const log = chatLog();
    const dir = folder();
    const first = await server({ " lead": log }, dir);
    log.ask("1", "How do I start the app?");
    log.peer();
    log.say(`${markOf("how do i start the app")}Run it.`);
    await first.moves(agent("lead"));
    expect(first.shows()).toEqual({ 1: "pinned ? lead:3" });

    if (again) await first.close();
    const app = again ? await server({ " lead": log }, dir, began + 60_000) : first;
    log.ends();
    log.peer({ turn: "t2" });
    await app.moves(agent("lead", "running"));
    expect(app.shows()).toEqual({ 1: "unpinned lead:3 new" });
  }
});

test("a turn that never shows its end is looked at again five times, then the place goes past it", async () => {
  const log = chatLog();
  const dir = folder();
  const app = await server({ " lead": log }, dir);
  log.ask("1", "How do I start the app?");
  log.peer();
  log.say("Half of");
  const place = () => {
    const file = join(dir, "questions", `${encodeURIComponent("x/y")}.json`);
    return JSON.parse(readFileSync(file, "utf8")).reads[0].seq;
  };

  for (const seq of [0, 0, 0, 0, 3]) {
    await app.moves(agent("lead"));
    expect(place()).toBe(seq);
  }
  expect(app.shows()).toEqual({ 1: "pinned ? lead:3" });
});

test("a read that began before the human's own change does not bring the old state back", async () => {
  const log = chatLog();
  const files = new Map<string, string>();
  const gate = { wait: Promise.resolve(), reads: 0 };
  const disk = preset(questionDisk, async () => ({
    read: async (name: string) => {
      const text = files.get(name) ?? "";
      if (name === "x%2Fy" && gate.reads++ === 0) await gate.wait;
      return text;
    },
    write: async (name: string, text: string) => void files.set(name, text),
  }));
  const first = await server({ " lead": log }, "", undefined, [disk]);
  log.ask("1", "How do I start the app?");
  log.peer();
  log.say("Later.");
  log.ends();
  await first.moves(agent("lead"));
  expect(first.shows()).toEqual({ 1: "pinned ? lead:3" });
  await first.close();

  // the first read of the chat's file ends late, with the text it had
  const { promise, resolve } = Promise.withResolvers<void>();
  Object.assign(gate, { wait: promise, reads: 0 });
  const app = await server({ " lead": log }, "", undefined, [disk]);
  await app.moves(agent("lead"));
  expect(gate.reads).toBe(1);
  await app.scope.run(moveQuestions, {
    input: { chat: "x/y", ids: ["mission-human-1"], off: true },
  });
  expect(app.shows()).toEqual({ 1: "unpinned ? lead:3" });
  resolve();
  await app.rest();
  expect(app.shows()).toEqual({ 1: "unpinned ? lead:3" });
});

test("a question asked before the first start is not kept when its turn goes on after it", async () => {
  const log = chatLog(began - 120_000);
  log.ask("old", "How do I start?");

  const app = await server({ " lead": log }, folder());
  await app.moves(agent("lead", "running"));
  log.ask("new", "And where is it?", { at: began + 5000 });
  log.say("There.");
  log.ends();
  log.peer({ turn: "t2" });
  await app.moves(agent("lead", "running"));
  // the turn read another message: that is known, though it is older than the first start
  expect(app.shows()).toEqual({ new: "pinned ? lead:3" });
});

test("6. a restart goes on from the kept place, also with messages that came while the server was down", async () => {
  const log = chatLog();
  const dir = folder();
  const first = await server({ " lead": log }, dir);
  await first.moves(agent("lead"));
  log.ask("1", "How do I start the app?");
  log.peer();
  await first.moves(agent("lead", "running"));
  expect(first.shows()).toEqual({ 1: "pinned" });
  await first.close();

  // down: the answer comes, and one more question and its answer
  log.say(`${markOf("how do i start the app")}Run it.`);
  log.ends();
  log.ask("2", "Where is the log?", { turn: "t2" });
  log.say("Here.", { turn: "t2" });
  log.ends("t2");
  log.peer({ turn: "t3" });
  log.say("Noted.", { turn: "t3" });
  log.ends("t3");

  const later = began + 86_400_000;
  const next = await server({ " lead": log }, dir, later);
  await next.moves(agent("lead"));
  expect(next.shows()).toEqual({ 1: "unpinned lead:3 new", 2: "unpinned lead:5 new" });

  // nothing moved since: another start shows the same and reads nothing
  await next.close();
  const again = await server({ " lead": log }, dir, later);
  await again.moves(agent("lead"));
  expect(again.shows()).toEqual({ 1: "unpinned lead:3 new", 2: "unpinned lead:5 new" });
  expect(again.asked).toEqual([]);
});

test("7. more lines than one page, a compaction and a new account in between: the pair is right", async () => {
  const log = chatLog();
  const app = await server({ " lead": log }, folder());
  await app.moves(agent("lead"));
  log.ask("1", "How do I start the app?");
  for (let at = 0; at < 450; at++) log.call("Bash");
  log.entries.push({
    item: { type: "compaction", status: "completed" },
    timestamp: new Date(log.state.now).toISOString(),
    seqStart: ++log.state.seq,
    seqEnd: log.state.seq,
  });
  await app.moves(agent("lead", "running"));
  log.say("Run it.");
  log.ends();
  log.peer({ turn: "t2" });
  await app.moves({ ...agent("lead", "running"), provider: "other" });

  expect(app.shows()).toEqual({ 1: "unpinned lead:453 new" });
});

test("a first read with older pages finds each question since the first start", async () => {
  const log = chatLog();
  log.ask("1", "How do I start the app?");
  for (let at = 0; at < 450; at++) log.call("Bash");
  log.peer();

  // a lead that came after the first start: its whole chat is new
  const app = await server({ " lead": log }, folder());
  await app.moves(agent("lead", "running"));
  expect(app.shows()).toEqual({ 1: "pinned" });
});

test("9. moved by hand, back, and opened: kept over a restart; the file is private and has no answer in it", async () => {
  const log = chatLog();
  const dir = folder();
  const app = await server({ " lead": log }, dir);
  await app.moves(agent("lead"));
  pairIn(log, "one", "t1");
  log.ask("2", "What else?", { turn: "t2" });
  log.peer({ turn: "t2" });
  log.say("The secret answer.", { turn: "t2" });
  log.ends("t2");
  await app.moves(agent("lead"));
  expect(app.shows()).toEqual({ one: "unpinned lead:3 new", 2: "pinned ? lead:6" });

  const move = (off: boolean) =>
    app.scope.run(moveQuestions, { input: { chat: "x/y", ids: ["mission-human-2", "gone"], off } });
  expect(await move(true)).toEqual({ kind: "kept" });
  expect(app.shows()[2]).toBe("unpinned ? lead:6");
  // the one that is there comes back, and the one that is gone is said
  expect(await move(false)).toEqual({ kind: "refused", why: "A question is not kept any more" });
  expect(app.shows()[2]).toBe("pinned ? lead:6");
  await move(true);
  const seen = { chat: "x/y", id: "mission-human-one", agent: "lead", seq: 3 };
  expect(await app.scope.run(seeAnswer, { input: seen })).toEqual({ kind: "kept" });
  expect(app.shows()).toEqual({ one: "unpinned lead:3", 2: "unpinned ? lead:6" });
  await app.close();

  const file = join(dir, "questions", `${encodeURIComponent("x/y")}.json`);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(statSync(join(dir, "questions")).mode & 0o777).toBe(0o700);
  expect(readFileSync(file, "utf8")).not.toContain("secret");
  expect(readdirSync(join(dir, "questions")).filter((one) => one.endsWith(".tmp"))).toEqual([]);

  const next = await server({ " lead": log }, dir);
  await next.moves(agent("lead"));
  expect(next.shows()).toEqual({ one: "unpinned lead:3", 2: "unpinned ? lead:6" });
});

test("a question moved by hand while its turn runs stays moved, and gets its answer there", async () => {
  const log = chatLog();
  const app = await server({ " lead": log }, folder());
  await app.moves(agent("lead"));
  log.ask("1", "How do I start the app?");
  log.peer();
  await app.moves(agent("lead", "running"));
  await app.scope.run(moveQuestions, {
    input: { chat: "x/y", ids: ["mission-human-1"], off: true },
  });
  log.call("Bash");
  await app.moves(agent("lead", "running"));

  expect(app.shows()).toEqual({ 1: "unpinned" });
  log.say(`${markOf("how do i start the app")}Run it.`);
  log.ends();
  await app.moves(agent("lead"));
  expect(app.shows()).toEqual({ 1: "unpinned lead:4 new" });
});

test("a plain question pairs after it was read while its turn ran", async () => {
  const log = chatLog();
  const app = await server({ " lead": log }, folder());
  await app.moves(agent("lead"));
  log.ask("1", "How do I start the app?");
  await app.moves(agent("lead", "running"));
  log.say("Run");
  await app.moves(agent("lead", "running"));
  log.grow("Run it.");
  await app.moves(agent("lead", "running"));

  expect(app.shows()).toEqual({});
  log.ends();
  log.peer({ turn: "t2" });
  await app.moves(agent("lead", "running"));
  expect(app.shows()).toEqual({ 1: "unpinned lead:2 new" });
});

test("10. a doer, and chats on a linked host: each its own; a host that is away changes nothing", async () => {
  const [lead, doer, other] = [chatLog(), chatLog(), chatLog()];
  const logs = { "srv lead": lead, "srv d": doer, " d2": other };
  const app = await server(logs, folder());
  await app.moves(agent("lead"), "srv");
  await app.moves(agent("d", "idle", { role: "doer" }), "srv");
  await app.moves(agent("d2", "idle", { role: "doer" }));
  await app.moves(agent("chat", "idle", { role: "" }));
  pairIn(lead, "l", "t1");
  pairIn(doer, "d", "t1");
  pairIn(other, "o", "t1");
  await app.moves(agent("lead"), "srv");
  await app.moves(agent("d", "idle", { role: "doer" }), "srv");
  await app.moves(agent("d2", "idle", { role: "doer" }));
  expect(app.shows()).toEqual({ l: "unpinned lead:3 new" });
  expect(app.shows("srv d")).toEqual({ d: "unpinned d:3 new" });
  expect(app.shows(" d2")).toEqual({ o: "unpinned d2:3 new" });
  // a chat of no mission is not read
  expect(app.asked).not.toContain(" chat");

  lead.state.down = true;
  lead.ask("2", "And now?", { turn: "t2" });
  lead.peer({ turn: "t2" });
  await app.moves(agent("lead", "running"), "srv");
  expect(app.shows()).toEqual({ l: "unpinned lead:3 new" });
  lead.state.down = false;
  app.clock.advance(30_000);
  await app.rest();
  expect(app.shows()).toEqual({ 2: "pinned", l: "unpinned lead:3 new" });
});

test("11. a new lead of the mission has the old lead's questions, and can answer them", async () => {
  const [old, next] = [chatLog(), chatLog(began + 60_000)];
  const app = await server({ " old": old, " next": next }, folder());
  await app.moves(agent("old"));
  old.ask("1", "How do I start the app?");
  old.peer();
  await app.moves(agent("old"));
  expect(app.shows()).toEqual({ 1: "pinned" });

  app.tell({ kind: "remove", id: "old" });
  next.peer();
  next.say(`${markOf("how do i start the app")}Run it.`);
  next.ends();
  await app.moves(agent("next"));
  expect(app.shows()).toEqual({ 1: "unpinned next:2 new" });
});

test("a rewind takes its question, and opens the one its reply answered", async () => {
  const log = chatLog();
  const app = await server({ " lead": log }, folder());
  await app.moves(agent("lead"));
  log.ask("1", "How do I start the app?");
  log.peer();
  await app.moves(agent("lead", "running"));
  const back = log.say(`${markOf("how do i start the app")}Run it.`);
  log.ends();
  log.ask("2", "And where?", { turn: "t2" });
  log.peer({ turn: "t2" });
  await app.moves(agent("lead", "running"));

  expect(app.shows()).toEqual({ 1: "unpinned lead:3 new", 2: "pinned" });
  log.rewind(back);
  await app.moves(agent("lead"));
  expect(app.shows()).toEqual({ 1: "pinned" });
});

test("a chat that lost the place starts again after it, and keeps what it has", async () => {
  const log = chatLog();
  const app = await server({ " lead": log }, folder());
  await app.moves(agent("lead"));
  pairIn(log, "one", "t1");
  await app.moves(agent("lead"));
  log.state.epoch = "e2";
  log.ask("2", "What else?", { turn: "t2" });
  log.peer({ turn: "t2" });
  await app.moves(agent("lead", "running"));

  expect(app.shows()).toEqual({ one: "unpinned lead:3 new", 2: "pinned" });
});

test("a broken or half-written file stops nothing: the chat starts from now", async () => {
  for (const broken of ['{"questions":[{"id":', "", "[]", "\0"]) {
    const dir = folder();
    mkdirSync(join(dir, "questions"));
    writeFileSync(
      join(dir, "questions", "since.json"),
      JSON.stringify({ since: began - 86_400_000 }),
    );
    writeFileSync(join(dir, "questions", `${encodeURIComponent("x/y")}.json`), broken);
    const log = chatLog(began - 3_600_000);
    log.ask("old", "How do I start?");
    log.peer();

    const app = await server({ " lead": log }, dir);
    await app.moves(agent("lead", "running"));
    // an empty file is one that is not there
    expect(app.shows(), broken).toEqual(broken === "" ? { old: "pinned" } : {});
    log.ask("new", "And where?", { turn: "t2", at: began + 60_000 });
    log.peer({ turn: "t2" });
    await app.moves(agent("lead", "running"));
    expect(app.shows().new, broken).toBe("pinned");
    await app.close();
  }
  const dir = folder();
  mkdirSync(join(dir, "questions"));
  writeFileSync(join(dir, "questions", "since.json"), "{");

  const app = await server({ " lead": chatLog() }, dir);
  await app.moves(agent("lead"));
  expect(JSON.parse(readFileSync(join(dir, "questions", "since.json"), "utf8"))).toEqual({
    since: expect.any(Number),
  });
});

test("a move the disk does not take is refused, with why, and moves nothing", async () => {
  const log = chatLog();
  const dir = folder();

  const app = await server({ " lead": log }, dir);
  await app.moves(agent("lead"));
  pairIn(log, "one", "t1");
  log.ask("2", "What else?", { turn: "t2" });
  log.peer({ turn: "t2" });
  await app.moves(agent("lead", "running"));
  const file = join(dir, "questions", `${encodeURIComponent("x/y")}.json`);
  const text = readFileSync(file, "utf8");
  // the folder is a file now: neither read nor written
  rmSync(join(dir, "questions"), { recursive: true });
  writeFileSync(join(dir, "questions"), "");
  const input = { chat: "x/y", ids: ["mission-human-2"], off: true };
  expect(await app.scope.run(moveQuestions, { input })).toEqual({
    kind: "refused",
    why: expect.stringContaining("ENOTDIR"),
  });
  const seen = { chat: "x/y", id: "mission-human-one", agent: "lead", seq: 3 };
  expect(await app.scope.run(seeAnswer, { input: seen })).toEqual({
    kind: "refused",
    why: expect.stringContaining("ENOTDIR"),
  });
  expect(app.shows()).toEqual({ one: "unpinned lead:3 new", 2: "pinned" });
  expect(text).toContain("What else?");
});

test("a chat that can not be read is tried again, until its agent is gone", async () => {
  const log = chatLog();
  log.state.down = true;
  const app = await server({ " lead": log }, folder());
  await app.moves(agent("lead"));
  const wait = async () => {
    for (let at = 0; at < 4; at++) await app.rest();
  };
  const once = app.asked.length;
  await wait();
  expect(app.asked.length).toBeGreaterThan(once);

  app.tell({ kind: "remove", id: "lead" });
  await wait();
  const then = app.asked.length;
  await wait();
  expect(app.asked).toHaveLength(then);
});

test("a move names a chat, never another file of the folder; on a broken file it moves nothing", async () => {
  const dir = folder();
  const app = await server({}, dir);
  const takes = (chat: string) => chatKey.safeParse(chat).success;
  // what a tab sends is checked before it runs
  expect(["since", "", "x/y/z", "x/y", "x/reporter", " d1", "srv d1"].map(takes)).toEqual([
    ...[false, false, false],
    ...[true, true, true, true],
  ]);

  await app.rest();
  mkdirSync(join(dir, "questions"), { recursive: true });
  writeFileSync(join(dir, "questions", `${encodeURIComponent("x/y")}.json`), "{");
  const move = { chat: "x/y", ids: ["one"], off: true };
  expect(await app.scope.run(moveQuestions, { input: move })).toEqual({ kind: "kept" });
  const seen = { chat: "x/y", id: "one", agent: "lead", seq: 3 };
  expect(await app.scope.run(seeAnswer, { input: seen })).toEqual({ kind: "kept" });
  expect(readFileSync(join(dir, "questions", `${encodeURIComponent("x/y")}.json`), "utf8")).toBe(
    "{",
  );
});
