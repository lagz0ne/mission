import { existsSync, statSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

import { disk } from "@repo/server/disk.ts";
import { hostOf } from "@repo/src/mission/deps.ts";
import { exits } from "@tinkered/cli/test";
import { createScope, operation } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { missions } from "@/board/contract";
import { missionPage } from "@/board/page.server";
import { mergeLogins } from "@/paseo/account-book.server";
import { keptLoad } from "@/paseo/account-live.server";
import { agents } from "@/paseo/contract";
import { farLeads } from "@/paseo/far";
import { moveRead, moveRoster } from "@/paseo/move-check.server";
import type { MoveRow } from "@/paseo/move-contract";
import { daemonEnv } from "@/paseo/own.server";

const input = {
  kind: "check",
  mission: "journal/index",
  part: "lead",
  from: "ink",
  to: "sky",
  server: "local",
  fromMark: "move:123456789abc",
  toMark: "move:123456789def",
  agent: "lead",
} as const;

const { mission, part, from, to, server, agent } = input;

const row = {
  mission,
  server,
  agent,
  machine: "Studio",
  linked: false,
  model: "Opus",
  vendor: "Claude",
  current: { profile: from, mark: input.fromMark, name: "Ink" },
  choices: [{ profile: to, mark: input.toMark, name: "Sky" }],
  tools: [],
  doers: [],
};

const yes = () => ({
  version: 1,
  mission,
  part,
  from,
  to,
  canMove: true,
  since: new Date().toISOString(),
  checkId: "a".repeat(64),
  checks: ["agent", "model", "account"].map((code) => ({
    code,
    ok: true,
    message: code + " passed.",
  })),
  stays: [{ kind: "workspace", name: "This machine", why: "Files stay here." }],
});

const no = () => ({
  ...yes(),
  from: "",
  to: "",
  canMove: false,
  checks: [{ code: "running", ok: false, message: "The lead is in a turn." }],
});

async function fake(
  run: (
    read: (query: typeof input | { kind: "list" }) => ReturnType<typeof moveRead.run>,
    reply: (text: string) => void,
    ran: () => boolean,
  ) => Promise<void>,
  roster: () => MoveRow[] = () => [row],
) {
  const root = mkdtempSync(tmpdir() + "/move-");
  const bin = root + "/fake mission";
  const env = { HOME: root, APP_MISSION_BIN: bin, APP_ONE_PLACE: "1" };
  const reply = (text: string) => writeFileSync(bin, "#!/bin/sh\n" + text, { mode: 0o700 });

  const scope = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      missionPage({ env, ledgers: root, host: hostOf({ backend: disk }) }),
    ],
    presets: [preset(moveRoster, () => async () => roster())],
  }).ready;
  try {
    await run(
      (query) => scope.run(moveRead, { input: query }),
      reply,
      () => existsSync(root + "/ran"),
    );
  } finally {
    await scope.close();
    rmSync(root, { recursive: true, force: true });
  }
}

const probe = `if [ "$*" = "move --check" ]; then
echo 'Use mission move <project/slug> --part lead --to <profile> --check [--json].' >&2
exit 2
fi
`;

const say = (answer: unknown) =>
  probe +
  `[ "$MISSION_TELEMETRY" = off ] && [ "$MISSION_HUMAN" = 1 ] && [ "$#" = 8 ] && [ "$*" = "move journal/index --part lead --to sky --check --json" ] || exit 1
echo '${JSON.stringify(answer)}'`;

test("freshness rejects a yes from before this check", () =>
  fake(async (read, reply) => {
    reply(say({ ...yes(), since: new Date(Date.now() - 10000).toISOString() }));
    expect(await read(input)).toEqual({ kind: "unanswered" });
  }));

test("freshness rejects a linked workspace for a home lead", () =>
  fake(async (read, reply) => {
    const other = yes();
    other.stays[0]!.name = "Linked machine";
    reply(say(other));
    expect(await read(input)).toEqual({ kind: "unanswered" });
  }));

