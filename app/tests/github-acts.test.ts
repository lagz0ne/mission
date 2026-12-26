import { spawn, type ChildProcess, execFileSync } from "node:child_process";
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

import { disk } from "@repo/server/disk.ts";
import { hostOf } from "@repo/src/mission/deps.ts";
import { exits } from "@tinkered/cli/test";
import { channel, createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, onTestFinished, test } from "vite-plus/test";

import { missionPage } from "@/board/page.server";
import { link, paseoServer } from "@/paseo/bridge.server";
import {
  githubJob,
  githubRemove,
  githubSign,
  githubStop,
  githubUses,
} from "@/paseo/github-acts.server";
import type {
  GithubFrame,
  GithubJob,
  GithubJobFrame,
  GithubRemove,
  GithubUses,
} from "@/paseo/github-contract";
import { githubFollow } from "@/paseo/github.server";

import { loginWorkspace } from "./browser/login-workspace";
import { fakeLink } from "./browser/paseo-side";

// What a tap on a GitHub login does, on this server and a linked one: the real shell scripts, with a fake gh that keeps
// its hosts.yml as the real one does (2.93.0, tried by hand with fake logins). No real login and no request.

/** gh's sign-in waits until the file "approve" has the name of who signed in, or "no". */
const gh = [
  "#!" + process.execPath,
  'import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";',
  "const args = process.argv.slice(2).join(' ');",
  "const home = process.env.HOME, file = process.env.GH_CONFIG_DIR + '/hosts.yml';",
  "appendFileSync(home + '/asked', args + '\\n');",
  "const read = () => Bun.YAML.parse(existsSync(file) ? readFileSync(file, 'utf8') : '{}')?.['github.com'] ?? { users: {} };",
  "const keep = (user, names) => writeFileSync(file, !names.length ? '' : ['github.com:', '    users:',",
  "  ...names.flatMap((one) => ['        ' + one + ':', '            oauth_token: never-show']), '    user: ' + user, ''].join('\\n'));",
  "const { user, users } = read(), names = Object.keys(users ?? {});",
  "const of = /--user (\\S+)/.exec(args)?.[1];",
  "const out = (text, code = 0) => { if (text) console.log(text); process.exit(code); };",
  "if (args === 'auth switch --help') out('', existsSync(home + '/old') ? 1 : 0);",
  "if (args.startsWith('config get git_protocol')) out('https');",
  "if (args.startsWith('auth token')) out('tok-' + of);",
  "if (args.startsWith('api') && existsSync(home + '/refuse-' + process.env.GH_TOKEN.slice(4))) out('HTTP 401', 1);",
  "if (args.startsWith('api') && existsSync(home + '/ended-' + process.env.GH_TOKEN.slice(4))) console.log('GitHub-Authentication-Token-Expiration: 2020-01-14 00:30:00 UTC');",
  "if (args.startsWith('api')) out('X-Oauth-Scopes: repo, read:org, gist, workflow\\n\\n' + process.env.GH_TOKEN.slice(4));",
  "if (args.startsWith('auth switch')) { if (!names.includes(of)) out('no account', 1); keep(of, names); out(); }",
  "if (args.startsWith('auth logout')) {",
  "  if (existsSync(home + '/stuck')) out('keyring', 1);",
  "  const rest = names.filter((one) => one !== of); keep(user === of ? rest[0] : user, rest); out(); }",
  "if (!args.startsWith('auth login')) out('', 9);",
  "console.error('\\n! First copy your one-time code: WDJB-MJHT\\nOpen this URL to continue in your web browser: https://github.com/login/device');",
  "while (!existsSync(home + '/approve')) await Bun.sleep(20);",
  "const who = readFileSync(home + '/approve', 'utf8');",
  "if (who === 'no') out('failed to authenticate via web browser', 1);",
  "keep(who, [...names.filter((one) => one !== who), who]);",
  "out('Logged in as ' + who);",
].join("\n");

const helper =
  '[credential "https://github.com"]\n\thelper =\n\thelper = !/usr/bin/gh auth git-credential\n';

