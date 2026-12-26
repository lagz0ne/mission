import { channel, operation, type Operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { configOf, whereOf } from "@/board/page.server";

import { directorySaid, targetsOf } from "./account-book.server";
import { link } from "./bridge.server";
import { paseoApi } from "./contract";
import { hostEntries, hostNames } from "./far-names.server";
import type {
  githubRemoveAsk,
  GithubJob,
  GithubMachine,
  GithubRemove,
  GithubRemoved,
  GithubSignIn,
  GithubStarted,
  GithubUses,
} from "./github-contract";
import {
  clean,
  GH_PLACE,
  githubChanged,
  names,
  ownMark,
  githubLive,
  keptOnce,
  rightsOf,
} from "./github.server";
import { loginTerminal } from "./login-terminal.server";
import { githubFolder } from "./one-identity.server";

// What a tap on a GitHub login does (the human, 12-26: "build it as drawn, and warn when a mission works with the
// login"): sign in, sign in again, sign out, and who pushes with it. Each runs as one short script in the sign-in
// terminal of its machine, this server's too, so it comes to its end there when the app or the link goes. gh moves the
// login Git pushes as by itself, at a sign-in and at a sign-out: the same script puts it back. No script prints a token.

type Clock = { sleep: (ms: number) => Promise<void>; currentTimeMillis: () => number };

/** What a machine has to answer in: a terminal there, and its script. */
const ANSWER_MS = 20_000;

/** GitHub's code lives 15 minutes. */
const CODE_MS = 15 * 60_000;

/** How long a job that is over can still be asked for. */
const HELD_MS = 10 * 60_000;

/** The login gh uses for github.com, from its hosts.yml. */
const active = [
  '/^[^ #]/ { on = ($1 ~ /^"?github\\.com"?:$/); step = 0; next }',
  "!on || !NF { next }",
  "{ match($0, /^ */); deep = RLENGTH }",
  "!step { step = deep }",
  'deep == step && $1 == "user:" { gsub(/["\\047]/, "", $2); if ($2 ~ /^[A-Za-z0-9-]+$/) print $2; exit }',
].join("\n");

// $1 and $2: the two awk texts; $3: this server's mark, for a linked one; $4: gh's folder, when the app knows it
const head = [
  // gh as the user's login shell finds it
  "if ! command -v gh >/dev/null 2>&1; then",
  '  p=$("${SHELL:-/bin/sh}" -lc \'printf "\\n%s\\n" "$PATH"\' 2>/dev/null | tail -n 1); case $p in /*) PATH=$p;; esac',
  "fi",
  '[ -n "$4" ] && GH_CONFIG_DIR=$4',
  GH_PLACE,
  "export GH_CONFIG_DIR=$d",
  'all() { awk "$names" "$d/hosts.yml" 2>/dev/null; }',
  'now() { awk "$active" "$d/hosts.yml" 2>/dev/null; }',
  'low() { printf %s "$1" | tr A-Z a-z; }',
  'same() { [ "$(low "$1")" = "$(low "$2")" ]; }',
  "end() { trap '' HUP TERM INT; echo \"GH_DONE $*\"; sleep 15; exit; }",
  'use() { gh auth switch --hostname github.com --user "$1" >/dev/null 2>&1; }',
  "names=$1; active=$2; here=$3; shift 4",
  '[ -n "$here" ] && [ "$m" = "$here" ] && end same',
].join("\n");

/** Git pushes over https through gh, with no login or password of its own in the address. */
const uses = [
  head,
  'echo "GH_AT $m"; a=$(now); echo "GH_USER $a"',
  'for n in $(all); do echo "GH_LOGIN $n"; done',
  "pushes() {",
  '  u=$(git -C "$1" remote get-url --push origin 2>/dev/null)',
  "  case $u in https://github.com/*) w=;; https://*@github.com/*) w=${u#https://}; w=${w%%@*};; *) return 1;; esac",
  '  case $(git -C "$1" config --get-urlmatch credential.helper https://github.com) in *"gh auth git-credential"*) ;; *) return 1;; esac',
  '  [ -n "$w" ] || w=$(git -C "$1" config --get-urlmatch credential.username https://github.com)',
  '  [ -z "$w" ] || same "$w" "$a"',
  "}",
  'i=0; for p in "$@"; do [ -n "$a" ] && pushes "$p" && echo "GH_P $i"; i=$((i+1)); done',
  "end 0",
].join("\n");

/** $1: the rights to ask for beside gh's own, with commas; "" for none. */
const signIn = [
  head,
  "command -v gh >/dev/null 2>&1 || end none",
  "gh auth switch --help >/dev/null 2>&1 || end old",
  "was=$(now)",
  'back() { trap \'\' HUP TERM INT; [ -z "$was" ] || same "$(now)" "$was" || use "$was"; }',
  "trap 'back; exit' HUP TERM INT",
  'p=$(gh config get git_protocol --host github.com 2>/dev/null); [ "$p" = ssh ] || p=https',
  'gh auth login --hostname github.com --git-protocol "$p" --web --skip-ssh-key ${1:+--scopes "$1"} </dev/null; c=$?',
  'new=$(now); back; end "$c" "$new" "$(now)"',
].join("\n");

/** $1: the login; $2: who Git pushes as after it; $3: "alone" when the human knows that nobody is left. */
const signOut = [
  head,
  "command -v gh >/dev/null 2>&1 || end none",
  'n=$(all | grep -ixF -- "$1") || end out "$(now)"',
  "first=$(now); was=$first",
  'if same "$first" "$n"; then',
  '  if all | grep -qivxF -- "$n"; then',
  '    [ -n "$2" ] || end ask',
  '    use "$2"; same "$(now)" "$2" || end noswitch "$(now)"',
  "    was=$2",
  "  else",
  '    [ "$3" = alone ] || end ask; was=',
  "  fi",
  "fi",
  "trap '' HUP TERM INT",
  'gh auth logout --hostname github.com --user "$n" >/dev/null 2>&1',
  'r=out; all | grep -qixF -- "$n" && { r=stays; was=$first; }',
  '[ -z "$was" ] || same "$(now)" "$was" || use "$was"',
  'end "$r" "$(now)"',
].join("\n");

const screenSaid = z.object({ lines: z.array(z.string()) });

type Asked = {
  server: string;
  title: string;
  script: string;
  args?: readonly string[];
  /** the last moment it may answer, read again each time */
  until: () => number;
  /** what the screen shows so far */
  see?: (lines: readonly string[]) => void;
  stop?: AbortSignal;
};

/** Runs a script on a machine; its lines with its word after "GH_DONE", or null when it gave none in its time. */
const machineShell = resource({
  label: "paseo.github.shell",
  depends: { link, loginTerminal, githubFolder, ownMark },
  factory: async ({ link, loginTerminal, githubFolder, ownMark }) => {
    const start = async ({ server, title, script, args = [] }: Asked) => {
      const place = server ? [await ownMark.run(), ""] : ["", githubFolder.run()];
      const told = [names, active, ...place, ...args];
      const { id } = await loginTerminal(server || undefined, title, [
        "-c",
        clean,
        "github",
        script,
        "github",
        ...told,
      ]);
      return id;
    };

    // a link that is lost for a moment: its terminal goes on, and is read when it is back
    const read = async (id: string, server: string | undefined) => {
      const screen = await link
        .call("captureTerminal", [id, { stripAnsi: true }], server)
        .then((said) => screenSaid.safeParse(said).data)
        .catch(() => undefined);
      return screen?.lines.map((line) => line.trim()) ?? [];
    };

    return async (asked: Asked, clock: Clock) => {
      const { until, see, stop } = asked;
      const server = asked.server || undefined;
      const id = await start(asked);
      try {
        while (!stop?.aborted && clock.currentTimeMillis() < until()) {
          await clock.sleep(400);
          const lines = await read(id, server);
          see?.(lines);

          const done = lines.find((line) => line.startsWith("GH_DONE "));
          if (done) return { lines, said: done.split(" ").slice(1) };
        }
        return null;
      } finally {
        await link.call("killTerminal", [id], server).catch(() => undefined);
      }
    };
  },
});

/** The same for a script that must be over in ANSWER_MS, its terminal made too; null too when the link is lost. */
const machineAnswer = operation({
  label: "paseo.github.answer",
  depends: { shell: machineShell },
  run: async ({ shell }, { input, clock }: { input: Omit<Asked, "until">; clock: Clock }) => {
    const last = clock.currentTimeMillis() + ANSWER_MS;
    return Promise.race([
      shell({ ...input, until: () => last }, clock).catch(() => null),
      clock.sleep(ANSWER_MS + 1000).then(() => null),
    ]);
  },
});

type Target = { server: string; name: string };

/** This server, and each linked one that is online. */
const targetsNow = operation({
  label: "paseo.github.targets",
  depends: { link, targetsOf },
  run: async ({ link, targetsOf }) => {
    const directory = await link.call("listHosts", []).catch(() => null);
    const targets = targetsOf
      .run({ input: directory })
      .map(({ server = "", name }) => ({ server, name }));
    return { targets, listed: directorySaid.safeParse(directory).data };
  },
});

const folders = z.object({ projects: z.catch(z.record(z.string(), z.unknown()), {}) });

/** Each project's folder on a machine, as Mission's config has it: [name, folder]. */
const foldersOf = operation({
  label: "paseo.github.folders",
  depends: { whereOf, configOf, hostEntries, hostNames },
  run: async (
    { whereOf, configOf, hostEntries, hostNames },
    { input: { server, name } }: Operation.Ctx<Target>,
  ) => {
    if (!server) return Object.entries(whereOf.run().projects);

    const words = await hostEntries.run();
    const rows = [{ label: name, serverId: server, online: true }];
    const [host] = hostNames.run({ input: { words, rows } });
    const hosts = z.record(z.string(), z.unknown()).safeParse(configOf.run().raw?.hosts);
    const read = folders.safeParse(hosts.success ? hosts.data[host?.name ?? ""] : undefined);
    return Object.entries(read.success ? read.data.projects : {}).flatMap(([project, dir]) =>
      typeof dir === "string" && dir.startsWith("/") ? [[project, dir] as const] : [],
    );
  },
});

type Read = { machine: GithubMachine; mark: string };

/** One machine as gh and Git use it now. */
const machineUses = operation({
  label: "paseo.github.uses.one",
  depends: { machineAnswer, foldersOf },
  run: async (
    { machineAnswer, foldersOf },
    { input: { server, name } }: { input: Target },
  ): Promise<Read | "same"> => {
    const one = { server, serverName: name, also: [], active: "", logins: [], pushes: [] };
    const projects = await foldersOf.run({ input: { server, name } });
    const args = projects.map(([, dir]) => dir);

    const got = await machineAnswer.run({
      input: { server, title: "Read GitHub logins", script: uses, args },
    });
    if (!got) return { machine: { ...one, state: "silent" }, mark: "" };
    if (got.said[0] === "same") return "same";

    const all = (word: string) =>
      got.lines.flatMap((line) =>
        line.startsWith(word + " ") ? [line.slice(word.length + 1)] : [],
      );
    const [mark = ""] = all("GH_AT");
    const [active = ""] = all("GH_USER");
    const pushes = all("GH_P").flatMap((at) => projects[Number(at)]?.[0] ?? []);
    return { mark, machine: { ...one, state: "read", active, logins: all("GH_LOGIN"), pushes } };
  },
});

/** The machines so far, each once: a second Paseo of one is a server of the first. */
const machinesOf = operation({
  label: "paseo.github.uses.machines",
  run: (
    _,
    { input }: { input: readonly { target: Target; read: Read | "same" | undefined }[] },
  ): GithubMachine[] => {
    const shown = new Map<string, GithubMachine>();
    const home = input[0]?.target.server ?? "";
    const mark = (at: number) => {
      const read = input[at]?.read;
      return typeof read === "object" && read.mark ? read.mark : "";
    };
    input.forEach(({ target, read }, at) => {
      const twin = input.findIndex((_, other) => mark(other) !== "" && mark(other) === mark(at));
      const first = read === "same" ? home : (input[twin]?.target.server ?? target.server);
      const known = shown.get(first);
      if (known && first !== target.server) {
        shown.set(first, { ...known, also: [...known.also, target.server] });
        return;
      }

      const { server, name: serverName } = target;
      const empty = { server, serverName, also: [], active: "", logins: [], pushes: [] };
      shown.set(server, typeof read === "object" ? read.machine : { ...empty, state: "reading" });
    });
    return [...shown.values()];
  },
});

/** Who pushes as whom on each machine, as each one answers. It asks nothing of GitHub. */
export const githubUses = operation({
  label: "paseo.accounts.github.uses",
  input: paseoApi["accounts.github.uses"].input,
  depends: { targetsNow, machineUses, machinesOf, channel },
  run: async ({ targetsNow, machineUses, machinesOf, channel }) => {
    const { targets, listed } = await targetsNow.run();
    const online = new Set(targets.map((one) => one.server));
    const unanswered =
      listed?.hosts.flatMap((host) =>
        host.enabled && !host.serverId ? [host.label || "Linked server"] : [],
      ) ?? [];
    const off = new Set<string>();
    const silent = new Map<string, GithubMachine>();
    listed?.hosts.forEach(({ serverId: server, enabled, label }) => {
      if (!server || server === listed.self?.serverId || online.has(server)) return;
      if (!enabled) {
        off.add(server);
        return;
      }
      silent.set(server, {
        server,
        serverName: label || "Linked server",
        state: "silent",
        also: [],
        active: "",
        logins: [],
        pushes: [],
      });
    });
    for (const server of silent.keys()) off.delete(server);

    const read = targets.map((target): { target: Target; read: Read | "same" | undefined } => ({
      target,
      read: undefined,
    }));

    const tell = (done: boolean) => {
      const frame: GithubUses = {
        machines: [...machinesOf.run({ input: read }), ...silent.values()],
        done,
        ...(off.size ? { off: [...off] } : {}),
        ...(unanswered.length ? { unanswered } : {}),
        ...(!listed || unanswered.length ? { incomplete: true } : {}),
      };
      if (!channel.closed.aborted) channel.send(frame);
    };
    tell(false);
    await Promise.all(
      read.map(async (one) => {
        one.read = await machineUses.run({ input: one.target });
        tell(false);
      }),
    );
    tell(true);
  },
});

type Held = { job: GithubJob; heard: Set<() => void>; stop: AbortController };

const jobOver = operation({
  label: "paseo.github.jobs.over",
  run: (_, { input }: { input: GithubJob }) =>
    input.kind === "remove" ? input.over : input.state === "done" || input.state === "failed",
});

/** The sign-ins and removes of this server, by id: they go on when the tab that asked goes. */
const githubJobs = resource({
  label: "paseo.github.jobs",
  depends: { jobOver },
  factory: ({ jobOver }) => {
    const all = new Map<string, Held>();
    const over = (job: GithubJob) => jobOver.run({ input: job });
    return {
      all,
      over,
      /** the job that runs on a machine now */
      on: (server: string) =>
        [...all.values()].find(
          ({ job }) =>
            !over(job) &&
            (job.kind === "remove"
              ? job.machines.some((one) => one.server === server)
              : job.server === server),
        )?.job,
      hold: (job: GithubJob) => {
        const held: Held = { job, heard: new Set(), stop: new AbortController() };
        all.set(job.id, held);
        return held;
      },
      tell: (held: Held, job: GithubJob) => {
        held.job = job;
        for (const tell of held.heard) tell();
      },
    };
  },
});

/** Why a sign-in or a sign-out did not happen, in the human's words. */
const whyOf = operation({
  label: "paseo.github.why",
  run: (_, { input: { word, name } }: { input: { word: string; name: string } }) =>
    ({
      none: "gh is not on " + name + ".",
      old: "gh on " + name + " is too old.",
      same: name + " is this server.",
      ask: "Git pushes as it on " + name + " now. Look again.",
      noswitch: "gh did not change the login Git pushes as.",
      stays: "gh did not sign it out.",
      late: "The code ran out.",
      silent: name + " did not answer.",
      stopped: "Stopped.",
    })[word] ?? "GitHub did not finish the sign-in.",
});

/** The rights a new sign-in asks for beside the three gh always does: the ones the login had. */
const rightsMore = operation({
  label: "paseo.github.sign.rights",
  depends: { rightsOf },
  run: async ({ rightsOf }, { input: { server, want } }: { input: GithubSignIn }) => {
    if (!want) return "";
    const had = await rightsOf.run({ input: { server, login: want } });
    return had.filter((one) => !["repo", "read:org", "gist"].includes(one)).join(",");
  },
});

/** How a sign-in ended: who signed in, or the word for why nobody did. */
const signEnd = operation({
  label: "paseo.github.sign.end",
  run: (
    _,
    { input }: { input: { said: string[] | undefined; none: string; late: boolean } },
  ): { login: string; active: string } | { word: string } => {
    const { said, none, late } = input;
    if (!said) return { word: none };

    const [word = "", login = "", active = ""] = said;
    if (word === "0" && login) return { login, active };
    return { word: late ? "late" : word };
  },
});

/** Runs a sign-in to its end: its code as soon as gh shows it, then who signed in. */
const signRun = operation({
  label: "paseo.github.sign.run",
  depends: { jobs: githubJobs, shell: machineShell, rightsMore, signEnd, whyOf, githubChanged },
  run: async (
    { jobs, shell, rightsMore, signEnd, whyOf, githubChanged },
    { input: first, clock }: { input: GithubSignIn; clock: Clock },
  ) => {
    const held = jobs.all.get(first.id);
    if (!held) return;

    const { kind, id, server, serverName, want } = first;
    const base = { kind, id, server, serverName, want };
    const rights = await rightsMore.run({ input: first });
    const began = clock.currentTimeMillis();
    let coded = 0;
    const got = await shell(
      {
        server,
        title: "Sign in to GitHub",
        script: signIn,
        args: [rights],
        until: () => (coded ? coded + CODE_MS : began + ANSWER_MS) + ANSWER_MS,
        see: (lines) => {
          const code = /one-time code: ([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(lines.join("\n"))?.[1];
          if (!code || coded) return;

          coded = clock.currentTimeMillis();
          jobs.tell(held, { ...base, state: "code", code, until: coded + CODE_MS });
        },
        stop: held.stop.signal,
      },
      clock,
    ).catch(() => null);

    const late = coded > 0 && clock.currentTimeMillis() >= coded + CODE_MS;
    const end = held.stop.signal.aborted
      ? { word: "stopped" }
      : signEnd.run({ input: { said: got?.said, none: coded ? "late" : "silent", late } });
    if ("word" in end) {
      const why = whyOf.run({ input: { word: end.word, name: serverName } });
      jobs.tell(held, { ...base, state: "failed", why });
      return;
    }

    await githubChanged.run({ input: { server, serverName, login: end.login, there: true } });
    jobs.tell(held, { ...base, state: "done", ...end });
  },
});

type RemoveOne = { login: string; one: GithubRemoved; next: string; alone: boolean };

/**
 * What a machine says of a login after a sign-out there: [out, or why not; as whom Git pushes]. With no word of the
 * script's end, what the machine has now says it, when it answers again.
 */
const outOf = operation({
  label: "paseo.github.remove.word",
  depends: { machineAnswer, machineUses },
  run: async (
    { machineAnswer, machineUses },
    { input: { login, one, next, alone } }: { input: RemoveOne },
  ): Promise<readonly [word: string, active: string]> => {
    const { server, serverName: name } = one;
    const got = await machineAnswer.run({
      input: {
        server,
        title: "Sign out of GitHub",
        script: signOut,
        args: [login, next, alone ? "alone" : ""],
      },
    });
    if (got) {
      const [word = "", active = ""] = got.said;
      return [word, active];
    }

    const read = await machineUses.run({ input: { server, name } });
    if (read === "same" || read.machine.state !== "read") return ["silent", ""];

    const { logins, active } = read.machine;
    const stays = logins.some((name) => name.toLowerCase() === login.toLowerCase());
    return [stays ? "stays" : "out", active];
  },
});

/** One machine of a remove: signs out there, and says as whom Git pushes after it. */
const removeOne = operation({
  label: "paseo.github.remove.one",
  depends: { outOf, whyOf, githubChanged },
  run: async (
    { outOf, whyOf, githubChanged },
    { input }: { input: RemoveOne },
  ): Promise<GithubRemoved> => {
    const { login, one } = input;
    const { server, serverName } = one;
    const [word, active] = await outOf.run({ input });
    if (word === "out") {
      await githubChanged.run({ input: { server, serverName, login, there: false } });
      return { ...one, state: "done", active, why: "" };
    }

    const why = whyOf.run({ input: { word, name: serverName } });
    const state = word === "silent" ? "unsure" : "failed";
    return { ...one, state, active: active || null, why };
  },
});

type RemoveAsk = z.infer<typeof githubRemoveAsk>;

/** Signs a login out of one machine after the other, so what is done and what is not is known at each moment. */
const removeRun = operation({
  label: "paseo.github.remove.run",
  depends: { jobs: githubJobs, removeOne },
  run: async (
    { jobs, removeOne },
    { input: { id, ask } }: { input: { id: string; ask: RemoveAsk } },
  ) => {
    const held = jobs.all.get(id);
    if (held?.job.kind !== "remove") return;

    let job: GithubRemove = held.job;
    const set = (at: number, one: GithubRemoved) => {
      job = { ...job, machines: job.machines.map((was, i) => (i === at ? one : was)) };
      jobs.tell(held, job);
    };
    for (const [at, { next = "", alone = false }] of ask.machines.entries()) {
      const one = job.machines[at];
      if (!one) continue;

      set(at, { ...one, state: "running" });
      set(at, await removeOne.run({ input: { login: ask.login, one, next, alone } }));
    }
    jobs.tell(held, { ...job, over: true });
  },
});

/** Runs a job for the server, not for the one who asked, and forgets it some time after its end. */
const jobRunner = resource({
  label: "paseo.github.jobs.runner",
  depends: { jobs: githubJobs, signRun, removeRun },
  factory: ({ jobs, signRun, removeRun }, { defer }) => {
    const timers = new Set<ReturnType<typeof setTimeout>>();
    defer(() => {
      for (const timer of timers) clearTimeout(timer);
      for (const held of jobs.all.values()) held.stop.abort();
    });

    const after = (id: string) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        jobs.all.delete(id);
      }, HELD_MS);
      timers.add(timer);
    };
    return {
      signIn: (first: GithubSignIn) => {
        jobs.hold(first);
        void signRun
          .run({ input: first })
          .catch(() => undefined)
          .then(() => after(first.id));
      },
      remove: (first: GithubRemove, ask: RemoveAsk) => {
        jobs.hold(first);
        void removeRun
          .run({ input: { id: first.id, ask } })
          .catch(() => undefined)
          .then(() => after(first.id));
      },
    };
  },
});

