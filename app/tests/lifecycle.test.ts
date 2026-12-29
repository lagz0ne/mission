import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";

import { launchStore } from "@repo/server/core/launch-store.ts";
import { disk } from "@repo/server/disk.ts";
import { leadTokensFile, tokenStore } from "@repo/server/lead-tokens.ts";
import { firstDoer, noController } from "@repo/shared/first-doer.ts";
import { hostOf } from "@repo/src/mission/deps.ts";
import { exits } from "@tinkered/cli/test";
import { createScope, operation } from "@tinkered/core";
import { memory } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";
import type { z } from "zod/mini";

import { board } from "@/board";
import { boardApi, doerRun, firstHeld, ownerUnknown, type Ran } from "@/board/contract";
import { firstStarts } from "@/board/contract";
import { type Cli, missionLife } from "@/board/lifecycle.server";
import { making } from "@/board/new-draft";
import { awaitingDoer, doerCommand, newMission, newRefused } from "@/board/new-mission";
import { bridge } from "@/paseo/bridge";
import { agents, type Agent } from "@/paseo/contract";
import { farLeads } from "@/paseo/far";
import { daemonEnv } from "@/paseo/own.server";

import { listen, wsClient, wsServer } from "./support/ws";

type DoerInput = z.infer<typeof doerRun>;

// The lifecycle runs the command line itself; here a stand-in for it says its words and who ran it.

const fake = new URL("./fixtures/fake-mission.ts", import.meta.url).pathname;

/** A stand-in from before the first doer of Mission's own: asked what it can do, it prints its usage. */
const oldCommand = `if [ "$1 $2" = "doer capabilities" ]; then
  echo 'mission: usage: mission doer start <project>/<slug> "<brief>"' >&2
  exit 1
fi
`;

/** A server with the lifecycle on `cli`, and a tab joined to it by the memory transport. */
async function joined(cli: Partial<Cli>, socket = false) {
  const env = {
    ...process.env,
    PASEO_AGENT_ID: "a1",
    APP_FAR_DOER: undefined,
    MISSION_LEDGER_DIR: tmpdir(),
    APP_LEDGER_DIR: tmpdir(),
    MISSION_CONFIG: tmpdir() + "/empty.json",
    ...cli.env,
  };
  const life = missionLife({
    env,
    host: hostOf({ backend: disk }),
    cli: {
      argv: [process.execPath, fake],
      itemSeconds: 20,
      capSeconds: 60,
      ...cli,
      env,
    },
  });
  const server = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      life,
      board.live({ serve: true }),
      board.api({
        implement: {
          // the board's other calls: not asked here
          "board.read": operation({
            label: "test.life.read",
            input: boardApi["board.read"].input,
            run: () => ({ projects: [], asks: [] }),
          }),
          "mission.read": operation({
            label: "test.life.detail",
            input: boardApi["mission.read"].input,
            run: () => ({ kind: "missing" }) as const,
          }),
          "question.stands": operation({
      label: "test.screen.stands",
      input: boardApi["question.stands"].input,
      run: () => ({ kind: "stands" }) as const,
    }),
    "ask.answer": operation({
            label: "test.life.answer",
            input: boardApi["ask.answer"].input,
            run: () => ({ kind: "noted" }) as const,
          }),
          "projects.read": operation({
            label: "test.lifeserver.projects",
            input: boardApi["projects.read"].input,
            run: () => ({ projects: [], parent: "" }),
          }),
          "project.add": operation({
            label: "test.lifeserver.addProject",
            input: boardApi["project.add"].input,
            run: () => ({ kind: "failed", why: "not here" }) as const,
          }),
          "mission.page": operation({
            label: "test.life.page",
            input: boardApi["mission.page"].input,
            run: () => ({ page: "", path: "", worktree: "off", branch: "" }) as const,
          }),
          "mission.run": life.run,
          "doer.run": life.doer,
          "first.read": life.first,
          "first.move": life.move,
        },
      }),
      socket
        ? wsServer.server({ path: "/rpc", services: [board.api] })
        : memory.server({ services: [board.api] }),
    ],
    // as the paseo server's env in the app: the same words
    tags: [daemonEnv(env)],
  }).ready;
  const http = socket ? listen(server, [wsServer.server]) : undefined;

  const tab = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      ...(http
        ? [wsClient.client({ url: http.url + "/rpc" }), board.api({ remote: wsClient.client })]
        : [memory.client({ peer: server }), board.api({ remote: memory.client })]),
      bridge.live({ serve: true }),
      board.live({ serve: true }),
    ],
  }).ready;
  return { server, tab, http };
}

const call = { project: "mission", slug: "app", goal: "" };

test("a new mission runs `mission new` with its goal, as the human, and says what the command said", async () => {
  const { server, tab } = await joined({});

  const made = await tab.run(board.api["mission.run"], {
    input: { ...call, command: "new", goal: "  a box for every leg  " },
  });
  expect(made).toEqual({
    kind: "ran",
    code: 0,
    out: 'new mission/app ["a box for every leg","--host","here"] by human\n',
    err: "Using workspace w1\n",
  });

  // a start takes no goal; a command that ends with a code still ran
  const started = await tab.run(board.api["mission.run"], {
    input: { ...call, command: "start", goal: "x" },
  });
  expect(started).toMatchObject({ kind: "ran", code: 0, out: "start mission/app [] by human\n" });
  const retired = await tab.run(board.api["mission.run"], {
    input: { ...call, command: "retire" },
  });
  expect(retired).toMatchObject({ kind: "ran", code: 1 });

  await tab.close();
  await server.close();
});