function machine(root: string, name: string) {
  const home = root + "/" + name;
  const hosts = home + "/.config/gh/hosts.yml";

  mkdirSync(home + "/bin", { recursive: true });
  mkdirSync(home + "/.config/gh", { recursive: true });
  writeFileSync(home + "/bin/gh", gh);
  chmodSync(home + "/bin/gh", 0o755);
  writeFileSync(home + "/asked", "");
  writeFileSync(home + "/.gitconfig", helper);

  return {
    home,
    asked: () =>
      readFileSync(home + "/asked", "utf8")
        .trim()
        .split("\n")
        .filter(Boolean),
    /** its logins; the first is the one Git pushes as */
    logins: (...names: string[]) =>
      writeFileSync(
        hosts,
        [
          "github.com:",
          "    users:",
          ...names.flatMap((one) => [
            "        " + one + ":",
            "            oauth_token: never-show",
          ]),
          "    user: " + names[0],
          "    oauth_token: never-show",
          "",
        ].join("\n"),
      ),
    /** "ann, bob" with the one Git pushes as first */
    now: () => {
      const text = existsSync(hosts) ? readFileSync(hosts, "utf8") : "";
      const user = /^ {4}user: (.+)$/m.exec(text)?.[1] ?? "";
      const all = [...text.matchAll(/^ {8}(\S+):$/gm)].map((one) => one[1]);
      return [user, ...all.filter((one) => one !== user)].filter(Boolean).join(", ");
    },
    mark: (file: string, text = "") => writeFileSync(home + "/" + file, text),
    /** a project's folder, with where it pushes */
    repo: (project: string, push: string, ...config: string[]) => {
      const dir = home + "/dev/" + project;
      const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args]);

      mkdirSync(dir, { recursive: true });
      git("init", "-q");
      git("remote", "add", "origin", push);

      if (config.length) git("config", ...config);
      return dir;
    },
  };
}