const changed = {
  source: { ...row, current: { ...row.current, mark: input.toMark } },
  target: { ...row, choices: [{ ...row.choices[0]!, mark: input.fromMark }] },
  machine: { ...row, server: "other" },
  lead: { ...row, agent: "next" },
  mission: { ...row, mission: "journal/other" },
  profile: { ...row, choices: [{ ...row.choices[0]!, profile: "other" }] },
};

test.each(["source", "target"] as const)("freshness checks the %s owner before running", (field) =>
  fake(
    async (read, reply, ran) => {
      reply('echo ran > "$HOME/ran"');
      await read(input);
      expect(ran()).toBe(false);
    },
    () => [changed[field]],
  ),
);

test.each(Object.entries(changed))("freshness rechecks %s after the command", (_, next) => {
  let first = true;
  return fake(
    async (read, reply) => {
      reply(say(yes()));
      expect(await read(input)).toEqual({ kind: "unanswered" });
    },
    () => {
      const value = first ? row : next;
      first = false;
      return [value];
    },
  );
});

test("Move appears only for a command that knows the read-only check", () =>
  fake(async (read, reply) => {
    reply("echo 'Unknown command' >&2; exit 2");
    expect(await read({ kind: "list" })).toBeNull();
    expect(await read(input)).toEqual({ kind: "unsupported" });
    reply("echo 'mission: usage: mission start|new|send|status' >&2; exit 1");
    expect(await read(input)).toEqual({ kind: "unsupported" });

    const ready = yes();
    reply(say(ready));
    expect(await read({ kind: "list" })).toEqual({ kind: "list", rows: [row] });
    expect(await read(input)).toEqual({ kind: "check", answer: ready });
    const refused = no();
    reply(say(refused));
    expect(await read(input)).toEqual({ kind: "check", answer: refused });
  }));

test("An exit-zero refusal on this machine is a check answer", () =>
  fake(async (read, reply) => {
    const message = "Two Paseos run on this machine, so one lead can not be confirmed.";
    const answer = {
      ...no(),
      checks: [{ code: "host", ok: false, message }],
    };
    reply(say(answer));
    expect(await read(input)).toEqual({ kind: "check", answer });
  }));

test("A broken command sends only the failure kind", () =>
  fake(async (read, reply) => {
    reply(probe + "echo private >&2; exit 2");
    expect(await read(input)).toEqual({ kind: "unanswered" });
  }));

test("A malformed, contradictory, wrong-version or unrelated reply never permits a move", () =>
  fake(async (read, reply) => {
    for (const change of [
      { version: 2 },
      { mission: "journal/other" },
      { from: "mist" },
      { to: "another" },
      { checks: [] },
      { checks: no().checks },
      { checks: yes().checks.slice(0, 2) },
      { since: "yesterday" },
    ]) {
      reply(say({ ...yes(), ...change }));
      expect(await read(input)).toEqual({ kind: "unanswered" });
    }
    reply("echo broken; echo private >&2");
    expect(await read(input)).toEqual({ kind: "unanswered" });
  }));

test("Only the listed lead and its choices reach the command", () =>
  fake(async (read, reply, ran) => {
    reply('echo started > "$HOME/ran"');
    for (const change of [
      { mission: "journal/other" },
      { part: "doer" },
      { from: "other" },
      { to: "unknown" },
      { server: "elsewhere" },
      { agent: "old" },
      { to: "--help" },
      { mission: "../other" },
    ]) {
      expect(await read({ ...input, ...change } as typeof input).catch(() => null)).toBeNull();
      expect(ran(), JSON.stringify(change)).toBe(false);
    }
  }));

test("A stalled check is stopped", { timeout: 20000 }, () =>
  fake(async (read, reply) => {
    reply(probe + "exec /bin/sleep 30");
    expect(await read(input)).toEqual({ kind: "unanswered" });
  }),
);

