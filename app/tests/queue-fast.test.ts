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

test("the Hub keeps the index private and selects only the requested version until the next list", () => {
  const encode = (value: string) => Buffer.from(value).toString("base64");
  const index = JSON.stringify([
    { row: { id: "hq-one", version: "v1" }, description: "first\nline" },
    { row: { id: "hq-two", version: "v2" }, description: "private" },
  ]);
  const select = (version: string) => "selected " + encode("hq-one") + " " + encode(version);
  const input = [
    "a list",
    "b " + select("v1"),
    "c " + select("old"),
    "d detail " + encode("hq-one") + " " + encode("v1"),
    "",
  ].join("\n");

  const result = spawnSync(
    "script",
    ["-E", "never", "-qec", 'bash -c "$LOOP" queue false "echo checked" "$INDEX"', "/dev/null"],
    {
      env: { ...process.env, LOOP: READ_LOOP, INDEX: "printf %s '" + index + "'" },
      input,
      encoding: "utf8",
      timeout: 3000,
    },
  );
  const lines = result.stdout.replaceAll("\r", "").trim().split("\n");
  expect(lines[0]).toBe('a 0 [{"id":"hq-one","version":"v1"},{"id":"hq-two","version":"v2"}]');
  expect(lines[1]).toBe('b 0 {"id":"hq-one","version":"v1","description":"first\\nline"}');
  expect(lines[2]).toBe("c 4 ");
  expect(lines[3]).toBe("d 0 checked");
  expect(result.stdout).not.toContain("private");
});
