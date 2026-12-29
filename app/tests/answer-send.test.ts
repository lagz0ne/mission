import { exits } from "@tinkered/cli/test";
import {
  capsule,
  createScope,
  isEventFor,
  operation,
  type Capsule,
  type Clock,
  type Scope,
} from "@tinkered/core";
import { makeTestClock, memory, preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { board } from "@/board";
import { answer, answerNoteCall } from "@/board/answer";
import { unsent } from "@/board/answered";
import { boardApi, missions } from "@/board/contract";
import { questionCheck } from "@/board/question-stands";
import { paseo } from "@/paseo";
import { bridge } from "@/paseo/bridge";
import { cardCall, cardSends, openPanel } from "@/paseo/card-sends";
import { say } from "@/paseo/feed";
import { linkTurn, waitLinkWhy } from "@/paseo/link-wake";
import { outbox } from "@/paseo/outbox";
import { screen, type Screen } from "@/paseo/screen";
import { messageFiles } from "@/paseo/send-files";
import { carry, loaded, sendAgain, takeBack } from "@/paseo/sending";
import { pongRounds } from "@/shell/wake";

import { noFirst } from "./browser/first-doer";
import { fakeLink, serverSide, tabSide } from "./browser/paseo-side";

type Presets = Scope.Preset[];

type OpenOptions = {
  question?: (input: {
    ask?: string;
    pin?: string;
  }) => { kind: "stands" } | { kind: "changed"; newer: boolean };
  mission?: boolean;
  call?: (method: string, args: readonly unknown[], server?: string) => unknown;
  screen?: Screen;
  clock?: Clock.Handle;
  capsules?: readonly Capsule.Installable[];
};

const askKey = "mission/app menu 2026-12-29T00:00:00Z";

const reply = {
  project: "mission",
  slug: "app",
  leg: "menu",
  since: "2026-12-29T00:00:00Z",
  text: "Use left",
  agent: "lead-app",
};

const linkFault = (method: string, id: string) =>
  Object.assign(bridge.api.fault.make(method, "link", { sent: false }, id), { sent: false });

const need = <T>(value: T | undefined, what: string): T => {
  if (!value) throw new Error(what);

  return value;
};

const checkOf = (outcome: "stands" | "changed" | "failed") =>
  outcome === "stands"
    ? ({ kind: "stands" } as const)
    : outcome === "changed"
      ? ({ kind: "changed", newer: true } as const)
      : ({ kind: "failed" } as const);

/** A tab joined to the fake server and the board's live cells, with a still screen. */
async function open(presets: Presets = [], options: OpenOptions = {}) {
  const fake = fakeLink([], false, {
    call: async (method, args, server) => options.call?.(method, args, server),
  });
  const side = serverSide(fake.link);

  const api = board.api({
    implement: {
      "question.stands": operation({
        label: "test.answer-send.stands",
        input: boardApi["question.stands"].input,
        run: (_, { input }) => options.question?.(input) ?? ({ kind: "stands" } as const),
      }),
      "board.read": operation({
        label: "test.answer-send.read",
        input: boardApi["board.read"].input,
        run: () => ({ projects: [], asks: [] }),
      }),
      "mission.read": operation({
        label: "test.answer-send.detail",
        input: boardApi["mission.read"].input,
        run: () => ({ kind: "missing" }) as const,
      }),
      "ask.answer": operation({
        label: "test.answer-send.answer",
        input: boardApi["ask.answer"].input,
        run: () => ({ kind: "noted" }) as const,
      }),
      "mission.run": operation({
        label: "test.answer-send.run",
        input: boardApi["mission.run"].input,
        run: () => ({ kind: "failed", why: "not here" }) as const,
      }),
      "doer.run": operation({
        label: "test.answer-send.doer",
        input: boardApi["doer.run"].input,
        run: () => ({ kind: "failed", why: "not here" }) as const,
      }),
      "projects.read": operation({
        label: "test.answer-send.projects",
        input: boardApi["projects.read"].input,
        run: () => ({ projects: [], parent: "" }),
      }),
      "project.add": operation({
        label: "test.answer-send.add",
        input: boardApi["project.add"].input,
        run: () => ({ kind: "failed", why: "not here" }) as const,
      }),
      "mission.page": operation({
        label: "test.answer-send.page",
        input: boardApi["mission.page"].input,
        run: () => ({ page: "", path: "", worktree: "off", branch: "" }) as const,
      }),
      ...noFirst,
    },
  });

  const server = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      board.live({ serve: true }),
      api,
      ...side.capsules,
      memory.server({ services: [board.live, board.api, ...side.services] }),
    ],
    presets: side.presets,
  }).ready;

  if (options.mission) {
    server.controller(missions).set({
      project: "mission",
      slug: "app",
      legs: [{ leg: "menu", state: "ask", text: "Which side?", since: reply.since }],
      state: "ask",
      last: reply.since,
      focus: { leg: "menu", text: "Which side?", more: 0 },
    });
  }

  const backend = paseo({
    store: { getItem: () => "[]", setItem: () => undefined },
    go: () => undefined,
  });

  const live = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      memory.client({ peer: server }),
      board.live({ read: memory.client }),
      board.api({ remote: memory.client }),
      ...tabSide(),
      ...(options.capsules ?? []),
      backend,
    ],
    presets: [
      preset(
        screen,
        () =>
          options.screen ?? {
            visible: () => false,
            watch: () => () => undefined,
            frame: (task: () => void) => {
              task();
              return () => undefined;
            },
          },
      ),
      ...presets,
    ],
    ...(options.clock ? { clock: options.clock } : {}),
  }).ready;
  const missionRows = live.resolve(board.live.missions.where({}));
  const stopMission = options.mission ? missionRows.watch(() => undefined) : () => undefined;
  return {
    live,
    server,
    fake,
    missionRows,
    close: async () => {
      stopMission();
      await live.close();
      await server.close();
    },
  };
}

test("answer: a wake during the question check retries promptly with the same id and deadline", async () => {
  let notes = 0;
  let checks = 0;
  const said: (string | undefined)[] = [];
  const firstStarted = Promise.withResolvers<void>();
  const firstRelease = Promise.withResolvers<void>();
  const secondStarted = Promise.withResolvers<void>();
  const secondRelease = Promise.withResolvers<void>();

  const env = await open([
    preset(answerNoteCall, async () => {
      notes += 1;
      if (notes === 1) throw linkFault("ask.answer", "a1");
      return { kind: "noted" } as const;
    }),
    preset(questionCheck, async () => {
      checks += 1;
      if (checks === 1) {
        firstStarted.resolve();
        await firstRelease.promise;
        return { kind: "link" } as const;
      }
      secondStarted.resolve();
      await secondRelease.promise;
      return { kind: "stands" } as const;
    }),
    preset(say, async (_, { input }) => {
      said.push(input.messageId);
      return { kind: "sent" } as const;
    }),
  ]);
  try {
    const run = env.live
      .run(answer, { input: reply })
      .catch((error: unknown) => ({ kind: "error", error }));
    await expect.poll(() => env.live.controller(outbox).get()[0]?.waitingLink).toBe(true);
    const first = env.live.controller(outbox).get()[0];
    expect(first?.id).toMatch(/^mission-human-/);

    env.live.controller(pongRounds).set(1);
    await firstStarted.promise;
    env.live.controller(pongRounds).set(2);
    firstRelease.resolve();

    const prompt = await Promise.race([
      secondStarted.promise.then(() => "second"),
      new Promise<string>((done) => setTimeout(() => done("timeout"), 250)),
    ]);
    expect(prompt).toBe("second");
    const second = env.live.controller(outbox).get()[0];
    expect(second?.id).toBe(first?.id);
    expect(second?.waitingAt).toBe(first?.waitingAt);
    secondRelease.resolve();

    expect(await run).toEqual({ kind: "sent" });
    expect(checks).toBe(2);
    expect(notes).toBe(2);
    expect(said).toEqual([first?.id]);
  } finally {
    firstRelease.resolve();
    secondRelease.resolve();
    await env.close();
  }
});

for (const outcome of ["stands", "changed", "failed"] as const) {
  test(`answer: Remove during the pending check (${outcome}) does not resurrect or dispatch`, async () => {
    let notes = 0;
    let said = 0;
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();

    const env = await open([
      preset(answerNoteCall, async () => {
        notes += 1;
        if (notes === 1) throw linkFault("ask.answer", "a2");
        return { kind: "noted" } as const;
      }),
      preset(questionCheck, async () => {
        started.resolve();
        await release.promise;
        return checkOf(outcome);
      }),
      preset(say, async () => {
        said += 1;
        return { kind: "sent" } as const;
      }),
    ]);
    try {
      const run = env.live
        .run(answer, { input: reply })
        .catch((error: unknown) => ({ kind: "error", error }));
      await expect.poll(() => env.live.controller(outbox).get()[0]?.waitingLink).toBe(true);
      const row = env.live.controller(outbox).get()[0];
      if (!row) throw new Error("no answer row");
      env.live.controller(pongRounds).set(1);
      await started.promise;
      const removed = env.live.run(takeBack, {
        input: { agent: row.agent, id: row.id },
      });
      expect(removed.kind).toBe("taken");
      release.resolve();
      await run;

      expect(env.live.controller(outbox).get()).toEqual([]);
      expect(env.live.resolve(unsent)).toEqual([]);
      expect(notes).toBe(1);
      expect(said).toBe(0);
    } finally {
      release.resolve();
      await env.close();
    }
  });
}

