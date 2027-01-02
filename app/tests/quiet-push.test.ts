import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

import { goalCheck, goalReports } from "@repo/shared/manager-send.ts";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";
import { afterAll, afterEach, expect, test } from "vite-plus/test";

import { missions, type Mission } from "@/board/contract";
import type { Told } from "@/paseo/bridge.server";
import { agents } from "@/paseo/contract";
import { farLeads } from "@/paseo/far";
import { pushServer } from "@/push/push.server";

import { fakeLink, serverSide } from "./browser/paseo-side";
import { needs, own, stands } from "./quiet-needs";

// A turn that ends quiet sends no push and does not show its agent as waiting on the human (quiet-push). The daemon is
// a fake link that tells each row and answers each page as Paseo 0.22.3 does; the mirrors, the chat's rule, the marks
// and the alerts are the app's. Each push goes to a push service on this machine.

const posts: string[] = [];

const service = Bun.serve({
  port: 0,
  fetch: (request) => {
    posts.push(new URL(request.url).pathname);
    return new Response(null, { status: 201 });
  },
});

afterAll(() => service.stop());

const labels = { role: "lead", project: "mission", mission: "app" };

const peer = { type: "user_message", text: "(from the lead of design) Preview ready." };
const human = { type: "user_message", text: "Ship it.", clientMessageId: "mission-human-1" };
const say = (text: string) => ({ type: "assistant_message", text });
const quiet = say("<!-- quiet -->\nChecked the preview, all is as planned.");
const plain = say("The release is ready: 12 tests passed.");

const tool = (at: number) => ({
  type: "tool_call",
  name: "Read",
  status: "completed",
  error: null,
  callId: `read-${at}`,
  detail: { type: "plain_text", text: "ok" },
});

const places = ["home", "a linked host"] as const;

type Place = (typeof places)[number];

const hosts = {
  self: { label: "home" },
  hosts: [
    {
      serverId: "srv-far",
      label: "far",
      targetDescription: "ssh://far",
      status: "online",
      enabled: true,
    },
  ],
};

type Chat = { at: number; item: object; turn?: string }[];

// The real Paseo starts an agent when a page is asked of one it has not loaded and has no history of. The stand-in
// counts each page asked of one it has not loaded: none may be, in any test.
const started: string[] = [];
afterEach(() => expect(started.splice(0)).toEqual([]));

/** What the app was told: each row, and each gap after which it may have missed some. */
type Said =
  | { gap: true }
  | { gap: false; status: string; due: string; updated: number; at: string };

