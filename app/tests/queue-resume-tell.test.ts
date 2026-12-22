import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { bridge } from "@/paseo/bridge";
import { missionTell, queueTerminal } from "@/paseo/queue.server";

import { fakeLink, joined } from "./browser/paseo-side";

// On a Resume, the mission that filed the request hears of it, as the human's `mission send`. Nothing else does.
test("a Resume tells the mission that filed the request; a note, a person's request or a stale Resume tells none", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "hub-tell-"));
  for (const dir of ["lib", "bin"]) mkdirSync(join(cwd, dir));
  writeFileSync(join(cwd, "lib/queue.sh"), "all() { jq -s . row; }\nreq_get() { cat row; }\n");
  // work-q says things of its own, on both sides, one with no line end: the Resume reads only the last line
  writeFileSync(
    join(cwd, "bin/work-q"),
    '#!/bin/sh\necho "unblocked $2"\nprintf "a warning" >&2\n',
    {
      mode: 0o700,
    },
  );

  const set = (created_by: string | undefined, status = "blocked") =>
    writeFileSync(
      join(cwd, "row"),
      JSON.stringify({
        id: "hq-one",
        title: "Build it",
        priority: 1,
        created_by,
        created_at: "then",
        updated_at: "now",
        status,
        comments: [],
      }),
    );

  const told: [string, string][] = [];
  let took = true;
  const live = await joined(fakeLink([]).link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [],
    server: [
      preset(queueTerminal, async () => async (script: string, args: string[], input: string) => {
        // the terminal gives both sides as one, as server/term-run.ts does
        const result = spawnSync("sh", ["-c", `${script} 2>&1`, "mission-term", ...args], {
          cwd,
          input,
          encoding: "utf8",
        });
        return { code: result.status, out: result.stdout };
      }),
      preset(missionTell, () => async (key: string, text: string) => {
        told.push([key, text]);
        return took;
      }),
    ],
  });

  try {
    const write = (action: "note" | "unblock", status = "blocked") =>
      live.run(bridge.api["queue.action"], {
        input: {
          id: "hq-one",
          action,
          version: `now:0:${status}`,
          note: action === "note" ? "hi" : "",
        },
      });

    set("alpha/probe");
    expect(await write("note")).toEqual({ kind: "saved" });
    expect(told).toEqual([]);

    expect(await write("unblock")).toEqual({ kind: "saved" });
    expect(told).toEqual([
      [
        "alpha/probe",
        'Work Hub: the human resumed Hub request hq-one ("Build it"), which this mission filed. The Hub works on it again; no reply is needed.',
      ],
    ]);

    // a lead that does not take it changes nothing of the Resume
    took = false;
    expect(await write("unblock")).toEqual({ kind: "saved" });
    expect(told.length).toBe(2);

    for (const who of ["project", undefined, "a/b; rm -rf /", "../x"]) {
      set(who);
      expect(await write("unblock")).toEqual({ kind: "saved" });
    }
    expect(told.length).toBe(2);

    set("alpha/probe", "in_progress");
    expect(await write("unblock", "in_progress")).toEqual({ kind: "changed" });
    expect(told.length).toBe(2);
  } finally {
    await live.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});