test("card: a wake during the question check retries promptly with the same id and deadline", async () => {
  let attempts = 0;
  let checks = 0;
  const ids: (string | undefined)[] = [];
  const firstStarted = Promise.withResolvers<void>();
  const firstRelease = Promise.withResolvers<void>();
  const secondStarted = Promise.withResolvers<void>();
  const secondRelease = Promise.withResolvers<void>();

  const env = await open([
    preset(cardCall, async (_, { input }) => {
      if (input.method !== "sendAgentMessage") {
        return { kind: "failed", error: `no ${input.method}` } as const;
      }

      attempts += 1;
      const options = input.args[2];
      const id =
        options && typeof options === "object" && "messageId" in options
          ? String(options.messageId)
          : undefined;
      ids.push(id);
      if (attempts === 1) throw linkFault("sendAgentMessage", "w1");
      return { kind: "done", value: undefined } as const;
    }),
    preset(questionCheck, async () => {
      checks += 1;
      if (checks === 1) {
        firstStarted.resolve();
        await firstRelease.promise;
        return { kind: "link" } as const;
      }
      secondStarted.resolve();
      await secondRelease.promise;
      return { kind: "stands" } as const;
    }),
  ]);
  try {
    const sends = env.live.resolve(cardSends);
    env.live.controller(openPanel).set({ id: "panel-1", lead: "lead-app", ask: askKey });
    const run = sends({ method: "sendAgentMessage", args: ["lead-app", "Menu: left", {}] }).catch(
      (error: unknown) => ({ kind: "error", error }),
    );
    await expect.poll(() => env.live.controller(outbox).get()[0]?.waitingLink).toBe(true);
    const first = need(env.live.controller(outbox).get()[0], "no card row");
    expect(first.id).toMatch(/^mission-human-/);

    env.live.controller(pongRounds).set(1);
    await firstStarted.promise;
    env.live.controller(pongRounds).set(2);
    firstRelease.resolve();

    const prompt = await Promise.race([
      secondStarted.promise.then(() => "second"),
      new Promise<string>((done) => setTimeout(() => done("timeout"), 250)),
    ]);
    expect(prompt).toBe("second");
    const second = need(env.live.controller(outbox).get()[0], "no card row after retry");
    expect(second.id).toBe(first.id);
    expect(second.waitingAt).toBe(first.waitingAt);
    secondRelease.resolve();

    await run;
    expect(checks).toBe(2);
    expect(attempts).toBe(2);
    expect(ids).toEqual([first.id, first.id]);
    expect(need(env.live.controller(outbox).get()[0], "no sent card row").stand).toBe("sent");
  } finally {
    firstRelease.resolve();
    secondRelease.resolve();
    await env.close();
  }
});

for (const outcome of ["stands", "changed", "failed"] as const) {
  test(`card: Remove during the pending check (${outcome}) does not resurrect or dispatch`, async () => {
    let attempts = 0;
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();

    const env = await open([
      preset(cardCall, async (_, { input }) => {
        if (input.method !== "sendAgentMessage") {
          return { kind: "failed", error: `no ${input.method}` } as const;
        }

        attempts += 1;
        if (attempts === 1) throw linkFault("sendAgentMessage", "w2");
        return { kind: "done", value: undefined } as const;
      }),
      preset(questionCheck, async () => {
        started.resolve();
        await release.promise;
        return checkOf(outcome);
      }),
    ]);
    try {
      const sends = env.live.resolve(cardSends);
      env.live.controller(openPanel).set({ id: "panel-2", lead: "lead-app", ask: askKey });
      const run = sends({
        method: "sendAgentMessage",
        args: ["lead-app", "Menu: left", {}],
      }).catch((error: unknown) => ({ kind: "error", error }));
      await expect.poll(() => env.live.controller(outbox).get()[0]?.waitingLink).toBe(true);
      const row = env.live.controller(outbox).get()[0];
      if (!row) throw new Error("no card row");
      env.live.controller(pongRounds).set(1);
      await started.promise;
      const removed = env.live.run(takeBack, {
        input: { agent: row.agent, id: row.id },
      });
      expect(removed.kind).toBe("taken");
      release.resolve();
      await run;

      expect(env.live.controller(outbox).get()).toEqual([]);
      expect(env.live.resolve(unsent)).toEqual([]);
      expect(attempts).toBe(1);
    } finally {
      release.resolve();
      await env.close();
    }
  });
}

test("carry: a wake during the question check retries promptly with the same id and deadline", async () => {
  let attempts = 0;
  let checks = 0;
  const ids: (string | undefined)[] = [];
  const firstStarted = Promise.withResolvers<void>();
  const firstRelease = Promise.withResolvers<void>();
  const secondStarted = Promise.withResolvers<void>();
  const secondRelease = Promise.withResolvers<void>();

  const env = await open([
    preset(say, async (_, { input }) => {
      attempts += 1;
      ids.push(input.messageId);
      if (attempts === 1) {
        return { kind: "failed", error: "agent.send: link", link: true } as const;
      }
      return { kind: "sent" } as const;
    }),
    preset(questionCheck, async () => {
      checks += 1;
      if (checks === 1) {
        firstStarted.resolve();
        await firstRelease.promise;
        return { kind: "link" } as const;
      }
      secondStarted.resolve();
      await secondRelease.promise;
      return { kind: "stands" } as const;
    }),
  ]);
  try {
    const first = {
      agent: "a1",
      id: "mission-human-carry-wake",
      at: 1,
      stand: "waiting" as const,
      queue: false,
      command: false,
      landed: false,
      took: 0,
      error: "",
      ask: askKey,
      body: () => ({ text: "Hello", images: [] }),
    };
    env.live.controller(outbox).set(first);
    const run = env.live
      .run(carry, { input: { agent: first.agent, id: first.id } })
      .catch((error: unknown) => ({ kind: "error", error }));
    await expect.poll(() => env.live.controller(outbox).get()[0]?.waitingLink).toBe(true);
    const waiting = env.live.controller(outbox).get()[0];
    expect(waiting?.id).toBe(first.id);

    env.live.controller(pongRounds).set(1);
    await firstStarted.promise;
    env.live.controller(pongRounds).set(2);
    firstRelease.resolve();

    const prompt = await Promise.race([
      secondStarted.promise.then(() => "second"),
      new Promise<string>((done) => setTimeout(() => done("timeout"), 250)),
    ]);
    expect(prompt).toBe("second");
    const second = env.live.controller(outbox).get()[0];
    expect(second?.id).toBe(first.id);
    expect(second?.waitingAt).toBe(waiting?.waitingAt);
    secondRelease.resolve();

    await run;
    expect(checks).toBe(2);
    expect(attempts).toBe(2);
    expect(ids).toEqual([first.id, first.id]);
    expect(env.live.controller(outbox).get()[0]?.stand).toBe("sent");
  } finally {
    firstRelease.resolve();
    secondRelease.resolve();
    await env.close();
  }
});

for (const outcome of ["stands", "changed", "failed"] as const) {
  test(`carry: Remove during the pending check (${outcome}) does not resurrect or dispatch`, async () => {
    let attempts = 0;
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();

    const env = await open([
      preset(say, async () => {
        attempts += 1;
        if (attempts === 1) {
          return { kind: "failed", error: "agent.send: link", link: true } as const;
        }
        return { kind: "sent" } as const;
      }),
      preset(questionCheck, async () => {
        started.resolve();
        await release.promise;
        return checkOf(outcome);
      }),
    ]);
    try {
      const first = {
        agent: "a1",
        id: "mission-human-carry-remove",
        at: 1,
        stand: "waiting" as const,
        queue: false,
        command: false,
        landed: false,
        took: 0,
        error: "",
        ask: askKey,
        body: () => ({ text: "Hello", images: [] }),
      };
      env.live.controller(outbox).set(first);
      const run = env.live
        .run(carry, { input: { agent: first.agent, id: first.id } })
        .catch((error: unknown) => ({ kind: "error", error }));
      await expect.poll(() => env.live.controller(outbox).get()[0]?.waitingLink).toBe(true);
      env.live.controller(pongRounds).set(1);
      await started.promise;
      const removed = env.live.run(takeBack, {
        input: { agent: first.agent, id: first.id },
      });
      expect(removed.kind).toBe("taken");
      release.resolve();
      const result = await run;

      expect(result).toEqual({ kind: "gone" });
      expect(env.live.controller(outbox).get()).toEqual([]);
      expect(attempts).toBe(1);
    } finally {
      release.resolve();
      await env.close();
    }
  });
}

test("step3(a) card: server changed while tab stale -> Not sent, The question changed, no later send", async () => {
  let attempts = 0;
  let checks = 0;
  const env = await open(
    [
      preset(cardCall, async (_, { input }) => {
        if (input.method !== "sendAgentMessage") {
          return { kind: "failed", error: `no ${input.method}` } as const;
        }

        attempts += 1;
        if (attempts === 1) throw linkFault("sendAgentMessage", "a1");
        return { kind: "done", value: undefined } as const;
      }),
    ],
    {
      question: () => {
        checks += 1;
        return { kind: "changed", newer: true };
      },
      mission: true,
    },
  );
  try {
    await expect.poll(() => env.missionRows.get().length).toBe(1);
    expect(env.missionRows.get()[0]?.legs[0]?.state).toBe("ask");

    const sends = env.live.resolve(cardSends);
    env.live.controller(openPanel).set({ id: "panel-a", lead: "lead-app", ask: askKey });
    const run = sends({ method: "sendAgentMessage", args: ["lead-app", "Menu: left", {}] }).catch(
      (error: unknown) => ({ kind: "error", error }),
    );
    await expect.poll(() => env.live.controller(outbox).get()[0]?.waitingLink).toBe(true);
    const first = need(env.live.controller(outbox).get()[0], "no card row");
    env.live.controller(pongRounds).set(1);

    expect(await run).toEqual({
      kind: "failed",
      error: "The question changed.",
      unsent: true,
      plain: "The question changed.",
    });
    expect(attempts).toBe(1);
    expect(checks).toBe(1);
    const after = need(env.live.controller(outbox).get()[0], "no card row after change");
    expect(after.id).toBe(first.id);
    expect(after.stand).toBe("unsent");
    expect(after.error).toBe("The question changed.");
    expect(after.over).toBe(true);
    expect(after.waitingLink).toBe(false);
    expect(env.live.resolve(unsent)).toEqual([]);
  } finally {
    await env.close();
  }
});

