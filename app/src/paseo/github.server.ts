import { channel, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { directorySaid, targetsOf } from "./account-book.server";
import { link } from "./bridge.server";
import { paseoApi } from "./contract";
import type { GithubLogin, GithubPlace } from "./github-contract";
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

const loginKept = z.object({ name: z.string(), works: z.nullable(z.boolean()), at: z.string() });

const machineKept = z.object({
  server: z.string(),
  name: z.string(),
  /** when it was last asked, answered or not; "": it is asked at the next look */
  tried: z.string(),
  logins: z.array(loginKept),
});

const githubFile = z.object({ machines: z.array(machineKept) });

type Machine = z.infer<typeof machineKept> & { silent: boolean };

/** What a machine says of one login; null: not known (GitHub out of reach, no gh, no token to ask with). */
type Said = { name: string; works: boolean | null };

/** What each machine said last, for all who look. This server is "", and comes first. */
export const githubLive = resource({
  label: "paseo.github.live",
  factory: () => {
    const machines = new Map<string, Machine>();
    const heard = new Set<() => void>();
    const loading: { now?: Promise<void> } = {};
    const check: { now?: { fresh: boolean; over: Promise<void> } } = {};
    return { machines, heard, loading, check };
  },
});

const FILE = "github-logins.json";

/** What the machines said before this start, once, for the first who looks. */
const keptOnce = operation({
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

/** What gh's answer to "who am I" says of the login asked for. */
const wordOf = operation({
  label: "paseo.github.word",
  run: (_, { input }: { input: { name: string; code: number; out: string } }) => {
    if (/\bHTTP 401\b/.test(input.out)) return false;

    const said = input.out.trim().toLowerCase();
    // the token of another login: this one is not signed in here
    return input.code === 0 && /^[a-z\d-]+$/.test(said) ? said === input.name.toLowerCase() : null;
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
        ["api", "--hostname", "github.com", "user", "--jq", ".login"],
        { ...own, GH_TOKEN: token },
      );
      return { name, works: wordOf.run({ input: { name, ...said } }) };
    };
    return Promise.all(names.map(ask));
  },
});

/**
 * This machine's gh folder, so no other can be taken for it: the machine's id since it started, and the folder's disk
 * and number on it. "" when it cannot be told.
 */
const ownMark = operation({
  label: "paseo.github.mark",
  depends: { fs: fsModule, githubFolder },
  run: async ({ fs, githubFolder }) => {
    try {
      const boot = await fs.readFile("/proc/sys/kernel/random/boot_id", "utf8");
      const at = await fs.stat(githubFolder.run(), { bigint: true });
      return `${boot.trim()} ${at.dev}:${at.ino}`;
    } catch {
      return "";
    }
  },
});

// The same on a linked machine, in one short terminal there. It prints one word for each login, never what gh said.
// A second Paseo on this machine finds this server's own gh folder (ownMark): it has no logins of its own, asks nothing.
// The names are read as gh writes its hosts.yml: the keys under "users", and the "user" of older ones.
const names = [
  '/^[^ #]/ { on = ($1 ~ /^"?github\\.com"?:$/); step = 0; users = 0; next }',
  "!on || !NF { next }",
  '{ match($0, /^ */); deep = RLENGTH; key = $1; sub(/:$/, "", key) }',
  "!step { step = deep }",
  'deep == step { users = (key == "users"); under = 0; key = (key == "user") ? $2 : "" }',
  "deep > step { if (!users) next; if (!under) under = deep; if (deep != under) next }",
  '{ gsub(/["\\047]/, "", key) }',
  "key ~ /^[A-Za-z0-9][A-Za-z0-9-]*$/ && length(key) < 40 && !seen[tolower(key)]++ { print key }",
].join("\n");

const script = [
  'd=$GH_CONFIG_DIR; [ -n "$d" ] || { d=$XDG_CONFIG_HOME; [ -n "$d" ] || d=$HOME/.config; d=$d/gh; }',
  'm="$(cat /proc/sys/kernel/random/boot_id 2>/dev/null) $(stat -Lc %d:%i "$d" 2>/dev/null)"',
  '[ -n "$2" ] && [ "$m" = "$2" ] || for n in $(awk "$1" "$d/hosts.yml" 2>/dev/null); do (',
  "  w=UNKNOWN",
  '  t=$(gh auth token --hostname github.com --user "$n" 2>/dev/null)',
  '  if [ -n "$t" ]; then',
  "    a=$(GH_TOKEN=$t gh api --hostname github.com user --jq .login 2>&1); c=$?",
  '    a=$(printf %s "$a" | tr A-Z a-z); l=$(printf %s "$n" | tr A-Z a-z)',
  '    case "$c:$a" in "0:$l") w=WORKS;; *"http 401"*) w=REFUSED;; 0:|0:*[!a-z0-9-]*) ;; 0:*) w=REFUSED;; esac',
  "  fi",
  '  echo "GH $n $w"',
  ") & done; wait; echo GH_END; sleep 15",
].join("\n");

const clean =
  'exec env -i HOME="$HOME" PATH="$PATH" LANG=C.UTF-8 GH_CONFIG_DIR="$GH_CONFIG_DIR" ' +
  'XDG_CONFIG_HOME="$XDG_CONFIG_HOME" XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" ' +
  'DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" /bin/sh -c "$1" check "$2" "$3"';

const screenSaid = z.object({ lines: z.array(z.string()) });

/** A linked machine's logins; null when its terminal never came to an end. */
const farCheck = operation({
  label: "paseo.github.far",
  depends: { link, loginTerminal, ownMark },
  run: async (
    { link, loginTerminal, ownMark },
    { input: server, clock }: { input: string; clock: { sleep: (ms: number) => Promise<void> } },
  ): Promise<Said[] | null> => {
    const args = ["-c", clean, "check", script, names, await ownMark.run()];
    const { id } = await loginTerminal(server, "Check GitHub logins", args);
    try {
      for (let attempt = 0; attempt < 25; attempt++) {
        await clock.sleep(400);
        const screen = screenSaid.parse(
          await link.call("captureTerminal", [id, { stripAnsi: true }], server),
        );
        const lines = screen.lines.map((line) => line.trim());
        if (!lines.includes("GH_END")) continue;

        return lines.flatMap((line) => {
          const [, name, word] = /^GH ([a-z\d-]+) (WORKS|REFUSED|UNKNOWN)$/i.exec(line) ?? [];
          return name ? [{ name, works: word === "UNKNOWN" ? null : word === "WORKS" }] : [];
        });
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
      input: { server, name, tried, said },
    }: { input: { server: string; name: string; tried: string; said: Said[] | null } },
  ) => {
    const was = live.machines.get(server)?.logins ?? [];
    const before = new Map(was.map((one) => [one.name.toLowerCase(), one]));
    const logins = said?.map((one) =>
      one.works === null
        ? (before.get(one.name.toLowerCase()) ?? { ...one, at: "" })
        : { ...one, at: tried },
    );
    live.machines.set(server, { server, name, tried, logins: logins ?? was, silent: !said });
    for (const tell of live.heard) tell();
  },
});

/** Asks one machine, and keeps its answer, or that it gave none in its time. */
const askOne = operation({
  label: "paseo.github.ask",
  depends: { homeCheck, farCheck, keepSaid },
  run: async (
    { homeCheck, farCheck, keepSaid },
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
    const asked = server ? farCheck.run({ input: server }) : homeCheck.run();
    const said = await Promise.race([
      asked.catch(() => null),
      clock.sleep(FAR_MS, answered.signal).then(
        () => null,
        () => null,
      ),
    ]);
    answered.abort();

    const tried = new Date(clock.currentTimeMillis()).toISOString();
    keepSaid.run({ input: { server, name, tried, said } });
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

/** Each login once, with its machines, as they are known now. */
const githubNow = operation({
  label: "paseo.github.list",
  depends: { live: githubLive },
  run: ({ live }, { clock }: { clock: { currentTimeMillis: () => number } }): GithubLogin[] => {
    const rows = new Map<string, GithubLogin>();
    const now = clock.currentTimeMillis();
    for (const { server, name: serverName, silent, logins } of live.machines.values()) {
      for (const { name, works, at } of logins) {
        if (silent && !(now - Date.parse(at) < KEPT_MS)) continue;

        const place: GithubPlace = { server, serverName, works, at };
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