async function world() {
  const root = mkdtempSync(tmpdir() + "/github-acts-");
  const [loft, studio] = [machine(root, "loft"), machine(root, "studio")];
  // The home check asks a login shell for gh. Keep its PATH inside the fake home even on
  // machines where the system profile would replace PATH and find an installed gh.
  const shell = loft.home + "/login-shell";
  writeFileSync(shell, '#!/bin/sh\nexec /bin/sh -c "$2"\n', { mode: 0o755 });
  const state = {
    /** the servers linked: "srv" is Studio, "srv-2" a second Paseo there, "beside" one on this machine */
    linked: ["srv"],
    enabled: true,
    online: true,
    offline: "",
    connecting: false,
    /** no terminal of Studio can be read */
    lost: false,
    /** ... and none can be made */
    off: false,
    /** how much faster than the wall's the app's clock goes */
    speed: 4,
  };
  const terminals = new Map<string, { ran: ChildProcess; text: string }>();
  let screens = "";

  const terminal = (made: unknown, server?: string) => {
    const { command, args } = Object(made);
    const at = server === undefined || server === "beside" ? loft.home : studio.home;
    const ran = spawn(command, args, {
      env: { HOME: at, PATH: at + "/bin:/usr/bin:/bin", SHELL: "/bin/sh", GH_TOKEN: "never-show" },
      detached: true,
    });

    const one = { ran, text: "" };
    const add = (part: Buffer) => {
      one.text += part;
      screens += part;
    };
    ran.stdout.on("data", add);
    ran.stderr.on("data", add);

    const id = "t" + terminals.size;
    terminals.set(id, one);
    return { terminal: { id } };
  };

  // as a terminal's end does it: the shell and what it runs hear it together
  const hang = (one: { ran: ChildProcess } | undefined) => {
    if (!one?.ran.pid) return;
    try {
      process.kill(-one.ran.pid, "SIGHUP");
    } catch {
      // it is over
    }
  };
  const label = (id: string) => (id === "beside" ? "Loft" : "Studio");
  const answers: Record<string, (args: readonly unknown[], server?: string) => unknown> = {
    listHosts: () => ({
      self: { serverId: "id", label: "Loft" },
      hosts: state.linked.map((serverId) => ({
        serverId: state.connecting ? null : serverId,
        label: label(serverId),
        status: state.online && serverId !== state.offline ? "online" : "offline",
        enabled: state.enabled,
      })),
    }),
    createTerminal: (args, server) => terminal(args[3], server),
    killTerminal: ([id]) => hang(terminals.get(String(id))),
    captureTerminal: ([id], server) => {
      if (server && state.lost) throw Error("the link is lost");
      return { lines: terminals.get(String(id))?.text.split("\n") };
    },
  };

  const call = async (method: string, args: readonly unknown[] = [], server?: string) => {
    if (server && state.off) throw Error("the link is lost");
    const answer = answers[method];
    return answer ? answer(args, server) : loginWorkspace(method, args, server);
  };

  writeFileSync(
    root + "/config.json",
    JSON.stringify({
      projects: {
        web: loft.repo("web", "https://github.com/a/web.git"),
        ssh: loft.repo("ssh", "git@github.com:a/ssh.git"),
        other: loft.repo("other", "https://bob@github.com/a/other.git"),
        mine: loft.repo("mine", "https://Ann@github.com/a/mine.git"),
        token: loft.repo("token", "https://ann:never-show@github.com/a/token.git"),
        store: loft.repo(
          "store",
          "https://github.com/a/s.git",
          "credential.https://github.com.helper",
          "store",
        ),
        gone: root + "/no-such-folder",
      },
      hosts: {
        Studio: { projects: { shop: studio.repo("shop", "https://github.com/a/shop.git") } },
      },
    }),
  );

  let base = [Date.now(), Date.now()] as [number, number];
  const time = () => base[1] + (Date.now() - base[0]) * state.speed;
  const scope = await createScope({
    clock: {
      currentTimeMillis: time,
      currentTimeNanos: () => BigInt(Math.round(time() * 1_000_000)),
      sleep: (ms: number) => new Promise<void>((done) => setTimeout(done, ms / state.speed)),
    },
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      paseoServer({
        url: "ws://test/ws",
        env: {
          HOME: loft.home,
          SHELL: shell,
          PATH: loft.home + "/bin",
          GH_CONFIG_DIR: loft.home + "/.config/gh",
          APP_STATE_DIR: root,
          MISSION_CONFIG: root + "/config.json",
        },
      }),
      missionPage({
        env: { HOME: loft.home, MISSION_CONFIG: root + "/config.json" },
        ledgers: root + "/ledgers",
        host: hostOf({ backend: disk }),
      }),
    ],
    presets: [preset(link, async () => fakeLink([], false, { call }).link)],
  }).ready;
  onTestFinished(async () => {
    await scope.close();
    for (const one of terminals.values()) hang(one);
    rmSync(root, { recursive: true, force: true });
  });

  const heard = <T>(frames: T[], see?: (frame: T) => void) => [
    channel({
      send: (frame: T) => {
        frames.push(frame);
        see?.(frame);
      },
      closed: new AbortController().signal,
    }),
  ];
  return {
    root,
    loft,
    studio,
    state,
    scope,
    screens: () => screens,
    fast: (speed: number) => {
      base = [Date.now(), time()];
      state.speed = speed;
    },
    look: async () => {
      const frames: GithubFrame[] = [];
      await scope.run(githubFollow, { input: { fresh: true }, tags: heard(frames) });
      return frames.at(-1)?.logins ?? [];
    },
    /** the rows of the list, with no machine asked */
    first: async () => {
      const frames: GithubFrame[] = [];
      const seen = scope.run(githubFollow, { input: {}, tags: heard(frames) });
      await expect.poll(() => frames.length).toBeGreaterThan(0);

      const rows = frames[0]!.logins.map(
        (one) => one.name + " " + one.places.map((place) => place.serverName).join(" "),
      );
      await seen;
      return rows;
    },
    uses: async () => {
      const frames: GithubUses[] = [];
      await scope.run(githubUses, { input: {}, tags: heard(frames) });
      return frames;
    },
    sign: (server: string, login?: string) =>
      scope.run(githubSign, { input: { server, ...(login ? { login } : {}) } }),
    remove: (login: string, ...machines: { server: string; next?: string; alone?: boolean }[]) =>
      scope.run(githubRemove, { input: { login, machines } }),
    stop: (id: string) => scope.run(githubStop, { input: { id } }),
    /** every state of a job until it is over; see: at each one */
    follow: async (id: string, see?: (job: GithubJob | null) => void) => {
      const frames: GithubJobFrame[] = [];
      const tags = heard(frames, (frame) => see?.(frame.job));
      await scope.run(githubJob, { input: { id }, tags });
      return frames.map((one) => one.job);
    },
  };
}

