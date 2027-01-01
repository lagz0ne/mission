import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

import { goalCheck, goalReports } from "@repo/shared/manager-send.ts";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";
import { afterAll, expect, test } from "vite-plus/test";

import { missions, type Mission } from "@/board/contract";
import type { Told } from "@/paseo/bridge.server";
import { agents } from "@/paseo/contract";
import { farLeads } from "@/paseo/far";
import { pushServer } from "@/push/push.server";

import { fakeLink, serverSide } from "./browser/paseo-side";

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

/** A lead at `place` under a built server's mirrors and alerts, and the daemon's side of its turns. */
async function lab(
  place: Place,
  { chat, dir, at, minute = 0 }: { chat: Chat; dir: string; at: string; minute?: number } = {
    chat: [],
    dir: mkdtempSync(tmpdir() + "/quiet-push-"),
    at: "",
  },
) {
  const clock = makeTestClock({ now: Date.UTC(2027, 0, 1) });
  const far = place !== "home";
  const now = { status: "idle", due: at && "finished", at, turn: "", asks: 0, minute };
  // how the daemon answers a page: as it has it, not at all, or with an error
  const daemon: { answers: "well" | "never" | "badly"; reads: number; hold?: Promise<void> } = {
    answers: "well",
    reads: 0,
  };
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
          requiresAttention: now.due !== "",
          attentionReason: now.due || null,
          attentionTimestamp: now.due ? now.at : null,
          activeTurn: now.turn ? { turnId: now.turn, startedAt: null } : null,
          labels,
          pendingPermissions: Array.from({ length: now.asks }, (_, at) => ({ id: `p${at}` })),
        },
        project: { projectName: "mission" },
      }),
    );
  const page = (limit: number, before = Infinity) => {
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
      if (daemon.answers === "badly") throw new Error("The chat does not read");
      if (daemon.answers === "never") return new Promise(() => undefined);
      if ((server ?? "") !== (far ? "srv-far" : "")) throw new Error("read at the wrong daemon");

      const made = page(limit, before?.seq);
      await daemon.hold;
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
    /** A linked host's watch begins again: the daemon tells its whole list, `later` changes after the last row. */
    relist: async (later: number) => {
      now.minute += later;
      tell.far({ kind: "all", entries: [entry()] });
      await Bun.sleep(5);
    },
    pushes: () => posts.filter((path) => device.endpoint.endsWith(path)).length,
    /** The row as the daemon tells it after this change. */
    now: async (change: Partial<typeof now>) => {
      Object.assign(now, change, { minute: now.minute + 1 });
      const told: Told = { kind: "upsert", entry: entry() };
      if (far) tell.far(told);
      else fake.tell(told);
      // the alerts scan a moment after each change
      await Bun.sleep(5);
    },
    /** A turn starts: a prompt clears the mark; one the agent starts on its own leaves it. */
    start: async (turn: string, items: object[], own = false) => {
      for (const item of items) chat.push({ at: chat.length + 1, item, turn });
      await self.now({ status: "running", turn, ...(own ? {} : { due: "", at: "" }) });
    },
    /** It ends: the daemon marks it unread, if it is not already. */
    end: async (due = "finished", status = "idle") => {
      const at = now.due ? now.at : new Date(Date.UTC(2027, 0, 1, 1, now.minute)).toISOString();
      await self.now({ status, turn: "", due: now.due || due, at });
    },
    turn: async (turn: string, ...items: object[]) => {
      await self.start(turn, items);
      await self.end();
    },
    read: () => self.now({ due: "", at: "" }),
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
      .toMatch(/"shown":true,"before":true,"quiet":"2027/);
  } finally {
    await w.live.close();
  }

  const again = await lab("home", { ...w, at: "2027-01-01T01:03:00.000Z" });
  try {
    expect(again.waits()).toBe(true);
    await again.turn("t3", peer, quiet);
    await again.rest();
    expect([again.waits(), again.pushes()]).toEqual([true, 0]);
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

    // one that ended while the app was down is not known: it shows, as before
    await again.now({ status: "idle", due: "finished", at: "2027-01-01T01:30:00.000Z" });
    expect([again.waits(), again.pushes()]).toEqual([true, 0]);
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

  // a later turn can have ended with a question: the daemon keeps the mark, with its time
  const again = await lab("home", {
    ...w,
    at: "2027-01-01T01:01:00.000Z",
    minute: w.changed() + 5,
  });
  try {
    expect(again.waits()).toBe(true);
  } finally {
    await again.close();
  }
});

test("a linked host's watch that begins again keeps a quiet mark down only if nothing changed", async () => {
  const w = await lab("a linked host");
  try {
    await w.turn("t1", peer, quiet);
    await w.rest();
    await w.relist(0);
    expect(w.waits()).toBe(false);

    await w.relist(3);
    await expect.poll(w.waits).toBe(true);
  } finally {
    await w.close();
  }
});