const seed = operation({
  label: "test.move.seed",
  depends: { here: agents.controller, far: farLeads.controller, board: missions.controller },
  run: ({ here, far, board }) => {
    const lead = {
      id: agent,
      status: "idle",
      provider: from,
      labels: { project: "journal", mission: "index", role: "lead" },
      model: "Opus",
      createdAt: "",
      updatedAt: "",
      title: "",
      project: "",
      workspaceId: "",
      cwd: "",
      attention: false,
      asks: [],
    };
    const card = {
      project: "journal",
      slug: "index",
      legs: [],
      state: "now" as const,
      last: "",
      focus: { leg: "", text: "", more: 0 },
    };
    board.setMany([card, { ...card, slug: "far", host: "Loft" }]);
    here.setMany([lead]);
    far.setMany([
      {
        server: "linked",
        host: "Loft",
        stale: false,
        agent: { ...lead, id: "far", labels: { ...lead.labels, mission: "far" } },
      },
    ]);
  },
});

test("The board and saved Accounts list give only separate logins on that lead's machine and tool, with no scan", async () => {
  const root = mkdtempSync(tmpdir() + "/review-");

  const env = {
    HOME: root,
    APP_MISSION_BIN: root + "/fake",
    APP_STATE_DIR: root,
    APP_ONE_PLACE: "1",
  };
  const at = new Date().toISOString();
  const book = root + "/account-book.json";

  const login = (machine: string, provider: string, key = provider, harness = "claude") => ({
    key,
    harness,
    seenKey: key,
    seenAt: at,
    seenSeq: 1,
    name: key,
    named: true,
    live: true,
    kind: "subscription",
    place: {
      server: machine,
      serverName: machine,
      provider,
      enabled: true,
      signedIn: true,
      chats: 0,
      leads: 0,
    },
    room: { source: "usage", at, resetsAt: "", left: 65 },
  });

  const write = (owner: string) =>
    writeFileSync(
      book,
      JSON.stringify({
        home: server,
        gone: [],
        servers: [
          {
            server,
            name: "Studio",
            at,
            managed: [],
            list: [
              login(server, from),
              login(server, to, owner),
              login(server, "second", from),
              login(server, "bad", "bad", "codex"),
            ],
          },
          {
            server: "linked",
            name: "Studio",
            at,
            managed: [],
            list: [login("linked", from), login("linked", "over")],
          },
        ],
      }),
    );

  write(to);
  const before = statSync(book).mtimeMs;
  writeFileSync(env.APP_MISSION_BIN, "#!/bin/sh\n" + probe, { mode: 0o700 });

  const scope = await createScope({
    tags: [daemonEnv(env)],
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      missionPage({ env, ledgers: root, host: hostOf({ backend: disk }) }),
    ],
  }).ready;
  try {
    scope.run(seed);
    expect(scope.resolve(missions.where({})).get()).toHaveLength(2);
    expect(scope.resolve(agents.where({})).get()).toHaveLength(1);
    const saved = await scope.run(keptLoad);
    const accounts = scope.run(mergeLogins, {
      input: { placed: saved.servers[0]!.list, switchAt: 95, measured: true },
    });

    const result = await scope.run(moveRead, { input: { kind: "list" } });
    expect(result).toMatchObject({
      kind: "list",
      rows: [
        { mission, machine: "Studio · This server", linked: false, choices: [{ profile: to }] },
        {
          mission: "journal/far",
          machine: "Studio · Linked server",
          linked: true,
          choices: [{ profile: "over" }],
        },
      ],
    });
    if (result?.kind !== "list") throw new Error("Missing list");
    const first = result.rows[0]!;
    const fromMark = first.current.mark;
    const toMark = first.choices[0]!.mark;
    expect(fromMark).toMatch(/^move:[0-9a-f]{12}$/);
    expect(toMark).not.toBe(fromMark);
    expect(accounts[0]?.places[0]?.moveMark).toBe(fromMark);
    expect(accounts[1]?.places[0]?.moveMark).toBe(toMark);

    const fresh = yes();
    writeFileSync(env.APP_MISSION_BIN, "#!/bin/sh\n" + say(fresh));
    const request = { ...input, fromMark, toMark };
    expect(await scope.run(moveRead, { input: request })).toMatchObject({
      kind: "check",
      answer: fresh,
    });
    expect(statSync(book).mtimeMs).toBe(before);

    write("different");
    expect(await scope.run(moveRead, { input: request })).toBeNull();
  } finally {
    await scope.close();
    rmSync(root, { recursive: true, force: true });
  }
});
