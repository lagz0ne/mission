import { channel, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { directorySaid, targetsOf } from "./account-book.server";
import { link } from "./bridge.server";
import { paseoApi } from "./contract";
import { newestGithubCheck, type GithubLogin, type GithubPlace } from "./github-contract";
import { loginTerminal } from "./login-terminal.server";
import { githubFolder, githubLogins } from "./one-identity.server";
import { daemonEnv, fsModule, jsonOf, stateFile, stateWrite, textOf } from "./own.server";
import { cli } from "./profile-cli.server";

// Does each GitHub login still work? The token of exactly that login asks GitHub who it is. Never "gh auth status", and
// never a request without a token: both answer for gh's active login. A token stays in the memory of the check here, or
// on its own machine: only the login, yes or no, and the time are kept and shown.

/** How long an answer holds when a page opens; Read again asks at once. */
const GAP_MS = 10 * 60_000;

/** A linked machine's time: a terminal there, and one request a login. */
const FAR_MS = 20_000;

/** How long the last word of a machine that does not answer shows, as an account's does. */
const KEPT_MS = 7 * 24 * 60 * 60_000;

const loginKept = z.object({
  name: z.string(),
  works: z.nullable(z.boolean()),
  at: z.string(),
  expires: z.optional(z.number()),
  /** the rights GitHub said it has, when it worked: a new sign-in asks for the same (github-acts.server.ts) */
  rights: z.optional(z.array(z.string())),
});

const machineKept = z.object({
  server: z.string(),
  name: z.string(),
  /** when it was last asked, answered or not; "": it is asked at the next look */
  tried: z.string(),
  logins: z.array(loginKept),
  /** its gh folder's mark (ownMark): two servers with one mark are one machine */
  mark: z.optional(z.string()),
});

const githubFile = z.object({ machines: z.array(machineKept) });

type Machine = z.infer<typeof machineKept> & { silent: boolean };

/** What a machine says of one login; null: not known (GitHub out of reach, no gh, no token to ask with). */
type Said = Omit<z.infer<typeof loginKept>, "at">;

/** What each machine said last, for all who look. This server is "", and comes first. */
export const githubLive = resource({
  label: "paseo.github.live",
  depends: { newest: newestGithubCheck },
  factory: ({ newest }) => {
    const machines = new Map<string, Machine>();
    // how often a login came or went on a machine: a check that began before that says nothing of now
    const turns = new Map<string, number>();

    const heard = new Set<() => void>();
    const loading: { now?: Promise<void> } = {};
    const check: { now?: { fresh: boolean; over: Promise<void> } } = {};
    // Keep the machine's current login list, but use the last check across all its Paseos.
    const latest = (server: string, login: string) => {
      const mark = machines.get(server)?.mark;
      const checks = [...machines.values()].flatMap((one) => {
        if (one.server !== server && !(mark && mark === one.mark)) return [];
        const found = one.logins.find((item) => item.name.toLowerCase() === login.toLowerCase());
        return found
          ? [{ works: found.works, at: found.at, expires: found.expires, silent: one.silent }]
          : [];
      });
      return newest.latest(checks);
    };
    const works = (server: string, login: string) => newest.works(latest(server, login));
    return { machines, turns, heard, loading, check, latest, works };
  },
});

const FILE = "github-logins.json";

/** What the machines said before this start, once, for the first who looks. */
export const keptOnce = operation({
  label: "paseo.github.once",
  depends: { live: githubLive, textOf, jsonOf, stateFile },
  run: ({ live, textOf, jsonOf, stateFile }) => {
    const load = async () => {
      const path = stateFile.run({ input: FILE });
      const text = path ? await textOf.run({ input: path }) : "";
      const read = githubFile.safeParse(jsonOf.run({ input: text }));
      for (const one of read.success ? read.data.machines : []) {
        live.machines.set(one.server, { ...one, silent: false });
      }
    };
    return (live.loading.now ??= load());
  },
});

/** Keeps it for the next start; a write that fails is quiet: the next check shows. */
const keptWrite = operation({
  label: "paseo.github.write",
  depends: { live: githubLive, stateWrite },
  run: ({ live, stateWrite }) => {
    // only what the schema names is written
    const text = JSON.stringify(githubFile.parse({ machines: [...live.machines.values()] })) + "\n";
    return stateWrite.run({ input: { name: FILE, text } });
  },
});

/** A right's name as GitHub writes it ("read:org"); nothing else is kept or asked for. */
export const RIGHT = /^[a-z][a-z_:]{0,40}$/;

/** The rights GitHub's answer says the token has; none when it does not say. */
const rightsIn = operation({
  label: "paseo.github.rights.in",
  run: (_, { input }: { input: string }) =>
    (/^x-oauth-scopes:(.*)$/im.exec(input)?.[1] ?? "")
      .split(",")
      .map((one) => one.trim())
      .filter((one) => RIGHT.test(one)),
});

// GitHub-Authentication-Token-Expiration uses UTC or a signed offset. Keep only a validated instant.
const expiry = z.pipe(
  z.pipe(
    z.string(),
    z.transform((at) =>
      at
        .trim()
        .replace(" ", "T")
        .replace(/ ?utc$/i, "Z")
        .replace(/ ?([+-]\d{2})(\d{2})$/, "$1:$2"),
    ),
  ),
  z.pipe(
    z.iso.datetime({ offset: true }),
    z.transform((at) => Date.parse(at)),
  ),
);

/** What gh's answer to "who am I" says of the login asked for: headers, an empty line, its name. */
const wordOf = operation({
  label: "paseo.github.word",
  depends: { rightsIn },
  run: ({ rightsIn }, { input }: { input: { name: string; code: number; out: string } }): Said => {
    const { name, code, out } = input;
    if (/\bHTTP 401\b/.test(out)) return { name, works: false };

    const said = (out.trim().split("\n").at(-1) ?? "").toLowerCase();
    if (code !== 0 || !/^[a-z\d-]+$/.test(said)) return { name, works: null };

    // the token of another login: this one is not signed in here
    if (said !== name.toLowerCase()) return { name, works: false };

    const rights = rightsIn.run({ input: out });
    const stamp = /^github-authentication-token-expiration:(.+)$/im.exec(out)?.[1];
    const expires = expiry.safeParse(stamp).data;
    return { name, works: true, expires, ...(rights.length ? { rights } : {}) };
  },
});

/** This server's logins, each asked with its own token. The token is in no operation's input or answer. */
const homeCheck = operation({
  label: "paseo.github.home",
  depends: { cli, env: daemonEnv, githubLogins, wordOf },
  run: async ({ cli, env, githubLogins, wordOf }): Promise<Said[]> => {
    const names = await githubLogins.run();
    if (!names.length) return [];

    const gh = await cli.where("gh");
    // where gh keeps its logins, and what reaches the system's keyring
    const own = Object.fromEntries(
      ["GH_CONFIG_DIR", "XDG_CONFIG_HOME", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"].flatMap(
        (key) => (env[key] ? [[key, env[key]]] : []),
      ),
    );
    const ask = async (login: string): Promise<Said> => {
      const name = login.slice(1);
      const kept = await cli.exec(
        gh,
        ["auth", "token", "--hostname", "github.com", "--user", name],
        own,
      );
      const token = kept.out.trim();
      if (kept.code !== 0 || !/^\S+$/.test(token)) return { name, works: null };

      const said = await cli.exec(
        gh,
        ["api", "--include", "--hostname", "github.com", "user", "--jq", ".login"],
        { ...own, GH_TOKEN: token },
      );
      return wordOf.run({ input: { name, ...said } });
    };
    return Promise.all(names.map(ask));
  },
});

/**
 * This machine's gh folder, so no other can be taken for it: the machine's id since it started, and the folder's disk
 * and number on it. "" when it cannot be told.
 */
export const ownMark = operation({
  label: "paseo.github.mark",
  depends: { fs: fsModule, githubFolder, env: daemonEnv },
  run: async ({ fs, githubFolder, env }) => {
    const mark = async (at: string) => {
      const { dev, ino } = await fs.stat(at, { bigint: true });
      return `${dev}:${ino}`;
    };
    try {
      const boot = await fs.readFile("/proc/sys/kernel/random/boot_id", "utf8");
      // with no login yet there is no folder: the home folder tells the machine and its user
      const at = await mark(githubFolder.run()).catch(
        async () => "home:" + (await mark(env.HOME ?? "")),
      );
      return boot.trim() + " " + at;
    } catch {
      return "";
    }
  },
});

// The same on a linked machine, in one short terminal there. It prints one word for each login, never what gh said.
// A second Paseo on this machine finds this server's own gh folder (ownMark): it has no logins of its own, asks nothing.
// The names are read as gh writes its hosts.yml: the keys under "users", and the "user" of older ones.
export const names = [
  '/^[^ #]/ { on = ($1 ~ /^"?github\\.com"?:$/); step = 0; users = 0; next }',
  "!on || !NF { next }",
  '{ match($0, /^ */); deep = RLENGTH; key = $1; sub(/:$/, "", key) }',
  "!step { step = deep }",
  'deep == step { users = (key == "users"); under = 0; key = (key == "user") ? $2 : "" }',
  "deep > step { if (!users) next; if (!under) under = deep; if (deep != under) next }",
  '{ gsub(/["\\047]/, "", key) }',
  "key ~ /^[A-Za-z0-9][A-Za-z0-9-]*$/ && length(key) < 40 && !seen[tolower(key)]++ { print key }",
].join("\n");

/** In a machine's shell: d, gh's folder there; m, that folder's mark, as ownMark writes it. */
export const GH_PLACE = [
  'd=$GH_CONFIG_DIR; [ -n "$d" ] || { d=$XDG_CONFIG_HOME; [ -n "$d" ] || d=$HOME/.config; d=$d/gh; }',
  'm="$(cat /proc/sys/kernel/random/boot_id 2>/dev/null) $(stat -Lc %d:%i "$d" 2>/dev/null || stat -Lc home:%d:%i "$HOME")"',
].join("\n");

const script = [
  GH_PLACE,
  'echo "GH_AT $m"',
  '[ -n "$2" ] && [ "$m" = "$2" ] || for n in $(awk "$1" "$d/hosts.yml" 2>/dev/null); do (',
  "  w=UNKNOWN",
  '  t=$(gh auth token --hostname github.com --user "$n" 2>/dev/null)',
  '  if [ -n "$t" ]; then',
  "    s=$(GH_TOKEN=$t gh api --include --hostname github.com user --jq .login 2>&1); c=$?",
  '    s=$(printf %s "$s" | tr -d "\\r" | tr A-Z a-z); l=$(printf %s "$n" | tr A-Z a-z)',
  // its headers come before the name: a refusal is read in all of it, the name in its last line
  '    case "$s" in *"http 401"*) a="http 401";; *) a=$(printf %s "$s" | tail -n 1);; esac',
  '    case "$c:$a" in "0:$l") w=WORKS;; *"http 401"*) w=REFUSED;; 0:|0:*[!a-z0-9-]*) ;; 0:*) w=REFUSED;; esac',
  "  fi",
  '  [ "$w" = WORKS ] && for r in $(printf %s "$s" | sed -n "s/^x-oauth-scopes://p" | tr , " "); do echo "GH_R $n $r"; done',
  // Only the date may reach terminal output, never an arbitrary header value.
  '  e=$(printf %s "$s" | sed -nE "s/^github-authentication-token-expiration:[[:blank:]]*([0-9]{4}-[0-9]{2}-[0-9]{2}) ([0-9]{2}:[0-9]{2}:[0-9]{2}) (utc|[+-]([01][0-9]|2[0-3])[0-5][0-9])$/\\\\1T\\\\2\\\\3/p")',
  '  echo "GH $n $w${e:+ $e}"',
  ") & done; wait; echo GH_END; sleep 15",
].join("\n");

/** Runs a script ($1) with the rest as its arguments, and nothing of the daemon's env that is a token. */
export const clean =
  'exec env -i HOME="$HOME" PATH="$PATH" SHELL="$SHELL" LANG=C.UTF-8 GH_CONFIG_DIR="$GH_CONFIG_DIR" ' +
  'XDG_CONFIG_HOME="$XDG_CONFIG_HOME" XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" ' +
  'DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" /bin/sh -c "$@"';

const screenSaid = z.object({ lines: z.array(z.string()) });

/** What a linked machine's terminal said: each login with its rights, and its gh folder's mark. */
const farSaid = operation({
  label: "paseo.github.far.said",
  run: (_, { input: lines }: { input: readonly string[] }) => {
    const rights = (name: string) =>
      lines.flatMap((line) => {
        const [, of, right = ""] = /^GH_R (\S+) (\S+)$/.exec(line) ?? [];
        return of === name && RIGHT.test(right) ? [right] : [];
      });

    const said = lines.flatMap((line): Said[] => {
      const [, name, word, end] =
        /^GH ([a-z\d-]+) (WORKS|REFUSED|UNKNOWN)(?: (\S+))?$/i.exec(line) ?? [];
      if (!name) return [];

      const has = rights(name);
      return [
        {
          name,
          expires: word === "WORKS" ? expiry.safeParse(end).data : undefined,
          works: word === "UNKNOWN" ? null : word === "WORKS",
          ...(has.length ? { rights: has } : {}),
        },
      ];
    });
    const mark = lines.map((line) => /^GH_AT (.+)$/.exec(line)?.[1] ?? "").find(Boolean) ?? "";
    return { said, mark };
  },
});

/** A linked machine's logins; null when its terminal never came to an end. */
const farCheck = operation({
  label: "paseo.github.far",
  depends: { link, loginTerminal, ownMark, farSaid },
  run: async (
    { link, loginTerminal, ownMark, farSaid },
    { input: server, clock }: { input: string; clock: { sleep: (ms: number) => Promise<void> } },
  ): Promise<{ said: Said[]; mark: string } | null> => {
    const args = ["-c", clean, "check", script, "check", names, await ownMark.run()];
    const { id } = await loginTerminal(server, "Check GitHub logins", args);
    try {
      for (let attempt = 0; attempt < 25; attempt++) {
        await clock.sleep(400);
        const screen = screenSaid.parse(
          await link.call("captureTerminal", [id, { stripAnsi: true }], server),
        );
        const lines = screen.lines.map((line) => line.trim());
        if (!lines.includes("GH_END")) continue;

        return farSaid.run({ input: lines });
      }
      return null;
    } finally {
      await link.call("killTerminal", [id], server).catch(() => undefined);
    }
  },
});

/** Keeps what a machine said: a login it cannot tell of now keeps its last word and time; one it has not is gone. */
const keepSaid = operation({
  label: "paseo.github.keep",
  depends: { live: githubLive },
  run: (
    { live },
    {
      input: { server, name, tried, said, mark },
    }: {
      input: {
        server: string;
        name: string;
        tried: string;
        said: Said[] | null;
        mark?: string | undefined;
      };
    },
  ) => {
    const was = live.machines.get(server)?.logins ?? [];
    const before = new Map(was.map((one) => [one.name.toLowerCase(), one]));
    const logins = said?.map((one) =>
      one.works === null
        ? (before.get(one.name.toLowerCase()) ?? { ...one, at: "" })
        : { ...one, at: tried },
    );
    live.machines.set(server, {
      server,
      name,
      tried,
      logins: logins ?? was,
      silent: !said,
      mark: said ? mark : live.machines.get(server)?.mark,
    });
    for (const tell of live.heard) tell();
  },
});

/** Asks one machine, and keeps its answer, or that it gave none in its time. */
const askOne = operation({
  label: "paseo.github.ask",
  depends: { live: githubLive, homeCheck, farCheck, keepSaid },
  run: async (
    { live, homeCheck, farCheck, keepSaid },
    {
      input: { server, name },
      clock,
    }: {
      input: { server: string; name: string };
      clock: {
        sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
        currentTimeMillis: () => number;
      };
    },
  ) => {
    const answered = new AbortController();
    const turn = live.turns.get(server);
    const asked = server
      ? farCheck.run({ input: server })
      : homeCheck.run().then((said) => ({ said, mark: undefined }));
    const got = await Promise.race([
      asked.catch(() => null),
      clock.sleep(FAR_MS, answered.signal).then(
        () => null,
        () => null,
      ),
    ]);
    answered.abort();

    // a login came or went meanwhile: it is asked again at the next look
    if (live.turns.get(server) !== turn) return;

    const tried = new Date(clock.currentTimeMillis()).toISOString();
    keepSaid.run({
      input: { server, name, tried, said: got?.said ?? null, mark: got?.mark || undefined },
    });
  },
});

/**
 * A login that Mission just signed in on a machine, or out: it shows at once, for all who look, and that machine is
 * asked again at the next look. A check that began before it keeps nothing.
 */
export const githubChanged = operation({
  label: "paseo.github.changed",
  depends: { live: githubLive, keptWrite },
  run: async (
    { live, keptWrite },
    {
      input: { server, serverName, login, there },
      clock,
    }: {
      input: { server: string; serverName: string; login: string; there: boolean };
      clock: { currentTimeMillis: () => number };
    },
  ) => {
    live.turns.set(server, (live.turns.get(server) ?? 0) + 1);

    const was = live.machines.get(server) ?? {
      server,
      name: serverName,
      silent: false,
      logins: [],
    };
    const others = was.logins.filter((one) => one.name.toLowerCase() !== login.toLowerCase());
    const at = new Date(clock.currentTimeMillis()).toISOString();
    const now = there ? [...others, { name: login, works: true, at }] : others;

    live.machines.set(server, { ...was, tried: "", logins: now });
    for (const tell of live.heard) tell();
    await keptWrite.run();
  },
});

/** The rights a login had on a machine when GitHub last took it; none when that was never read. */
export const rightsOf = operation({
  label: "paseo.github.rights",
  depends: { live: githubLive, keptOnce },
  run: async ({ live, keptOnce }, { input }: { input: { server: string; login: string } }) => {
    await keptOnce.run();
    const { server, login } = input;
    const kept = live.machines.get(server)?.logins;
    return kept?.find((one) => one.name.toLowerCase() === login.toLowerCase())?.rights ?? [];
  },
});

/** A server taken off, or turned off, is no machine any more; one that is not online keeps its last word. */
const pruneGone = operation({
  label: "paseo.github.prune",
  depends: { live: githubLive },
  run: ({ live }, { input: directory }: { input: unknown }) => {
    const listed = directorySaid.safeParse(directory);
    if (!listed.success) return;

    const on = new Map(
      listed.data.hosts.filter((one) => one.enabled).map((one) => [one.serverId, one.status]),
    );
    for (const [server, one] of live.machines) {
      if (!server) continue;
      if (!on.has(server)) live.machines.delete(server);
      // asked as soon as it is back
      else if (on.get(server) !== "online") {
        live.machines.set(server, { ...one, silent: true, tried: "" });
      }
    }
  },
});

/** The machines to ask now: each whose last answer is old, or all of them (fresh). */
const dueNow = operation({
  label: "paseo.github.due",
  depends: { live: githubLive, targetsOf },
  run: (
    { live, targetsOf },
    {
      input: { directory, fresh },
      clock,
    }: {
      input: { directory: unknown; fresh: boolean };
      clock: { currentTimeMillis: () => number };
    },
  ) => {
    const now = clock.currentTimeMillis();
    return targetsOf.run({ input: directory }).flatMap(({ server = "", name }) => {
      const was = live.machines.get(server) ?? { tried: "", name };
      const holds = Math.abs(now - Date.parse(was.tried)) < GAP_MS;
      // with no list of the servers this one keeps the name it had
      return holds && !fresh ? [] : [{ server, name: directory ? name : was.name }];
    });
  },
});

/** Asks every machine that is due, together. */
const checkAll = operation({
  label: "paseo.github.check",
  depends: { live: githubLive, link, dueNow, pruneGone, askOne, keptWrite },
  run: async (
    { live, link, dueNow, pruneGone, askOne, keptWrite },
    { input: { fresh } }: { input: { fresh: boolean } },
  ) => {
    const directory = await link.call("listHosts", []).catch(() => null);
    pruneGone.run({ input: directory });

    const due = dueNow.run({ input: { directory, fresh } });
    for (const tell of live.heard) tell();
    await Promise.all(due.map((one) => askOne.run({ input: one })));

    if (due.length) await keptWrite.run();
  },
});

/** Runs a check for the server, not for the one who asked first: it goes on when that one leaves. */
const checkRunner = resource({
  label: "paseo.github.runner",
  depends: { live: githubLive, checkAll },
  factory:
    ({ live, checkAll }) =>
    (fresh: boolean) => {
      const now = live.check.now;
      if (now && (now.fresh || !fresh)) return now.over;

      const over = checkAll.run({ input: { fresh } }).then(
        () => undefined,
        () => undefined,
      );
      const mine = { fresh, over };
      live.check.now = mine;
      void over.then(() => live.check.now === mine && delete live.check.now);
      return over;
    },
});

/** This server's logins by name, before any check of them: a new one shows at once, not known yet. */
const homeNames = operation({
  label: "paseo.github.names",
  depends: { live: githubLive, githubLogins },
  run: async ({ live, githubLogins }) => {
    const names = await githubLogins.run();
    const was = live.machines.get("");
    const before = new Map(was?.logins.map((one) => [one.name.toLowerCase(), one]));
    const logins = names.map((login) => {
      const name = login.slice(1);
      return before.get(name.toLowerCase()) ?? { name, works: null, at: "" };
    });

    const home = { server: "", name: "This server", tried: "", silent: false, ...was, logins };
    const linked = [...live.machines].filter(([server]) => server);
    live.machines.clear();
    for (const [server, one] of [["", home] as const, ...linked]) live.machines.set(server, one);
  },
});

/** Each machine once: of two Paseos of one machine (by its mark) the one that answers, else the first. */
const machinesApart = operation({
  label: "paseo.github.apart",
  depends: { live: githubLive },
  run: ({ live }) => {
    const all = [...live.machines.values()];
    return all.filter(
      (one) =>
        !one.mark ||
        one ===
          (all.find((other) => other.mark === one.mark && !other.silent) ??
            all.find((other) => other.mark === one.mark)),
    );
  },
});

/** Each login once, with its machines, as they are known now. */
const githubNow = operation({
  label: "paseo.github.list",
  depends: { machinesApart, live: githubLive },
  run: (
    { machinesApart, live },
    { clock }: { clock: { currentTimeMillis: () => number } },
  ): GithubLogin[] => {
    const rows = new Map<string, GithubLogin>();
    const now = clock.currentTimeMillis();
    for (const { server, name: serverName, silent, logins } of machinesApart.run()) {
      for (const login of logins) {
        const { name } = login;
        const { works, at, expires } = live.latest(server, name) ?? login;
        if (silent && !(now - Date.parse(at) < KEPT_MS)) continue;

        const place: GithubPlace = { server, serverName, works, at, expires };
        const row = rows.get(name.toLowerCase()) ?? { name: "@" + name, places: [] };
        row.places.push(silent ? { ...place, silent } : place);
        rows.set(name.toLowerCase(), row);
      }
    }
    return [...rows.values()];
  },
});

/** The GitHub logins as they come: at once as they were, then after each machine's answer, until all are asked. */
export const githubFollow = operation({
  label: "paseo.accounts.github",
  input: paseoApi["accounts.github"].input,
  depends: { live: githubLive, keptOnce, homeNames, githubNow, start: checkRunner, channel },
  run: async ({ live, keptOnce, homeNames, githubNow, start, channel }, { input }) => {
    await keptOnce.run();
    await homeNames.run();

    const tell = () => {
      if (!channel.closed.aborted) channel.send({ logins: githubNow.run() });
    };
    tell();
    live.heard.add(tell);
    try {
      await start(input.fresh === true);
    } finally {
      live.heard.delete(tell);
    }
  },
});
