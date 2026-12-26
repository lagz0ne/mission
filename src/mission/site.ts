// Where the doers of a mission work: this machine, or the host of its lead (mission/mediator-2 crew-far). The worktree code of
// doer-cmds.ts asks git, folders and Paseo only through it, so a doer on a linked host gets the checks of one at home.
import { type Operation, operation } from "@tinkered/core";

import { host, paseo } from "./deps.ts";
import { Die } from "./fail.ts";
import { worktreeGit } from "./lead-cmds.ts";
import type { PaseoPort, PortWorkspace } from "./types.ts";

export interface Site {
  /** the Paseo that has the workspaces and the doers there */
  P: PaseoPort;
  /** every workspace P lists, and whether it is on this site's machine: a path alone is on two. "unknown": its daemon does not say */
  spaces(): Promise<{ w: PortWorkspace; at: "here" | "away" | "unknown" }[]>;
  /** git -C dir <args>: stdout; null when git fails. A host that does not answer throws: that is no answer of git's */
  git(dir: string, args: string[]): Promise<string | null>;
  /** each folder with its links resolved; null for one that is not there */
  dirs(paths: readonly string[]): Promise<(string | null)[]>;
  close(): Promise<void>;
}

/** This machine, as every mission had it before. */
export const siteHere = operation({
  label: "site.here",
  depends: { host: host.required, paseo: paseo.required, git: worktreeGit },
  run: async (d, { input }: Operation.Ctx<{ P?: PaseoPort }>): Promise<Site> => {
    const h = d.host.get(), P = input.P ?? await d.paseo.get().open();
    // P lists the linked hosts' too. workspaceHost: "home", "" (another daemon of this machine), or a host's serverId
    const spaces: Site["spaces"] = async () => {
      const W = await P.workspaces("all"), on = await Promise.all(W.map((w) => (P.workspaceHost ? P.workspaceHost(w.id).catch(() => null) : "home")));
      return W.map((w, i) => ({ w, at: on[i] === null ? "unknown" : on[i] === "home" || on[i] === "" ? "here" : "away" }));
    };
    return { P, spaces, git: (dir, args) => d.git.run(dir, args), dirs: async (paths) => paths.map((p) => h.realpath(p)), close: async () => {} };
  },
});

const GIT = 'd=$1; shift; GIT_TERMINAL_PROMPT=0 git -C "$d" "$@" 2>/dev/null';
// one line for each folder, never an empty one: the terminal's reader drops those
const DIRS = 'for p; do if [ -d "$p" ]; then printf "at %s\\n" "$(cd "$p" && pwd -P)"; else echo none; fi; done';
/** How many folders one script asks for: a command line has an end. */
const MANY = 100;

/** The host of a far lead: git and folders by a terminal in the lead's workspace there, opened when it is first needed. */
export const siteOn = operation({
  label: "site.on",
  depends: { host: host.required },
  run: (d, { input: x }: Operation.Ctx<{ P: PaseoPort; serverId: string; name: string; cwd: string; workspaceId: string }>): Site => {
    const h = d.host.get();
    let term: ReturnType<NonNullable<typeof h.termOn>> | undefined;
    const cut = (why: unknown): Die => new Die(`host ${x.name} did not answer (${why instanceof Error ? why.message : String(why)}): what was made there stays. Run the same command again when it answers`);
    const run = async (script: string, args: string[]): Promise<{ code: number; out: string }> => {
      if (!h.termOn) throw new Die(`this command line cannot open a terminal on host ${x.name}`);
      try {
        const got = await (await (term ??= h.termOn(x.serverId, x.cwd, x.workspaceId))).run(script, args, "");
        if (got.code === null) throw new Error("the command there had no end");
        return { code: got.code, out: got.out };
      } catch (e) { throw cut(e); }
    };
    return {
      P: x.P,
      // that host's own daemon: it lists what is there
      spaces: async () => (await x.P.workspaces("all")).map((w) => ({ w, at: "here" })),
      git: async (dir, args) => { const r = await run(GIT, [dir, ...args]); return r.code === 0 ? r.out : null; },
      dirs: async (paths) => {
        const out: (string | null)[] = [];
        for (let i = 0; i < paths.length; i += MANY) {
          const part = paths.slice(i, i + MANY), r = await run(DIRS, part), lines = r.out.split("\n").filter((l) => l !== "");
          if (r.code !== 0 || lines.length !== part.length) throw cut("its folders do not read");
          out.push(...lines.map((l) => (l.startsWith("at ") ? l.slice(3) : null)));
        }
        return out;
      },
      close: async () => { await term?.then((t) => t.close()).catch(() => {}); },
    };
  },
});

/** The commits that a worktree made itself, by the log git keeps of its HEAD: a commit, an amend, a pick, a merge, a rebase or a pull that was no
 *  fast-forward. What it only checked out or moved to is not in there, whatever branch holds it. null: git cannot read that log. */
export const madeCommits = operation({
  label: "site.madeCommits",
  run: async (_, { input: { on, dir } }: Operation.Ctx<{ on: Site; dir: string }>): Promise<ReadonlySet<string> | null> => {
    const log = await on.git(dir, ["log", "-g", "--format=%H %gs", "HEAD", "--"]);
    return log === null ? null : new Set(log.split("\n").flatMap((l) => {
      const [, sha, what = ""] = /^([0-9a-f]{40,64}) (.*)$/.exec(l) ?? [];
      // the subject of a commit can end in these words too: "rebase (pick): x: fast-forward", "cherry-pick: x: fast-forward"
      const moved = /^(?:merge|pull)\b(?!.* \([a-z]+\): ).*: fast-forward$/i.test(what) || /^(?:cherry-pick|rebase)\b[^:]*: fast-forward$/.test(what)
        || /^(?:rebase|pull)\b[^:]*(?:\((?:start|finish|abort|reset)\)| finished)/.test(what) || /^am --abort\b/.test(what);
      return sha !== undefined && !moved && /^(?:commit|am|revert|cherry-pick|merge|rebase|pull)\b/.test(what) ? [sha] : [];
    }));
  },
});

/** How many commits a revision has that no other branch has, here or on a remote: a reviewer's own, on its branch br. head: its folder's
 *  HEAD has them too, so they are not lost. remote: false for a branch it did not get from Mission, whose copy on a remote is
 *  another's. null: git does not know the revision. */
export const ownCommits = operation({
  label: "site.ownCommits",
  run: async (_, { input: { on, dir, rev, br, head, remote } }: Operation.Ctx<{ on: Site; dir: string; rev: string; br: string; head?: boolean; remote?: boolean }>): Promise<number | null> => {
    const said = await on.git(dir, ["rev-list", "--count", rev, "--not", ...(br === "" ? [] : [`--exclude=${br}`]), "--branches", ...(br === "" || remote === false ? [] : [`--exclude=*/${br}`]), "--remotes", ...(head === true ? ["HEAD"] : [])]);
    return said === null || !/^\d+$/.test(said.trim()) ? null : Number(said.trim());
  },
});
