import { data, operation } from "@tinkered/core";

import { bridge } from "./bridge";
import { githubAsk, type GithubLogin, type GithubPlace } from "./github-contract";

// The GitHub logins on Accounts, as a tab reads them (github.server.ts): apart from the AI accounts' book, so neither
// waits for the other.

/** A login's row: one line for all its machines. */
export type GithubRow = {
  name: string;
  places: readonly GithubPlace[];
  end: "Works" | "Sign in again" | "Not checked";
  /** its machines, when one is not this server */
  where: string;
  /** since when that is known, in ms; NaN when it is not */
  at: number;
  /** what else a machine has to say */
  note: string;
  silent: boolean;
};

/** The logins as last told; null until the server said them once, or could not. */
export const githubNow = data<readonly GithubRow[] | null>({
  label: "accounts.github",
  initial: null,
});

/** Their machines, a name once: two servers can have one name. */
const namesOf = operation({
  label: "accounts.github.names",
  run: (_, { input }: { input: readonly GithubPlace[] }) =>
    [...new Set(input.map((one) => one.serverName))].join(", "),
});

/** What a row has to add: who did not answer (by name when others did), and where the login was never checked. */
const noteOf = operation({
  label: "accounts.github.note",
  depends: { namesOf },
  run: (
    { namesOf },
    { input }: { input: Record<"shown" | "silent" | "unsure", readonly GithubPlace[]> },
  ) => {
    const { shown, silent, unsure } = input;
    const who = silent.length < shown.length ? namesOf.run({ input: silent }) + " " : "";
    return [
      ...(silent.length ? [who + "did not answer"] : []),
      ...(unsure.length ? ["Not checked on " + namesOf.run({ input: unsure })] : []),
    ].join(" · ");
  },
});

/**
 * What a login's row says: the machines that refuse it come before all else, then the ones it works on, with the oldest
 * time of those. A machine it was never checked on, or that did not answer, is named after.
 */
const githubRow = operation({
  label: "accounts.github.row",
  depends: { namesOf, noteOf },
  run: ({ namesOf, noteOf }, { input: { name, places } }: { input: GithubLogin }): GithubRow => {
    const refused = places.filter((one) => one.works === false);
    const works = places.filter((one) => one.works);
    const unknown = places.filter((one) => one.works === null);

    const end = refused.length ? "Sign in again" : works.length ? "Works" : "Not checked";
    const shown = [refused, works, unknown].find((some) => some.length) ?? [];
    const silent = shown.filter((one) => one.silent);
    const unsure = works.length && !refused.length ? unknown : [];
    return {
      name,
      places,
      end,
      where: places.some((one) => one.server) ? namesOf.run({ input: shown }) : "",
      at: Math.min(...shown.map((one) => Date.parse(one.at))),
      note: noteOf.run({ input: { shown, silent, unsure } }),
      silent: silent.length > 0,
    };
  },
});

/** Shows the logins as they were, then each machine's answer; fresh: every machine is asked now. A lost read changes nothing. */
export const readGithub = operation({
  label: "accounts.github.read",
  input: githubAsk,
  depends: { follow: bridge.api["accounts.github"], now: githubNow.controller, githubRow },
  run: async ({ follow, now, githubRow }, { input }) => {
    try {
      for await (const { logins } of await follow.run({ input })) {
        now.set(logins.map((one) => githubRow.run({ input: one })));
      }
    } catch {
      now.set(now.get() ?? []);
    }
  },
});