test("the doer commands run `mission doer` as the human, with the app's own why, and the flags given", async () => {
  const { server, tab } = await joined({});
  const doer = (input: Omit<DoerInput, "project" | "slug">) =>
    tab.run(board.api["doer.run"], {
      input: { project: "mission", slug: "app", ...input },
    });

  // start: the brief, the flags, and --why "by the human, in the app" (left out, the command line says "by the lead")
  expect(
    await doer({
      command: "start",
      brief: "  Build it.  ",
      model: "claude/opus",
      effort: "high",
      mode: "auto",
    }),
  ).toMatchObject({
    kind: "ran",
    code: 0,
    out: 'doer start ["mission/app","Build it.","--model","claude/opus","--effort","high","--mode","auto","--why","by the human, in the app"] by human\n',
  });
  // stop: its why is its text; a second doer named with --id
  expect(await doer({ command: "stop", id: "doer-2" })).toMatchObject({
    out: 'doer stop ["mission/app","by the human, in the app","--id","doer-2"] by human\n',
  });
  // set: only what changes, and --why
  expect(await doer({ command: "set", mode: "acceptEdits" })).toMatchObject({
    out: 'doer set ["mission/app","--mode","acceptEdits","--why","by the human, in the app"] by human\n',
  });

  await tab.close();
  await server.close();
});

test("a doer command that cannot run says why: failed, not ran", async () => {
  const { server, tab } = await joined({ argv: ["/nonexistent/mission-bin"] });

  const failed = await tab.run(board.api["doer.run"], {
    input: { project: "mission", slug: "app", command: "stop" },
  });
  expect(failed).toMatchObject({ kind: "failed" });
  expect(failed.kind === "failed" ? failed.why : "").toContain("cannot run mission");

  await tab.close();
  await server.close();
});

