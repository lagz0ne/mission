import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { bridge } from "@/paseo/bridge";
import { queueSource } from "@/paseo/queue.server";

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