test("step3(a) answer tell: server changed after saved note -> Not sent, The question changed, no later tell", async () => {
  let notes = 0;
  let says = 0;
  let checks = 0;
  const env = await open(
    [
      preset(answerNoteCall, async () => {
        notes += 1;
        return { kind: "noted" } as const;
      }),
      preset(say, async () => {
        says += 1;
        if (says === 1) return { kind: "failed", error: "agent.send: link", link: true } as const;
        return { kind: "sent" } as const;
      }),
    ],
    {
      question: () => {
        checks += 1;
        return { kind: "changed", newer: true };
      },
      mission: true,
    },
  );
  try {
    await expect.poll(() => env.missionRows.get().length).toBe(1);
    const run = env.live.run(answer, { input: reply });
    await expect.poll(() => env.live.controller(outbox).get()[0]?.waitingLink).toBe(true);
    const first = need(env.live.controller(outbox).get()[0], "no tell row");
    env.live.controller(pongRounds).set(1);

    expect(await run).toEqual({ kind: "failed", error: "The question changed." });
    expect(notes).toBe(1);
    expect(says).toBe(1);
    expect(checks).toBe(1);
    const after = need(env.live.controller(outbox).get()[0], "no tell row after change");
    expect(after.id).toBe(first.id);
    expect(after.stand).toBe("unsent");
    expect(after.error).toBe("The question changed.");
    expect(after.over).toBe(true);
    expect(env.live.resolve(unsent)).toEqual([]);
  } finally {
    await env.close();
  }
});

test("step3(a) sendAgain: server changed during wait -> Not sent, The question changed, no later send", async () => {
  let says = 0;
  let checks = 0;
  const env = await open(
    [
      preset(say, async () => {
        says += 1;
        if (says === 1) return { kind: "failed", error: "agent.send: link", link: true } as const;
        return { kind: "sent" } as const;
      }),
    ],
    {
      question: () => {
        checks += 1;
        return checks === 1
          ? ({ kind: "stands" } as const)
          : ({ kind: "changed", newer: true } as const);
      },
      mission: true,
    },
  );
  try {
    await expect.poll(() => env.missionRows.get().length).toBe(1);
    const first = {
      agent: "lead-app",
      id: "mission-human-send-again-step3",
      at: 1,
      stand: "unsent" as const,
      queue: false,
      command: false,
      landed: false,
      took: 0,
      error: "Not sent.",
      ask: askKey,
      body: () => ({ text: "Hello", images: [] }),
    };
    env.live.controller(outbox).set(first);
    const run = env.live.run(sendAgain, { input: { agent: first.agent, id: first.id } });
    await expect.poll(() => env.live.controller(outbox).get()[0]?.waitingLink).toBe(true);
    env.live.controller(pongRounds).set(1);

    expect(await run).toEqual({
      kind: "failed",
      error: "The question changed.",
      unsent: true,
      plain: "The question changed.",
    });
    expect(says).toBe(1);
    expect(checks).toBe(2);
    const after = need(env.live.controller(outbox).get()[0], "no send-again row");
    expect(after.id).toBe(first.id);
    expect(after.stand).toBe("unsent");
    expect(after.error).toBe("The question changed.");
    expect(after.over).toBe(true);
    expect(after.waitingLink).toBe(false);
  } finally {
    await env.close();
  }
});

test("step3(b) answer: check link fault without wake keeps id and deadline, sends once after next wake", async () => {
  let notes = 0;
  let checks = 0;
  const said: (string | undefined)[] = [];
  const firstStarted = Promise.withResolvers<void>();
  const firstRelease = Promise.withResolvers<void>();
  const secondStarted = Promise.withResolvers<void>();
  const secondRelease = Promise.withResolvers<void>();

  const env = await open([
    preset(answerNoteCall, async () => {
      notes += 1;
      if (notes === 1) throw linkFault("ask.answer", "b1");
      return { kind: "noted" } as const;
    }),
    preset(questionCheck, async () => {
      checks += 1;
      if (checks === 1) {
        firstStarted.resolve();
        await firstRelease.promise;
        return { kind: "link" } as const;
      }
      secondStarted.resolve();
      await secondRelease.promise;
      return { kind: "stands" } as const;
    }),
    preset(say, async (_, { input }) => {
      said.push(input.messageId);
      return { kind: "sent" } as const;
    }),
  ]);
  try {
    const run = env.live
      .run(answer, { input: reply })
      .catch((error: unknown) => ({ kind: "error", error }));
    await expect.poll(() => env.live.controller(outbox).get()[0]?.waitingLink).toBe(true);
    const first = need(env.live.controller(outbox).get()[0], "no answer row");
    env.live.controller(pongRounds).set(1);
    await firstStarted.promise;
    firstRelease.resolve();

    const early = await Promise.race([
      secondStarted.promise.then(() => "second"),
      new Promise<string>((done) => setTimeout(() => done("waiting"), 100)),
    ]);
    expect(early).toBe("waiting");
    const between = need(env.live.controller(outbox).get()[0], "no waiting row");
    expect(between.id).toBe(first.id);
    expect(between.waitingAt).toBe(first.waitingAt);
    expect(between.waitingLink).toBe(true);

    env.live.controller(pongRounds).set(2);
    await secondStarted.promise;
    const during = need(env.live.controller(outbox).get()[0], "no second-check row");
    expect(during.id).toBe(first.id);
    expect(during.waitingAt).toBe(first.waitingAt);
    secondRelease.resolve();

    expect(await run).toEqual({ kind: "sent" });
    expect(notes).toBe(2);
    expect(checks).toBe(2);
    expect(said).toEqual([first.id]);
  } finally {
    firstRelease.resolve();
    secondRelease.resolve();
    await env.close();
  }
});

test("step3(b) card: check link fault without wake keeps id and deadline, sends once after next wake", async () => {
  let attempts = 0;
  let checks = 0;
  const ids: (string | undefined)[] = [];
  const firstStarted = Promise.withResolvers<void>();
  const firstRelease = Promise.withResolvers<void>();
  const secondStarted = Promise.withResolvers<void>();
  const secondRelease = Promise.withResolvers<void>();

  const env = await open([
    preset(cardCall, async (_, { input }) => {
      if (input.method !== "sendAgentMessage") {
        return { kind: "failed", error: `no ${input.method}` } as const;
      }

      attempts += 1;
      const options = input.args[2];
      const id =
        options && typeof options === "object" && "messageId" in options
          ? String(options.messageId)
          : undefined;
      ids.push(id);
      if (attempts === 1) throw linkFault("sendAgentMessage", "b2");
      return { kind: "done", value: undefined } as const;
    }),
    preset(questionCheck, async () => {
      checks += 1;
      if (checks === 1) {
        firstStarted.resolve();
        await firstRelease.promise;
        return { kind: "link" } as const;
      }
      secondStarted.resolve();
      await secondRelease.promise;
      return { kind: "stands" } as const;
    }),
  ]);
  try {
    const sends = env.live.resolve(cardSends);
    env.live.controller(openPanel).set({ id: "panel-b", lead: "lead-app", ask: askKey });
    const run = sends({ method: "sendAgentMessage", args: ["lead-app", "Menu: left", {}] }).catch(
      (error: unknown) => ({ kind: "error", error }),
    );
    await expect.poll(() => env.live.controller(outbox).get()[0]?.waitingLink).toBe(true);
    const first = need(env.live.controller(outbox).get()[0], "no card row");
    env.live.controller(pongRounds).set(1);
    await firstStarted.promise;
    firstRelease.resolve();

    const early = await Promise.race([
      secondStarted.promise.then(() => "second"),
      new Promise<string>((done) => setTimeout(() => done("waiting"), 100)),
    ]);
    expect(early).toBe("waiting");
    const between = need(env.live.controller(outbox).get()[0], "no waiting card row");
    expect(between.id).toBe(first.id);
    expect(between.waitingAt).toBe(first.waitingAt);
    expect(between.waitingLink).toBe(true);

    env.live.controller(pongRounds).set(2);
    await secondStarted.promise;
    const during = need(env.live.controller(outbox).get()[0], "no second-check card row");
    expect(during.id).toBe(first.id);
    expect(during.waitingAt).toBe(first.waitingAt);
    secondRelease.resolve();

    await run;
    expect(checks).toBe(2);
    expect(attempts).toBe(2);
    expect(ids).toEqual([first.id, first.id]);
    expect(need(env.live.controller(outbox).get()[0], "no sent card row").stand).toBe("sent");
  } finally {
    firstRelease.resolve();
    secondRelease.resolve();
    await env.close();
  }
});

test("step3(b) carry: check link fault without wake keeps id and deadline, sends once after next wake", async () => {
  let attempts = 0;
  let checks = 0;
  const ids: (string | undefined)[] = [];
  const firstStarted = Promise.withResolvers<void>();
  const firstRelease = Promise.withResolvers<void>();
  const secondStarted = Promise.withResolvers<void>();
  const secondRelease = Promise.withResolvers<void>();

  const env = await open([
    preset(say, async (_, { input }) => {
      attempts += 1;
      ids.push(input.messageId);
      if (attempts === 1) {
        return { kind: "failed", error: "agent.send: link", link: true } as const;
      }
      return { kind: "sent" } as const;
    }),
    preset(questionCheck, async () => {
      checks += 1;
      if (checks === 1) {
        firstStarted.resolve();
        await firstRelease.promise;
        return { kind: "link" } as const;
      }
      secondStarted.resolve();
      await secondRelease.promise;
      return { kind: "stands" } as const;
    }),
  ]);
  try {
    const first = {
      agent: "a1",
      id: "mission-human-carry-b",
      at: 1,
      stand: "waiting" as const,
      queue: false,
      command: false,
      landed: false,
      took: 0,
      error: "",
      ask: askKey,
      body: () => ({ text: "Hello", images: [] }),
    };
    env.live.controller(outbox).set(first);
    const run = env.live
      .run(carry, { input: { agent: first.agent, id: first.id } })
      .catch((error: unknown) => ({ kind: "error", error }));
    await expect.poll(() => env.live.controller(outbox).get()[0]?.waitingLink).toBe(true);
    const waiting = need(env.live.controller(outbox).get()[0], "no carry row");
    env.live.controller(pongRounds).set(1);
    await firstStarted.promise;
    firstRelease.resolve();

    const early = await Promise.race([
      secondStarted.promise.then(() => "second"),
      new Promise<string>((done) => setTimeout(() => done("waiting"), 100)),
    ]);
    expect(early).toBe("waiting");
    const between = need(env.live.controller(outbox).get()[0], "no waiting carry row");
    expect(between.id).toBe(first.id);
    expect(between.waitingAt).toBe(waiting.waitingAt);
    expect(between.waitingLink).toBe(true);

    env.live.controller(pongRounds).set(2);
    await secondStarted.promise;
    const during = need(env.live.controller(outbox).get()[0], "no second-check carry row");
    expect(during.id).toBe(first.id);
    expect(during.waitingAt).toBe(waiting.waitingAt);
    secondRelease.resolve();

    await run;
    expect(checks).toBe(2);
    expect(attempts).toBe(2);
    expect(ids).toEqual([first.id, first.id]);
    expect(need(env.live.controller(outbox).get()[0], "no sent carry row").stand).toBe("sent");
  } finally {
    firstRelease.resolve();
    secondRelease.resolve();
    await env.close();
  }
});