test("a doer command's input is checked: no empty brief, no word that reads as an option, no slash in a key", () => {
  const input = doerRun;
  const call = { project: "mission", slug: "app" };

  expect(input.safeParse({ ...call, command: "start", brief: "Build it." }).success).toBe(true);
  for (const bad of [
    { ...call, command: "start", brief: "   " },
    // mission doer would read it as an option
    { ...call, command: "start", brief: "--- a rule first" },
    { ...call, command: "set", model: "--why" },
    { ...call, command: "set", mode: "auto now" },
    { ...call, command: "stop", id: "-x" },
    { ...call, command: "retire" },
    { command: "stop", project: "a/b", slug: "app" },
  ]) {
    expect(input.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  }
});

test("remote creation requires remote doers even for direct requests", async () => {
  const { server, tab } = await joined({ env: { APP_LEAST_BUSY: "1" } });
  try {
    for (const placement of [{ host: "srv-far" }, { least: true }]) {
      const answer = await tab.run(board.api["mission.run"], {
        input: { ...call, command: "new", goal: "a goal", ...placement },
      });
      expect(answer).toEqual({
        kind: "failed",
        why: "This server cannot start a doer. Choose Home.",
      });
    }
  } finally {
    await tab.close();
    await server.close();
  }
});

test("the chosen Paseo server goes to mission new with the goal and flags", async () => {
  const { server, tab } = await joined({ env: { APP_FAR_DOER: "1" } });
  const made = await tab.run(board.api["mission.run"], {
    input: { ...call, command: "new", goal: "a goal", long: true, host: "srv-far" },
  });
  expect(made).toMatchObject({
    kind: "ran",
    code: 0,
    out: 'new mission/app ["a goal","--long","--host","srv-far"] by human\n',
  });
  await tab.close();
  await server.close();
});

test("Least busy is off by default even for a direct request", async () => {
  const { server, tab } = await joined({ env: {} });
  try {
    const answer = await tab.run(board.api["mission.run"], {
      input: { ...call, command: "new", goal: "a goal", least: true },
    });
    expect(answer).toEqual({
      kind: "failed",
      why: "Least busy server is off. Choose Home or a named server.",
    });
  } finally {
    await tab.close();
    await server.close();
  }
});

test("only Least busy server leaves a new lead unpinned", async () => {
  const { server, tab } = await joined({
    env: { ...process.env, APP_LEAST_BUSY: "1", APP_FAR_DOER: "1" },
  });
  try {
    const made = await tab.run(board.api["mission.run"], {
      input: { ...call, command: "new", goal: "a goal", long: true, least: true },
    });
    expect(made).toMatchObject({
      kind: "ran",
      code: 0,
      out: 'new mission/app ["a goal","--long"] by human\n',
    });
  } finally {
    await tab.close();
    await server.close();
  }
});

test("Least busy is refused while a switched-off server lists the project, as the command could still pick it", async () => {
  const dir = mkdtempSync(`${tmpdir()}/least-off-`);
  const config = `${dir}/config.json`;
  const ran = `${dir}/ran`;
  const hosts = (one: Record<string, unknown>) =>
    writeFileSync(config, JSON.stringify({ hosts: { "Old Mac": one, "New Mac": projects } }));
  const projects = { projects: { mission: "/src/mission" } };
  const off = { switchedOff: "2027-01-31" };
  const script = `${dir}/mission`;
  writeFileSync(script, `#!/bin/sh\necho "$2" >> ${ran}\n`);
  chmodSync(script, 0o755);

  const { server, tab } = await joined({
    argv: [script],
    env: { ...process.env, APP_LEAST_BUSY: "1", APP_FAR_DOER: "1", MISSION_CONFIG: config },
  });
  const least = (project: string, more: Record<string, unknown> = { least: true }) =>
    tab.run(board.api["mission.run"], {
      input: { ...call, project, command: "new", goal: "a goal", ...more },
    });
  const runs = () => (existsSync(ran) ? readFileSync(ran, "utf8").trim().split("\n") : []);
  const why = "Old Mac was switched off, but Mission can still pick it. Choose Home or a server.";
  try {
    hosts({ ...projects, ...off });
    const result = await least("mission");
    expect(result).toEqual({ kind: "failed", why });
    expect(runs()).toEqual([]);

    // the tab knows that nothing was made, so Start comes back; not with other words around it
    const refused = (said: string) =>
      tab.run(newRefused, {
        input: { project: "mission", slug: "fresh", result: { kind: "failed", why: said } },
      });
    expect(result.kind === "failed" && refused(result.why)).toBe(true);
    expect(refused("Lost. " + why + " Or not.")).toBe(false);
    expect(refused(why.replace("Old Mac", "A\nB"))).toBe(false);

    // another project, Home and a named server go on
    expect(await least("shop")).toMatchObject({ kind: "ran", code: 0 });
    expect(await least("mission", {})).toMatchObject({ kind: "ran", code: 0 });
    expect(await least("mission", { host: "srv-new" })).toMatchObject({ kind: "ran", code: 0 });

    // so does the project when the entry does not list it (or not as the command reads it), or is on
    const others = [
      off,
      { projects: {}, ...off },
      { projects: { mission: 7 }, ...off },
      projects,
      { ...projects, switchedOff: "soon" },
    ];
    for (const one of others) {
      hosts(one);
      expect(await least("mission"), JSON.stringify(one)).toMatchObject({ kind: "ran", code: 0 });
    }
    expect(runs()).toHaveLength(8);
  } finally {
    await tab.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a new mission that runs long, in the main checkout, says so to `mission new`: --long, --main (new-new)", async () => {
  const { server, tab } = await joined({});

  const both = await tab.run(board.api["mission.run"], {
    input: { ...call, command: "new", goal: "a goal", long: true, main: true },
  });
  expect(both).toMatchObject({
    kind: "ran",
    code: 0,
    out: 'new mission/app ["a goal","--long","--main","--host","here"] by human\n',
  });

  // until done, in a worktree: no flag; Home is always a pin (--host here), so mission new does not place it
  const plain = await tab.run(board.api["mission.run"], {
    input: { ...call, command: "new", goal: "a goal", long: false, main: false },
  });
  expect(plain).toMatchObject({
    kind: "ran",
    code: 0,
    out: 'new mission/app ["a goal","--host","here"] by human\n',
  });

  await tab.close();
  await server.close();
});

test("with no words of its own it finds `mission` where the user installs it, or names it in APP_MISSION_BIN", async () => {
  const home = mkdtempSync(`${tmpdir()}/life-`);
  const bin = `${home}/.local/bin`;
  await Bun.write(`${bin}/mission`, `#!/bin/sh\necho "found $1 $2"\n`);
  chmodSync(`${bin}/mission`, 0o755);
  const found = await joined({ argv: [], env: { PATH: "/usr/bin:/bin", HOME: home } });

  const said = await found.tab.run(board.api["mission.run"], {
    input: { ...call, command: "start" },
  });
  expect(said).toMatchObject({ kind: "ran", code: 0, out: "found start mission/app\n" });

  await found.tab.close();
  await found.server.close();
  const named = await joined({ argv: [], env: { APP_MISSION_BIN: "/nowhere/mission" } });

  const none = await named.tab.run(board.api["mission.run"], {
    input: { ...call, command: "start" },
  });
  expect(none.kind === "failed" ? none.why : "").toContain("cannot run mission");

  await named.tab.close();
  await named.server.close();
  rmSync(home, { recursive: true });
});

test("a key that would read as an option is refused before anything runs", async () => {
  const { server, tab } = await joined({});

  await expect(
    tab.run(board.api["mission.run"], { input: { ...call, slug: "--all", command: "start" } }),
  ).rejects.toThrow();

  await tab.close();
  await server.close();
});

test("a command that says nothing for the item time is stopped, with why", async () => {
  const { server, tab } = await joined({ itemSeconds: 1.5 });

  const slow = await tab.run(board.api["mission.run"], {
    input: { ...call, slug: "slow", command: "worktree" },
  });
  expect(slow).toEqual({
    kind: "failed",
    why: "mission worktree went quiet for 1.5 s before its first line",
  });

  await tab.close();
  await server.close();
});

test("a command that keeps saying lines runs on past the item time: each line is an item done", async () => {
  const { server, tab } = await joined({ itemSeconds: 1.5 });

  // 30 lines 100 ms apart: 3 s in all, never 1.5 s with no word
  const steady = await tab.run(board.api["mission.run"], {
    input: { ...call, slug: "steady", command: "new", goal: "a goal" },
  });
  expect(steady).toMatchObject({
    kind: "ran",
    code: 0,
    out: 'new mission/steady ["a goal","--host","here"] by human\n',
  });
  expect(steady.kind === "ran" ? steady.err : "").toContain("item 30 done\n");

  await tab.close();
  await server.close();
});

test("a command that goes quiet longer than the item time is stopped, and says what it said last", async () => {
  const { server, tab } = await joined({ itemSeconds: 1.5 });

  const quiet = await tab.run(board.api["mission.run"], {
    input: { ...call, slug: "quiet", command: "new", goal: "a goal" },
  });
  expect(quiet).toEqual({
    kind: "failed",
    why: "mission new went quiet for 1.5 s after: Made worktree /w on m-quiet",
  });

  await tab.close();
  await server.close();
});

test("a command that keeps saying lines past the cap is stopped all the same: the cap is the net", async () => {
  const { server, tab } = await joined({ itemSeconds: 1.5, capSeconds: 2 });

  const long = await tab.run(board.api["mission.run"], {
    input: { ...call, slug: "steady", command: "new", goal: "a goal" },
  });
  expect(long.kind === "failed" ? long.why : "").toMatch(
    /^mission new still ran after 2 s, its cap; it said last: item \d+ done$/,
  );

  await tab.close();
  await server.close();
});

test("a stopped command that traps the stop and ends with a code is still stopped: failed, with why", async () => {
  const { server, tab } = await joined({ itemSeconds: 1.5 });

  const trapped = await tab.run(board.api["mission.run"], {
    input: { ...call, slug: "trap", command: "new", goal: "a goal" },
  });
  expect(trapped).toEqual({
    kind: "failed",
    why: "mission new went quiet for 1.5 s after: Setup (bun install): running",
  });

  await tab.close();
  await server.close();
});

test("reporter refuses a missing or relative override even with a normal mission command", async () => {
  for (const bin of ["", "relative/mission"]) {
    const { server, tab } = await joined({
      env: { APP_MISSION_BIN: "/old/mission", APP_REPORTER_BIN: bin },
    });
    const answer = await tab.run(board.api["mission.run"], {
      input: { ...call, command: "reporter", slug: "reporter" },
    });
    expect(answer).toMatchObject({
      kind: "failed",
      why: expect.stringContaining("APP_REPORTER_BIN"),
    });

    const wrong = await tab.run(board.api["mission.run"], {
      input: { ...call, command: "reporter" },
    });
    expect(wrong).toMatchObject({ kind: "failed", why: expect.stringContaining("reserved") });
    await tab.close();
    await server.close();
  }
});

test("two simultaneous opens use one trusted reporter executable with both self pins and no agent identity", async () => {
  const home = mkdtempSync(`${tmpdir()}/project-chat-`);
  const bin = home + "/mission";
  await Bun.write(
    bin,
    `#!/bin/sh
echo call >> "$0.count"
sleep 0.1
echo "$* $APP_MISSION_BIN $MISSION_SELF $MISSION_HUMAN [$PASEO_AGENT_ID]"
`,
  );
  chmodSync(bin, 0o755);

  const { server, tab } = await joined({
    env: {
      ...process.env,
      APP_MISSION_BIN: "/old/mission",
      PASEO_AGENT_ID: "other",
      MISSION_SELF: "old",
      APP_REPORTER_BIN: bin,
    },
  });
  try {
    const launch = () =>
      tab.run(board.api["mission.run"], {
        input: { ...call, command: "reporter", slug: "reporter" },
      });
    const replies = await Promise.all([launch(), launch()]);
    expect(replies[0]).toMatchObject({
      kind: "ran",
      code: 0,
      out: `reporter mission ${bin} ${bin} 1 []\n`,
    });
    expect(replies[1]).toEqual(replies[0]);
    expect(await Bun.file(bin + ".count").text()).toBe("call\n");
  } finally {
    await tab.close();
    await server.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("remote worktrees are refused and remote doers require opt-in, even before the host step", async () => {
  const dir = mkdtempSync(tmpdir() + "/doer-");
  mkdirSync(dir + "/mission");
  writeFileSync(
    dir + "/mission/away.jsonl",
    JSON.stringify({ stream: "-", kind: "step", text: "host: Build Mac" }) + "\n",
  );
  tokenStore(leadTokensFile(dir)).mint({
    mission: "mission/early",
    serverId: "far",
    agentId: "remote-lead",
  });

  for (const flag of [undefined, "0", "1"]) {
    const { server, tab } = await joined({ env: { MISSION_LEDGER_DIR: dir, APP_FAR_DOER: flag } });
    try {
      for (const slug of ["away", "early"]) {
        const worktree = await tab.run(board.api["mission.run"], {
          input: { ...call, slug, command: "worktree" },
        });
        expect(worktree).toMatchObject({
          kind: "failed",
          why: expect.stringContaining("another server"),
        });

        for (const command of ["start", "set", "stop"] as const) {
          const input = {
            project: "mission",
            slug,
            command,
            ...(command === "start"
              ? { brief: "Build it" }
              : command === "set"
                ? { mode: "auto" }
                : {}),
          };
          const result = await tab.run(board.api["doer.run"], { input });
          if (flag === "1") expect(result).toMatchObject({ kind: "ran", code: 0 });
          else {
            expect(result).toMatchObject({
              kind: "failed",
              why: expect.stringContaining("home only"),
            });
          }
        }
      }
    } finally {
      await tab.close();
      await server.close();
    }
  }
});

test("both switches: uncertain launches stay locked, placement refusals release the doer", async () => {
  const dir = mkdtempSync(tmpdir() + "/placement-");
  const bin = dir + "/mission";
  await Bun.write(
    bin,
    `#!/bin/sh
${oldCommand}printf '%s\\n' "$@" >> "$HOME/args"
if [ "$1" = new ]; then
  echo 'mission: the start of mission/app on host build did not finish. Lead abc1234: could not confirm archive. Check that host before retrying.' >&2
  echo 'mission: paseo run failed for mission/app on host build' >&2
else
  echo 'mission: host build does not list a workspace of mission/app: it is offline, or its lead was not started there (mission start mission/app --host build)' >&2
fi
exit 1
`,
  );

  chmodSync(bin, 0o755);
  const { server, tab } = await joined({
    argv: [],
    env: { HOME: dir, APP_MISSION_BIN: bin, APP_FAR_DOER: "1", APP_LEAST_BUSY: "1" },
  });
  try {
    for (const placement of [{ least: true }, { host: "build" }]) {
      const input = { ...call, goal: "Check placement", long: true, ...placement };
      expect(await tab.run(newMission, { input })).toMatchObject({ kind: "ran", code: 1 });
      expect(tab.controller(making).get()?.pick?.slug).toBe("app");
      expect(await tab.run(newMission, { input })).toMatchObject({
        kind: "failed",
        why: "Check the existing request first.",
      });
      tab.controller(making).set(null);
    }
    const request = {
      command: "start" as const,
      project: "mission",
      slug: "app",
      brief: "Review timings",
      mode: "auto",
    };
    const result = await tab.run(doerCommand, {
      input: { request, server: "build", lead: "abc1234" },
    });
    expect(result).toMatchObject({ kind: "ran", code: 1 });
    expect(tab.controller(awaitingDoer).get()["mission/app"]).toBeUndefined();

    expect((await Bun.file(dir + "/args").text()).trim().split("\n")).toEqual([
      "new",
      "mission/app",
      "Check placement",
      "--long",
      "new",
      "mission/app",
      "Check placement",
      "--long",
      "--host",
      "build",
      "doer",
      "start",
      "mission/app",
      "Review timings",
      "--mode",
      "auto",
      "--why",
      "by the human, in the app",
    ]);
  } finally {
    await tab.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const target of ["Home", "named", "least"]) {
  test(
    "close the tab during new: the server still starts one doer and tells its lead on " + target,
    async () => {
      const dir = mkdtempSync(tmpdir() + "/close-new-");
      const bin = dir + "/fake";
      await Bun.write(
        bin,
        `#!/bin/sh
${oldCommand}echo "$1 $2" >> "$HOME/calls"
if [ "$1" = new ]; then
 while [ ! -f "$HOME/release" ]; do sleep .02; done
 echo lead-one
else
 echo 'doer d1 of mission/app: started'
fi
`,
      );
      chmodSync(bin, 0o755);

      const messages: unknown[] = [];
      const { server, tab, http } = await joined(
        {
          argv: [bin],
          env: { HOME: dir, APP_FAR_DOER: "1", APP_LEAST_BUSY: "1" },
          tell: async (args, host) => {
            messages.push({ args, host });
            return true;
          },
        },
        true,
      );
      const key = { project: "mission", slug: "app" };
      const input = {
        ...call,
        command: "new" as const,
        goal: "Make it",
        doer: { mode: "auto" },
        ...(target === "named" ? { host: "build" } : { least: target === "least" }),
      };

      try {
        const reply = Promise.resolve(tab.run(board.api["mission.run"], { input })).catch(
          () => undefined,
        );
        await expect.poll(() => Bun.file(dir + "/calls").exists()).toBe(true);
        expect(server.controller(firstStarts).of(key).get()).toBeDefined();
        await http?.bun.stop(true);

        const close = tab.close();
        const agent: Agent = JSON.parse(
          JSON.stringify({
            id: "lead-one",
            labels: { role: "lead", project: "mission", mission: "app" },
            status: "running",
          }),
        );
        if (target === "Home") server.controller(agents).set(agent);
        else {
          server
            .controller(farLeads)
            .set({ agent, server: "build-id", host: "build", stale: false });
        }
        expect(server.controller(firstStarts).of(key).get()).toBeTruthy();

        expect(
          await server.run(board.api["doer.run"], {
            input: { command: "start", ...key, brief: "Other" },
          }),
        ).toMatchObject({ kind: "failed" });
        await Bun.write(dir + "/release", "ok");
        await reply;
        await close;

        await expect
          .poll(() => messages)
          .toEqual([
            {
              args: [
                "lead-one",
                expect.stringContaining("for this mission: d1."),
                { activeTurnBehavior: "queue", messageId: expect.any(String) },
              ],
              host: target === "Home" ? undefined : "build-id",
            },
          ]);
        expect(await Bun.file(dir + "/calls").text()).toBe("new mission/app\ndoer start\n");
        await expect.poll(() => server.controller(firstStarts).of(key).get()).toBeUndefined();
      } finally {
        await Bun.write(dir + "/release", "ok");
        await http?.bun.stop(true);
        await server.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
}

test("only opted-in successful creation starts a server doer", async () => {
  const dir = mkdtempSync(tmpdir() + "/legacy-new-");
  const bin = dir + "/fake";
  await Bun.write(
    bin,
    `#!/bin/sh
${oldCommand}echo "$1" >> "$HOME/calls"
if [ "$3" = refused ]; then exit 1; fi
echo lead-one
`,
  );
  chmodSync(bin, 0o755);

  const { server, tab } = await joined({ argv: [bin], env: { HOME: dir } });
  try {
    const input = { ...call, command: "new" as const, goal: "old tab" };
    const made = await tab.run(board.api["mission.run"], { input });
    expect(made).not.toHaveProperty("first");
    await tab.run(board.api["doer.run"], {
      input: { project: "mission", slug: "app", command: "start", brief: "from the old tab" },
    });

    const refused = await tab.run(board.api["mission.run"], {
      input: { ...input, goal: "refused", doer: {} },
    });
    expect(refused).toMatchObject({ kind: "ran", code: 1 });
    expect(refused).not.toHaveProperty("first");
    expect(await Bun.file(dir + "/calls").text()).toBe("new\ndoer\nnew\n");
  } finally {
    await tab.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A `mission` with contract v1 at an absolute path of its own, as the app's pin names it, and a ledger folder. */
async function pinned() {
  const dir = mkdtempSync(tmpdir() + "/first-doer-");
  mkdirSync(dir + "/mission");
  const program = async (name: string, script: string) => {
    const bin = `${dir}/${name}/mission`;
    await Bun.write(bin, `#!/bin/sh\n${script}`);
    chmodSync(bin, 0o755);
    return bin;
  };
  const stub = new URL("./fixtures/fake-first.ts", import.meta.url).pathname;
  const bin = await program("cli-new", `exec "${process.execPath}" "${stub}" "$0" "$@"\n`);
  const old = await program(
    "cli-old",
    `${oldCommand}echo "$0 $*" >> "$HOME/old-calls"\necho lead-one\n`,
  );
  const env = { HOME: dir, MISSION_LEDGER_DIR: dir, APP_LEDGER_DIR: dir, APP_FAR_DOER: "1" };
  const refuse = (line: string): never => {
    throw new Error(line);
  };

  return {
    bin,
    old,
    env,
    first: firstDoer(launchStore, dir, { p: "mission", s: "app" }, refuse),
    calls: async (name = "calls") => {
      const log = Bun.file(`${dir}/${name}`);
      return (await log.exists()) ? (await log.text()).trim().split("\n") : [];
    },
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const key = { project: "mission", slug: "app" };
const start = { command: "start" as const, ...key, brief: "Another one" };

test("with v1 the pinned command starts the doer: the app gives it the picks, starts none and tells nobody", async () => {
  const pin = await pinned();
  const told: unknown[] = [];
  const { server, tab } = await joined({
    argv: [],
    env: { ...pin.env, APP_MISSION_BIN: pin.bin },
    tell: async (args) => Boolean(told.push(args)),
  });
  try {
    const doer = { model: "claude/opus", effort: "high", mode: "auto" };
    const made = await tab.run(board.api["mission.run"], {
      input: { ...call, command: "new", goal: "Make it", doer },
    });
    expect(made).toEqual({ kind: "ran", code: 0, out: "lead-one\n", err: "", owner: "mission" });
    // each child is the pinned program itself, asked once what it can do, before it makes anything
    expect((await pin.calls()).map((line) => JSON.parse(line))).toEqual([
      [pin.bin, "doer", "capabilities", "--json"],
      [
        ...[pin.bin, "new", "mission/app", "Make it", "--host", "here", "--first-doer", "v1"],
        ...["--doer-model", "claude/opus", "--doer-effort", "high", "--doer-mode", "auto"],
      ],
    ]);

    expect(await tab.run(board.api["first.read"], { input: key })).toMatchObject({
      kind: "read",
      status: { state: "pending", reason: null, revision: 1, stale: false },
    });
    expect((await pin.calls()).at(-1)).toContain(pin.bin);
    expect(await tab.run(board.api["doer.run"], { input: start })).toEqual({
      kind: "failed",
      why: firstHeld,
    });
    expect((await pin.calls()).join()).not.toContain('"start"');
    expect(told).toEqual([]);
  } finally {
    await tab.close();
    await server.close();
    pin.remove();
  }
});

test("a request of Mission's own stays Mission's after a restart with an older command pinned", async () => {
  const pin = await pinned();
  pin.first.ask("Make it", { model: null, effort: null, mode: null }, new Date().toISOString());
  const { server, tab } = await joined({
    argv: [],
    env: { ...pin.env, APP_MISSION_BIN: pin.old },
  });
  try {
    const start1 = await tab.run(board.api["doer.run"], { input: start });
    expect(start1).toEqual({ kind: "failed", why: firstHeld });
    expect(await tab.run(board.api["first.read"], { input: key })).toMatchObject({
      kind: "unread",
      open: true,
    });

    // a new lead for it: the controller starts the doer of the open request, so the app starts none
    const again = { ...call, command: "new" as const, goal: "Again", doer: {} };
    expect(await tab.run(board.api["mission.run"], { input: again })).toMatchObject({
      code: 0,
      owner: "mission",
    });
    expect((await pin.calls("old-calls")).join()).not.toContain("doer start");

    // over: the older command starts a doer by hand, as it did
    pin.first.cancel(new Date().toISOString());
    expect(await tab.run(board.api["doer.run"], { input: start })).toMatchObject({ code: 0 });
    expect((await pin.calls("old-calls")).at(-1)).toContain("doer start mission/app");
  } finally {
    await tab.close();
    await server.close();
    pin.remove();
  }
});

test("a command that has v1 with no controller for it leaves the start to the app, as before", async () => {
  const pin = await pinned();
  const caps = '{"commandVersion":1,"controllerVersion":0}';
  const { server, tab } = await joined({
    argv: [],
    env: { ...pin.env, APP_MISSION_BIN: pin.bin, FAKE_CAPS: caps },
  });
  // no lead shows here: the notice would wait for it
  server.controller(agents).set(
    JSON.parse(
      JSON.stringify({
        id: "lead-one",
        labels: { role: "lead", project: "mission", mission: "app" },
        status: "running",
      }),
    ),
  );
  try {
    const input = { ...call, command: "new" as const, goal: "Make it", doer: {} };
    const made = await tab.run(board.api["mission.run"], { input });
    expect(made).toMatchObject({ first: { kind: "ran", code: 0 }, notice: { id: "d1" } });
    expect(made).not.toHaveProperty("owner");

    expect((await pin.calls())[1]).not.toContain("--first-doer");
    expect(await tab.run(board.api["first.read"], { input: key })).toEqual({ kind: "none" });
  } finally {
    await tab.close();
    await server.close();
    pin.remove();
  }
});

test("a command that does not say who starts the doer makes nothing, and Start comes back", async () => {
  const pin = await pinned();
  for (const said of ["busy", "{}"]) {
    const { server, tab } = await joined({
      argv: [],
      env: { ...pin.env, APP_MISSION_BIN: pin.bin, FAKE_CAPS: said },
    });
    const input = { ...call, command: "new" as const, goal: "Make it", doer: {} };

    const result = await tab.run(board.api["mission.run"], { input });
    expect(result).toEqual({ kind: "failed", why: ownerUnknown });
    expect(await tab.run(newRefused, { input: { ...key, result } })).toBe(true);
    await tab.close();
    await server.close();
  }
  expect((await pin.calls()).join()).not.toContain('"new"');
  pin.remove();
});

test("a start refused for a parked lead, and for one that is archived but whose doer is not, lets Start come back", async () => {
  const pin = await pinned();
  const { server, tab } = await joined({
    argv: [],
    env: { ...pin.env, APP_MISSION_BIN: pin.bin },
  });
  try {
    const name = `${key.project}/${key.slug}`;
    const check = (out: string) =>
      tab.run(newRefused, {
        input: { ...key, result: { kind: "ran" as const, code: 1, out, err: "" } },
      });

    const parked = `${name} has a lead on host Build Mac that a retire could not archive: abc1234.`;
    const whole = `${name} has a lead on host Build Mac that is archived (abc1234), but a doer or a reviewer of it may still run there.`;
    const first = `Run mission retire ${name} when host Build Mac answers: it archives it there. Do not start a second lead.`;
    const then = `Run mission retire ${name} first: it archives them there. When it says that it cannot, archive them on host Build Mac by hand, then retire again.`;

    expect(await check(`${parked}\n${first}\n`)).toBe(true);
    expect(await check(`${whole}\n${then}\n`)).toBe(true);
    // half of it, or the other line under it, is not known
    expect(await check(`${whole}\n`)).toBe(false);
    expect(await check(`${whole}\n${first}\n`)).toBe(false);
    expect(await check(`${whole.replace(name, "mission/other")}\n${then}\n`)).toBe(false);
  } finally {
    await tab.close();
    await server.close();
    pin.remove();
  }
});

test("what mission new refuses of the first doer lets Start come back; it never turns into a start of the app's", async () => {
  const pin = await pinned();
  const { server, tab } = await joined({
    argv: [],
    env: { ...pin.env, APP_MISSION_BIN: pin.bin },
  });
  try {
    const input = { ...call, command: "new" as const, goal: "Make it", doer: { mode: "plan" } };
    const result = await tab.run(board.api["mission.run"], { input });
    expect(result).toMatchObject({ code: 1, err: expect.stringContaining("above the doer cap") });
    expect(await tab.run(newRefused, { input: { ...key, result } })).toBe(true);

    const gone = { kind: "ran" as const, code: 1, out: "", err: `mission: ${noController}\n` };
    expect(await tab.run(newRefused, { input: { ...key, result: gone } })).toBe(true);
    const unsure = { ...gone, err: `mission: ${noController} (or not)\n` };
    expect(await tab.run(newRefused, { input: { ...key, result: unsure } })).toBe(false);
    expect((await pin.calls()).join()).not.toContain('"start"');
  } finally {
    await tab.close();
    await server.close();
    pin.remove();
  }
});

test("the human's moves go to the command with the request and the revision they saw", async () => {
  const pin = await pinned();
  const { server, tab } = await joined({
    argv: [],
    env: { ...pin.env, APP_MISSION_BIN: pin.bin },
  });
  const read = async () => {
    const view = await tab.run(board.api["first.read"], { input: key });
    if (view.kind !== "read") throw new Error("not read");
    return view.status;
  };
  const move = async (move: "retry" | "cancel" | "release", revision?: number) => {
    const seen = await read();
    const request = seen.requestId ?? "";
    return tab.run(board.api["first.move"], {
      input: { ...key, move, request, revision: revision ?? seen.revision ?? 0 },
    });
  };
  try {
    const now = () => new Date().toISOString();
    const old = new Date(Date.now() - 95_000).toISOString();
    const looked = (clear: boolean) => pin.first.look({ at: now(), ok: true, clear });
    pin.first.ask("Make it", { model: null, effort: null, mode: null }, old);
    pin.first.placed({ leadId: "lead-one", serverId: null, workspaceId: "w1" });
    pin.first.begin({ serverId: null, workspaceId: "w1" }, old);
    pin.first.wait({ code: "launch_unknown", message: "nobody knows" }, now());
    looked(true);

    expect(await read()).toMatchObject({ canRetry: false, canCancel: false, canRelease: true });
    expect((await move("release", 1)).why).toContain("it changed since");
    expect(await move("release")).toEqual({ why: "" });
    expect((await pin.calls()).at(-1)).toContain("--accept-late-risk");

    looked(true);
    expect(await read()).toMatchObject({
      state: "blocked",
      reason: { code: "released_unknown" },
      canRetry: true,
      canCancel: false,
    });
    expect((await move("cancel")).why).toContain("a doer could still appear");
    expect(await move("retry")).toEqual({ why: "" });
    expect(await read()).toMatchObject({ state: "pending", reason: null });
  } finally {
    await tab.close();
    await server.close();
    pin.remove();
  }
});

const refusal = [
  "mission: host loft is not ready for mission, so nothing was changed:",
  "  unknown git fetch        Origin cannot be read: /private/place",
  "  missing secret INK       Look in /private/place.",
  "Every line: mission ready mission --host loft. To go on all the same (the human only): --anyway",
];

const full = refusal.join("\n");

async function withRefusal(
  check: (
    read: (err: string, command?: "start" | "new", host?: string, extra?: string) => Promise<Ran>,
    tab: Awaited<ReturnType<typeof joined>>["tab"],
  ) => Promise<void>,
) {
  const dir = mkdtempSync(tmpdir() + "/refusal-");
  const bin = dir + "/fake";

  const { server, tab } = await joined({
    argv: [bin],
    env: { HOME: dir, APP_FAR_DOER: "1", APP_LEAST_BUSY: "1", MISSION_CONFIG: dir + "/empty" },
  });
  const read = async (err: string, command: "start" | "new" = "new", host = "loft", extra = "") => {
    writeFileSync(
      bin,
      "#!/bin/sh\ncat >&2 <<'MESSAGE'\n" + err + "\nMESSAGE\n" + extra + "\nexit 1\n",
      { mode: 0o700 },
    );
    const place = () => (host ? { host } : { least: true });
    return tab.run(board.api["mission.run"], {
      input: { ...call, goal: "a goal", command, ...(command === "start" ? {} : place()) },
    });
  };
  try {
    await check(read, tab);
  } finally {
    await tab.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("only the full assignment refusal unlocks the draft without exposing sender details", () =>
  withRefusal(async (read) => {
    const end =
      "Every line: mission ready mission --host loft. --anyway does not go past this: a machine with a fill is for the one project that the human's table names";
    const firm = [
      refusal[0],
      "  unknown fill sender      Nothing says that this machine is for mission: /private/place.",
      end,
    ].join("\n");
    const why = "Mission couldn’t confirm this server is assigned to the project.";
    expect(await read(firm)).toEqual({ kind: "failed", why, notReady: [why] });
    for (const broken of [
      firm.slice(0, -1),
      firm.replace("fill sender", "tool sender"),
      firm.replace("is for mission:", "is for other:"),
      firm.replace(end, refusal[3] ?? ""),
    ]) {
      expect(await read(broken)).not.toHaveProperty("notReady");
    }
  }));

test("ready gate only unlocks the exact named refusal and keeps diagnostics private", () =>
  withRefusal(async (read, tab) => {
    const answer = await read(full);
    expect(answer).toMatchObject({
      kind: "failed",
      notReady: ["The secret INK is not there.", "Not known: git fetch."],
    });
    expect(JSON.stringify(answer)).not.toContain("/private/");
    const start = await read("host: loft (pinned)\n" + full, "start");
    expect(JSON.stringify(start)).not.toContain("/private/");
    expect(JSON.stringify(start)).toContain("The secret INK is not there.");

    for (const bad of [
      full.replaceAll("loft", "away"),
      full.replaceAll("for mission,", "for other,"),
      full + "\nmore",
      "more\n" + full,
      refusal.slice(0, -1).join("\n"),
      full.replace("  unknown", "  ready  "),
      full.replace("missing secret", "missing  secret"),
    ]) {
      const refused = await read(bad);
      expect(refused).not.toHaveProperty("notReady");
      expect(JSON.stringify(refused)).not.toContain("/private/");
      expect(
        tab.run(newRefused, { input: { project: "mission", slug: "app", result: refused } }),
      ).toBe(false);
    }
    expect(await read(full, "new", "loft", "echo started")).not.toHaveProperty("notReady");
    expect(await read(full, "new", "")).not.toHaveProperty("notReady");
    const skipped = await read(
      "host: loft is not ready for mission, passed over (unknown git fetch /private/place): mission ready mission --host loft\nhost: home (the least loaded)",
      "new",
      "",
      "echo started; exit 0",
    );
    expect(skipped).toMatchObject({ kind: "ran", code: 0, out: "started\n" });
    expect(JSON.stringify(skipped)).not.toContain("/private/");
  }));

// The two warnings from server/ready.ts are ready rows and never part of the refusal itself.
const warning =
  'host loft: A hidden workspace, "mission ready", was asked for and did not come (timeout): when it is there, archive it in that Paseo.';

const cleanup =
  "host loft: The hidden workspace w-1 of this look could not be taken away (see /private/place): archive it in that Paseo.";

test.each([warning, cleanup])("ready gate accepts its own workspace warning %#", (prefix) =>
  withRefusal(async (read) => {
    const answer = await read(prefix + "\n" + full);
    expect(answer).toMatchObject({
      kind: "failed",
      notReady: ["The secret INK is not there.", "Not known: git fetch."],
    });
    expect(JSON.stringify(answer)).not.toMatch(/private|workspace/);
  }),
);

const longRefusal = full.replace(
  "  unknown",
  "  missing secret sk_live_ink See /private/place.\n".repeat(240) + "  unknown",
);

test("ready gate checks a long refusal in full before limiting the safe notice", () =>
  withRefusal(async (read) => {
    const answer = await read(longRefusal);
    expect(answer.kind === "failed" && answer.notReady?.[0]).toBe("A secret is missing.");
    expect(JSON.stringify(answer)).not.toMatch(/private|sk_live/);
    if (answer.kind === "failed") {
      expect(answer.why.length).toBeLessThanOrEqual(4000);
      expect(answer.notReady?.join("\n")).toBe(answer.why);
    }
  }));

test.each([
  warning.replace("loft", "away") + "\n" + full,
  cleanup.replace("of this look", "of another look") + "\n" + full,
  "other output\n" + warning + "\n" + longRefusal,
  longRefusal.slice(0, -3),
  longRefusal.replace("  unknown", "  malformed"),
])("ready gate keeps a draft locked for unexpected or incomplete output %#", (err) =>
  withRefusal(async (read, tab) => {
    const result = await read(err);
    expect(result).not.toHaveProperty("notReady");
    expect(JSON.stringify(result)).not.toMatch(/private|sk_live/);
    expect(tab.run(newRefused, { input: { project: "mission", slug: "app", result } })).toBe(false);
  }),
);
