import { spawnSync } from "node:child_process";

import { READ_LOOP } from "@repo/server/term-read.ts";
import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { queue, refreshQueue, warmQueue } from "@/paseo/queue";
import { queueSource } from "@/paseo/queue.server";

import { fakeLink, joined } from "./browser/paseo-side";

test("Queue navigation reuses a completed warm read, refresh and failed reads always retry", async () => {
  let reads = 0;
  const live = await joined(fakeLink([]).link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [],
    server: [preset(queueSource, async () => async () => (++reads === 2 ? "invalid" : "[]"))],
  });
  try {
    await live.run(warmQueue);
    const before = live.resolve(queue);
    expect(before.updated).toBeTruthy();
    await live.run(refreshQueue, { input: { automatic: true } });
    expect(live.resolve(queue)).toBe(before);
    expect(reads).toBe(1);

    await live.run(refreshQueue, { input: {} });
    expect(live.resolve(queue).failed).toBe(true);
    await live.run(refreshQueue, { input: { automatic: true } });
    expect(live.resolve(queue).failed).toBe(false);
    expect(reads).toBe(3);
  } finally {
    await live.close();
  }
});

test("Queue reader keeps list and versioned detail separate on one PTY", () => {
  const encode = (value: string) => Buffer.from(value).toString("base64");
  const version = "now:1:open $(echo injected)";
  const input = [
    "one list",
    "two detail " + encode("hq-test") + " " + encode(version),
    "three list",
    "four detail " + encode("../other") + " " + encode(version),
    "",
  ].join("\n");

  const result = spawnSync(
    "script",
    ["-qec", 'bash -c "$LOOP" queue "$LIST" "$DETAIL"', "/dev/null"],
    {
      env: { ...process.env, LOOP: READ_LOOP, LIST: "echo []", DETAIL: 'echo "$1 $2"' },
      input,
      encoding: "utf8",
      timeout: 3000,
    },
  );
  expect(result.stdout.replaceAll("\r", "")).toContain(
    "one 0 []\ntwo 0 hq-test " + version + "\nthree 0 []\n",
  );
  expect(result.stdout).not.toContain("../other");
  expect(result.status).toBe(1);
});