test("step3(c) answer: check error -> Not sent, Could not check the question., retry works", async () => {
  let notes = 0;
  let says = 0;
  let checks = 0;
  const env = await open([
    preset(answerNoteCall, async () => {
      notes += 1;
      if (notes === 1) throw linkFault("ask.answer", "c1");
      return { kind: "noted" } as const;
    }),
    preset(questionCheck, async () => {
      checks += 1;
      return { kind: "failed" } as const;
    }),
    preset(say, async () => {
      says += 1;
      return { kind: "sent" } as const;
    }),
  ]);
  try {
    const first = env.live.run(answer, { input: reply });
    await expect.poll(() => env.live.controller(outbox).get()[0]?.waitingLink).toBe(true);
    const waiting = need(env.live.controller(outbox).get()[0], "no answer row");
    env.live.controller(pongRounds).set(1);

    expect(await first).toEqual({ kind: "refused", why: "Could not check the question." });
    expect(notes).toBe(1);
    expect(says).toBe(0);
    expect(checks).toBe(1);
    const after = need(env.live.controller(outbox).get()[0], "no failed answer row");
    expect(after.id).toBe(waiting.id);
    expect(after.stand).toBe("unsent");
    expect(after.error).toBe("Could not check the question.");
    expect(after.over).toBe(false);
    expect(after.waitingLink).toBe(false);

    expect(await env.live.run(answer, { input: reply })).toEqual({ kind: "sent" });
    expect(notes).toBe(2);
    expect(says).toBe(1);
    expect(checks).toBe(1);
    const final = need(env.live.controller(outbox).get()[0], "no retried answer row");
    expect(final.id).toBe(waiting.id);
    expect(final.stand).toBe("sent");
    expect(env.live.resolve(unsent)).toEqual([]);
  } finally {
    await env.close();
  }
});

test("step3(c) card: check error -> Not sent, Could not check the question., retry works", async () => {
  let attempts = 0;
  let checks = 0;
  const calls: string[] = [];
  const env = await open(
    [
      preset(cardCall, async (_, { input }) => {
        if (input.method !== "sendAgentMessage") {
          return { kind: "failed", error: `no ${input.method}` } as const;
        }

        attempts += 1;
        if (attempts === 1) throw linkFault("sendAgentMessage", "c2");
        return { kind: "done", value: undefined } as const;
      }),
      preset(questionCheck, async () => {
        checks += 1;
        return checks === 1 ? ({ kind: "failed" } as const) : ({ kind: "stands" } as const);
      }),
    ],
    {
      mission: true,
      call: (method) => {
        calls.push(method);
        return undefined;
      },
    },
  );
  try {
    await expect.poll(() => env.missionRows.get().length).toBe(1);
    const sends = env.live.resolve(cardSends);
    env.live.controller(openPanel).set({ id: "panel-c", lead: "lead-app", ask: askKey });
    const first = sends({ method: "sendAgentMessage", args: ["lead-app", "Menu: left", {}] }).catch(
      (error: unknown) => ({ kind: "error", error }),
    );
    await expect.poll(() => env.live.controller(outbox).get()[0]?.waitingLink).toBe(true);
    const waiting = need(env.live.controller(outbox).get()[0], "no card row");
    env.live.controller(pongRounds).set(1);

    expect(await first).toEqual({
      kind: "failed",
      error: "Could not check the question.",
      unsent: true,
      plain: "Could not check the question.",
    });
    expect(attempts).toBe(1);
    expect(checks).toBe(1);
    const after = need(env.live.controller(outbox).get()[0], "no failed card row");
    expect(after.id).toBe(waiting.id);
    expect(after.stand).toBe("unsent");
    expect(after.error).toBe("Could not check the question.");
    expect(after.over ?? false).toBe(false);
    expect(after.waitingLink).toBe(false);

    await env.live.run(sendAgain, { input: { agent: waiting.agent, id: waiting.id } });
    expect(calls).toEqual(["sendAgentMessage"]);
    expect(checks).toBe(2);
    expect(attempts).toBe(1);
    const final = need(env.live.controller(outbox).get()[0], "no retried card row");
    expect(final.id).toBe(waiting.id);
    expect(final.stand).toBe("sent");
    expect(env.live.resolve(unsent)).toEqual([]);
  } finally {
    await env.close();
  }
});

test("step3(c) carry: check error -> Not sent, Could not check the question., retry works", async () => {
  let attempts = 0;
  let checks = 0;
  const env = await open(
    [
      preset(say, async () => {
        attempts += 1;
        if (attempts === 1) {
          return { kind: "failed", error: "agent.send: link", link: true } as const;
        }
        return { kind: "sent" } as const;
      }),
      preset(questionCheck, async () => {
        checks += 1;
        return checks === 1 ? ({ kind: "failed" } as const) : ({ kind: "stands" } as const);
      }),
    ],
    { mission: true },
  );
  try {
    await expect.poll(() => env.missionRows.get().length).toBe(1);
    const first = {
      agent: "lead-app",
      id: "mission-human-carry-c",
      at: 1,
      stand: "waiting" as const,
      queue: false,
      command: false,
      landed: false,
      took: 0,
      error: "",
      ask: askKey,
      body: () => ({ text: "Hello", images: [] }),
    };
    env.live.controller(outbox).set(first);
    const run = env.live.run(carry, { input: { agent: first.agent, id: first.id } });
    await expect.poll(() => env.live.controller(outbox).get()[0]?.waitingLink).toBe(true);
    const waiting = need(env.live.controller(outbox).get()[0], "no carry row");
    env.live.controller(pongRounds).set(1);

    expect(await run).toEqual({
      kind: "failed",
      error: "Could not check the question.",
      unsent: true,
      plain: "Could not check the question.",
    });
    expect(attempts).toBe(1);
    expect(checks).toBe(1);
    const after = need(env.live.controller(outbox).get()[0], "no failed carry row");
    expect(after.id).toBe(waiting.id);
    expect(after.stand).toBe("unsent");
    expect(after.error).toBe("Could not check the question.");
    expect(after.over ?? false).toBe(false);
    expect(after.waitingLink).toBe(false);

    await env.live.run(sendAgain, { input: { agent: first.agent, id: first.id } });
    expect(attempts).toBe(2);
    expect(checks).toBe(2);
    const final = need(env.live.controller(outbox).get()[0], "no retried carry row");
    expect(final.id).toBe(first.id);
    expect(final.stand).toBe("sent");
    expect(final.waitingAt).toBeUndefined();
  } finally {
    await env.close();
  }
});

test("step3(d) answer tell: changed newer false still sends once", async () => {
  let notes = 0;
  let says = 0;
  let checks = 0;
  const ids: (string | undefined)[] = [];

  const env = await open([
    preset(answerNoteCall, async () => {
      notes += 1;
      return { kind: "noted" } as const;
    }),
    preset(say, async (_, { input }) => {
      says += 1;
      ids.push(input.messageId);
      if (says === 1) return { kind: "failed", error: "agent.send: link", link: true } as const;
      return { kind: "sent" } as const;
    }),
    preset(questionCheck, async () => {
      checks += 1;
      return { kind: "changed", newer: false } as const;
    }),
  ]);
  try {
    const run = env.live.run(answer, { input: reply });
    await expect.poll(() => env.live.controller(outbox).get()[0]?.waitingLink).toBe(true);
    const waiting = need(env.live.controller(outbox).get()[0], "no tell row");
    env.live.controller(pongRounds).set(1);

    expect(await run).toEqual({ kind: "sent" });
    expect(notes).toBe(1);
    expect(says).toBe(2);
    expect(checks).toBe(1);
    expect(ids).toEqual([waiting.id, waiting.id]);
    const final = need(env.live.controller(outbox).get()[0], "no sent tell row");
    expect(final.id).toBe(waiting.id);
    expect(final.stand).toBe("sent");
    expect(final.over ?? false).toBe(false);
    expect(final.error).toBe("");
    expect(env.live.resolve(unsent)).toEqual([]);
  } finally {
    await env.close();
  }
});

test("step3(d) immediate sends without a wait never ask question.stands", async () => {
  let checks = 0;
  const env = await open(
    [
      preset(answerNoteCall, async () => ({ kind: "noted" }) as const),
      preset(say, async () => ({ kind: "sent" }) as const),
      preset(cardCall, async (_, { input }) =>
        input.method === "sendAgentMessage"
          ? ({ kind: "done", value: undefined } as const)
          : ({ kind: "failed", error: `no ${input.method}` } as const),
      ),
      preset(questionCheck, async () => {
        checks += 1;
        return { kind: "stands" } as const;
      }),
    ],
    { mission: true },
  );
  try {
    await expect.poll(() => env.missionRows.get().length).toBe(1);
    expect(await env.live.run(answer, { input: reply })).toEqual({ kind: "sent" });

    const sends = env.live.resolve(cardSends);
    env.live.controller(openPanel).set({ id: "panel-d", lead: "lead-app", ask: askKey });
    await sends({ method: "sendAgentMessage", args: ["lead-app", "Menu: left", {}] });

    const row = {
      agent: "a1",
      id: "mission-human-carry-d",
      at: 1,
      stand: "waiting" as const,
      queue: false,
      command: false,
      landed: false,
      took: 0,
      error: "",
      ask: askKey,
      body: () => ({ text: "Hello", images: [] }),
    };
    env.live.controller(outbox).set(row);
    await env.live.run(carry, { input: { agent: row.agent, id: row.id } });
    expect(checks).toBe(0);
  } finally {
    await env.close();
  }
});