/** A lead at `place` under a built server's mirrors and alerts, and the daemon's side of its turns. */
async function lab(
  place: Place,
  {
    chat,
    dir,
    at,
    minute = 0,
    state = {},
    said = [],
  }: { chat: Chat; dir: string; at: string; minute?: number; state?: object; said?: Said[] } = {
    chat: [],
    dir: mkdtempSync(tmpdir() + "/quiet-push-"),
    at: "",
  },
) {
  const clock = makeTestClock({ now: Date.UTC(2027, 0, 1) });
  const far = place !== "home";
  const now = {
    status: "idle",
    due: at && "finished",
    at,
    turn: "",
    asks: 0,
    minute,
    archived: "",
    unlabelled: false,
    loaded: false,
  };
  Object.assign(now, state);
  /** The daemon loads an agent as it runs, and drops it as it closes or is archived. */
  const settle = () => {
    if (now.status === "running") now.loaded = true;
    if (now.status === "closed" || now.archived) now.loaded = false;
  };
  settle();
  const says = () => {
    const { due, at: marked, minute: updated, archived } = now;
    // an archived one is not loaded, as a closed one: its end is told by its row
    const status = archived ? "closed" : now.status;
    const row = { gap: false, status, due, updated, at: marked } as const;
    // one without its labels is no row the app takes: what happens meanwhile it hears of as after a gap
    said.push(now.unlabelled ? { gap: true } : row);
  };
  // how the daemon answers a page: as it has it, not at all, or with an error; `gate`: one wait for each page
  // `before`: what happens at the daemon before it answers a page
  const daemon: {
    answers: "well" | "never" | "badly";
    reads: number;
    before?: () => void;
    hold?: Promise<void>;
    gate?: () => Promise<void>;
  } = { answers: "well", reads: 0 };
  const entry = () =>
    JSON.parse(
      JSON.stringify({
        agent: {
          id: "lead",
          title: "m: mission/app",
          status: now.status,
          provider: "claude",
          workspaceId: "w1",
          cwd: "/repo",
          createdAt: "2027-01-01T00:00:00Z",
          updatedAt: new Date(Date.UTC(2027, 0, 1, 0, now.minute)).toISOString(),
          archivedAt: now.archived || null,
          requiresAttention: now.due !== "",
          attentionReason: now.due || null,
          attentionTimestamp: now.due ? now.at : null,
          activeTurn: now.turn ? { turnId: now.turn, startedAt: null } : null,
          labels: now.unlabelled ? {} : labels,
          pendingPermissions: Array.from({ length: now.asks }, (_, at) => ({ id: `p${at}` })),
        },
        project: { projectName: "mission" },
      }),
    );
  const page = (limit: number, before = Infinity) => {
    daemon.before?.();
    const older = chat.filter((line) => line.at < before);
    const shown = older.slice(-limit);
    const cursor = (line?: { at: number }) => (line ? { epoch: "e1", seq: line.at } : null);
    return JSON.parse(
      JSON.stringify({
        epoch: "e1",
        agent: entry().agent,
        entries: shown.map((line) => ({
          seqStart: line.at,
          seqEnd: line.at,
          timestamp: "2027-01-01T00:00:00Z",
          item: line.item,
          turnId: line.turn,
        })),
        hasOlder: older.length > shown.length,
        hasNewer: false,
        startCursor: cursor(shown[0]),
        endCursor: cursor(shown.at(-1)),
      }),
    );
  };
  /** A page of an agent that the daemon has not loaded would make it start one. */
  const unloaded = () =>
    now.loaded ? [] : [`${place}: a page of a ${now.status} agent that is not loaded`];
  const tell: { far: (told: Told) => void } = { far: () => undefined };
  const fake = fakeLink(far ? [] : [entry()], false, {
    hosts: async () => (far ? hosts : { self: hosts.self, hosts: [] }),
    watchHost: (_, listener) => {
      tell.far = listener;
      listener({ kind: "all", entries: [entry()] });
      return () => undefined;
    },
    timeline: async (_, limit, _after, before, server) => {
      daemon.reads += 1;
      started.push(...unloaded());
      if (daemon.answers === "badly") throw new Error("The chat does not read");
      if (daemon.answers === "never") return new Promise(() => undefined);
      if ((server ?? "") !== (far ? "srv-far" : "")) throw new Error("read at the wrong daemon");

      const made = page(limit, before?.seq);
      await daemon.hold;
      await daemon.gate?.();
      return made;
    },
  });

  const pushed = pushServer({ env: { APP_PUSH_DIR: `${dir}/push` } });
  const side = serverSide(fake.link, { APP_STATE_DIR: dir, MISSION_CONFIG: `${dir}/config.json` });
  const live = await createScope({
    clock,
    capsules: [exits({ file: process.env.TINKER_EXITS }), ...side.capsules, pushed],
    presets: side.presets,
  }).ready;
  const device = {
    endpoint: `http://127.0.0.1:${service.port}/${crypto.randomUUID()}`,
    keys: {
      p256dh: Buffer.from(
        await crypto.subtle.exportKey(
          "raw",
          (
            await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
              "deriveBits",
            ])
          ).publicKey,
        ),
      ).toString("base64url"),
      auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url"),
    },
  };
  expect(await live.run(pushed.subscribe, { input: device })).toEqual({ kind: "kept" });

  const row = () =>
    far
      ? [...live.controller(farLeads).get()].find((one) => one.agent.id === "lead")?.agent
      : [...live.controller(agents).get()].find((one) => one.id === "lead");
  const self = {
    live,
    daemon,
    dir,
    chat,
    clock,
    row,
    /** the row waits on the human */
    waits: () => row()?.attention,
    /** the minute of the agent's last change at the daemon */
    changed: () => now.minute,
    /** the agent as the daemon has it */
    has: () => ({ ...now }),
    /** A change the daemon makes whose row never comes, or comes joined with a later one. */
    unsaid: (change: Partial<typeof now>) => {
      Object.assign(now, change, { minute: now.minute + 1 });
      settle();
    },
    /** The daemon restarts: it has no agent loaded and tells its whole list anew. One at work is closed; only it
     *  gets a new change time (Paseo 0.22.3, restart-recovery's prepareStartup). */
    reboot: async () => {
      if (now.status === "running") {
        Object.assign(now, { status: "closed", turn: "", minute: now.minute + 1 });
      }
      now.loaded = false;

      said.push({ gap: true });
      says();
      const told: Told = { kind: "all", entries: [entry()] };
      if (far) tell.far(told);
      else fake.tell(told);
      await Bun.sleep(5);
    },
    /** The row as the daemon has it now, told again. */
    retell: async () => {
      says();
      const told: Told = { kind: "upsert", entry: entry() };
      if (far) tell.far(told);
      else fake.tell(told);
      await Bun.sleep(5);
    },
    /** The agent leaves the list. */
    leave: async () => {
      const told: Told = { kind: "remove", id: "lead" };
      if (far) tell.far(told);
      else fake.tell(told);
      await Bun.sleep(5);
    },
    /** A linked host's watch drops: its rows stay, and nothing new is told of them. */
    lose: async () => {
      tell.far({ kind: "reach", reach: "out" });
      await Bun.sleep(5);
    },
    /** A linked host's watch begins again: the daemon tells its whole list, `later` changes after the last row. */
    relist: async (later: number) => {
      now.minute += later;
      said.push({ gap: true });
      says();

      const told: Told = { kind: "all", entries: [entry()] };
      if (far) tell.far(told);
      else fake.tell(told);
      await Bun.sleep(5);
    },
    pushes: () => posts.filter((path) => device.endpoint.endsWith(path)).length,
    /** The row as the daemon tells it after this change. */
    now: async (change: Partial<typeof now>) => {
      Object.assign(now, change, { minute: now.minute + 1 });
      settle();
      says();

      const told: Told = { kind: "upsert", entry: entry() };
      if (far) tell.far(told);
      else fake.tell(told);
      // the alerts scan a moment after each change
      await Bun.sleep(5);
    },
    /** A turn starts: a prompt clears the mark; one the agent starts on its own leaves it, but not a failure's. */
    start: async (turn: string, items: object[], own = false) => {
      for (const item of items) chat.push({ at: chat.length + 1, item, turn });
      const stays = own && now.due !== "error";
      await self.now({ status: "running", turn, ...(stays ? {} : { due: "", at: "" }) });
    },
    /** It ends: the daemon marks it unread, if it is not already; a failure goes over an unread finish. */
    end: async (due = "finished", status = "idle") => {
      const stays = !!now.due && !(due === "error" && now.due === "finished");
      const at = stays ? now.at : new Date(Date.UTC(2027, 0, 1, 1, now.minute)).toISOString();
      await self.now({ status, turn: "", due: stays ? now.due : due, at });
    },
    turn: async (turn: string, ...items: object[]) => {
      await self.start(turn, items);
      await self.end();
    },
    /** Read elsewhere. Paseo 0.22.3 takes the mark off and leaves the agent's change time (smoke:quiet). */
    read: async () => {
      Object.assign(now, { due: "", at: "" });
      await self.retell();
    },
    /** The unread mark raised again at another time, the change time as it was. */
    raise: async (at: string) => {
      Object.assign(now, { due: "finished", at });
      await self.retell();
    },
    /** What was to come came: no push is on its way. */
    rest: () => Bun.sleep(60),
    close: async () => {
      await live.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  await expect.poll(row, { timeout: 5000 }).toBeTruthy();
  return self;
}

for (const place of places) {
  test(`${place}: a quiet turn sends no push and waits on nobody; a plain one does both`, async () => {
    const w = await lab(place);
    try {
      await w.turn("t1", peer, tool(2), quiet);
      await w.rest();
      expect([w.pushes(), w.waits(), w.row()?.status]).toEqual([0, false, "idle"]);

      await w.turn("t2", peer, plain);
      await expect.poll(w.waits).toBe(true);
      await expect.poll(w.pushes).toBe(1);

      // the human's own words get an answer, marked or not
      await w.read();
      await w.turn("t3", human, quiet);
      await expect.poll(w.pushes).toBe(2);
      expect(w.waits()).toBe(true);
    } finally {
      await w.close();
    }
  });

  test(`${place}: a marked reply that asks, or has a new wait for the human, is told`, async () => {
    const w = await lab(place);
    try {
      await w.turn("t1", peer, say("<!-- quiet -->\nWhich key should I use?"));
      await expect.poll(w.pushes).toBe(1);
      expect(w.waits()).toBe(true);

      await w.read();
      await w.turn("t2", peer, say("The far host stops until you sign in there.\n<!-- quiet -->"));
      await expect.poll(w.pushes).toBe(2);
      expect(w.waits()).toBe(true);

      await w.read();
      const wait = say("<!-- quiet -->\nNothing new.\nWAITING: human for the key");
      await w.turn("t3", peer, wait);
      await expect.poll(w.pushes).toBe(3);
      expect(w.waits()).toBe(true);

      // the same wait again is not new
      await w.read();
      await w.turn("t4", peer, wait);
      await w.rest();
      expect([w.pushes(), w.waits()]).toEqual([3, false]);
    } finally {
      await w.close();
    }
  });

  test(`${place}: an error and a new permission are told, also in a turn marked quiet`, async () => {
    const w = await lab(place);
    try {
      await w.start("t1", [peer, quiet]);
      await w.end("error", "error");
      await expect.poll(w.pushes).toBe(1);
      expect(w.waits()).toBe(true);

      // a permission in the middle of the turn, answered; the turn then ends quiet
      await w.read();
      await w.start("t2", [peer, quiet]);
      await w.now({ asks: 1 });
      await expect.poll(w.pushes).toBe(2);
      expect(w.row()?.asks.length).toBe(1);
      await w.now({ asks: 0 });
      await w.end();
      await w.rest();
      expect([w.pushes(), w.waits()]).toEqual([2, false]);

      // one that still waits as the turn ends
      await w.start("t3", [peer, quiet]);
      await w.end();
      await w.rest();
      expect(w.pushes()).toBe(2);
      await w.start("t4", [peer, quiet]);
      await w.now({
        status: "idle",
        turn: "",
        asks: 1,
        due: "finished",
        at: "2027-01-01T03:00:00Z",
      });
      await expect.poll(w.pushes).toBe(4);
      expect(w.waits()).toBe(true);
    } finally {
      await w.close();
    }
  });

  for (const how of ["badly", "never"] as const) {
    test(`${place}: a reply that reads ${how} is told`, async () => {
      const w = await lab(place);
      try {
        w.daemon.answers = how;
        await w.turn("t1", peer, quiet);
        if (how === "never") {
          // not told before its time, and then told
          await w.rest();
          expect([w.pushes(), w.waits()]).toEqual([0, false]);
          w.clock.advance(10_000);
        }
        await expect.poll(w.pushes).toBe(1);
        expect(w.waits()).toBe(true);
      } finally {
        await w.close();
      }
    });
  }

  test(`${place}: an older unread mark stays when quiet turns follow, until it is read`, async () => {
    const w = await lab(place);
    try {
      await w.turn("t1", peer, plain);
      await expect.poll(w.waits).toBe(true);
      await expect.poll(w.pushes).toBe(1);

      await w.turn("t2", peer, quiet);
      await w.turn("t3", peer, quiet);
      await w.rest();
      expect([w.pushes(), w.waits()]).toEqual([1, true]);

      // one the agent starts on its own: the daemon leaves the mark as it is, with its time
      await w.start("t4", [tool(1), say("Nothing new.")], true);
      await w.end();
      await w.rest();
      expect(w.waits()).toBe(true);

      await w.read();
      expect(w.waits()).toBe(false);
      await w.turn("t5", peer, quiet);
      await w.rest();
      expect(w.waits()).toBe(false);
    } finally {
      await w.close();
    }
  });

  test(`${place}: turns that wait in line end as one; one of them for the human is told`, async () => {
    const w = await lab(place);
    try {
      await w.start("t1", [peer, quiet]);
      await w.start("t2", [peer, quiet]);
      await w.end();
      await w.rest();
      expect([w.pushes(), w.waits()]).toEqual([0, false]);

      await w.start("t3", [peer, plain]);
      await w.start("t4", [peer, quiet]);
      await w.end();
      await expect.poll(w.pushes).toBe(1);
      expect(w.waits()).toBe(true);
    } finally {
      await w.close();
    }
  });

  test(`${place}: an end that is still read as the next turn starts is told, and its mark stays`, async () => {
    const w = await lab(place);
    try {
      const held = Promise.withResolvers<void>();
      w.daemon.hold = held.promise;
      await w.turn("t1", peer, plain);
      await w.start("t2", [peer]);
      expect(w.pushes()).toBe(0);
      held.resolve();
      await expect.poll(w.pushes).toBe(1);

      w.chat.push({ at: w.chat.length + 1, item: quiet, turn: "t2" });
      await w.end();
      await w.rest();
      expect([w.pushes(), w.waits()]).toEqual([1, true]);
    } finally {
      await w.close();
    }
  });
}

test("a quiet end that reads slowly takes no later mark down", async () => {
  const w = await lab("home");
  try {
    const held = Promise.withResolvers<void>();
    w.daemon.hold = held.promise;
    await w.turn("t1", peer, quiet);
    w.daemon.hold = undefined;

    // the daemon keeps the mark, with its time, for a turn the agent starts on its own
    await w.start("t2", [tool(1), plain], true);
    await w.end();
    await expect.poll(w.pushes).toBe(1);

    held.resolve();
    await w.rest();
    expect([w.pushes(), w.waits()]).toEqual([1, true]);
  } finally {
    await w.close();
  }
});

test("a long quiet turn is read back to its start; one that is too long to read is told", async () => {
  const w = await lab("home");
  try {
    const steps = (count: number) => Array.from({ length: count }, (_, at) => tool(at));
    await w.turn("t0", peer, plain);
    await expect.poll(w.pushes).toBe(1);
    await w.read();

    await w.turn("t1", peer, ...steps(200), quiet);
    await w.rest();
    expect([w.pushes(), w.waits()]).toEqual([1, false]);

    // what the human wrote is at its start, out of a first page's reach
    await w.turn("t2", human, ...steps(200), quiet);
    await expect.poll(w.pushes).toBe(2);

    await w.read();
    const before = w.daemon.reads;
    await w.turn("t3", peer, ...steps(900), quiet);
    await expect.poll(w.pushes).toBe(3);
    expect(w.daemon.reads - before).toBe(6);
  } finally {
    await w.close();
  }
});

test("a wait that stands is not told again, also when it was named far back in the turn before", async () => {
  const w = await lab("home");
  try {
    const wait = say("<!-- quiet -->\nNothing new.\nWAITING: human for the key");
    const steps = Array.from({ length: 60 }, (_, at) => tool(at));
    await w.turn("t1", peer, wait, ...steps, quiet);
    await expect.poll(w.pushes).toBe(1);

    await w.read();
    await w.turn("t2", peer, wait);
    await w.rest();
    expect([w.pushes(), w.waits()]).toEqual([1, false]);
  } finally {
    await w.close();
  }
});

test("a new ask is told, also while its lead's turn ends quiet", async () => {
  const w = await lab("home");
  try {
    const since = new Date(Date.UTC(2027, 0, 1) + 1000).toISOString();
    const asks: Mission = {
      project: "mission",
      slug: "app",
      legs: [{ leg: "key", state: "ask", text: "Which key?", since }],
      state: "ask",
      last: since,
      focus: { leg: "key", text: "Which key?", more: 0 },
    };

    await w.rest();
    await w.start("t1", [peer, quiet]);
    w.live.controller(missions).set(asks);

    await w.end();
    await expect.poll(w.pushes).toBe(1);
    await w.rest();
    expect([w.pushes(), w.waits()]).toEqual([1, false]);
  } finally {
    await w.close();
  }
});

test("a restart of the app keeps an older unread mark that quiet turns followed", async () => {
  const w = await lab("home");
  try {
    await w.turn("t1", peer, plain);
    await expect.poll(w.waits).toBe(true);
    await w.turn("t2", peer, quiet);
    await expect
      .poll(() => readFileSync(`${w.dir}/turn-ends.json`, "utf8"))
      .toMatch(/"up":true,"again":true,"quiet":"2027/);
  } finally {
    await w.live.close();
  }

  const again = await lab("home", { ...w, at: "2027-01-01T01:03:00.000Z" });
  try {
    expect(again.waits()).toBe(true);
    await again.turn("t3", peer, quiet);
    await again.rest();
    // the mark's times are new to the app after its restart: its row tells it, once
    expect([again.waits(), again.pushes()]).toEqual([true, 1]);
  } finally {
    await again.close();
  }
});

test("a restart of the app raises no mark that a quiet end left down", async () => {
  const w = await lab("home");
  const file = () => readFileSync(`${w.dir}/turn-ends.json`, "utf8");
  try {
    await w.turn("t1", peer, quiet);
    await expect.poll(w.waits).toBe(false);
    await expect.poll(file).toContain('"quiet":"2027-01-01T01:01:00.000Z"');
    // no word of the chat is in it
    expect(file()).not.toContain("preview");
  } finally {
    await w.live.close();
  }

  // the daemon still has the quiet end as unread, and nothing changed the agent since
  const again = await lab("home", { ...w, at: "2027-01-01T01:01:00.000Z", minute: w.changed() });
  try {
    expect([again.waits(), again.pushes(), again.daemon.reads]).toEqual([false, 0, 0]);

    // a newer mark of an agent not seen at work is told by its row: no page is asked
    await again.now({ status: "idle", due: "finished", at: "2027-01-01T01:30:00.000Z" });
    await again.rest();
    expect([again.waits(), again.pushes(), again.daemon.reads]).toEqual([true, 1, 0]);
  } finally {
    await again.close();
  }
});

const goals = { since: Date.UTC(2026, 11, 31, 23), legs: ["build"], why: "nobody works on it" };

const fromMission = [
  {
    kind: "goal check",
    text: goalCheck("mission/app", goals, [], undefined, Date.UTC(2027, 0, 1)),
  },
  {
    kind: "report",
    text: goalReports("mission/app", [
      { by: "abc1234", at: goals.since, text: "proven", leg: "build", goals: [] },
    ]),
  },
];

for (const place of places) {
  test(`${place}: a question after the quiet reply, on a line with no turn, is told`, async () => {
    const w = await lab(place);
    try {
      await w.start("t1", [peer, quiet]);
      w.chat.push({ at: w.chat.length + 1, item: say("Which key should I use?") });
      await w.end();
      await expect.poll(w.pushes).toBe(1);
      expect(w.waits()).toBe(true);
    } finally {
      await w.close();
    }
  });

  test(`${place}: an unread mark stands when a turn that waited in line takes it off while it works`, async () => {
    const w = await lab(place);
    try {
      await w.turn("t1", peer, plain);
      await expect.poll(w.waits).toBe(true);

      await w.start("t2", [peer, quiet], true);
      await w.start("t3", [peer, quiet]);
      await w.end();
      await w.rest();
      expect([w.pushes(), w.waits()]).toEqual([1, true]);
    } finally {
      await w.close();
    }
  });

  test(`${place}: two quiet ends that are read out of order raise no mark`, async () => {
    const w = await lab(place);
    try {
      const first = Promise.withResolvers<void>();
      const second = Promise.withResolvers<void>();
      w.daemon.hold = first.promise;
      await w.turn("t1", peer, quiet);
      w.daemon.hold = second.promise;
      await w.turn("t2", peer, quiet);

      second.resolve();
      await w.rest();
      first.resolve();
      await w.rest();
      expect([w.pushes(), w.waits()]).toEqual([0, false]);
    } finally {
      await w.close();
    }
  });

  test(`${place}: four ends are read at once, and the rest wait for a place`, async () => {
    const w = await lab(place);
    try {
      const held = Promise.withResolvers<void>();
      w.daemon.hold = held.promise;
      for (let at = 1; at <= 6; at++) await w.turn(`t${at}`, peer, quiet);
      await w.rest();
      expect(w.daemon.reads).toBe(4);

      w.daemon.hold = undefined;
      held.resolve();
      await expect.poll(() => w.daemon.reads).toBe(6);
      await w.rest();
      expect([w.pushes(), w.waits()]).toEqual([0, false]);
    } finally {
      await w.close();
    }
  });

  test(`${place}: an end that waits a minute for its place is told, and not read`, async () => {
    const w = await lab(place);
    try {
      w.daemon.answers = "never";
      for (let at = 1; at <= 5; at++) await w.turn(`t${at}`, peer, quiet);

      w.clock.advance(60_000);
      await expect.poll(w.waits).toBe(true);
      await w.rest();
      expect(w.daemon.reads).toBe(4);
    } finally {
      await w.close();
    }
  });

  test(`${place}: an end that waited too long for its place raises the mark again, also when it read quiet`, async () => {
    const w = await lab(place);
    try {
      w.daemon.answers = "never";
      for (let at = 1; at <= 4; at++) await w.turn(`t${at}`, peer, quiet);
      await w.rest();
      w.clock.advance(10_000);
      await expect.poll(w.waits).toBe(true);

      // the human reads it; the four reads have no answer, so no place is free for the next end
      await w.now({ status: "idle", due: "", at: "" });
      expect(w.waits()).toBe(false);
      await w.turn("t5", peer, quiet);
      await w.rest();
      w.clock.advance(60_000);

      await expect.poll(w.waits).toBe(true);
    } finally {
      await w.close();
    }
  });

  test(`${place}: a report that is not Mission's own is told, also when the answer is quiet`, async () => {
    const w = await lab(place);
    try {
      const word =
        '<paseo-message kind="agent-report" source-agent-title="Design">Done.</paseo-message>';
      await w.turn("t1", { type: "user_message", text: word }, quiet);

      await expect.poll(w.pushes).toBe(1);
      expect(w.waits()).toBe(true);
    } finally {
      await w.close();
    }
  });

  test(`${place}: a read that took too long asks for no further page`, async () => {
    const w = await lab(place);
    try {
      const held = Promise.withResolvers<void>();
      w.daemon.hold = held.promise;
      await w.turn("t1", peer, ...Array.from({ length: 60 }, (_, at) => tool(at)), quiet);
      await w.rest();
      w.clock.advance(10_000);
      await expect.poll(w.pushes).toBe(1);

      held.resolve();
      await w.rest();
      expect(w.daemon.reads).toBe(1);
    } finally {
      await w.close();
    }
  });

  for (const { kind, text } of fromMission) {
    const word = { type: "user_message", text };

    test(`${place}: a quiet answer to Mission's ${kind} is quiet, a question is told`, async () => {
      const w = await lab(place);
      try {
        await w.turn("t1", word, quiet);
        await w.rest();
        expect([w.pushes(), w.waits()]).toEqual([0, false]);

        await w.turn("t2", word, say("<!-- quiet -->\nWhich key should I use?"));
        await expect.poll(w.pushes).toBe(1);
        expect(w.waits()).toBe(true);
      } finally {
        await w.close();
      }
    });
  }
}

test("a restart of the app shows a mark whose agent changed while it was down", async () => {
  const w = await lab("home");
  try {
    await w.turn("t1", peer, quiet);
    await expect
      .poll(() => readFileSync(`${w.dir}/turn-ends.json`, "utf8"))
      .toContain('"quiet":"2027-01-01T01:01:00.000Z"');
  } finally {
    await w.live.close();
  }

  // a later turn ended with a question: the daemon keeps the mark, with its time
  w.chat.push({ at: w.chat.length + 1, item: say("Which key should I use?"), turn: "t2" });
  const again = await lab("home", {
    ...w,
    at: "2027-01-01T01:01:00.000Z",
    minute: w.changed() + 5,
  });
  try {
    await expect.poll(again.waits).toBe(true);
    await expect.poll(again.pushes).toBe(1);
  } finally {
    await again.close();
  }
});

test("a linked host's watch that begins again tells a changed agent by its row, with no page", async () => {
  const w = await lab("a linked host");
  try {
    await w.turn("t1", peer, quiet);
    await w.rest();
    const reads = w.daemon.reads;
    await w.relist(0);
    expect([w.waits(), w.daemon.reads]).toEqual([false, reads]);

    // any change of an unread agent, as a rename makes, is told once: it is not known to be loaded
    await w.relist(3);
    await w.rest();
    expect([w.waits(), w.pushes(), w.daemon.reads]).toEqual([true, 1, reads]);

    w.chat.push({ at: w.chat.length + 1, item: say("Which key should I use?"), turn: "t2" });
    await w.relist(3);
    await expect.poll(w.pushes).toBe(2);
    expect(w.daemon.reads).toBe(reads);
  } finally {
    await w.close();
  }
});

// The cases of the review of 1204eff5, kept by name.
for (const place of places) {
  const asking = say("Which key should I use?");

  /** The human has not read the question: it has its mark and one push, also after one more restart. */
  const held = async (w: Awaited<ReturnType<typeof lab>>) => {
    // an app that has just started shows the daemon's own mark until its reads are in
    await w.rest();
    await expect.poll(w.waits).toBe(true);
    await expect.poll(w.pushes).toBe(1);
    await w.rest();
    await w.live.close();

    const state = w.has();
    const again = await lab(place, { ...w, at: state.at, state });
    try {
      await again.rest();
      expect(again.waits()).toBe(true);
    } finally {
      await again.close();
    }
  };

  test(`${place}: a newer row with the unread time the app started with is read again`, async () => {
    const first = await lab(place);
    try {
      await first.turn("t1", peer, quiet);
      await first.rest();
      expect([first.pushes(), first.waits()]).toEqual([0, false]);
    } finally {
      await first.live.close();
    }

    const state = first.has();
    const w = await lab(place, { ...first, at: state.at, state });
    w.chat.push({ at: w.chat.length + 1, item: asking });
    await w.now({});
    await held(w);
  });

  test(`${place}: a quiet read that comes back after the row changed takes no question down`, async () => {
    const w = await lab(place);
    const slow = Promise.withResolvers<void>();
    w.daemon.hold = slow.promise;
    await w.turn("t1", peer, quiet);
    w.daemon.hold = undefined;

    w.chat.push({ at: w.chat.length + 1, item: asking });
    if (place === "home") await w.now({});
    else await w.relist(3);
    slow.resolve();
    await held(w);
  });

  test(`${place}: a question before a quiet end keeps its mark while the first read is still out`, async () => {
    const w = await lab(place);
    const slow = Promise.withResolvers<void>();
    w.daemon.hold = slow.promise;
    await w.turn("t1", peer, quiet);
    w.daemon.hold = undefined;

    await w.turn("t2", peer, asking);
    await w.start("t3", [peer, quiet], true);
    await w.end();
    await w.rest();
    slow.resolve();
    await held(w);
  });

  test(`${place}: a question whose read was lost is judged again after later turns and a restart`, async () => {
    const first = await lab(place);
    first.daemon.hold = Promise.withResolvers<void>().promise;
    await first.turn("t1", peer, asking);
    await first.start("t2", [peer]);
    await first.rest();
    await first.live.close();
    expect(first.pushes()).toBe(0);

    // its row at rest is the first the new app hears of the end
    const state = first.has();
    const w = await lab(place, { ...first, at: "", state });
    w.chat.push({ at: w.chat.length + 1, item: quiet, turn: "t2" });
    await w.end();
    await held(w);
  });

  test(`${place}: a turn that no row told of brings no read question back`, async () => {
    const w = await lab(place);
    try {
      await w.turn("t1", peer, asking);
      await expect.poll(w.pushes).toBe(1);
      await w.read();

      for (const item of [peer, quiet]) w.chat.push({ at: w.chat.length + 1, item, turn: "t2" });
      await w.now({ status: "idle", due: "finished", at: "2027-01-01T01:30:00.000Z" });
      await w.rest();
      expect([w.pushes(), w.waits()]).toEqual([1, false]);
    } finally {
      await w.close();
    }
  });

  /** A daemon whose first page answers when asked to, and whose later ones never do. */
  const oneSlow = (w: Awaited<ReturnType<typeof lab>>) => {
    const slow = Promise.withResolvers<void>();
    const never = Promise.withResolvers<void>().promise;
    w.daemon.gate = () => {
      w.daemon.gate = () => never;
      return slow.promise;
    };
    return slow.resolve;
  };

  test(`${place}: a quiet read of a row that changed meanwhile judges no turn`, async () => {
    const first = await lab(place);
    const answer = oneSlow(first);
    await first.turn("t1", peer, quiet);
    first.chat.push({ at: first.chat.length + 1, item: asking, turn: "t1" });
    await first.now({});
    answer();
    await first.rest();
    await first.live.close();

    // a turn that no row told of ran while the app was down
    for (const item of [peer, quiet]) {
      first.chat.push({ at: first.chat.length + 1, item, turn: "t2" });
    }
    first.unsaid({});
    const state = first.has();
    await held(await lab(place, { ...first, at: state.at, state }));
  });

  test(`${place}: a question read while its end is still read raises no mark after quiet turns`, async () => {
    const w = await lab(place);
    try {
      const slow = Promise.withResolvers<void>();
      w.daemon.hold = slow.promise;
      await w.turn("t1", peer, asking);
      w.daemon.hold = undefined;
      await w.read();

      await w.turn("t2", peer, quiet);
      slow.resolve();
      await w.rest();
      // no read had covered what they read: this quiet run tells it once more, and then no more
      expect([w.pushes(), w.waits()]).toEqual([2, true]);
      await w.read();
      await w.turn("t3", peer, quiet);
      await w.rest();
      expect([w.pushes(), w.waits()]).toEqual([2, false]);
    } finally {
      await w.close();
    }
  });

  if (place !== "home") {
    test(`${place}: a quiet read that a whole list overtook judges no turn`, async () => {
      const first = await lab(place);
      const answer = oneSlow(first);
      await first.turn("t1", peer, quiet);
      // a line no row's time tells of
      first.chat.push({ at: first.chat.length + 1, item: asking, turn: "t1" });
      await first.relist(0);
      answer();
      await first.rest();

      // the next turn the app sees is read back to it
      first.daemon.gate = undefined;
      await first.turn("t2", peer, quiet);
      await held(first);
    });
  }

  test(`${place}: a mark raised again at another time is read again, also with the same change time`, async () => {
    const w = await lab(place);
    const slow = Promise.withResolvers<void>();
    w.daemon.hold = slow.promise;
    await w.turn("t1", peer, quiet);
    w.daemon.hold = undefined;

    w.chat.push({ at: w.chat.length + 1, item: asking });
    await w.raise("2027-01-01T01:30:00.000Z");
    slow.resolve();
    await held(w);
  });

  test(`${place}: each need is told wherever it stands, and the agent's own sign-in is not`, async () => {
    const w = await lab(place);
    const count = { turns: 0, pushes: 0 };
    try {
      for (const [need, words] of needs) {
        for (const [stand, items] of stands(words, tool(count.turns))) {
          await w.turn(`t${++count.turns}`, peer, ...items);
          await expect.poll(w.pushes, { message: `${need}: ${stand}` }).toBe(++count.pushes);
          expect(w.waits(), `${need}: ${stand}`).toBe(true);
          await w.read();
        }
      }

      for (const [stand, items] of stands(own, tool(count.turns))) {
        await w.turn(`t${++count.turns}`, peer, ...items);
        await w.rest();
        expect([w.pushes(), w.waits()], stand).toEqual([count.pushes, false]);
        await w.read();
      }
    } finally {
      await w.close();
    }
  }, 60_000);
}

/** A turn the daemon runs and ends with no row of it told. */
function unheard(w: Awaited<ReturnType<typeof lab>>, turn: string, ...items: object[]) {
  for (const item of items) w.chat.push({ at: w.chat.length + 1, item, turn });
  w.unsaid({ status: "running", turn, due: "", at: "" });
  w.unsaid({ status: "idle", turn: "", due: "finished", at: "2027-01-01T01:00:00.000Z" });
}

/** A turn the agent starts on its own, told as it starts and as it ends; it says nothing new. */
async function aside(w: Awaited<ReturnType<typeof lab>>, turn: string) {
  await w.start(turn, [{ ...tool(0), name: "heartbeat", callId: `beat-${turn}` }], true);
  w.chat.push({ at: w.chat.length + 1, item: quiet, turn });
  await w.end();
}

// The cases of the review of 35c3790b, kept by name, and the rule for an agent with no turn judged yet.
for (const place of places) {
  test(`${place}: no turn judged yet, a question while no row came is told after the next quiet turn`, async () => {
    const w = await lab(place);
    unheard(w, "t1", peer, say("Which key should I use?"));

    await aside(w, "t2");
    await w.rest();

    expect(w.waits()).toBe(true);
    await expect.poll(w.pushes).toBe(1);

    // it is judged now: the next quiet turn tells nothing again
    await aside(w, "t3");
    await w.rest();
    expect(w.waits()).toBe(true);
    expect(w.pushes()).toBe(1);
    await w.close();
  });

  test(`${place}: a quiet turn of an agent never seen at work is told by its row, with no page`, async () => {
    const w = await lab(place);
    unheard(w, "t1", { ...tool(0), name: "heartbeat", callId: "beat-t1" }, quiet);

    await w.retell();
    await w.rest();

    expect(w.daemon.reads).toBe(0);
    await expect.poll(w.pushes).toBe(1);
    expect(w.waits()).toBe(true);
    await w.close();
  });

  test(`${place}: with no turn judged yet, what came before the human's last message is not told`, async () => {
    const w = await lab(place);
    unheard(w, "t1", peer, say("Which key should I use?"), human);

    await aside(w, "t2");
    await w.rest();

    expect(w.waits()).toBeFalsy();
    expect(w.pushes()).toBe(0);
    await w.close();
  });

  test(`${place}: with no turn judged yet, a message of the human with no reply is told`, async () => {
    const w = await lab(place);
    unheard(w, "t1", human);

    await w.retell();
    await w.rest();

    expect(w.waits()).toBe(true);
    await expect.poll(w.pushes).toBe(1);
    await w.close();
  });

  test(`${place}: a turn no row told of stays judged: read by the human, or marked again, it is not told`, async () => {
    const w = await lab(place);
    const beat = { ...tool(0), name: "heartbeat", callId: "beat-t1" };
    await w.turn("t0", peer, quiet);
    await w.rest();
    unheard(w, "t1", beat, quiet);
    await w.retell();
    await w.rest();
    await w.raise("2027-01-01T01:30:00.000Z");
    await w.rest();
    expect([w.waits(), w.pushes()]).toEqual([false, 0]);

    unheard(w, "t2", peer, say("Which key should I use?"));
    await w.retell();
    await w.rest();
    await expect.poll(w.pushes).toBe(1);
    await w.read();
    await aside(w, "t3");
    await w.rest();

    expect([w.waits(), w.pushes()]).toEqual([false, 1]);
    await w.close();
  });

  test(`${place}: a question with no turn, after the human read as the agent worked, is told again`, async () => {
    const w = await lab(place);
    await w.turn("t1", peer, say("Which key should I use?"));
    await w.rest();
    await expect.poll(w.pushes).toBe(1);

    // the row of the next turn comes with the mark off: the human may have read the question
    await aside(w, "t0");
    await w.start("t2", [peer]);
    w.chat.push({ at: w.chat.length + 1, item: quiet, turn: "t2" });
    await w.end();
    await w.rest();
    w.chat.push({ at: w.chat.length + 1, item: say("Which port should I use?") });
    await w.now({});
    await w.rest();

    await expect.poll(w.pushes).toBe(2);
    await w.close();
  });

  test(`${place}: a turn that runs as the first read is answered is not taken as judged`, async () => {
    const w = await lab(place);
    unheard(w, "t1", { ...tool(0), name: "heartbeat", callId: "beat-t1" }, quiet);
    w.daemon.before = () => {
      w.daemon.before = undefined;
      w.chat.push({ at: w.chat.length + 1, item: peer, turn: "t2" });
      w.unsaid({ status: "running", turn: "t2" });
    };

    await w.retell();
    await w.rest();
    await expect.poll(w.pushes).toBe(1);
    // its question comes, and its end has no row either
    w.chat.push({ at: w.chat.length + 1, item: say("Which key should I use?"), turn: "t2" });
    w.unsaid({ status: "idle", turn: "" });
    await aside(w, "t3");
    await w.rest();

    await expect.poll(w.pushes).toBe(2);
    await w.close();
  });

  test(`${place}: the first start after a release reads and tells nothing of an agent at rest`, async () => {
    const chat = [{ at: 1, item: say("Which key should I use?"), turn: "t1" }];
    const dir = mkdtempSync(tmpdir() + "/quiet-push-");
    const w = await lab(place, { chat, dir, at: "2027-01-01T00:30:00.000Z" });

    await w.retell();
    await w.rest();
    expect([w.daemon.reads, w.pushes(), w.waits()]).toEqual([0, 0, true]);

    // a change of it after the start is told once, still with no page
    await w.now({});
    await w.rest();
    await expect.poll(w.pushes).toBe(1);
    expect(w.daemon.reads).toBe(0);
    await w.close();
  });

  test(`${place}: a read of an agent that left the list says nothing of the one listed again`, async () => {
    const w = await lab(place);
    const held = Promise.withResolvers<void>();
    w.daemon.hold = held.promise;
    await w.turn("t1", peer, quiet);

    await w.leave();
    await w.now({ due: "finished", at: "2027-01-01T01:30:00.000Z" });
    expect(w.waits()).toBe(true);
    held.resolve();
    await w.rest();

    expect(w.waits()).toBe(true);
    await w.close();
  });
}

/** A turn an agent's own job starts. */
const beat = (turn: string) => ({ ...tool(0), name: "heartbeat", callId: `beat-${turn}` });

/** Three quiet turns, each heard of only at rest and then read by the human. */
async function atRest(w: Awaited<ReturnType<typeof lab>>) {
  for (const turn of ["t3", "t4", "t5"]) {
    unheard(w, turn, beat(turn), quiet);
    await w.retell();
    await w.rest();
    await w.read();
    await w.rest();
  }
}

// The cases of the review of 8bbd57ac, kept by name: the turn judged last is the newest one a read covered.
for (const place of places) {
  const asking = say("Which key should I use?");
  test(`${place}: after a question no row told of, quiet turns seen only at rest push once in all`, async () => {
    const w = await lab(place);
    await w.turn("t1", peer, quiet);
    await w.rest();
    unheard(w, "t2", beat("t2"), asking);
    await w.retell();
    await w.rest();
    await expect.poll(w.pushes).toBe(1);
    await w.read();

    await atRest(w);

    expect([w.pushes(), w.waits()]).toEqual([1, false]);
    await w.close();
  });

  test(`${place}: a quiet turn that a long one pushed off the first page before it was read pushes nothing`, async () => {
    const w = await lab(place);
    await w.turn("t1", peer, quiet);
    await w.rest();
    const steps = Array.from({ length: 45 }, (_, at) => tool(at));
    w.daemon.before = () => {
      w.daemon.before = undefined;
      unheard(w, "t3", beat("t3"), ...steps, quiet);
    };
    await w.turn("t2", peer, quiet);
    await w.rest();
    await w.retell();
    await w.rest();

    expect([w.pushes(), w.waits()]).toEqual([0, false]);
    await w.close();
  });

  test(`${place}: after a long quiet turn no row told of, quiet turns seen only at rest push nothing`, async () => {
    const w = await lab(place);
    await w.turn("t1", peer, quiet);
    await w.rest();
    const steps = Array.from({ length: 45 }, (_, at) => tool(at));
    unheard(w, "t2", beat("t2"), ...steps, quiet);
    await w.retell();
    await w.rest();
    await w.read();

    await atRest(w);

    expect([w.pushes(), w.waits()]).toEqual([0, false]);
    await w.close();
  });

  test(`${place}: a run seen at work that is heard of at rest only after a later turn's question pushes once`, async () => {
    const w = await lab(place);
    await w.start("t1", [peer]);
    w.chat.push({ at: w.chat.length + 1, item: quiet, turn: "t1" });
    unheard(w, "t2", beat("t2"), asking);
    await w.retell();
    await w.rest();
    await expect.poll(w.pushes).toBe(1);
    await w.read();

    await atRest(w);

    expect([w.pushes(), w.waits()]).toEqual([1, false]);
    await w.close();
  });

  test(`${place}: a turn that ends while the human's read is still being noted is judged from after it`, async () => {
    const w = await lab(place);
    await w.turn("t1", peer, quiet);
    await w.rest();
    unheard(w, "t2", beat("t2"), asking);
    const held = Promise.withResolvers<void>();
    w.daemon.hold = held.promise;
    await w.now({ due: "", at: "" });
    w.daemon.hold = undefined;

    await aside(w, "t3");
    await w.rest();
    held.resolve();
    await w.rest();

    // no read had covered what they read: this quiet run tells it once, and then no more
    expect([w.pushes(), w.waits()]).toEqual([1, true]);
    await w.read();
    await aside(w, "t4");
    await w.rest();
    expect([w.pushes(), w.waits()]).toEqual([1, false]);
    await w.close();
  });

  test(`${place}: a question no row told of, after the human read the mark, is told`, async () => {
    const w = await lab(place);
    await w.turn("t1", peer, quiet);
    await w.rest();
    unheard(w, "t2", beat("t2"), quiet);
    await w.now({ due: "", at: "" });
    await w.rest();
    unheard(w, "t3", beat("t3"), asking);
    unheard(w, "t4", beat("t4"), quiet);

    await w.retell();
    await w.rest();

    expect(w.waits()).toBe(true);
    await expect.poll(w.pushes).toBe(1);
    await w.close();
  });

  test(`${place}: a question the human read before the app heard of its turn is told once more, not twice`, async () => {
    const w = await lab(place);
    await w.turn("t1", peer, quiet);
    await w.rest();
    unheard(w, "t2", beat("t2"), asking);
    // the first row after it says no mark: they read it elsewhere
    await w.now({ due: "", at: "" });
    await w.rest();

    await aside(w, "t3");
    await w.rest();
    expect([w.pushes(), w.waits()]).toEqual([1, true]);

    await w.read();
    await aside(w, "t4");
    await w.rest();
    expect([w.pushes(), w.waits()]).toEqual([1, false]);
    await w.close();
  });

  test(`${place}: a quiet turn after a failed one the human read is not told`, async () => {
    const w = await lab(place);
    await w.turn("t1", peer, quiet);
    await w.start("t2", [peer]);
    w.chat.push({ at: w.chat.length + 1, item: { type: "error", message: "boom" }, turn: "t2" });
    await w.end("error", "error");
    await expect.poll(w.pushes).toBe(1);
    await w.read();

    await aside(w, "t3");
    await w.rest();

    expect([w.pushes(), w.waits()]).toEqual([1, false]);
    await w.close();
  });

  test(`${place}: a read that comes back late moves the turn judged last nowhere back`, async () => {
    const w = await lab(place);
    const held = Promise.withResolvers<void>();
    const failing = async (turn: string) => {
      await w.start(turn, [peer]);
      w.chat.push({ at: w.chat.length + 1, item: { type: "error", message: "boom" }, turn });
      await w.end("error", "error");
    };
    w.daemon.hold = held.promise;
    await failing("t1");
    w.daemon.hold = undefined;
    await failing("t2");
    await expect.poll(w.pushes).toBe(2);
    held.resolve();
    await w.rest();

    // a turn a person starts: the error mark goes, and its quiet end is read
    await w.turn("t3", peer, quiet);
    await w.rest();

    expect(w.pushes()).toBe(2);
    await w.close();
  });
}

/** What a change while the app is down does to the daemon's loading, as a row of it would. */
const loadedBy = (change: object) =>
  "status" in change && change.status === "running" ? { loaded: true } : {};

/** The app stops, `away` happens at the daemon, and the app starts again on its files. */
async function restarted(
  w: Awaited<ReturnType<typeof lab>>,
  place: Place,
  away: (w: Awaited<ReturnType<typeof lab>>) => unknown,
  changed = 1,
) {
  await w.rest();
  const state = w.has();
  await w.live.close();

  const down = {
    ...w,
    has: () => state,
    unsaid: (change: object) => void Object.assign(state, change, loadedBy(change)),
  };
  await away(down);

  const next = await lab(place, {
    chat: w.chat,
    dir: w.dir,
    at: "",
    state: { ...state, minute: state.minute + changed },
  });
  await next.retell();
  await next.rest();
  return next;
}

/** A turn that fails, as the daemon then has it: its error in the chat, and the mark for it. */
const broke = (w: Awaited<ReturnType<typeof lab>>, turn: string, ...items: object[]) => {
  for (const item of [...items, { type: "error", message: "boom" }]) {
    w.chat.push({ at: w.chat.length + 1, item, turn });
  }
  const at = `2027-01-01T02:${String(w.chat.length).padStart(2, "0")}:00Z`;
  w.unsaid({ status: "error", turn: "", due: "error", at });
};

// The cases of the review of 3821f7d2, and what has to hold past a rejoin.
for (const place of places) {
  const long = Array.from({ length: 200 }, (_, at) => tool(at));

  for (const by of ["an update", "a whole list"] as const) {
    test(`${place}: a closed row that lost its labels, told by ${by}, ends the reads that are out and in line`, async () => {
      const w = await lab(place);
      try {
        const held = Promise.withResolvers<void>();
        w.daemon.hold = held.promise;
        for (let at = 1; at <= 5; at++) await w.turn(`t${at}`, peer, ...long, quiet);
        await expect.poll(() => w.daemon.reads).toBe(4);

        const gone = { status: "closed", unlabelled: true };
        if (by === "an update") await w.now(gone);
        else {
          w.unsaid(gone);
          await w.reboot();
        }
        held.resolve();
        await w.rest();

        expect(w.daemon.reads).toBe(4);
      } finally {
        await w.close();
      }
    });
  }

  test(`${place}: a first page that says closed or archived is the last page asked`, async () => {
    for (const gone of [{ status: "closed" }, { archived: "2027-01-01T00:30:00Z" }]) {
      const w = await lab(place);
      try {
        w.daemon.before = () => w.unsaid(gone);
        await w.turn("t1", peer, ...long, quiet);
        await expect.poll(w.pushes).toBe(1);
        await w.rest();

        expect([w.daemon.reads, w.waits()]).toEqual([1, true]);
      } finally {
        await w.close();
      }
    }
  });

  test(`${place}: a stored agent that idles or failed, not seen at work, is asked no page`, async () => {
    const w = await lab(place);
    try {
      await w.turn("t1", peer, quiet);
      await w.rest();
      const before = w.daemon.reads;
      // the daemon starts anew and loads no agent: the one at rest is marked unread
      await w.reboot();
      await w.now({ due: "finished", at: "2027-01-01T03:00:00.000Z" });
      await w.rest();
      await expect.poll(w.pushes).toBe(1);

      // it failed, and the human reads that failure
      await w.now({ status: "error", due: "error", at: "2027-01-01T04:00:00.000Z" });
      await w.rest();
      await w.read();
      await w.rest();

      expect([w.daemon.reads, w.waits()]).toEqual([before, false]);
    } finally {
      await w.close();
    }
  });

  for (const [name, ends] of [
    ["with the finish time it had", { status: "closed" }],
    ["with an error's mark", { status: "closed", due: "error", at: "2027-01-01T03:00:00.000Z" }],
  ] as const) {
    test(`${place}: a question no row showed, then a close ${name}: told once`, async () => {
      const w = await lab(place);
      try {
        // an unread finish that read as quiet: its mark is down
        await w.turn("t1", peer, quiet);
        await w.rest();
        expect([w.pushes(), w.waits()]).toEqual([0, false]);

        w.chat.push({ at: w.chat.length + 1, item: say("Which key should I use?"), turn: "t2" });
        await w.now(ends);
        await w.rest();
        await expect.poll(w.pushes).toBe(1);
        await w.retell();
        await w.rest();

        expect([w.pushes(), w.waits()]).toEqual([1, true]);
      } finally {
        await w.close();
      }
    });
  }

  test(`${place}: a question asked while a list is built, of which only the last update is told, is told`, async () => {
    const w = await lab(place);
    try {
      await w.turn("t1", peer, quiet);
      await w.rest();
      await w.read();
      // the list is taken; Paseo then keeps one update of each agent until the list is sent
      await w.relist(0);
      w.chat.push({ at: w.chat.length + 1, item: say("Which key should I use?"), turn: "t2" });
      w.unsaid({ status: "idle", due: "finished", at: "2027-01-01T03:00:00.000Z" });
      w.chat.push({ at: w.chat.length + 1, item: peer, turn: "t3" });
      w.chat.push({ at: w.chat.length + 1, item: quiet, turn: "t3" });
      w.unsaid({ status: "running", turn: "t3", due: "", at: "" });
      await w.retell();
      await w.end();
      await w.rest();

      await expect.poll(w.pushes).toBe(1);
      expect(w.waits()).toBe(true);
    } finally {
      await w.close();
    }
  });

  test(`${place}: a read cut off by a stop of the app is told once, also after three more restarts`, async () => {
    const w = await lab(place);
    await w.turn("t1", peer, quiet);
    await w.rest();
    w.daemon.answers = "never";
    await w.turn("t2", peer, say("Which key should I use?"));
    await w.rest();

    let up = await restarted(w, place, () => undefined, 0);
    await expect.poll(up.pushes).toBe(1);
    const more: number[] = [];
    for (let at = 0; at < 3; at++) {
      up = await restarted(up, place, () => undefined, 0);
      await up.rest();
      more.push(up.pushes());
    }

    expect([more, up.waits()]).toEqual([[0, 0, 0], true]);
    await up.close();
  });

  test(`${place}: a question while away, then a rejoin during a quiet turn, is told`, async () => {
    const w = await lab(place);
    await w.turn("t1", peer, quiet);
    await w.rest();

    const up = await restarted(w, place, (down) => {
      w.chat.push({ at: w.chat.length + 1, item: say("Which key should I use?"), turn: "t2" });
      down.unsaid({ status: "idle", due: "finished", at: "2027-01-01T03:00:00.000Z" });
      w.chat.push({ at: w.chat.length + 1, item: quiet, turn: "t3" });
      down.unsaid({ status: "running", turn: "t3" });
    });
    await up.end();
    await up.rest();

    await expect.poll(up.pushes).toBe(1);
    expect(up.waits()).toBe(true);
    await up.close();
  });
}

// The cases of the review of 896f2305: a failure moves the turn judged last past nothing the human was not told.
for (const place of places) {
  const asking = say("Which key should I use?");
  const away = [
    ["the turn that asked then failed", (w) => broke(w, "t2", asking)],
    [
      "the turn after the one that asked failed",
      (w) => {
        w.chat.push({ at: w.chat.length + 1, item: asking, turn: "t2" });
        broke(w, "t3", beat("t3"));
      },
    ],
  ] as const satisfies readonly (readonly [string, (w: Awaited<ReturnType<typeof lab>>) => void])[];

  for (const [name, happens] of away) {
    test(`${place}: while the app was down ${name}: one push, and a mark until the human reads it`, async () => {
      const w = await lab(place);
      await w.turn("t1", peer, quiet);
      await w.rest();
      await w.start("t2", [beat("t2")], true);

      const up = await restarted(w, place, happens);
      await expect.poll(up.pushes).toBe(1);
      expect(up.waits()).toBe(true);
      // no read could cover that end: the next quiet run seen at work tells it once more, and never again
      await aside(up, "t4");
      await up.rest();
      expect([up.pushes(), up.waits()]).toEqual([2, true]);
      const again = await restarted(up, place, () => undefined, 0);
      await aside(again, "t5");
      await again.rest();
      expect([again.pushes(), again.waits()]).toEqual([0, true]);

      await again.read();
      await again.rest();
      await aside(again, "t6");
      await again.rest();
      expect([again.pushes(), again.waits()]).toEqual([0, false]);
      await again.close();
    });

    test(`${place}: while the app was down ${name}, and the human read it: no push and no mark`, async () => {
      const w = await lab(place);
      await w.turn("t1", peer, quiet);
      await w.rest();
      await w.start("t2", [beat("t2")], true);

      const up = await restarted(w, place, (down) => {
        happens(down);
        down.unsaid({ due: "", at: "" });
      });
      // no read covered what they read: the next quiet run seen at work tells it once, and then no more
      await aside(up, "t4");
      await up.rest();
      expect([up.pushes(), up.waits()]).toEqual([1, true]);

      await up.read();
      await aside(up, "t5");
      await up.rest();
      expect([up.pushes(), up.waits()]).toEqual([1, false]);
      await up.close();
    });
  }

  test(`${place}: a failure seen as it happens pushes once, and its mark stays until it is read`, async () => {
    const w = await lab(place);
    await w.turn("t1", peer, quiet);
    await w.rest();
    await w.start("t2", [peer, asking]);
    w.chat.push({ at: w.chat.length + 1, item: { type: "error", message: "boom" }, turn: "t2" });
    await w.end("error", "error");
    await expect.poll(w.pushes).toBe(1);

    await aside(w, "t3");
    await w.rest();
    expect([w.pushes(), w.waits()]).toEqual([1, true]);
    const up = await restarted(w, place, () => undefined, 0);
    await aside(up, "t4");
    await up.rest();
    expect([up.pushes(), up.waits()]).toEqual([0, true]);
    await up.close();
  });

  test(`${place}: a mark raised again after a turn no row told of is not read from an old run`, async () => {
    const w = await lab(place);
    await w.turn("t1", peer, quiet);
    await w.rest();
    unheard(w, "t2", beat("t2"), quiet);
    await w.retell();
    await w.rest();

    await w.raise("2027-01-01T05:00:00Z");
    await w.rest();

    expect([w.pushes(), w.waits()]).toEqual([0, false]);
    await w.close();
  });

  test(`${place}: a failure the app hears of only at rest is told once`, async () => {
    const w = await lab(place);
    await w.turn("t1", peer, quiet);
    await w.rest();
    broke(w, "t2", beat("t2"), asking);
    await w.retell();
    await w.rest();
    await expect.poll(w.pushes).toBe(1);

    await w.now({});
    await aside(w, "t3");
    await w.rest();

    expect([w.pushes(), w.waits()]).toEqual([1, true]);
    await w.close();
  });

  test(`${place}: a failure from before the app knew the agent is not told at its next row`, async () => {
    const state = { status: "error", due: "error", at: "2027-01-01T00:30:00Z" };
    const w = await lab(place, {
      chat: [],
      dir: mkdtempSync(tmpdir() + "/quiet-push-"),
      at: "",
      state,
    });

    await w.now({});
    await w.rest();

    expect([w.pushes(), w.waits()]).toEqual([0, true]);
    await w.close();
  });
}

// A failure's read that the restart cut off judged no turn (seed 34 of the model).
for (const place of places) {
  test(`${place}: a failure whose read fails is pushed once more by a later quiet turn at most`, async () => {
    const w = await lab(place);
    try {
      await w.turn("t1", peer, quiet);
      await w.rest();
      w.daemon.answers = "badly";
      await w.start("t2", [peer]);
      w.chat.push({ at: w.chat.length + 1, item: { type: "error", message: "boom" }, turn: "t2" });
      await w.end("error", "error");
      await expect.poll(w.pushes).toBe(1);
      await w.rest();

      w.daemon.answers = "well";
      await w.turn("t3", peer, quiet);
      await w.rest();
      expect([w.pushes(), w.waits()]).toEqual([2, true]);

      await w.read();
      await w.turn("t4", peer, quiet);
      await w.rest();
      expect([w.pushes(), w.waits()]).toEqual([2, false]);
    } finally {
      await w.close();
    }
  });

  test(`${place}: a failure whose read was cut off is told once more by a later quiet turn, not twice`, async () => {
    const w = await lab(place);
    await w.turn("t1", peer, quiet);
    await w.rest();
    w.daemon.answers = "never";
    await w.start("t2", [peer]);
    w.chat.push({ at: w.chat.length + 1, item: { type: "error", message: "boom" }, turn: "t2" });
    await w.end("error", "error");
    await expect.poll(w.pushes).toBe(1);

    const up = await restarted(w, place, () => undefined);
    await up.read();
    await up.rest();
    await aside(up, "t3");
    await up.rest();
    // its read was cut off, so no turn was judged: told once more, and then no more
    expect([up.pushes(), up.waits()]).toEqual([1, true]);

    await up.read();
    await aside(up, "t4");
    await up.rest();
    expect([up.pushes(), up.waits()]).toEqual([1, false]);
    await up.close();
  });
}

// One lead, played in many seeded orders (quiet-push): turns that start and end quiet or with a question, a question
// that comes with no turn, rows that never come, a rename, a read elsewhere, a restart, a list that begins again, and
// page reads that are slow, fail or come back out of order. Once all reads are in, a question the human has not read
// has its mark and got a push, also after one more restart; a run of only quiet turns has no mark and no push.

/** A seeded run of numbers (mulberry32), so a failing order can be played again. */
function seeded(seed: number) {
  let state = seed;

  return (below: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;

    return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
  };
}

type Gate = { release: () => void; fail: () => void };

type Move = readonly [string, () => unknown];

const asks = say("Which key should I use?");

async function world(place: Place, seed: number, gaps = false) {
  const pick = seeded(seed);
  const chat: Chat = [];
  const dir = mkdtempSync(tmpdir() + "/quiet-model-");
  const gates: Gate[] = [];
  const gate = () => {
    const held = Promise.withResolvers<void>();
    gates.push({
      release: held.resolve,
      fail: () => held.reject(new Error("The chat does not read")),
    });

    return held.promise;
  };
  const said: Said[] = [];
  const open = async (state: object) => {
    const w = await lab(place, { chat, dir, at: "", state, said });
    w.daemon.gate = gate;

    return w;
  };
  const self = { w: await open({}) };
  /** `asked`: a question the human has not read. `read`: the pushes when they last read. `calm`: only quiet turns
   *  since then. `hidden`: a change whose row has not come. */
  // `loose`: a question with no turn, or a whole turn no row told of, with no turn seen to end since. The app cannot
  // tell where in the chat the human read, so the next end is judged with it and may be told: one push too many.
  // `unheard`: the last start was not told. `fails` and `asks`: the failures and the questions since they last read.
  // `sound`: no read failed or was cut since, and nothing was on its way then: one failure is one push at most.
  const truth = {
    fails: 0,
    asks: 0,
    sound: true,
    pushed: 0,
    asked: false,
    read: 0,
    calm: true,
    turns: 0,
    hidden: false,
    loose: false,
    /** how often a quiet turn pushed */
    again: 0,
    /** 1 once there was a question or a failure. Named limit: one that no read of the app covered can be told once
     *  more, with a mark, by the next quiet run seen at work. `settled` holds that it ends there. */
    owes: 0,
    /** Named limit: a prompt took the daemon's mark off and the daemon then restarted mid-run. The agent it closed
     *  looks like one the human read and may not be read: the next run seen at work tells it, if nothing did. */
    lost: false,
    /** where in `said` the human last read */
    from: 0,
  };
  /**
   * The ends the app was told at rest without having seen their run since the last gap: each may be told by its row
   * alone, once for its times of mark and change, also when it was quiet.
   */
  const unseen = () => {
    let [seen, last, count, ran] = [false, "", 0, false];
    /** A gap hides the runs, a row at work shows one, and a closing ends what was shown. */
    const shows = (one: Said) => {
      if (one.gap) return false;
      if (one.status === "running") return true;
      return seen && one.status !== "closed";
    };
    /** Is this row at rest an end that only the row can tell? */
    const alone = (one: Said, index: number) => {
      if (one.gap || one.status === "running") return false;

      const key = `${one.updated} ${one.at}`;
      const news = index >= truth.from && !!one.due && key !== last && !seen;
      // one heard at rest of a known agent whose mark stands is not judged: only its run's end is
      if (!seen || ran) last = key;
      return news;
    };
    for (const [index, one] of said.entries()) {
      seen = shows(one);
      if (alone(one, index)) count += 1;
      ran = !one.gap && one.status === "running";
    }

    return count;
  };
  /** A gap or a close cuts the reads that are out: they are told. */
  const cut = () => {
    if (gates.length) Object.assign(truth, { calm: false, sound: false });
  };
  const old = { unheard: false };
  const pushes = () => truth.pushed + self.w.pushes();

  const line = (item: object, turn?: string) =>
    chat.push({ at: chat.length + 1, item, ...(turn ? { turn } : {}) });
  const question = () => {
    truth.asked = true;
    truth.calm = false;
    truth.lost = false;
    truth.owes = 1;
    truth.asks += 1;
  };
  /** A failed turn's line: the human has to hear of it as of a question. */
  const failure = (turn: string) => {
    line({ type: "error", message: "boom" }, turn);
    truth.fails += 1;

    truth.asked = true;
    truth.calm = false;
    truth.lost = false;
    truth.owes = 1;
  };
  /** The daemon's mark for a failure: each is a new one, over an unread finish too. */
  const broken_ = () => ({ status: "error", turn: "", due: "error", at: stamp() });
  /** A turn that starts takes a failure's unread mark off. A read that waits for one still out reads the chat as it
   *  is by then, a later failure too: one push too many. */
  const cleared = () => {
    if (gates.length) truth.sound = false;
    return self.w.has().due === "error" ? { due: "", at: "" } : {};
  };
  const stamp = () => new Date(Date.UTC(2027, 0, 1, 1, self.w.changed())).toISOString();
  /** the daemon's change, told or not; a row that comes says all that came before it */
  const change = async (what: object) => {
    if (pick(3)) {
      truth.hidden = false;
      await self.w.now(what);
      return true;
    }
    truth.hidden = true;
    self.w.unsaid(what);
    return false;
  };
  const told = async (row: Promise<unknown>) => {
    truth.hidden = false;
    await row;
  };
  const raised = () => {
    const { due, at } = self.w.has();

    return due ? { due, at } : { due: "finished", at: stamp() };
  };

  const start = (own: boolean) => async () => {
    const turn = `t${++truth.turns}`;
    // a turn of its own is started by a job of its own, which its chat shows
    line(own ? { ...tool(0), name: "heartbeat", callId: `beat-${turn}` } : peer, turn);
    const marked = { ...cleared(), archived: "", ...(own ? {} : { due: "", at: "" }) };
    old.unheard = !(await change({ status: "running", turn, ...marked }));
  };
  const fail = (asks_: boolean) => async () => {
    const { turn } = self.w.has();

    if (asks_) {
      line(asks, turn);
      question();
    }
    failure(turn);

    await change(broken_());
    truth.loose = old.unheard;
  };
  const end = (reply: object, asks_: boolean) => async () => {
    const { turn } = self.w.has();

    line(reply, turn);
    if (asks_) question();

    await change({ status: "idle", turn: "", ...raised() });
    truth.loose = old.unheard;
  };
  /** A turn of a gap ends: now and then with a failure. */
  const ending = (turn: string) => {
    if (!pick(6)) {
      failure(turn);
      self.w.unsaid(broken_());
      return;
    }
    self.w.unsaid({ status: "idle", turn: "", ...raised() });
  };
  /** The app hears nothing of whole turns, one to three of them, some long; then it hears the row at rest. */
  const gap = async () => {
    const long = () => (pick(8) ? 0 : 45);

    for (let left = 1 + pick(3); left > 0; left--) {
      const turn = `t${++truth.turns}`;
      const asking = !pick(5);
      line({ ...tool(0), name: "heartbeat", callId: `beat-${turn}` }, turn);
      self.w.unsaid({ status: "running", turn, ...cleared() });

      for (let step = long(); step > 0; step--) line(tool(chat.length), turn);
      line(asking ? asks : quiet, turn);
      if (asking) question();
      ending(turn);
    }

    await told(self.w.retell());
  };
  /** Every read that is out comes back. */
  const answered = async () => {
    for (let turns = 0; turns < 5 && gates.length; turns++) {
      for (const held of gates.splice(0)) held.release();
      await Bun.sleep(5);
    }
  };
  const bare = async () => {
    line(asks);
    question();
    truth.loose = true;
    await change(raised());
  };
  const read = async () => {
    // read while the app was behind (a row or a read still out), it can show once more: one too many is fine
    const behind = truth.hidden || gates.length > 0;
    await self.w.rest();
    if (!behind && truth.calm && pushes() > truth.read + unseen() + truth.owes) truth.again += 1;

    await self.w.read();
    await self.w.rest();

    const calm = !behind && !truth.loose && self.w.has().status !== "running";
    Object.assign(truth, { asked: false, read: pushes(), calm, hidden: false, from: said.length });
    Object.assign(truth, { fails: 0, asks: 0, sound: calm, lost: false });
  };
  /** The app stops and starts again; `away`: what the daemon does meanwhile. */
  const restart = async (away?: () => object) => {
    let state = self.w.has();

    await Bun.sleep(10);
    // a read the restart cuts off is a read that fails
    if (gates.length) Object.assign(truth, { calm: false, sound: false });
    truth.pushed += self.w.pushes();
    await self.w.live.close();
    for (const held of gates.splice(0)) held.fail();
    said.push({ gap: true });
    if (away) state = { ...state, ...away(), minute: state.minute + 1 };
    const { status, due, at, minute: updated } = state;
    said.push({ gap: false, status, due, updated, at });

    // its labels are back with the app: a row without them is not of a lead or doer, and none would show
    self.w = await open({ ...state, unlabelled: false });
    truth.hidden = false;
    // the first row after a start is the daemon's whole list: told again, so that it is judged
    if (away) await self.w.retell();
  };
  const failsAway = () =>
    restart(() => {
      failure(self.w.has().turn);
      return broken_();
    });
  const answer = (how: "release" | "fail") => async () => {
    const [held] = gates.splice(pick(gates.length), 1);
    if (how === "fail") Object.assign(truth, { calm: false, sound: false });
    held?.[how]();
    await Bun.sleep(5);
  };

  /** One turn the app sees, as it starts and as it ends. */
  const seen = async () => {
    const turn = `t${++truth.turns}`;
    line(peer, turn);
    await told(self.w.now({ status: "running", turn, due: "", at: "", archived: "" }));
    line(quiet, turn);
    await told(self.w.now({ status: "idle", turn: "", ...raised() }));
  };
  /** Gaps one after another, with the reads between them. */
  const gapMoves = (): Move[] => [
    ["turns nobody hears of", gap],
    ["turns nobody hears of", gap],
    ...(gates.length ? ([["the reads come back", answered]] as Move[]) : []),
    ...(gates.length ? ([["the reads come back", answered]] as Move[]) : []),
    ...(self.w.has().due ? ([["read elsewhere", read]] as Move[]) : []),
    ...(self.w.has().due ? ([["read elsewhere", read]] as Move[]) : []),
    ["a turn the app sees", seen],
    ["a rename", () => told(self.w.now({}))],
    ["restart", () => restart()],
  ];

  /** Paseo keeps one update of each agent while it builds a list: the turns of that time are heard as the last
   *  one, here a turn at work. */
  const whileListing = async () => {
    cut();
    await told(self.w.relist(0));

    const turn = `t${++truth.turns}`;
    const asking = !pick(3);
    line({ ...tool(0), name: "heartbeat", callId: `beat-${turn}` }, turn);
    self.w.unsaid({ status: "running", turn, archived: "", ...cleared() });
    line(asking ? asks : quiet, turn);
    if (asking) question();
    ending(turn);

    const next = `t${++truth.turns}`;
    line(peer, next);
    self.w.unsaid({ status: "running", turn: next, due: "", at: "" });
    await told(self.w.retell());
  };
  /** A close cuts the reads that are out. */
  const closes = (what: object) => () => {
    cut();
    return told(self.w.now(what));
  };
  const restarts = () => {
    cut();
    // the named limit: the agent the daemon closed mid-run, its mark taken by a prompt, looks read
    if (self.w.has().status === "running" && !self.w.has().due) truth.lost = true;
    // a run cut off has no reply that reads quiet, and no read covered it: it can be told once, with a mark
    if (self.w.has().status === "running") truth.owes = 1;

    return told(self.w.reboot());
  };
  /** What the daemon does to its agents by itself. */
  const daemonMoves = (): Move[] => [
    ...(self.w.has().status === "running"
      ? []
      : ([
          ["the daemon closes it", closes({ status: "closed" })],
          ["it is archived", closes({ archived: "2027-01-01T00:30:00Z" })],
        ] as Move[])),
    ["the daemon restarts", restarts],
    ...(place === "home"
      ? []
      : ([
          ["its labels go", () => told(self.w.now({ unlabelled: true }))],
          ["its labels come back", () => told(self.w.now({ unlabelled: false }))],
        ] as Move[])),
  ];

  const moves = (): Move[] => {
    if (gaps) return gapMoves();

    const { status, due } = self.w.has();
    const resting: Move[] = [
      ["a turn starts", start(false)],
      ["a turn of its own starts", start(true)],
      ["turns pass while a list is built", whileListing],
      ...(status === "idle" ? ([["a question with no turn", bare]] as Move[]) : []),
    ];
    const working: Move[] = [
      ["it ends quiet", end(quiet, false)],
      ["it ends quiet", end(quiet, false)],
      ["it ends with a question", end(asks, true)],
      ["it fails", fail(false)],
      ["it asks and fails", fail(true)],
      ["it fails while the app is down", failsAway],
    ];
    const turnMoves = status === "running" ? working : resting;
    const reads: Move[] = gates.length
      ? [
          ["a read comes back", answer("release")],
          ["a read comes back", answer("release")],
          ["a read fails", answer("fail")],
        ]
      : [];
    const readMoves: Move[] = due ? [["read elsewhere", read]] : [];
    const listMoves: Move[] =
      place === "home"
        ? []
        : [
            [
              "the list again",
              () => {
                cut();
                return told(self.w.relist(0));
              },
            ],
          ];

    return [
      ...turnMoves,
      ...daemonMoves(),
      ...reads,
      ...readMoves,
      ...listMoves,
      ["a rename", () => told(self.w.now({}))],
      ["the row comes", () => told(self.w.retell())],
      ["restart", () => restart()],
    ];
  };

  /** The last row has come and every read is answered. */
  const rest = async () => {
    if (self.w.has().unlabelled) await self.w.now({ unlabelled: false });
    await self.w.retell();
    for (let turns = 0; turns < 20; turns++) {
      for (const held of gates.splice(0)) {
        held.release();
      }

      await Bun.sleep(15);
      if (!gates.length) break;
    }
    await self.w.rest();
  };

  /** A push too many: a quiet turn's again, or a second one for a failure. */
  const tooMany = () => {
    const repeated = () => gaps && truth.again > 0;
    const twice = () => truth.sound && !truth.asks && truth.fails > 0;

    if (repeated()) return "a quiet turn pushed again";
    return twice() && pushes() - truth.read > truth.fails + unseen()
      ? "a failure pushed twice"
      : "";
  };
  /** A question or failure the human has not read: its mark, unless the named limit took it, and its push. */
  const unread = () => {
    if (truth.lost) return "";
    if (!self.w.waits()) return "a question the human has not read has no mark";
    return pushes() > truth.read ? "" : "a question the human has not read got no push";
  };
  const quietOnly = () => {
    if (self.w.waits() && !unseen() && !truth.owes) return "only quiet turns, and a mark";
    return pushes() <= truth.read + unseen() + truth.owes ? "" : "only quiet turns, and a push";
  };
  /** Whatever came before: once the human read and a quiet run was seen at work, no more of it is told. */
  const settled = async () => {
    // one cut off before the app could see it is told by the next run that is seen at work
    if (truth.lost && truth.asked) {
      await seen();
      await rest();
      if (pushes() <= truth.read) return "a question cut off by a restart was never told";
    }
    const passes = async () => {
      await read();
      await seen();
      await rest();
    };
    await passes();
    await read();
    await self.w.rest();

    const before = pushes();
    await seen();
    await rest();
    return pushes() === before && !self.w.waits()
      ? ""
      : "the boundary did not pass: a quiet turn is told";
  };
  /** What the rule asks of the mark and the pushes once all is read and the agent rests. */
  const broken = () => {
    const many = tooMany();

    if (many) return many;
    if (truth.asked) return unread();
    return truth.calm ? quietOnly() : "";
  };

  return {
    play: async (steps: number) => {
      const trace: string[] = [];

      for (let step = 0; step < steps; step++) {
        const all = moves();
        const move = all[pick(all.length)];
        if (!move) break;

        trace.push(move[0]);
        await move[1]();
      }
      if (self.w.has().status === "running") {
        trace.push("it ends quiet");
        await end(quiet, false)();
      }

      await rest();
      const first = broken();
      if (first) return `${place} seed ${seed}: ${first}: ${trace.join(", ")}`;

      await restart();
      await rest();
      const again = broken();
      if (again) return `${place} seed ${seed}: after a restart, ${again}: ${trace.join(", ")}`;

      const late = await settled();
      return late ? `${place} seed ${seed}: ${late}: ${trace.join(", ")}` : "";
    },
    close: async () => {
      for (const held of gates.splice(0)) held.fail();
      await self.w.close();
    },
  };
}

for (const place of places) {
  test(`${place}: a lead in many orders keeps a question's mark and push, and quiet turns raise none`, async () => {
    const failed: string[] = [];

    for (let seed = 1; seed <= 60 && failed.length < 1; seed++) {
      const played = await world(place, seed);
      try {
        const why = await played.play(14);
        if (why) failed.push(why);
      } finally {
        await played.close();
      }
    }
    expect(failed).toEqual([]);
  }, 200_000);
}

// Gaps one after another, with reads between (the review of 8bbd57ac).
for (const place of places) {
  test(`${place}: after gaps one after another a quiet turn pushes nothing again`, async () => {
    const failed: string[] = [];

    for (let seed = 1; seed <= 30 && failed.length < 1; seed++) {
      const played = await world(place, seed, true);
      try {
        const why = await played.play(20);
        if (why) failed.push(why);
      } finally {
        await played.close();
      }
    }
    expect(failed).toEqual([]);
  }, 200_000);
}

// The two orders of the review of 35c3790b: a question of a turn no row told of, with no turn judged before it.
for (const [place, seed] of [
  ["home", 6076585],
  ["a linked host", 2765150],
] as const) {
  test(`${place}: the review's order ${seed} keeps the question's mark and push`, async () => {
    const played = await world(place, seed);
    try {
      expect(await played.play(14)).toBe("");
    } finally {
      await played.close();
    }
  }, 30_000);
}

// The review of b3f87473: restarts after a read that a stop cut off pushed the same row again.
for (const place of places) {
  test(`${place}: the review's gaps 8692263 push no quiet turn again`, async () => {
    const played = await world(place, 8692263, true);
    try {
      expect(await played.play(20)).toBe("");
    } finally {
      await played.close();
    }
  }, 30_000);
}

// No page is asked of an agent Paseo could start, or of one not known of now. Its end is then told by its row.
for (const place of places) {
  test(`${place}: a run that ends with its agent closed or archived asks no page, and is told`, async () => {
    for (const gone of [
      { status: "closed" },
      { status: "idle", archived: "2027-01-01T00:30:00Z" },
    ]) {
      const w = await lab(place);
      try {
        await w.start("t1", [peer, quiet]);
        const at = "2027-01-01T01:00:00.000Z";
        await w.now({ turn: "", due: "finished", at, ...gone });
        await w.rest();

        await expect.poll(w.pushes).toBe(1);
        expect([w.daemon.reads, w.waits()]).toEqual([0, true]);
      } finally {
        await w.close();
      }
    }
  });

  test(`${place}: a closed agent's end that no row showed running is told once per change`, async () => {
    const w = await lab(place);
    try {
      await w.turn("t1", peer, quiet);
      await w.rest();
      const before = w.daemon.reads;

      // closed after its quiet turn was read: an unseen turn may have come with the close, so its row tells it
      await w.now({ status: "closed" });
      await w.rest();
      await expect.poll(w.pushes).toBe(1);
      expect([w.waits(), w.daemon.reads]).toEqual([true, before]);

      w.chat.push({ at: w.chat.length + 1, item: say("Which key should I use?"), turn: "t2" });
      await w.now({ due: "finished", at: "2027-01-01T03:00:00.000Z" });
      await w.rest();
      await expect.poll(w.pushes).toBe(2);

      // the same row again says nothing new
      await w.retell();
      await w.rest();
      expect([w.pushes(), w.waits(), w.daemon.reads]).toEqual([2, true, before]);
    } finally {
      await w.close();
    }
  });

  test(`${place}: an agent that closes between two pages is asked no further page, and its end is told`, async () => {
    const w = await lab(place);
    try {
      const held = Promise.withResolvers<void>();
      w.daemon.hold = held.promise;
      await w.turn("t1", peer, ...Array.from({ length: 200 }, (_, at) => tool(at)), quiet);
      await expect.poll(() => w.daemon.reads).toBe(1);

      await w.now({ status: "closed" });
      held.resolve();
      await w.rest();

      await expect.poll(w.pushes).toBe(1);
      expect([w.daemon.reads, w.waits()]).toEqual([1, true]);
    } finally {
      await w.close();
    }
  });
}

test("a linked host that drops between two pages is asked no further page, and the end is told", async () => {
  const w = await lab("a linked host");
  try {
    const held = Promise.withResolvers<void>();
    w.daemon.hold = held.promise;
    await w.turn("t1", peer, ...Array.from({ length: 200 }, (_, at) => tool(at)), quiet);
    await expect.poll(() => w.daemon.reads).toBe(1);

    await w.lose();
    held.resolve();
    await w.rest();

    await expect.poll(w.pushes).toBe(1);
    expect(w.daemon.reads).toBe(1);
  } finally {
    await w.close();
  }
});
