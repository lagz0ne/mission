import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { bridge } from "@/paseo/bridge";
import { queueSource, queueTerminal } from "@/paseo/queue.server";

import { fakeLink, joined } from "./browser/paseo-side";

test("the queue returns only row fields and distinguishes an empty list from a failed read", async () => {
  const row = {
    id: "hq-1",
    title: "Check the build",
    status: "open",
    priority: 1,
    from: "project",
    created_at: "2026-12-17T12:00:00Z",
  };
  const answers = [
    JSON.stringify([{ ...row, description: "private", comments: ["private"] }]),
    "[]",
    "bad",
  ];
  const live = await joined(fakeLink([]).link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [],
    server: [
      preset(queueSource, async () => async () => {
        const text = answers.shift();
        if (!text) throw new Error("offline");
        return text;
      }),
    ],
  });

  try {
    const read = () => live.run(bridge.api["queue.read"], { input: {} });
    expect(await read()).toEqual({ kind: "read", rows: [row] });
    expect(await read()).toEqual({ kind: "read", rows: [] });
    expect(await read()).toEqual({ kind: "failed" });
    expect(await read()).toEqual({ kind: "failed" });
  } finally {
    await live.close();
  }
});

test("Hub actions validate notes, restrict unblock and report uncertain delivery", async () => {
  const writes: string[][] = [];
  const live = await joined(fakeLink([]).link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [],
    server: [
      preset(queueTerminal, async () => async (_: string, args: string[], text: string) => {
        writes.push([...args, text]);
        if (writes.length === 4) throw new Error("offline");
        return { code: [0, 42, 1][writes.length - 1] ?? null, out: "private" };
      }),
    ],
  });

  try {
    const write = (action: "note" | "unblock", note: string) =>
      live.run(bridge.api["queue.action"], {
        input: { id: "hq-one", version: "v1", action, note },
      });

    expect(await write("note", "  ")).toEqual({ kind: "invalid" });
    expect(await write("unblock", "hq-two")).toEqual({ kind: "invalid" });

    expect(await write("note", " check this ")).toEqual({ kind: "saved" });
    expect(await write("unblock", "")).toEqual({ kind: "changed" });
    expect(await write("note", "again")).toEqual({ kind: "failed" });
    expect(await write("note", "offline")).toEqual({ kind: "failed" });

    expect(writes).toEqual([
      ["hq-one", "v1", "note", "check this"],
      ["hq-one", "v1", "unblock", ""],
      ["hq-one", "v1", "note", "again"],
      ["hq-one", "v1", "note", "offline"],
    ]);
  } finally {
    await live.close();
  }
});

test("Queue previews share the last validated read but writes invalidate older in-flight reads", async () => {
  const pending = Promise.withResolvers<string>();
  const reading = Promise.withResolvers<void>();
  const answers = ["[]", "bad", "[{}]"];
  const live = await joined(fakeLink([]).link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [],
    server: [
      preset(queueTerminal, async () => async () => ({ code: 0, out: "" })),
      preset(queueSource, async () => async () => {
        const answer = answers.shift();
        if (answer) return answer;
        reading.resolve();
        return pending.promise;
      }),
    ],
  });

  try {
    const read = (preview = false) => live.run(bridge.api["queue.read"], { input: { preview } });
    expect(await read(true)).toEqual({ kind: "read", rows: [] });
    const cached = await read(true);
    expect(cached).toMatchObject({ kind: "cached", rows: [] });

    expect(await read()).toEqual({ kind: "failed" });
    expect(await read()).toEqual({ kind: "failed" });
    expect(await read(true)).toEqual(cached);

    const before = read();
    await reading.promise;
    await live.run(bridge.api["queue.action"], {
      input: { id: "hq-one", action: "note", version: "v1", note: "Ready" },
    });

    answers.push("bad");
    pending.resolve("[]");
    await before;
    expect(await read(true)).toEqual({ kind: "failed" });
  } finally {
    pending.resolve("[]");
    await live.close();
  }
});