for (const freshText of [reply.text, "Use right"]) {
  test(`step3 cleanup answer (${freshText}): old completion keeps fresh held state and sends no stale note`, async () => {
    let notes = 0;
    let says = 0;
    const said: (string | undefined)[] = [];
    const checkStarted = Promise.withResolvers<void>();
    const checkRelease = Promise.withResolvers<void>();
    const freshNoteStarted = Promise.withResolvers<void>();
    const freshNoteRelease = Promise.withResolvers<void>();

    const env = await open([
      preset(answerNoteCall, async () => {
        notes += 1;
        if (notes === 1) throw linkFault("ask.answer", "e1");
        if (notes === 2) {
          freshNoteStarted.resolve();
          await freshNoteRelease.promise;
          return { kind: "noted" } as const;
        }
        return { kind: "noted" } as const;
      }),
      preset(questionCheck, async () => {
        checkStarted.resolve();
        await checkRelease.promise;
        return { kind: "stands" } as const;
      }),
      preset(say, async (_, { input }) => {
        says += 1;
        said.push(input.messageId);
        return { kind: "sent" } as const;
      }),
    ]);
    try {
      const oldRun = env.live.run(answer, { input: reply });
      await expect.poll(() => env.live.controller(outbox).get()[0]?.waitingLink).toBe(true);
      const oldRow = need(env.live.controller(outbox).get()[0], "no old answer row");
      env.live.controller(pongRounds).set(1);
      await checkStarted.promise;
      expect(env.live.run(takeBack, { input: { agent: oldRow.agent, id: oldRow.id } }).kind).toBe(
        "taken",
      );

      const freshRun = env.live.run(answer, { input: { ...reply, text: freshText } });
      await freshNoteStarted.promise;
      const freshRow = need(env.live.controller(outbox).get()[0], "no fresh answer row");
      expect(freshRow.id).not.toBe(oldRow.id);
      const held = env.live.resolve(unsent);
      expect(held).toHaveLength(1);
      expect(held[0]?.id).toBe(freshRow.id);
      expect(held[0]?.text).toBe(freshText);
      expect(held[0]?.noted).toBe(false);
      expect(held[0]?.failed).toBeUndefined();

      checkRelease.resolve();
      expect(await oldRun).toEqual({ kind: "refused", why: "Not sent." });
      expect(notes).toBe(2);
      expect(says).toBe(0);
      const still = env.live.resolve(unsent);
      expect(still).toHaveLength(1);
      expect(still[0]?.id).toBe(freshRow.id);
      expect(still[0]?.noted).toBe(false);
      expect(still[0]?.failed).toBeUndefined();

      freshNoteRelease.resolve();
      expect(await freshRun).toEqual({ kind: "sent" });
      expect(notes).toBe(2);
      expect(says).toBe(1);
      expect(said).toEqual([freshRow.id]);
      expect(env.live.resolve(unsent)).toEqual([]);
      const final = need(env.live.controller(outbox).get()[0], "no final answer row");
      expect(final.id).toBe(freshRow.id);
      expect(final.stand).toBe("sent");
    } finally {
      checkRelease.resolve();
      freshNoteRelease.resolve();
      await env.close();
    }
  });
}

test("step3 cleanup tell: old completion keeps fresh noted retry state and sends no duplicate", async () => {
  let notes = 0;
  let says = 0;
  const said: (string | undefined)[] = [];
  const checkStarted = Promise.withResolvers<void>();
  const checkRelease = Promise.withResolvers<void>();
  const freshSayStarted = Promise.withResolvers<void>();
  const freshSayRelease = Promise.withResolvers<void>();

  const env = await open([
    preset(answerNoteCall, async () => {
      notes += 1;
      return { kind: "noted" } as const;
    }),
    preset(say, async (_, { input }) => {
      says += 1;
      said.push(input.messageId);
      if (says === 1) return { kind: "failed", error: "agent.send: link", link: true } as const;
      if (says === 2) {
        freshSayStarted.resolve();
        await freshSayRelease.promise;
        return { kind: "sent" } as const;
      }
      return { kind: "sent" } as const;
    }),
    preset(questionCheck, async () => {
      checkStarted.resolve();
      await checkRelease.promise;
      return { kind: "changed", newer: true } as const;
    }),
  ]);
  try {
    const oldRun = env.live.run(answer, { input: reply });
    await expect.poll(() => env.live.controller(outbox).get()[0]?.waitingLink).toBe(true);
    const oldRow = need(env.live.controller(outbox).get()[0], "no old tell row");
    env.live.controller(pongRounds).set(1);
    await checkStarted.promise;
    expect(env.live.run(takeBack, { input: { agent: oldRow.agent, id: oldRow.id } }).kind).toBe(
      "taken",
    );

    const freshRun = env.live.run(answer, { input: reply });
    await freshSayStarted.promise;
    const freshRow = need(env.live.controller(outbox).get()[0], "no fresh tell row");
    expect(freshRow.id).not.toBe(oldRow.id);
    const held = env.live.resolve(unsent);
    expect(held).toHaveLength(1);
    expect(held[0]?.id).toBe(freshRow.id);
    expect(held[0]?.noted).toBe(true);
    expect(held[0]?.failed).toBeUndefined();

    checkRelease.resolve();
    expect(await oldRun).toEqual({
      kind: "failed",
      error: "The question changed. Check it before trying again.",
    });
    expect(notes).toBe(1);
    expect(says).toBe(2);
    const still = env.live.resolve(unsent);
    expect(still).toHaveLength(1);
    expect(still[0]?.id).toBe(freshRow.id);
    expect(still[0]?.noted).toBe(true);
    expect(still[0]?.failed).toBeUndefined();

    freshSayRelease.resolve();
    expect(await freshRun).toEqual({ kind: "sent" });
    expect(notes).toBe(1);
    expect(says).toBe(2);
    expect(said).toEqual([oldRow.id, freshRow.id]);
    expect(env.live.resolve(unsent)).toEqual([]);
    const final = need(env.live.controller(outbox).get()[0], "no final tell row");
    expect(final.id).toBe(freshRow.id);
    expect(final.stand).toBe("sent");
  } finally {
    checkRelease.resolve();
    freshSayRelease.resolve();
    await env.close();
  }
});

test("finding: tell retry after lost acknowledgement keeps the same message id, one note, one effective delivery", async () => {
  let notes = 0;
  let says = 0;
  const ids: (string | undefined)[] = [];
  const env = await open([
    preset(answerNoteCall, async () => {
      notes += 1;
      return { kind: "noted" } as const;
    }),
    preset(say, async (_, { input }) => {
      says += 1;
      ids.push(input.messageId);
      if (says === 1) return { kind: "failed", error: "Delivery not confirmed." } as const;
      return { kind: "sent" } as const;
    }),
  ]);
  try {
    expect(await env.live.run(answer, { input: reply })).toEqual({
      kind: "failed",
      error: "Delivery not confirmed.",
    });
    expect(notes).toBe(1);
    expect(says).toBe(1);
    const held = env.live.resolve(unsent);
    expect(held).toHaveLength(1);
    expect(held[0]?.noted).toBe(true);
    expect(held[0]?.id).toBe(ids[0]);
    expect(env.live.controller(outbox).get()).toEqual([]);

    expect(await env.live.run(answer, { input: reply })).toEqual({ kind: "sent" });
    expect(notes).toBe(1);
    expect(says).toBe(2);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBeTruthy();
    expect(ids[1]).toBe(ids[0]);
    expect(new Set(ids).size).toBe(1);
    expect(env.live.resolve(unsent)).toEqual([]);
    const final = need(env.live.controller(outbox).get()[0], "no delivered row");
    expect(final.id).toBe(ids[0]);
    expect(final.stand).toBe("sent");
  } finally {
    await env.close();
  }
});

test("return1 guard note: failed check retry refuses bare chat retry and Try again notes and tells once with same id", async () => {
  let notes = 0;
  let noted = 0;
  let says = 0;
  let checks = 0;
  const ids: (string | undefined)[] = [];

  const env = await open([
    preset(answerNoteCall, async () => {
      notes += 1;
      if (notes === 1) throw linkFault("ask.answer", "g1");
      noted += 1;
      return { kind: "noted" } as const;
    }),
    preset(questionCheck, async () => {
      checks += 1;
      return { kind: "failed" } as const;
    }),
    preset(say, async (_, { input }) => {
      says += 1;
      ids.push(input.messageId);
      return { kind: "sent" } as const;
    }),
  ]);
  try {
    const first = env.live.run(answer, { input: reply });
    await expect.poll(() => env.live.controller(outbox).get()[0]?.waitingLink).toBe(true);
    const row = need(env.live.controller(outbox).get()[0], "no answer row");
    env.live.controller(pongRounds).set(1);

    expect(await first).toEqual({ kind: "refused", why: "Could not check the question." });
    expect(notes).toBe(1);
    expect(noted).toBe(0);
    expect(says).toBe(0);
    expect(checks).toBe(1);
    expect(await env.live.run(sendAgain, { input: { agent: row.agent, id: row.id } })).toEqual({
      kind: "gone",
    });
    expect(notes).toBe(1);
    expect(says).toBe(0);
    const bare = need(env.live.controller(outbox).get()[0], "no answer row after bare retry");
    expect(bare.stand).toBe("unsent");
    expect(bare.error).toBe("Could not check the question.");

    expect(await env.live.run(answer, { input: reply })).toEqual({ kind: "sent" });
    expect(notes).toBe(2);
    expect(noted).toBe(1);
    expect(says).toBe(1);
    expect(checks).toBe(1);
    expect(ids).toEqual([row.id]);
    const final = need(env.live.controller(outbox).get()[0], "no sent answer row");
    expect(final.id).toBe(row.id);
    expect(final.stand).toBe("sent");
    expect(env.live.resolve(unsent)).toEqual([]);
  } finally {
    await env.close();
  }
});