/** The job that a new one on this machine would meet: the same sign-in is taken up, any other one refuses it. */
const metOn = operation({
  label: "paseo.github.jobs.met",
  depends: { jobs: githubJobs },
  run: (
    { jobs },
    { input: { server, want } }: { input: { server: string; want?: string } },
  ): GithubStarted | undefined => {
    const busy = jobs.on(server);
    if (!busy) return undefined;
    if (busy.kind === "remove") return { kind: "refused", why: "A remove runs there now." };
    if (busy.want.toLowerCase() === want?.toLowerCase()) return { kind: "started", id: busy.id };

    return { kind: "refused", why: "Another sign-in runs there now.", busy: busy.id };
  },
});

/** One job on a machine at a time. The same sign-in asked for again, from another tab or after a reload, is that one. */
export const githubSign = operation({
  label: "paseo.accounts.github.signin",
  input: paseoApi["accounts.github.signin"].input,
  depends: { metOn, runner: jobRunner, targetsNow },
  run: async (
    { metOn, runner, targetsNow },
    { input: { server, login: want = "" }, random },
  ): Promise<GithubStarted> => {
    const target = (await targetsNow.run()).targets.find((one) => one.server === server);
    const met = metOn.run({ input: { server, want } });
    if (met) return met;
    if (!target) return { kind: "refused", why: "That server does not answer now." };

    const id = random.uuid();
    runner.signIn({ kind: "signin", id, server, serverName: target.name, want, state: "starting" });
    return { kind: "started", id };
  },
});

