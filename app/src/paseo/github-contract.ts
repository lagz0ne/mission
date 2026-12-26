import { resource } from "@tinkered/core";
import { z } from "zod/mini";

// GitHub logins on Accounts: gh's logins on each machine, and whether GitHub still takes each one (github.server.ts).

/** fresh: every machine is asked now (Read again); else only one not asked for some minutes. */
export const githubAsk = z.object({ fresh: z.optional(z.boolean()) });

/** A login on one machine, as GitHub last said it there. */
export type GithubPlace = {
  /** "": this server */
  server: string;
  serverName: string;
  /** false: GitHub refused it, so it signs in again; null: never known */
  works: boolean | null;
  /** when GitHub said so; "" when it never did */
  at: string;
  expires?: number | undefined;
  /** the machine did not answer the last time it was asked */
  silent?: true;
};

type Check = Pick<GithubPlace, "at" | "works" | "expires"> & { silent?: boolean };

/** One login on one machine. Unknown answers never replace a check. A tied refusal wins. */
export const newestGithubCheck = resource({
  label: "accounts.github.newestCheck",
  factory: (_, { clock }) => ({
    latest: (checks: readonly Check[]) =>
      checks
        .filter((one) => one.works !== null)
        .sort(
          (a, b) =>
            (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0) ||
            Number(a.works) - Number(b.works) ||
            Number(!!a.silent) - Number(!!b.silent),
        )[0],
    /** A successful check lasts only until this machine's credential ends. */
    works: (one: Check | undefined) => {
      if (one?.works && one.expires !== undefined && one.expires <= clock.currentTimeMillis()) {
        return false;
      }
      return one?.works ?? null;
    },
  }),
});

export type GithubLogin = { name: string; places: GithubPlace[] };

/** The logins as they are known; again after each machine's answer. */
export type GithubFrame = { logins: GithubLogin[] };

/** A machine as gh and Git use it now, read there with no request to GitHub (github-acts.server.ts). */
export type GithubMachine = {
  /** "": this server */
  server: string;
  serverName: string;
  /** the other servers that are this same machine */
  also: string[];
  /** silent: it did not answer, so nothing is known of now */
  state: "reading" | "read" | "silent";
  /** the login gh uses there, so Git pushes as it; "" for none */
  active: string;
  logins: string[];
  /** the projects there whose pushes go through gh, as that login */
  pushes: string[];
};

/** The machines as each one answers; done: all did, or had their time. */
export type GithubUses = {
  machines: GithubMachine[];
  done: boolean;
  /** Do not mistake a disabled server in a cached row for a lost answer. */
  off?: string[];
  /** Enabled registrations still waiting for an id. Names only, never action targets. */
  unanswered?: string[];
  incomplete?: boolean;
};

/** login: sign that one in again, with the rights it had; none: add one. */
export const githubSignAsk = z.object({ server: z.string(), login: z.optional(z.string()) });

export const githubRemoveAsk = z.object({
  login: z.string(),
  machines: z
    .array(
      z.object({
        server: z.string(),
        /** the login Git pushes as after it, when it pushes as this one now */
        next: z.optional(z.string()),
        /** the human was told that no other login is there, so pushes will fail */
        alone: z.optional(z.boolean()),
      }),
    )
    .check(z.minLength(1)),
});

export const githubJobAsk = z.object({ id: z.string() });

/** busy: another job on that machine, which the human may stop. */
export type GithubStarted =
  | { kind: "started"; id: string }
  | { kind: "refused"; why: string; busy?: string };

/** A sign-in as it runs on its machine. It goes on when the tab goes, and is found again by who asks for the same. */
export type GithubSignIn = {
  kind: "signin";
  id: string;
  server: string;
  serverName: string;
  /** the login to sign in again; "" for a new one */
  want: string;
} & (
  | { state: "starting" }
  /** GitHub waits for this code until then, in ms */
  | { state: "code"; code: string; until: number }
  /** who signed in, and as whom Git pushes there now */
  | { state: "done"; login: string; active: string }
  | { state: "failed"; why: string }
);

/** One machine of a remove; unsure: it did not answer after it was asked, so it may be done. */
export type GithubRemoved = {
  server: string;
  serverName: string;
  state: "waits" | "running" | "done" | "failed" | "unsure";
  /** as whom Git pushes there now, when that is known */
  active: string | null;
  why: string;
};

export type GithubRemove = {
  kind: "remove";
  id: string;
  login: string;
  machines: GithubRemoved[];
  over: boolean;
};

export type GithubJob = GithubSignIn | GithubRemove;

/** The job as it is, then after each change until it is over; null: the server knows no such job (it started again). */
export type GithubJobFrame = { job: GithubJob | null };