test("return1 guard tell: failed check retry refuses bare chat retry and Try again tells once with same id", async () => {
  let notes = 0;
  let says = 0;
  let checks = 0;
  const ids: (string | undefined)[] = [];

  const env = await open([
    preset(answerNoteCall, async () => {
      notes += 1;
      return { kind: "noted" } as const;
    }),
    preset(questionCheck, async () => {
      checks += 1;
      return { kind: "failed" } as const;
    }),
    preset(say, async (_, { input }) => {
      says += 1;
      ids.push(input.messageId);
      if (says === 1) return { kind: "failed", error: "agent.send: link", link: true } as const;
      return { kind: "sent" } as const;
    }),
  ]);
  try {
    const first = env.live.run(answer, { input: reply });
    await expect.poll(() => env.live.controller(outbox).get()[0]?.waitingLink).toBe(true);
    const row = need(env.live.controller(outbox).get()[0], "no tell row");
    env.live.controller(pongRounds).set(1);

    expect(await first).toEqual({ kind: "failed", error: "Could not check the question." });
    expect(notes).toBe(1);
    expect(says).toBe(1);
    expect(checks).toBe(1);
    expect(await env.live.run(sendAgain, { input: { agent: row.agent, id: row.id } })).toEqual({
      kind: "gone",
    });
    expect(says).toBe(1);
    const bare = need(env.live.controller(outbox).get()[0], "no tell row after bare retry");
    expect(bare.stand).toBe("unsent");
    expect(bare.error).toBe("Could not check the question.");

    expect(await env.live.run(answer, { input: reply })).toEqual({ kind: "sent" });
    expect(notes).toBe(1);
    expect(says).toBe(2);
    expect(checks).toBe(1);
    expect(ids).toEqual([row.id, row.id]);
    const final = need(env.live.controller(outbox).get()[0], "no sent tell row");
    expect(final.id).toBe(row.id);
    expect(final.stand).toBe("sent");
    expect(env.live.resolve(unsent)).toEqual([]);
  } finally {
    await env.close();
  }
});

const cardRetryCases = [
  {
    name: "stale",
    check: { kind: "changed", newer: true } as const,
    result: {
      kind: "failed",
      error: "The question changed.",
      unsent: true,
      plain: "The question changed.",
    },
    sends: 0,
    stand: "unsent",
    error: "The question changed.",
    over: true,
  },
  {
    name: "failed",
    check: { kind: "failed" } as const,
    result: {
      kind: "failed",
      error: "Could not check the question.",
      unsent: true,
      plain: "Could not check the question.",
    },
    sends: 0,
    stand: "unsent",
    error: "Could not check the question.",
    over: false,
  },
  {
    name: "valid",
    check: { kind: "stands" } as const,
    result: null,
    sends: 1,
    stand: "sent",
    error: "",
    over: false,
  },
] as const;

for (const one of cardRetryCases) {
  test(`return1 card retry ${one.name}: revalidates the server before dispatch`, async () => {
    let says = 0;
    let checks = 0;
    const ids: (string | undefined)[] = [];
    const env = await open(
      [
        preset(say, async (_, { input }) => {
          says += 1;
          ids.push(input.messageId);
          return { kind: "sent" } as const;
        }),
        preset(questionCheck, async () => {
          checks += 1;
          return one.check;
        }),
      ],
      { mission: true },
    );
    try {
      await expect.poll(() => env.missionRows.get().length).toBe(1);
      const row = {
        agent: "lead-app",
        id: `mission-human-card-retry-${one.name}`,
        at: 1,
        stand: "unsent" as const,
        queue: false,
        command: false,
        landed: false,
        took: 0,
        error: "Could not check the question.",
        ask: askKey,
        body: () => ({ text: "Menu: left", images: [] }),
      };
      env.live.controller(outbox).set(row);
      const result = await env.live.run(sendAgain, { input: { agent: row.agent, id: row.id } });

      expect(checks).toBe(1);
      if (one.result) expect(result).toEqual(one.result);
      else expect(result).toBeUndefined();
      expect(says).toBe(one.sends);
      expect(ids).toEqual(one.sends ? [row.id] : []);
      const after = need(env.live.controller(outbox).get()[0], "no card retry row");
      expect(after.id).toBe(row.id);
      expect(after.stand).toBe(one.stand);
      expect(after.error).toBe(one.error);
      expect(after.over ?? false).toBe(one.over);
    } finally {
      await env.close();
    }
  });
}

for (const outcome of ["stands", "changed", "failed"] as const) {
  test(`return1 card retry removed ${outcome}: no resurrection or send`, async () => {
    let says = 0;
    let checks = 0;
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();

    const env = await open(
      [
        preset(say, async () => {
          says += 1;
          return { kind: "sent" } as const;
        }),
        preset(questionCheck, async () => {
          checks += 1;
          started.resolve();
          await release.promise;
          return checkOf(outcome);
        }),
      ],
      { mission: true },
    );
    try {
      await expect.poll(() => env.missionRows.get().length).toBe(1);
      const row = {
        agent: "lead-app",
        id: `mission-human-card-removed-${outcome}`,
        at: 1,
        stand: "unsent" as const,
        queue: false,
        command: false,
        landed: false,
        took: 0,
        error: "Could not check the question.",
        ask: askKey,
        body: () => ({ text: "Menu: left", images: [] }),
      };
      env.live.controller(outbox).set(row);
      const run = env.live
        .run(sendAgain, { input: { agent: row.agent, id: row.id } })
        .catch((error: unknown) => ({ kind: "error", error }));
      const prompt = await Promise.race([
        started.promise.then(() => "started"),
        new Promise<string>((done) => setTimeout(() => done("timeout"), 250)),
      ]);
      expect(prompt).toBe("started");
      const removed = env.live.run(takeBack, { input: { agent: row.agent, id: row.id } });
      expect(removed.kind).toBe("taken");
      release.resolve();

      expect(await run).toEqual({ kind: "gone" });
      expect(checks).toBe(1);
      expect(says).toBe(0);
      expect(env.live.controller(outbox).get()).toEqual([]);
    } finally {
      release.resolve();
      await env.close();
    }
  });
}

test("return1 wake initial note: wake inside first failed note retries promptly with same id", async () => {
  let notes = 0;
  let checks = 0;
  const said: (string | undefined)[] = [];
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const checked = Promise.withResolvers<void>();

  const env = await open([
    preset(answerNoteCall, async () => {
      notes += 1;
      if (notes === 1) {
        started.resolve();
        await release.promise;
        throw linkFault("ask.answer", "w1");
      }
      return { kind: "noted" } as const;
    }),
    preset(questionCheck, async () => {
      checks += 1;
      checked.resolve();
      return { kind: "stands" } as const;
    }),
    preset(say, async (_, { input }) => {
      said.push(input.messageId);
      return { kind: "sent" } as const;
    }),
  ]);
  try {
    const run = env.live
      .run(answer, { input: reply })
      .catch((error: unknown) => ({ kind: "error", error }));
    await started.promise;
    const row = need(env.live.controller(outbox).get()[0], "no initial note row");
    env.live.controller(pongRounds).set(1);
    release.resolve();

    const prompt = await Promise.race([
      checked.promise.then(() => "checked"),
      new Promise<string>((done) => setTimeout(() => done("timeout"), 250)),
    ]);
    expect(prompt).toBe("checked");
    expect(await run).toEqual({ kind: "sent" });
    expect(notes).toBe(2);
    expect(checks).toBe(1);
    expect(said).toEqual([row.id]);
    const final = need(env.live.controller(outbox).get()[0], "no sent note row");
    expect(final.id).toBe(row.id);
    expect(final.stand).toBe("sent");
  } finally {
    release.resolve();
    await env.close();
  }
});

test("return1 wake initial tell: wake inside first failed tell retries promptly with same id", async () => {
  let notes = 0;
  let says = 0;
  let checks = 0;
  const ids: (string | undefined)[] = [];
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const checked = Promise.withResolvers<void>();

  const env = await open([
    preset(answerNoteCall, async () => {
      notes += 1;
      return { kind: "noted" } as const;
    }),
    preset(say, async (_, { input }) => {
      says += 1;
      ids.push(input.messageId);
      if (says === 1) {
        started.resolve();
        await release.promise;
        return { kind: "failed", error: "agent.send: link", link: true } as const;
      }
      return { kind: "sent" } as const;
    }),
    preset(questionCheck, async () => {
      checks += 1;
      checked.resolve();
      return { kind: "stands" } as const;
    }),
  ]);
  try {
    const run = env.live
      .run(answer, { input: reply })
      .catch((error: unknown) => ({ kind: "error", error }));
    await started.promise;
    const row = need(env.live.controller(outbox).get()[0], "no initial tell row");
    env.live.controller(pongRounds).set(1);
    release.resolve();

    const prompt = await Promise.race([
      checked.promise.then(() => "checked"),
      new Promise<string>((done) => setTimeout(() => done("timeout"), 250)),
    ]);
    expect(prompt).toBe("checked");
    expect(await run).toEqual({ kind: "sent" });
    expect(notes).toBe(1);
    expect(says).toBe(2);
    expect(checks).toBe(1);
    expect(ids).toEqual([row.id, row.id]);
    const final = need(env.live.controller(outbox).get()[0], "no sent tell row");
    expect(final.id).toBe(row.id);
    expect(final.stand).toBe("sent");
  } finally {
    release.resolve();
    await env.close();
  }
});

const retryRowOf = (
  id: string,
  stand: "unsent" | "unclear",
  extra: Record<string, unknown> = {},
) => ({
  agent: "lead-app",
  id,
  at: 1,
  stand,
  queue: false,
  command: false,
  landed: false,
  took: 0,
  error: stand === "unclear" ? "No reply" : "Could not check the question.",
  ask: askKey,
  body: () => ({ text: "Menu: left", images: [] }),
  ...extra,
});