export const githubRemove = operation({
  label: "paseo.accounts.github.remove",
  input: paseoApi["accounts.github.remove"].input,
  depends: { metOn, runner: jobRunner, targetsNow, live: githubLive, keptOnce },
  run: async (
    { metOn, runner, targetsNow, live, keptOnce },
    { input: ask, random },
  ): Promise<GithubStarted> => {
    const targets = new Map((await targetsNow.run()).targets.map((one) => [one.server, one.name]));
    const names = ask.machines.map((one) => targets.get(one.server));
    if (names.some((name) => name === undefined)) {
      return { kind: "refused", why: "A server does not answer now. Look again." };
    }

    await keptOnce.run();
    if (
      ask.machines.some(({ server, next }) => next && live.latest(server, next)?.works === false)
    ) {
      return { kind: "refused", why: "Sign in again with the replacement login first." };
    }

    const met = ask.machines.map(({ server }) => metOn.run({ input: { server } })).find(Boolean);
    if (met) return met;

    const id = random.uuid();
    const machines = ask.machines.map(({ server }, at): GithubRemoved => ({
      server,
      serverName: names[at] ?? server,
      state: "waits",
      active: null,
      why: "",
    }));
    runner.remove({ kind: "remove", id, login: ask.login, machines, over: false }, ask);
    return { kind: "started", id };
  },
});

