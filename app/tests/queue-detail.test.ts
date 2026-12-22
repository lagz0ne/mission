import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { bridge } from "@/paseo/bridge";
import { queueDetailInput } from "@/paseo/contract";
import { queueTerminal } from "@/paseo/queue.server";

import { fakeLink, joined } from "./browser/paseo-side";

const input = { id: "hq-one", version: "now:1:open" };

test("Queue detail requires one versioned Hub id and no extra keys", () => {
  expect(queueDetailInput.safeParse(input).success).toBe(true);
  for (const bad of [
    { id: "hq-one hq-two" },
    { id: "../x" },
    { version: "" },
    { version: undefined },
    { command: "other" },
  ]) {
    expect(queueDetailInput.safeParse({ ...input, ...bad }).success).toBe(false);
  }
});

// What the page reads besides the text, for this row: its one note, and nothing else recorded.
const thread = {
  comments: [{ author: "", text: "private", at: "" }],
  attachments: [],
  labels: [],
  filedBy: "",
  blockedBy: "",
  startedAt: "",
  leaseUntil: "",
  closedAt: "",
  closeReason: "",
};

test("Queue detail projects only the selected live request on its host, with its thread", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "hub-detail-"));
  mkdirSync(join(cwd, "lib"));
  writeFileSync(
    join(cwd, "lib/queue.sh"),
    'req_get() { test "$#" = 1 && test "$1" = hq-one && cat row; }\n',
  );
  const description = "Review\n\n```ts\nconst a = '<tag>';\n```";
  const row = {
    id: input.id,
    created_at: "now",
    closed_at: "",
    status: "open",
    comments: [{ text: "private" }],
    description,
  };
  const set = (changes: Partial<typeof row>) =>
    writeFileSync(join(cwd, "row"), JSON.stringify({ ...row, ...changes }));
  const outputs: string[] = [];
  const live = await joined(fakeLink([]).link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [],
    server: [
      preset(queueTerminal, async () => async (script: string, args: string[], stdin: string) => {
        const result = spawnSync("sh", ["-c", script, "mission-term", ...args], {
          cwd,
          input: stdin,
          encoding: "utf8",
        });
        outputs.push(result.stdout);
        return { code: result.status, out: result.stdout };
      }),
    ],
  });

  try {
    const read = (version = input.version) =>
      live.run(bridge.api["queue.detail"], { input: { ...input, version } });
    set({});
    // no queue.json here: the page names no host, and shows the blocking agent without a link
    expect(await read()).toEqual({ kind: "read", description, ...thread, server: "" });
    expect(JSON.parse(outputs[0] ?? "")).toEqual({ ...input, description, ...thread });

    expect(await read("old:1:open")).toEqual({ kind: "failed" });
    set({ id: "hq-two" });
    expect(await read()).toEqual({ kind: "failed" });
    set({ status: "closed" });
    expect(await read("now:1:closed")).toEqual({ kind: "failed" });
    expect(outputs.slice(1)).toEqual(["", "", ""]);

    set({ description: undefined });
    expect(await read()).toEqual({ kind: "read", description: "", ...thread, server: "" });

    // a request done in the last 3 days still opens its description
    const closedAt = new Date().toISOString().replace(/\.\d+Z$/, "Z");
    set({ status: "closed", closed_at: closedAt });
    expect(await read("now:1:closed")).toEqual({
      kind: "read",
      description,
      ...thread,
      closedAt,
      server: "",
    });
  } finally {
    await live.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});