type World = Awaited<ReturnType<typeof world>>;

const started = (said: { kind: string; id?: string; why?: string }) => {
  expect(said.kind, said.why).toBe("started");
  return said.id ?? "";
};

/** the sign-in's end, once GitHub says who signed in */
const approve = async (w: World, at: "loft" | "studio", id: string, who: string) => {
  const jobs = await w.follow(id, (job) => {
    if (job?.kind === "signin" && job.state === "code") w[at].mark("approve", who);
  });
  rmSync(w[at].home + "/approve", { force: true });
  return jobs;
};

test("who pushes as whom: only a project that goes to GitHub over https through gh, and as the login in use", async () => {
  const w = await world();
  w.loft.logins("ann", "bob");
  w.studio.logins("ann-work", "ann");

  const frames = await w.uses();
  expect(frames[0]?.machines.map((one) => one.serverName + " " + one.state)).toEqual([
    "Loft reading",
    "Studio reading",
  ]);
  const base = { also: [], state: "read" };
  expect(frames.at(-1)).toEqual({
    done: true,
    machines: [
      {
        ...base,
        server: "",
        serverName: "Loft",
        active: "ann",
        logins: ["ann", "bob"],
        pushes: ["web", "mine"],
      },
      {
        ...base,
        server: "srv",
        serverName: "Studio",
        active: "ann-work",
        logins: ["ann-work", "ann"],
        pushes: ["shop"],
      },
    ],
  });
  // nothing is asked of GitHub, and no token shows
  expect([...w.loft.asked(), ...w.studio.asked()]).toEqual([]);
  expect(w.screens() + JSON.stringify(frames)).not.toContain("never-show");
});

test("one machine through two Paseos is one machine, also with no login on it; one that does not answer says so", async () => {
  const w = await world();
  w.state.linked = ["beside", "srv", "srv-2"];
  w.loft.logins("ann");
  rmSync(w.studio.home + "/.config/gh", { recursive: true });

  const said = (frames: GithubUses[]) =>
    frames.at(-1)?.machines.map((one) => [one.serverName, one.state, ...one.also].join(" "));
  expect(said(await w.uses())).toEqual(["Loft read beside", "Studio read srv-2"]);

  w.state.linked = ["srv"];
  w.state.off = true;
  w.fast(40);
  expect(said(await w.uses())).toEqual(["Loft read", "Studio silent"]);
});

test("sign in again: the code, the rights the login had, and Git pushes as before", async () => {
  const w = await world();
  w.studio.logins("ann-work", "ann");
  await w.look();

  const jobs = await approve(w, "studio", started(await w.sign("srv", "ann")), "ann");
  expect(jobs.map((job) => job?.kind === "signin" && job.state)).toEqual([
    "starting",
    "code",
    "done",
  ]);
  expect(jobs[1]).toMatchObject({ code: "WDJB-MJHT", serverName: "Studio", want: "ann" });
  expect(jobs[2]).toMatchObject({ login: "ann", active: "ann-work" });
  expect(w.studio.now()).toBe("ann-work, ann");
  expect(w.studio.asked().find((one) => one.startsWith("auth login"))).toBe(
    "auth login --hostname github.com --git-protocol https --web --skip-ssh-key --scopes workflow",
  );
});

test("a new sign-in asks for no more than gh does; another person than asked is said, and shows at once", async () => {
  const w = await world();
  w.studio.logins("ann");
  await w.look();

  const jobs = await approve(w, "studio", started(await w.sign("srv")), "bob");
  expect(jobs.at(-1)).toMatchObject({ state: "done", login: "bob", active: "ann" });
  expect(w.studio.asked().find((one) => one.startsWith("auth login"))).not.toContain("--scopes");
  expect(await w.first()).toEqual(["@ann Studio", "@bob Studio"]);

  // the first login of a machine: Git pushes as it
  const own = await approve(w, "loft", started(await w.sign("", "cat")), "dan");
  expect(own.at(-1)).toMatchObject({ want: "cat", login: "dan", active: "dan" });
});

