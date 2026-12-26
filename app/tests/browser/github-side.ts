import { channel, operation } from "@tinkered/core";

import { paseoApi } from "@/paseo/contract";
import type {
  GithubJobFrame,
  GithubMachine,
  GithubStarted,
  GithubUses,
} from "@/paseo/github-contract";

/**
 * Sign in, sign out and who pushes with a login, as a test server answers them (github-acts.server.ts runs gh on the
 * machines): nothing is known and each act is refused, unless a test sets its own answer.
 */
export const githubActs: {
  uses: GithubUses;
  /** how often the machines were asked */
  usesReads: number;
  /** they come in frames, as each machine answers */
  usesFollow?: (send: (frame: GithubUses) => void) => Promise<void>;
  start: (ask: { server?: string }) => GithubStarted;
  /** a job's frames; the read ends when it does */
  follow: (id: string, send: (frame: GithubJobFrame) => void) => Promise<void>;
  /** what each act asked for */
  signs: { server: string; login?: string | undefined }[];
  removes: {
    login: string;
    machines: { server: string; next?: string | undefined; alone?: boolean | undefined }[];
  }[];
  stops: string[];
} = {
  uses: { machines: [], done: true },
  usesReads: 0,
  start: () => ({ kind: "refused", why: "not in this test" }),
  follow: async (_, send) => send({ job: null }),
  signs: [],
  removes: [],
  stops: [],
};

const first = { ...githubActs };

/** Every answer as it was before a test set its own. */
export const resetGithubActs = () => {
  delete githubActs.usesFollow;
  Object.assign(githubActs, first, { signs: [], removes: [], stops: [] });
};

/** A machine that answered: its logins, and the one Git pushes as with its projects. */
export const fakeMachine = (
  serverName: string,
  logins: string[],
  active = logins[0] ?? "",
  pushes: string[] = [],
): GithubMachine => ({
  server: serverName === "Loft" ? "" : serverName,
  serverName,
  also: [],
  state: "read",
  active,
  logins,
  pushes,
});

/** A test's own frames, or the end of who listens: a stream that a test leaves open holds nothing. */
const untilLeft = operation({
  label: "test.side.github.left",
  depends: { channel },
  run: ({ channel }, { input }: { input: Promise<void> }) =>
    Promise.race([
      input,
      new Promise<void>((left) => {
        channel.closed.addEventListener("abort", () => left(), { once: true });
      }),
    ]),
});

const usesSaid = operation({
  label: "test.side.github.uses",
  input: paseoApi["accounts.github.uses"].input,
  depends: { channel, untilLeft },
  run: async ({ channel, untilLeft }) => {
    githubActs.usesReads++;
    if (githubActs.usesFollow) {
      return untilLeft.run({ input: githubActs.usesFollow((frame) => channel.send(frame)) });
    }

    channel.send(githubActs.uses);
  },
});

const signSaid = operation({
  label: "test.side.github.sign",
  input: paseoApi["accounts.github.signin"].input,
  run: (_, { input }) => {
    githubActs.signs.push(input);
    return githubActs.start(input);
  },
});

const removeSaid = operation({
  label: "test.side.github.remove",
  input: paseoApi["accounts.github.remove"].input,
  run: (_, { input }) => {
    githubActs.removes.push(input);
    return githubActs.start({});
  },
});

const jobSaid = operation({
  label: "test.side.github.job",
  input: paseoApi["accounts.github.job"].input,
  depends: { channel, untilLeft },
  run: ({ channel, untilLeft }, { input }) =>
    untilLeft.run({ input: githubActs.follow(input.id, (frame) => channel.send(frame)) }),
});

const stopSaid = operation({
  label: "test.side.github.stop",
  input: paseoApi["accounts.github.stop"].input,
  run: (_, { input }) => {
    githubActs.stops.push(input.id);
    return { stopped: true };
  },
});

export const githubSide = {
  "accounts.github.uses": usesSaid,
  "accounts.github.signin": signSaid,
  "accounts.github.remove": removeSaid,
  "accounts.github.job": jobSaid,
  "accounts.github.stop": stopSaid,
};