for (const outcome of ["stands", "changed", "failed", "link"] as const) {
  test(`return2 sendAgain concurrent taps (${outcome}): one held check, one action`, async () => {
    let checks = 0;
    let says = 0;
    const ids: (string | undefined)[] = [];
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const row = retryRowOf(`mission-human-r2-taps-${outcome}`, "unsent");

    const env = await open(
      [
        preset(say, async (_, { input }) => {
          says += 1;
          ids.push(input.messageId);
          return { kind: "sent" } as const;
        }),
        preset(questionCheck, async () => {
          checks += 1;
          if (checks === 1) {
            started.resolve();
            await release.promise;
            return outcome === "link" ? ({ kind: "link" } as const) : checkOf(outcome);
          }
          return { kind: "stands" } as const;
        }),
      ],
      { mission: true },
    );
    let one: Promise<unknown> | undefined;
    let two: Promise<unknown> | undefined;

    try {
      await expect.poll(() => env.missionRows.get().length).toBe(1);
      env.live.controller(outbox).set(row);
      one = env.live.run(sendAgain, { input: { agent: row.agent, id: row.id } });
      two = env.live.run(sendAgain, { input: { agent: row.agent, id: row.id } });
      await started.promise;
      await new Promise((done) => setTimeout(done, 20));

      expect(checks).toBe(1);
      const held = need(env.live.controller(outbox).get()[0], "no held retry row");
      expect(held.stand).toBe("waiting");
      expect(held.error).toBe("");

      release.resolve();
      if (outcome === "link") {
        await expect.poll(() => env.live.controller(outbox).get()[0]?.waitingLink).toBe(true);
        expect(says).toBe(0);
        env.live.controller(pongRounds).set(1);
      }

      await Promise.all([one, two]);
      if (outcome === "stands" || outcome === "link") {
        expect(says).toBe(1);
        expect(ids).toEqual([row.id]);
        const after = need(env.live.controller(outbox).get()[0], "no sent retry row");
        expect(after.id).toBe(row.id);
        expect(after.stand).toBe("sent");
      } else {
        expect(says).toBe(0);

        const after = need(env.live.controller(outbox).get()[0], "no failed retry row");
        expect(after.id).toBe(row.id);
        expect(after.stand).toBe("unsent");
        expect(after.error).toBe(
          outcome === "changed" ? "The question changed." : "Could not check the question.",
        );
        expect(after.over ?? false).toBe(outcome === "changed");
      }

      expect(checks).toBe(outcome === "link" ? 2 : 1);
    } finally {
      release.resolve();
      await Promise.allSettled([one, two]);
      await env.close();
    }
  });
}

for (const state of ["removed", "replaced", "sent", "queued"] as const) {
  for (const outcome of ["stands", "changed", "failed"] as const) {
    test(`return2 sendAgain late ${outcome} leaves a ${state} row alone`, async () => {
      let checks = 0;
      let says = 0;
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const row = retryRowOf(`mission-human-r2-late-${state}-${outcome}`, "unsent");

      const env = await open(
        [
          preset(say, async () => {
            says += 1;
            return { kind: "sent" } as const;
          }),
          preset(questionCheck, async () => {
            checks += 1;
            started.resolve();
            await release.promise;
            return checkOf(outcome);
          }),
        ],
        { mission: true },
      );
      let run: Promise<unknown> | undefined;

      try {
        await expect.poll(() => env.missionRows.get().length).toBe(1);
        env.live.controller(outbox).set(row);
        run = env.live
          .run(sendAgain, { input: { agent: row.agent, id: row.id } })
          .catch((error: unknown) => ({ kind: "error", error }));
        await started.promise;

        if (state === "removed") {
          expect(env.live.run(takeBack, { input: { agent: row.agent, id: row.id } }).kind).toBe(
            "taken",
          );
        } else if (state === "replaced") {
          env.live.controller(outbox).set({
            ...row,
            at: 2,
            stand: "unsent" as const,
            error: "fresh",
            body: () => ({ text: "Fresh", images: [] }),
          });
        } else {
          env.live.controller(outbox).set({ ...row, stand: state, took: 5 });
        }

        release.resolve();
        expect(await run).toEqual({ kind: "gone" });
        expect(checks).toBe(1);
        expect(says).toBe(0);
        if (state === "removed") {
          expect(env.live.controller(outbox).get()).toEqual([]);
        } else if (state === "replaced") {
          const after = need(env.live.controller(outbox).get()[0], "no replaced row");
          expect(after.at).toBe(2);
          expect(after.stand).toBe("unsent");
          expect(after.error).toBe("fresh");
          expect(after.body().text).toBe("Fresh");
        } else {
          const after = need(env.live.controller(outbox).get()[0], "no terminal row");
          expect(after.stand).toBe(state);
          expect(after.took).toBe(5);
        }
      } finally {
        release.resolve();
        await Promise.allSettled([run]);
        await env.close();
      }
    });
  }
}

test("return2 sendAgain concurrent ordinary taps: one dispatch", async () => {
  let says = 0;
  const ids: (string | undefined)[] = [];
  const row = retryRowOf("mission-human-r2-plain-taps", "unsent", { ask: undefined });
  const env = await open([
    preset(say, async (_, { input }) => {
      says += 1;
      ids.push(input.messageId);
      return { kind: "sent" } as const;
    }),
  ]);
  let one: Promise<unknown> | undefined;
  let two: Promise<unknown> | undefined;

  try {
    env.live.controller(outbox).set(row);
    one = env.live.run(sendAgain, { input: { agent: row.agent, id: row.id } });
    two = env.live.run(sendAgain, { input: { agent: row.agent, id: row.id } });
    await Promise.all([one, two]);

    expect(says).toBe(1);
    expect(ids).toEqual([row.id]);
    const after = need(env.live.controller(outbox).get()[0], "no sent plain retry row");
    expect(after.stand).toBe("sent");
  } finally {
    await Promise.allSettled([one, two]);
    await env.close();
  }
});

test("return2 unclear retry failed check keeps unclear, then explicit retry sends once", async () => {
  let checks = 0;
  let says = 0;
  const ids: (string | undefined)[] = [];
  const row = retryRowOf("mission-human-r2-unclear-failed", "unclear");
  const env = await open(
    [
      preset(say, async (_, { input }) => {
        says += 1;
        ids.push(input.messageId);
        return { kind: "sent" } as const;
      }),
      preset(questionCheck, async () => {
        checks += 1;
        return checks === 1 ? ({ kind: "failed" } as const) : ({ kind: "stands" } as const);
      }),
    ],
    { mission: true },
  );

  try {
    await expect.poll(() => env.missionRows.get().length).toBe(1);
    env.live.controller(outbox).set(row);
    const first = await env.live.run(sendAgain, { input: { agent: row.agent, id: row.id } });

    expect(first).toEqual({
      kind: "failed",
      error: "Could not check the question.",
      unsent: false,
      plain: "Could not check the question.",
    });
    expect(checks).toBe(1);
    expect(says).toBe(0);
    const after = need(env.live.controller(outbox).get()[0], "no unclear row after failed check");
    expect(after.id).toBe(row.id);
    expect(after.stand).toBe("unclear");
    expect(after.error).toBe("Could not check the question.");
    expect(after.over ?? false).toBe(false);
    expect(after.waitingLink ?? false).toBe(false);

    await env.live.run(sendAgain, { input: { agent: row.agent, id: row.id } });
    expect(checks).toBe(2);
    expect(says).toBe(1);
    expect(ids).toEqual([row.id]);
    const sent = need(env.live.controller(outbox).get()[0], "no sent retry row");
    expect(sent.id).toBe(row.id);
    expect(sent.stand).toBe("sent");
  } finally {
    await env.close();
  }
});

test("return2 unclear retry changed check keeps unclear and over, no dispatch", async () => {
  let checks = 0;
  let says = 0;
  const row = retryRowOf("mission-human-r2-unclear-changed", "unclear");
  const env = await open(
    [
      preset(say, async () => {
        says += 1;
        return { kind: "sent" } as const;
      }),
      preset(questionCheck, async () => {
        checks += 1;
        return { kind: "changed", newer: true } as const;
      }),
    ],
    { mission: true },
  );

  try {
    await expect.poll(() => env.missionRows.get().length).toBe(1);
    env.live.controller(outbox).set(row);
    const result = await env.live.run(sendAgain, { input: { agent: row.agent, id: row.id } });

    expect(result).toEqual({
      kind: "failed",
      error: "The question changed.",
      unsent: false,
      plain: "The question changed.",
    });
    expect(checks).toBe(1);
    expect(says).toBe(0);
    const after = need(env.live.controller(outbox).get()[0], "no unclear changed row");
    expect(after.id).toBe(row.id);
    expect(after.stand).toBe("unclear");
    expect(after.error).toBe("The question changed.");
    expect(after.over).toBe(true);
    expect(after.waitingLink ?? false).toBe(false);

    await env.live.run(sendAgain, { input: { agent: row.agent, id: row.id } });
    expect(checks).toBe(1);
    expect(says).toBe(0);
    const still = need(env.live.controller(outbox).get()[0], "no over unclear row");
    expect(still.stand).toBe("unclear");
    expect(still.over).toBe(true);
  } finally {
    await env.close();
  }
});

test("return2 unclear retry offline check keeps unclear; link return sends nothing; explicit retry sends once", async () => {
  let checks = 0;
  let says = 0;
  const ids: (string | undefined)[] = [];
  const row = retryRowOf("mission-human-r2-unclear-link", "unclear");
  const env = await open(
    [
      preset(say, async (_, { input }) => {
        says += 1;
        ids.push(input.messageId);
        return { kind: "sent" } as const;
      }),
      preset(questionCheck, async () => {
        checks += 1;
        return checks === 1 ? ({ kind: "link" } as const) : ({ kind: "stands" } as const);
      }),
    ],
    { mission: true },
  );

  try {
    await expect.poll(() => env.missionRows.get().length).toBe(1);
    env.live.controller(outbox).set(row);
    const first = await env.live.run(sendAgain, { input: { agent: row.agent, id: row.id } });

    expect(first).toEqual({
      kind: "failed",
      error: "Could not check the question.",
      unsent: false,
      plain: "Could not check the question.",
    });
    expect(checks).toBe(1);
    expect(says).toBe(0);
    const after = need(env.live.controller(outbox).get()[0], "no unclear row after link check");
    expect(after.stand).toBe("unclear");
    expect(after.error).toBe("Could not check the question.");
    expect(after.waitingLink ?? false).toBe(false);

    env.live.controller(pongRounds).set(1);
    await new Promise((done) => setTimeout(done, 50));
    expect(checks).toBe(1);
    expect(says).toBe(0);
    expect(need(env.live.controller(outbox).get()[0], "no row after link return").stand).toBe(
      "unclear",
    );

    await env.live.run(sendAgain, { input: { agent: row.agent, id: row.id } });
    expect(checks).toBe(2);
    expect(says).toBe(1);
    expect(ids).toEqual([row.id]);
    const sent = need(env.live.controller(outbox).get()[0], "no sent row after explicit retry");
    expect(sent.id).toBe(row.id);
    expect(sent.stand).toBe("sent");
  } finally {
    await env.close();
  }
});