test("the same sign-in from two tabs is one; another waits, or stops it; a stop changes nothing", async () => {
  const w = await world();
  w.studio.logins("ann", "bob");
  await w.look();

  const id = started(await w.sign("srv", "bob"));
  expect(started(await w.sign("srv", "Bob"))).toBe(id);
  const seen = w.follow(id);
  await expect.poll(() => w.screens()).toContain("WDJB-MJHT");
  expect(await w.sign("srv")).toEqual({
    kind: "refused",
    why: "Another sign-in runs there now.",
    busy: id,
  });
  expect(await w.remove("ann", { server: "srv", next: "bob" })).toMatchObject({ kind: "refused" });

  expect(await w.stop(id)).toEqual({ stopped: true });
  expect((await seen).at(-1)).toMatchObject({ state: "failed", why: "Stopped." });
  expect(w.studio.now()).toBe("ann, bob");

  const next = await approve(w, "studio", started(await w.sign("srv")), "no");
  expect(next.at(-1)).toMatchObject({
    state: "failed",
    why: "GitHub did not finish the sign-in.",
  });
  expect(await w.follow("no-such-job")).toEqual([null]);
});

test("a link lost in the middle of a sign-in: its machine ends it, and it shows when the link is back", async () => {
  const w = await world();
  w.studio.logins("ann");
  await w.look();

  const id = started(await w.sign("srv"));
  const seen = w.follow(id);
  await expect.poll(() => w.screens()).toContain("WDJB-MJHT");
  w.state.lost = true;
  w.studio.mark("approve", "bob");
  await expect.poll(w.studio.now, { timeout: 5000 }).toBe("ann, bob");
  w.state.lost = false;
  expect((await seen).at(-1)).toMatchObject({ state: "done", login: "bob", active: "ann" });
});

test("a machine with no gh, or an old one, says it", async () => {
  const w = await world();
  w.studio.mark("old");
  const jobs = await w.follow(started(await w.sign("srv")));
  expect(jobs.at(-1)).toMatchObject({ state: "failed", why: "gh on Studio is too old." });
});

const ended = (jobs: (GithubJob | null)[]) => {
  const job = jobs.at(-1) as GithubRemove;
  expect(job.over).toBe(true);
  return job.machines.map((one) =>
    [one.serverName, one.state, one.active, one.why].filter(Boolean).join(" | "),
  );
};

test("remove: the human's pick takes over first; where Git pushes as another login that one stays", async () => {
  const w = await world();
  w.loft.logins("ann", "bob", "cat");
  w.studio.logins("dan", "ann");
  const cat = (await w.look()).find((row) => row.name === "@cat");
  expect(cat?.places).toMatchObject([{ server: "", works: true }]);
  expect(w.loft.asked()).toContain("auth token --hostname github.com --user cat");

  const id = started(await w.remove("ann", { server: "", next: "cat" }, { server: "srv" }));
  expect(ended(await w.follow(id))).toEqual(["Loft | done | cat", "Studio | done | dan"]);
  expect([w.loft.now(), w.studio.now()]).toEqual(["cat, bob", "dan"]);

  // no moment with a login that nobody picked
  const acts = w.loft.asked().filter((one) => /^auth (switch|logout)/.test(one));
  expect(acts).toEqual([
    "auth switch --hostname github.com --user cat",
    "auth logout --hostname github.com --user ann",
  ]);
  expect(await w.first()).toEqual(["@cat Loft", "@bob Loft", "@dan Studio"]);
});

test("remove does nothing the human was not told: another login in use since, or nobody left", async () => {
  const w = await world();
  w.loft.logins("ann", "bob");
  w.studio.logins("ann");
  await w.look();

  const both = [{ server: "" }, { server: "srv" }];
  const id = started(await w.remove("ann", ...both));
  expect(ended(await w.follow(id))).toEqual([
    "Loft | failed | Git pushes as it on Loft now. Look again.",
    "Studio | failed | Git pushes as it on Studio now. Look again.",
  ]);
  expect([w.loft.now(), w.studio.now()]).toEqual(["ann, bob", "ann"]);

  const last = started(await w.remove("ann", { server: "srv", alone: true }));
  expect(ended(await w.follow(last))).toEqual(["Studio | done"]);
  expect(w.studio.now()).toBe("");
});

