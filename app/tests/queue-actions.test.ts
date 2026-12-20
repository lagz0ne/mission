import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { bridge } from "@/paseo/bridge";
import { queueActionInput } from "@/paseo/contract";
import { queueTerminal } from "@/paseo/queue.server";

import { fakeLink, joined } from "./browser/paseo-side";

test("Hub actions only accept one request and a fixed action", () => {
  const input = { id: "hq-one", version: "v", action: "note", note: "hi" };
  for (const bad of [
    { id: "hq-a hq-b" },
    { id: "../x" },
    { action: "done" },
    { server: "elsewhere" },
    { command: "other" },
    { note: "x".repeat(2001) },
  ]) {
    expect(queueActionInput.safeParse({ ...input, ...bad }).success).toBe(false);
  }
});

test("Hub actions run fixed scripts against only the selected version and pass literal text", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "hub-action-"));
  for (const dir of ["lib", "bin"]) mkdirSync(join(cwd, dir));
  writeFileSync(join(cwd, "lib/queue.sh"), "all() { jq -s . row; }\nreq_get() { cat row; }\n");
  writeFileSync(join(cwd, "bin/work-q"), '#!/bin/sh\nprintf "%s\\0" "$@" >> calls\n', {
    mode: 0o700,
  });

  const set = (status: string) =>
    writeFileSync(
      join(cwd, "row"),
      JSON.stringify({
        id: "hq-one",
        title: "Task",
        priority: 1,
        created_by: "project",
        labels: ["from:team"],
        created_at: "then",
        updated_at: "now",
        status,
        comments: [
          { author: "hub", text: "BLOCKED on the human: Verify the build" },
          { author: "other", text: "private" },
        ],
      }),
    );
  set("blocked");

  const live = await joined(fakeLink([]).link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [],
    server: [
      preset(queueTerminal, async () => async (script: string, args: string[], input: string) => {
        const result = spawnSync("sh", ["-c", script, "mission-term", ...args], {
          cwd,
          input,
          encoding: "utf8",
        });
        return { code: result.status, out: result.stdout };
      }),
    ],
  });

  try {
    const read = () => live.run(bridge.api["queue.read"], { input: {} });
    const write = (action: "note" | "unblock", note: string, version = "now:2:blocked") =>
      live.run(bridge.api["queue.action"], { input: { id: "hq-one", action, version, note } });

    expect(await read()).toEqual({
      kind: "read",
      rows: [
        {
          id: "hq-one",
          title: "Task",
          status: "blocked",
          priority: 1,
          created_at: "then",
          updated_at: "now",
          version: "now:2:blocked",
          from: "team",
          reason: "Verify the build",
        },
      ],
    });

    const text = "hq-two\nquoted ' $HOME $(echo surprise) ; &";
    expect(await write("note", text)).toEqual({ kind: "saved" });
    expect(await write("unblock", "")).toEqual({ kind: "saved" });

    set("in_progress");
    expect(await write("unblock", "")).toEqual({ kind: "changed" });
    expect(await write("unblock", "", "now:2:in_progress")).toEqual({ kind: "changed" });

    set("closed");
    expect(await write("note", "late", "now:2:closed")).toEqual({ kind: "changed" });
    expect(await read()).toEqual({ kind: "read", rows: [] });

    expect(readFileSync(join(cwd, "calls"), "utf8").split("\0")).toEqual([
      "note",
      "hq-one",
      text,
      "unblock",
      "hq-one",
      "",
    ]);
  } finally {
    await live.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("the queue lists open requests and those done in the last 3 days, without actions; older done ones stay out", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "hub-done-"));
  mkdirSync(join(cwd, "lib"));
  writeFileSync(join(cwd, "lib/queue.sh"), "all() { jq -s . rows; }\n");
  const at = (hours: number) => new Date(Date.now() - hours * 3600000).toISOString().replace(/\.\d+Z$/, "Z");
  const row = (id: string, status: string, updated: string) =>
    JSON.stringify({ id, title: id, priority: 2, created_by: "lead", created_at: at(200), updated_at: updated, status, comments: [] });
  writeFileSync(
    join(cwd, "rows"),
    [
      row("hq-open", "open", at(100)),
      row("hq-axe", "closed", at(5)),
      row("hq-old", "closed", at(80)),
      row("hq-odd", "closed", "not a time"),
    ].join("\n"),
  );

  const live = await joined(fakeLink([]).link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [],
    server: [
      preset(queueTerminal, async () => async (script: string, args: string[], input: string) => {
        const result = spawnSync("sh", ["-c", script, "mission-term", ...args], { cwd, input, encoding: "utf8" });
        return { code: result.status, out: result.stdout };
      }),
    ],
  });

  try {
    const read = await live.run(bridge.api["queue.read"], { input: {} });
    expect(read.kind).toBe("read");
    const rows = read.kind === "read" ? read.rows : [];
    expect(rows.map((one) => [one.id, one.status])).toEqual([
      ["hq-open", "open"],
      ["hq-axe", "closed"],
    ]);
  } finally {
    await live.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});
