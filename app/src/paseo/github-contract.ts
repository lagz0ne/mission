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
  /** the machine did not answer the last time it was asked */
  silent?: true;
};

export type GithubLogin = { name: string; places: GithubPlace[] };

/** The logins as they are known; again after each machine's answer. */
export type GithubFrame = { logins: GithubLogin[] };