export const githubJob = operation({
  label: "paseo.accounts.github.job",
  input: paseoApi["accounts.github.job"].input,
  depends: { jobs: githubJobs, channel },
  run: async ({ jobs, channel }, { input: { id } }) => {
    const held = jobs.all.get(id);
    if (!held) {
      channel.send({ job: null });
      return;
    }

    await new Promise<void>((done) => {
      const tell = () => {
        if (!channel.closed.aborted) channel.send({ job: held.job });
        if (channel.closed.aborted || jobs.over(held.job)) {
          held.heard.delete(tell);
          done();
        }
      };
      held.heard.add(tell);
      channel.closed.addEventListener("abort", tell, { once: true });
      tell();
    });
  },
});

/** Ends a sign-in that waits: its script puts the login Git pushes as back, whatever GitHub said by then. */
export const githubStop = operation({
  label: "paseo.accounts.github.stop",
  input: paseoApi["accounts.github.stop"].input,
  depends: { jobs: githubJobs },
  run: async ({ jobs }, { input: { id } }) => {
    const held = jobs.all.get(id);
    if (held?.job.kind !== "signin" || jobs.over(held.job)) return { stopped: false };

    const over = new Promise<void>((done) => {
      const tell = () => {
        if (!jobs.over(held.job)) return;
        held.heard.delete(tell);
        done();
      };
      held.heard.add(tell);
    });
    held.stop.abort();
    await over;
    return { stopped: true };
  },
});
