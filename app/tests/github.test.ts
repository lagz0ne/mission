import { execFile, type ChildProcess } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";

import { exits } from "@tinkered/cli/test";
import { channel, createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { link, paseoServer } from "@/paseo/bridge.server";
import type { GithubFrame } from "@/paseo/github-contract";
import { githubFollow } from "@/paseo/github.server";
import { cli } from "@/paseo/profile-cli.server";

import { loginWorkspace } from "./browser/login-workspace";
import { fakeLink } from "./browser/paseo-side";

// Whether each GitHub login works, with a fake gh and fake tokens only. A linked machine's check is the real shell
// script, run by /bin/sh with that gh first on its PATH.

const gh = [
  "#!/bin/sh",
  'echo "$GH_TOKEN|$*" >>"$HOME/asked"',
  'case "$*" in',
  '  "auth token --hostname github.com --user cut") exit 1;;',
  '  "auth token --hostname github.com --user "*) echo "tok-$6";;',
  // as gh writes it: the headers, an empty line, then the name
  '  "api --include --hostname github.com user --jq .login") case "$GH_TOKEN" in',
  '    tok-ann|tok-Ann) printf "HTTP/2.0 200 OK\\r\\nGitHub-Authentication-Token-Expiration: 2031-01-14 00:30:00 UTC\\r\\nX-Oauth-Scopes: repo, read:org, workflow\\r\\n\\r\\nAnn\\n";;',
  '    tok-bob) echo "{Bad credentials}"; echo "gh: Bad credentials (HTTP 401)" >&2; exit 1;;',
  "    tok-dan) echo someone-else;;",
  '    *) echo "error connecting to api.github.com" >&2; exit 1;; esac;;',
  "  *) exit 9;;",
  "esac",
].join("\n");

/** hosts.yml as gh writes it, with a second host and a token that must never show. */
const hostsOf = (...names: string[]) =>
  [
    "example.com:",
    "    users:",
    "        wrong:",
    "            oauth_token: never-show",
    "github.com:",
    "    git_protocol: https",
    "    users:",
    ...names.flatMap((name) => ["        " + name + ":", "            oauth_token: never-show"]),
    "    user: " + names[0],
    "    oauth_token: never-show",
    "",
  ].join("\n");

type Machine = { home: string; asked: () => string[]; hosts: (...names: string[]) => void };

function machine(root: string, name: string): Machine {
  const home = root + "/" + name;
  mkdirSync(home + "/bin", { recursive: true });
  mkdirSync(home + "/.config/gh", { recursive: true });

  writeFileSync(home + "/bin/gh", gh);
  chmodSync(home + "/bin/gh", 0o755);
  writeFileSync(home + "/asked", "");
  return {
    home,
    asked: () =>
      readFileSync(home + "/asked", "utf8")
        .trim()
        .split("\n")
        .filter(Boolean),
    hosts: (...names) => writeFileSync(home + "/.config/gh/hosts.yml", hostsOf(...names)),
  };
}

async function world() {
  const root = mkdtempSync(tmpdir() + "/github-");
  const [home, studio] = [machine(root, "home"), machine(root, "studio")];
  const state = {
    status: "online",
    listed: true,
    /** the terminal there says nothing */
    mute: false,
    /** it is this machine: a second Paseo here, with the same user's files */
    here: false,
    /** a second Paseo on Studio */
    twin: false,
    calls: [] as string[],
  };
  const terminals = new Map<string, { ran: ChildProcess; text: string }>();

  const terminal = (made: unknown) => {
    const { command, args } = Object(made);
    const at = state.here ? home.home : studio.home;
    const env = { HOME: at, PATH: at + "/bin:/usr/bin:/bin" };
    const one = { text: "", ran: execFile(command, args, { env }) };
    one.ran.stdout?.on("data", (part: string) => (one.text += part));
    one.ran.stderr?.on("data", (part: string) => (one.text += part));

    const id = "t" + terminals.size;
    terminals.set(id, one);
    return { terminal: { id } };
  };

  const linked = () => ({ serverId: "srv", label: "Studio", status: state.status, enabled: true });
  const answers: Record<string, (args: readonly unknown[]) => unknown> = {
    listHosts: () => ({
      self: { serverId: "id", label: "Loft" },
      hosts: [
        ...(state.listed ? [linked()] : []),
        ...(state.twin ? [{ ...linked(), serverId: "srv-2" }] : []),
      ],
    }),
    createTerminal: (args) => terminal(args[3]),
    captureTerminal: ([id]) => ({
      lines: state.mute ? [] : terminals.get(String(id))?.text.split("\n"),
    }),
    killTerminal: ([id]) => terminals.get(String(id))?.ran.kill(),
  };

  const call = async (method: string, args: readonly unknown[] = [], server?: string) => {
    state.calls.push((server ?? "home") + " " + method);
    const answer = answers[method];
    return answer ? answer(args) : loginWorkspace(method, args, server);
  };

  /** the app's server, started: a second one finds what the first kept */
  const start = async () => {
    const run = (file: string, args: readonly string[], extra: Readonly<Record<string, string>>) =>
      new Promise<{ code: number; out: string }>((done) =>
        execFile(file, [...args], { env: { HOME: home.home, ...extra } }, (error, out, err) =>
          done({ code: error ? 1 : 0, out: out + err }),
        ),
      );
    const scope = await createScope({
      capsules: [
        exits({ file: process.env.TINKER_EXITS }),
        paseoServer({ url: "ws://test/ws", env: { HOME: home.home, APP_STATE_DIR: root } }),
      ],
      presets: [
        preset(link, async () => fakeLink([], false, { call }).link),
        preset(cli, async () => ({
          exec: run,
          run,
          feed: run,
          where: async (name: string) => home.home + "/bin/" + name,
        })),
      ],
    }).ready;

    const look = async (fresh = false) => {
      const frames: GithubFrame[] = [];
      const tags = [
        channel({
          send: (frame: GithubFrame) => void frames.push(frame),
          closed: new AbortController().signal,
        }),
      ];
      await scope.run(githubFollow, { input: { fresh }, tags });
      return { frames, rows: said(frames.at(-1)) };
    };
    return { look, close: () => scope.close() };
  };
  return {
    root,
    home,
    studio,
    state,
    start,
    terminalOutput: () => [...terminals.values()].map((one) => one.text).join(""),
    file: root + "/github-logins.json",
    end: () => {
      for (const one of terminals.values()) one.ran.kill();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** each login's machines: "Loft works" */
const said = (frame: GithubFrame | undefined) =>
  Object.fromEntries(
    (frame?.logins ?? []).map(({ name, places }) => [
      name,
      places.map(({ serverName, works, silent }) =>
        [serverName, works === null ? "?" : works ? "works" : "refused", silent && "silent"]
          .filter(Boolean)
          .join(" "),
      ),
    ]),
  );

test("each login is asked with its own token, here and on a linked machine, and no token leaves its machine", async () => {
  const w = await world();
  const app = await w.start();
  try {
    w.home.hosts("ann", "bob", "cut");
    w.studio.hosts("bob", "Ann", "dan", "eve");
    const { frames, rows } = await app.look();

    // the names show at once, before any check
    expect(said(frames[0])).toEqual({
      "@ann": ["This server ?"],
      "@bob": ["This server ?"],
      "@cut": ["This server ?"],
    });
    expect(rows).toEqual({
      "@ann": ["Loft works", "Studio works"],
      "@bob": ["Loft refused", "Studio refused"],
      // gh gives no token: it may be a keyring that is shut, so never "sign in again"
      "@cut": ["Loft ?"],
      // the token there is another login's
      "@dan": ["Studio refused"],
      // GitHub out of reach
      "@eve": ["Studio ?"],
    });

    const end = Date.parse("2031-01-14T00:30:00Z");
    const ann = frames.at(-1)?.logins.find((row) => row.name === "@ann");
    expect(ann?.places.map((one) => one.expires)).toEqual([end, end]);
    expect(readFileSync(w.file, "utf8").split('"expires":' + end)).toHaveLength(3);

    // never without the login's own token, and nothing else of gh
    const asked = [...w.home.asked(), ...w.studio.asked()];
    expect(asked.filter((one) => one.includes("|api ")).toSorted()).toEqual(
      ["ann", "bob", "Ann", "bob", "dan", "eve"]
        .map((name) => "tok-" + name + "|api --include --hostname github.com user --jq .login")
        .toSorted(),
    );
    expect(asked.every((one) => /\|(auth token|api) /.test(one))).toBe(true);

    const kept = readFileSync(w.file, "utf8");
    // the rights it has, for a new sign-in; they are not the page's
    const rights = JSON.parse(kept).machines.map((one: { logins: { rights?: string[] }[] }) =>
      one.logins.map((login) => login.rights?.join(" ")).filter(Boolean),
    );
    expect(rights).toEqual([["repo read:org workflow"], ["repo read:org workflow"]]);
    expect(JSON.stringify(frames)).not.toContain("workflow");
    expect(kept + JSON.stringify(frames)).not.toMatch(/tok-|never-show|someone-else|credentials/);
    expect(statSync(w.file).mode & 0o777).toBe(0o600);
    expect(w.state.calls).toContain("srv killTerminal");
  } finally {
    await app.close();
    w.end();
  }
});

/** the kept file with each machine last asked, and each login last seen, that many minutes ago */
const age = (file: string, minutes: number) => {
  const read = JSON.parse(readFileSync(file, "utf8"));
  const at = new Date(Date.now() - minutes * 60_000).toISOString();
  for (const one of read.machines) {
    one.tried = at;
    for (const login of one.logins) if (login.at) login.at = at;
  }
  writeFileSync(file, JSON.stringify(read));
  return at;
};

test("a page that opens asks a machine once in 10 minutes, also after a restart; Read again asks at once", async () => {
  const w = await world();
  w.home.hosts("ann");
  w.studio.hosts("ann");

  const count = () => [w.home.asked().length, w.studio.asked().length];
  const both = { "@ann": ["Loft works", "Studio works"] };
  try {
    const first = await w.start();
    expect((await first.look()).rows).toEqual(both);
    expect((await first.look()).rows).toEqual(both);
    expect(count()).toEqual([2, 2]);
    await first.close();

    const second = await w.start();
    const { frames } = await second.look();
    expect(said(frames[0])).toEqual(both);
    expect(count()).toEqual([2, 2]);

    // two who look together share one check, but Read again is not held by one that asks nobody
    await Promise.all([second.look(true), second.look(true), second.look()]);
    expect(count()).toEqual([4, 4]);
    await second.close();

    age(w.file, 11);
    const third = await w.start();
    await third.look();
    expect(count()).toEqual([6, 6]);
    await third.close();
  } finally {
    w.end();
  }
});

test("GitHub or a machine out of reach keeps the last word with its time; a login or a machine taken off is gone", async () => {
  const w = await world();
  w.home.hosts("ann", "eve");
  w.studio.hosts("ann", "eve", "bob");
  try {
    const first = await w.start();
    await first.look();
    await first.close();

    // eve worked an hour ago; now GitHub does not answer for it
    const kept = readFileSync(w.file, "utf8");
    writeFileSync(
      w.file,
      kept.replaceAll('"eve","works":null,"at":""', '"eve","works":true,"at":"then"'),
    );
    const hour = age(w.file, 60);

    const app = await w.start();
    const { frames, rows } = await app.look();
    expect(rows["@eve"]).toEqual(["Loft works", "Studio works"]);
    const eve = frames.at(-1)?.logins.find((one) => one.name === "@eve");
    expect(eve?.places.map((one) => one.at)).toEqual([hour, hour]);
    const ann = frames.at(-1)?.logins.find((one) => one.name === "@ann");
    expect(ann?.places.every((one) => one.at > hour)).toBe(true);

    // offline: no terminal is made there, its rows stay
    w.state.status = "offline";
    w.state.calls.length = 0;
    expect((await app.look()).rows["@bob"]).toEqual(["Studio refused silent"]);
    expect(w.state.calls.some((one) => one.startsWith("srv "))).toBe(false);

    // back: asked at once, and a login signed out there is gone
    w.state.status = "online";
    w.studio.hosts("ann");
    expect((await app.look()).rows).toEqual({
      "@ann": ["Loft works", "Studio works"],
      "@eve": ["Loft works"],
    });

    w.state.listed = false;
    expect((await app.look()).rows["@ann"]).toEqual(["Loft works"]);
    await app.close();
  } finally {
    w.end();
  }
});

test("a linked machine whose terminal says nothing holds nobody, and keeps its last word", async () => {
  const w = await world();
  w.home.hosts("ann");
  w.studio.hosts("ann");
  const app = await w.start();
  try {
    await app.look();

    w.state.mute = true;
    const { frames, rows } = await app.look(true);
    expect(rows).toEqual({ "@ann": ["Loft works", "Studio works silent"] });

    // this server's own answer came first
    expect(frames.length).toBeGreaterThan(2);
    expect(w.state.calls.filter((one) => one === "srv killTerminal")).toHaveLength(2);
  } finally {
    await app.close();
    w.end();
  }
}, 20_000);

test("a second Paseo on this machine is no second machine: its logins are asked once, and show once", async () => {
  const w = await world();
  w.home.hosts("ann", "bob");
  w.studio.hosts("ann", "dan");
  try {
    // another machine: what it said is kept
    const first = await w.start();
    expect(Object.keys((await first.look()).rows)).toEqual(["@ann", "@bob", "@dan"]);
    await first.close();
    const before = w.home.asked().length;

    w.state.here = true;
    const app = await w.start();
    expect((await app.look(true)).rows).toEqual({
      "@ann": ["Loft works"],
      "@bob": ["Loft refused"],
    });
    expect(w.home.asked().length - before).toBe(4);
    await app.close();
  } finally {
    w.end();
  }
});

test("two Paseos on one linked machine show it once", async () => {
  const w = await world();
  w.home.hosts("ann");
  w.studio.hosts("ann", "dan");
  try {
    w.state.twin = true;
    const app = await w.start();
    expect((await app.look()).rows).toEqual({
      "@ann": ["Loft works", "Studio works"],
      "@dan": ["Studio refused"],
    });
    await app.close();
  } finally {
    w.end();
  }
});

test("no gh, no logins: nothing is asked of GitHub", async () => {
  const w = await world();
  const app = await w.start();
  try {
    expect((await app.look()).rows).toEqual({});
    expect([...w.home.asked(), ...w.studio.asked()]).toEqual([]);
  } finally {
    await app.close();
    w.end();
  }
});

test.each([
  ["+0700", "2027-01-14T02:30:00Z"],
  ["-0400", "2027-01-14T13:30:00Z"],
  ["+0700 private-text", ""],
])("GitHub expiry with %s on this server and a linked one", async (zone, instant) => {
  const w = await world();
  const app = await w.start();
  try {
    for (const machine of [w.home, w.studio]) {
      machine.hosts("ann");
      writeFileSync(
        machine.home + "/bin/gh",
        gh.replace("2031-01-14 00:30:00 UTC", "2027-01-14 09:30:00 " + zone),
      );
    }

    const { frames } = await app.look();
    const places = frames.at(-1)?.logins[0]?.places;
    const end = instant ? Date.parse(instant) : undefined;
    expect(places?.map((one) => one.expires)).toEqual([end, end]);
    expect(w.terminalOutput()).toContain("GH ann WORKS");
    expect(
      w.terminalOutput() + JSON.stringify(frames) + readFileSync(w.file, "utf8"),
    ).not.toContain("private-text");
  } finally {
    await app.close();
    w.end();
  }
});
