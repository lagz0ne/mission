import { data, operation, resource } from "@tinkered/core";

import { bridge } from "./bridge";
import { githubAsk, newestGithubCheck, type GithubPlace } from "./github-contract";

// The GitHub logins on Accounts, as a tab reads them (github.server.ts): apart from the AI accounts' book, so neither
// waits for the other.

/** A login's row: one line for all its machines. */
export type GithubRow = {
  name: string;
  places: readonly GithubPlace[];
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
export const githubRow = resource({
  label: "accounts.github.row",
  depends: { namesOf, noteOf, check: newestGithubCheck },
  factory: ({ namesOf, noteOf, check }) => {
    return ({ places }: GithubRow) => {
      const grouped = Map.groupBy(places, check.works);
      const refused = grouped.get(false) ?? [];
      const works = grouped.get(true) ?? [];
      const unknown = grouped.get(null) ?? [];

      const status = () => {
        if (!refused.length) return works.length ? "Works" : "Not checked";
        // A previously good check can now fail here only because its date passed.
        return !works.length && refused.some((one) => one.works) ? "Ended" : "Sign in again";
      };

      const end = status();
      const shown = grouped.get(false) ?? grouped.get(true) ?? unknown;
      const silent = shown.filter((one) => one.silent);
      const unsure = end === "Works" ? unknown : [];
      return {
        end,
        expires: Math.min(...works.map((one) => one.expires ?? Infinity)),
        where: places.some((one) => one.server) ? namesOf.run({ input: shown }) : "",
        at: Math.min(...shown.map((one) => Date.parse(one.at))),
        note: noteOf.run({ input: { shown, silent, unsure } }),
        silent: silent.length > 0,
      };
    };
  },
});

/** Shows the logins as they were, then each machine's answer; fresh: every machine is asked now. A lost read changes nothing. */
export const readGithub = operation({
  label: "accounts.github.read",
  input: githubAsk,
  depends: { follow: bridge.api["accounts.github"], now: githubNow.controller },
  run: async ({ follow, now }, { input }) => {
    try {
      for await (const { logins } of await follow.run({ input })) {
        now.set(logins);
      }
    } catch {
      now.set(now.get() ?? []);
    }
  },
});