for (const outcome of ["stands", "changed", "failed", "link"] as const) {
  test(`return3 receipt landed while unclear retry check stalls (${outcome}): next message sends once and late check leaves no row`, async () => {
    let checks = 0;
    let says = 0;
    const ids: (string | undefined)[] = [];
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const first = retryRowOf(`mission-human-r3-first-${outcome}`, "unclear");
    const second = {
      agent: "lead-app",
      id: `mission-human-r3-second-${outcome}`,
      at: 2,
      stand: "waiting" as const,
      queue: false,
      command: false,
      landed: false,
      took: 0,
      error: "",
      body: () => ({ text: "Later", images: [] }),
    };
    const env = await open(
      [
        preset(say, async (_, { input }) => {
          says += 1;
          ids.push(input.messageId);
          return { kind: "sent" } as const;
        }),
        preset(questionCheck, async () => {
          checks += 1;
          started.resolve();
          await release.promise;
          return outcome === "link" ? ({ kind: "link" } as const) : checkOf(outcome);
        }),
      ],
      { mission: true },
    );
    let firstRun: Promise<unknown> | undefined;
    let secondRun: Promise<unknown> | undefined;

    try {
      await expect.poll(() => env.missionRows.get().length).toBe(1);
      env.live.controller(outbox).set(first);
      env.live.controller(outbox).set(second);
      firstRun = env.live.run(sendAgain, { input: { agent: first.agent, id: first.id } });
      await started.promise;
      secondRun = env.live.run(carry, { input: { agent: second.agent, id: second.id } });
      await new Promise((done) => setTimeout(done, 20));

      expect(says).toBe(0);
      const held = need(
        env.live
          .controller(outbox)
          .get()
          .find((one) => one.id === first.id),
        "no held first row",
      );
      expect(held.stand).toBe("waiting");
      expect(held.hold).toBeTruthy();

      // The real feed receipt lands on the held row (old feed marked landed; fixed feed deletes it).
      env.live.controller(outbox).set({ ...held, landed: true });
      await new Promise((done) => setTimeout(done, 50));
      expect(says).toBe(1);
      expect(ids).toEqual([second.id]);

      release.resolve();
      await Promise.allSettled([firstRun, secondRun]);
      expect(checks).toBe(1);
      expect(says).toBe(1);
      expect(ids).toEqual([second.id]);
      const rows = env.live.controller(outbox).get();
      expect(rows.find((one) => one.id === first.id)).toBeUndefined();
      expect(rows.some((one) => one.hold)).toBe(false);
      const last = need(
        rows.find((one) => one.id === second.id),
        "no second row",
      );
      expect(last.stand).toBe("sent");
    } finally {
      release.resolve();
      await Promise.allSettled([firstRun, secondRun]);
      await env.close();
    }
  });
}

test("answer wait gone: a row removed before the wait stops with Not sent and no note retry", async () => {
  let notes = 0;
  let says = 0;
  let removed = "";
  let live: Awaited<ReturnType<typeof open>>["live"] | undefined;
  const env = await open([
    preset(answerNoteCall, async () => {
      notes += 1;
      const row = live?.controller(outbox).get()[0];
      if (!row) throw new Error("no answer row");

      queueMicrotask(() => {
        if (!live) throw new Error("no live scope");

        live.controller(outbox).delete({ agent: row.agent, id: row.id });
        removed = "deleted";
      });

      throw linkFault("ask.answer", "wait-gone");
    }),
    preset(say, async () => {
      says += 1;
      return { kind: "sent" } as const;
    }),
  ]);

  live = env.live;

  try {
    expect(await env.live.run(answer, { input: reply })).toEqual({
      kind: "refused",
      why: "Not sent.",
    });
    expect(removed).toBe("deleted");
    expect(notes).toBe(1);
    expect(says).toBe(0);

    expect(env.live.controller(outbox).get()).toEqual([]);
    expect(env.live.resolve(unsent)).toEqual([]);
  } finally {
    await env.close();
  }
});

test("answer wait late: a waiting answer marks Not sent and refuses after two minutes", async () => {
  let notes = 0;
  let says = 0;
  const clock = makeTestClock({ now: 1_000 });
  const env = await open(
    [
      preset(answerNoteCall, async () => {
        notes += 1;
        throw linkFault("ask.answer", "wait-late");
      }),
      preset(say, async () => {
        says += 1;
        return { kind: "sent" } as const;
      }),
    ],
    { clock },
  );
  try {
    const run = env.live.run(answer, { input: reply });
    await expect.poll(() => env.live.controller(outbox).get()[0]?.waitingLink).toBe(true);
    const waiting = need(env.live.controller(outbox).get()[0], "no waiting answer row");
    expect(waiting.waitingAt).toBe(1_000);

    clock.advance(120_001);
    env.live.controller(pongRounds).set(1);

    expect(await run).toEqual({ kind: "refused", why: waitLinkWhy });
    expect(notes).toBe(1);
    expect(says).toBe(0);
    expect(env.live.controller(outbox).get()).toEqual([]);
    const held = env.live.resolve(unsent);
    expect(held).toHaveLength(1);
    expect(held[0]?.failed).toEqual({ kind: "refused", why: waitLinkWhy });
  } finally {
    await env.close();
  }
});

test("link turn gone: a missing waiting row returns gone without writing", async () => {
  const env = await open();
  try {
    const before = env.live.controller(outbox).get();
    expect(
      await env.live.run(linkTurn, { input: { agent: "lead-app", id: "missing-row", mark: 0 } }),
    ).toEqual({ kind: "gone" });
    expect(env.live.controller(outbox).get()).toEqual(before);
  } finally {
    await env.close();
  }
});

test("link bound go: the deadline can pass between the state check and the pause", async () => {
  const clock = makeTestClock({ now: 120_999 });
  const env = await open([], {
    clock,
    screen: {
      visible: () => {
        clock.advance(1);
        return true;
      },
      watch: () => () => undefined,
      frame: (task) => {
        task();
        return () => undefined;
      },
    },
  });
  try {
    const row = {
      agent: "lead-app",
      id: "mission-human-bound-go",
      at: 1,
      stand: "waiting" as const,
      waitingLink: true,
      waitingAt: 1_000,
      queue: false,
      command: false,
      landed: false,
      took: 0,
      error: "",
      body: () => ({ text: "Hello", images: [] }),
    };

    env.live.controller(outbox).set(row);
    expect(
      await env.live.run(linkTurn, { input: { agent: row.agent, id: row.id, mark: 0 } }),
    ).toEqual({ kind: "late" });

    const after = need(env.live.controller(outbox).get()[0], "no row after late deadline");
    expect(after.stand).toBe("unsent");
    expect(after.waitingLink).toBe(false);
    expect(after.waitingAt).toBeUndefined();
    expect(after.error).toBe(waitLinkWhy);
  } finally {
    await env.close();
  }
});

test("link bound gone: a row that shows while its pause is bound returns gone", async () => {
  const clock = makeTestClock({ now: 1_000 });
  let checks = 0;
  const env = await open([], {
    clock,
    screen: {
      visible: () => {
        checks += 1;
        return checks > 1;
      },
      watch: () => () => undefined,
      frame: (task) => {
        task();
        return () => undefined;
      },
    },
  });
  try {
    const row = {
      agent: "lead-app",
      id: "mission-human-bound-gone",
      at: 1,
      stand: "waiting" as const,
      waitingLink: true,
      waitingAt: 1_000,
      queue: false,
      command: false,
      landed: false,
      took: 0,
      error: "",
      body: () => ({ text: "Hello", images: [] }),
    };

    env.live.controller(outbox).set(row);
    expect(
      await env.live.run(linkTurn, { input: { agent: row.agent, id: row.id, mark: 0 } }),
    ).toEqual({ kind: "gone" });
    expect(checks).toBe(2);

    const after = need(env.live.controller(outbox).get()[0], "no row after bound gone");
    expect(after).toEqual(row);
  } finally {
    await env.close();
  }
});

test("chat server gone: a row removed after its files load stops without sending", async () => {
  let says = 0;
  let removed = "";
  const loadedReturned = Promise.withResolvers<void>();
  const removedGate = Promise.withResolvers<void>();
  const gate = capsule({
    label: "test.answer-send.loaded-gate",
    govern: { loaded },
    hooks: {
      async run(event) {
        const result = event.next();
        if (!isEventFor(event, loaded)) return result;

        await result;
        loadedReturned.resolve();
        await removedGate.promise;
        return result;
      },
    },
  });

  const env = await open(
    [
      preset(say, async () => {
        says += 1;
        return { kind: "sent" } as const;
      }),
    ],
    { capsules: [gate] },
  );

  try {
    const row = {
      agent: "lead-app",
      id: "mission-human-server-gone",
      at: 1,
      stand: "waiting" as const,
      queue: false,
      command: false,
      landed: false,
      took: 0,
      error: "",
      body: () => ({ text: "Hello", images: [] }),
    };
    const file = {
      agent: row.agent,
      id: "file-1",
      at: 1,
      name: "a.txt",
      size: 1,
      mimeType: "text/plain",
      message: row.id,
      stand: "ready" as const,
      why: "",
      reason: "",
      again: false,
    };

    env.live.controller(outbox).set(row);
    env.live.controller(messageFiles).set(file);
    const run = env.live.run(carry, { input: { agent: row.agent, id: row.id } });

    await loadedReturned.promise;
    removed = env.live.run(takeBack, { input: { agent: row.agent, id: row.id } }).kind;
    expect(removed).toBe("taken");

    removedGate.resolve();
    expect(await run).toEqual({ kind: "gone" });
    expect(says).toBe(0);
    expect(env.live.controller(outbox).get()).toEqual([]);
  } finally {
    removedGate.resolve();
    await env.close();
  }
});
