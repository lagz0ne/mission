import { exits } from "@tinkered/cli/test";
import { createScope, operation, type Scope } from "@tinkered/core";
import { memory, preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { board } from "@/board";
import { answer, answerNoteCall } from "@/board/answer";
import { unsent } from "@/board/answered";
import { boardApi } from "@/board/contract";
import { questionCheck } from "@/board/question-stands";
import { paseo } from "@/paseo";
import { bridge } from "@/paseo/bridge";
import { cardCall, cardSends, openPanel } from "@/paseo/card-sends";
import { say } from "@/paseo/feed";
import { outbox } from "@/paseo/outbox";
import { screen } from "@/paseo/screen";
import { carry, takeBack } from "@/paseo/sending";
import { pongRounds } from "@/shell/wake";

import { noFirst } from "./browser/first-doer";
import { fakeLink, serverSide, tabSide } from "./browser/paseo-side";

type Presets = Scope.Preset[];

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
async function open(presets: Presets = []) {
  const fake = fakeLink([], false, { call: async () => undefined });
  const side = serverSide(fake.link);

  const api = board.api({
    implement: {
      "question.stands": operation({
        label: "test.answer-send.stands",
        input: boardApi["question.stands"].input,
        run: () => ({ kind: "stands" }) as const,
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
      backend,
    ],
    presets: [
      preset(screen, () => ({
        visible: () => false,
        watch: () => () => undefined,
        frame: (task: () => void) => {
          task();
          return () => undefined;
        },
      })),
      ...presets,
    ],
  }).ready;
  return {
    live,
    server,
    fake,
    close: async () => {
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