test("a sign-out that fails leaves Git as it was, and the other machine is still done", async () => {
  const w = await world();
  w.loft.logins("ann", "bob");
  w.studio.logins("ann", "bob");
  w.loft.mark("stuck");
  await w.look();

  const ask = [
    { server: "", next: "bob" },
    { server: "srv", next: "bob" },
  ];
  expect(ended(await w.follow(started(await w.remove("ann", ...ask))))).toEqual([
    "Loft | failed | ann | gh did not sign it out.",
    "Studio | done | bob",
  ]);
  expect(w.loft.now()).toBe("ann, bob");
});

test("a link lost in the middle of a remove: what the machine has then says it, else it is not sure", async () => {
  const w = await world();
  w.loft.logins("ann", "bob");
  w.studio.logins("ann", "bob");
  await w.look();

  // its answer is lost, but the machine is back before the look
  const ask = [
    { server: "", next: "bob" },
    { server: "srv", next: "bob" },
  ];
  const id = started(await w.remove("ann", ...ask));
  w.state.lost = true;
  const seen = w.follow(id);
  await expect.poll(w.studio.now, { timeout: 5000 }).toBe("bob");
  w.fast(40);
  await new Promise((done) => setTimeout(done, 700));
  w.fast(4);
  w.state.lost = false;
  expect(ended(await seen)).toEqual(["Loft | done | bob", "Studio | done | bob"]);

  w.state.off = true;
  w.fast(40);
  const next = started(await w.remove("bob", { server: "srv", alone: true }));
  expect(ended(await w.follow(next))).toEqual(["Studio | unsure | Studio did not answer."]);
});

test("GitHub usage distinguishes an unreachable server from one switched off", async () => {
  const w = await world();
  w.state.online = false;
  const last = (await w.uses()).at(-1);
  expect.soft(last?.machines.find((one) => one.server === "srv")?.state).toBe("silent");

  w.state.enabled = false;
  expect((await w.uses()).at(-1)).toMatchObject({ off: ["srv"] });
});

test("a stale Remove request cannot switch to a refused login before a good check", async () => {
  const w = await world();
  w.studio.logins("ann", "bob");
  const refuse = w.studio.home + "/refuse-bob";
  writeFileSync(refuse, "");
  const bo = (await w.look()).find((one) => one.name === "@bob");
  expect(bo?.places[0]?.works).toBe(false);

  const ask = () => w.remove("ann", { server: "srv", next: "bob" });
  expect(await ask()).toMatchObject({ kind: "refused" });
  expect(w.studio.now()).toBe("ann, bob");

  rmSync(refuse);
  await w.look();
  expect(ended(await w.follow(started(await ask())))).toEqual(["Studio | done | bob"]);
});

test("a fresh check wins over an old refusal on another offline Paseo of this machine", async () => {
  const w = await world();
  w.studio.logins("ann", "bob");
  const refuse = w.studio.home + "/refuse-bob";
  writeFileSync(refuse, "");
  w.state.linked = ["srv-2"];

  const bob = async () => (await w.look()).find((row) => row.name === "@bob")?.places;
  expect(await bob()).toMatchObject([{ server: "srv-2", works: false }]);
  w.state.linked.push("srv");
  w.state.offline = "srv-2";
  rmSync(refuse);
  expect(await bob()).toMatchObject([{ server: "srv", works: true }]);

  const id = started(await w.remove("ann", { server: "srv", next: "bob" }));
  expect(ended(await w.follow(id))).toEqual(["Studio | done | bob"]);
});

test("a connecting link without an id is named but never becomes a GitHub target", async () => {
  const w = await world();
  w.state.connecting = true;
  const last = (await w.uses()).at(-1);
  expect(last?.machines.map((m) => m.serverName)).toEqual(["Loft"]);
  expect(last).toMatchObject({ done: true, unanswered: ["Studio"] });

  w.state.enabled = false;
  expect((await w.uses()).at(-1)).not.toHaveProperty("unanswered");
});

test("a stale Remove request cannot switch a project to an ended login", async () => {
  const w = await world();
  w.studio.logins("ann", "bob");
  writeFileSync(w.studio.home + "/ended-bob", "");
  const bob = (await w.look()).find((one) => one.name === "@bob");
  expect(bob?.places[0]?.expires).toBe(Date.parse("2020-01-14T00:30:00Z"));

  const reply = await w.remove("ann", { server: "srv", next: "bob" });
  expect(reply.kind).toBe("refused");
  expect(w.studio.now()).toBe("ann, bob");
});
