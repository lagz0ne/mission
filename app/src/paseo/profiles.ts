import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { accountRequest, type AccountBook } from "./account-contract";
import { bridge } from "./bridge";
import type { HostUsage, Profile } from "./contract";
import { providers } from "./start-agent";

// Settings' profiles (profiles.server.ts): each of Paseo's providers, or one built on Claude or Codex, with whether its
// CLI is signed in. Read when Settings shows, and again on a tap; never watched.

/** The profiles as last read; `state` says if a read runs or failed. */
export type ProfileList = {
  book?: AccountBook;
  state: "loading" | "done" | "failed";
  profiles: readonly Profile[];
  /** the accounts of each linked host, with their usage */
  hosts: readonly HostUsage[];
  error: string;
};

export const profileList = data<ProfileList>({
  label: "paseo.profiles",
  initial: { state: "loading", profiles: [], hosts: [], error: "" },
});

/** Reads the profiles into `profileList`: what it read before stays while it reads. */
export const readProfiles = operation({
  label: "paseo.profiles.load",
  input: z.object({}),
  depends: { read: bridge.api["profiles.read"], list: profileList.controller },
  run: async ({ read, list }) => {
    list.set({ ...list.get(), state: "loading", error: "" });
    const answer = await read.run({ input: {} });
    if (answer.kind === "failed") {
      list.set({ ...list.get(), state: "failed", error: answer.error });
      return answer;
    }

    list.set({
      state: "done",
      book: answer.book,
      profiles: answer.profiles,
      hosts: answer.hosts,
      error: "",
    });
    return { kind: "read", count: answer.profiles.length } as const;
  },
});

/** Adds a profile on Claude or Codex, then reads the profiles again: the new one shows, signed out. */
export const addProfile = operation({
  label: "paseo.profiles.add.tab",
  input: z.object({ label: z.string(), base: z.enum(["claude", "codex"]) }),
  depends: { add: bridge.api["profiles.add"], readProfiles, providers: providers.controller },
  run: async ({ add, readProfiles, providers }, { input }) => {
    const answer = await add.run({ input });
    if (answer.kind !== "added") return answer;
    providers.set(null);

    await readProfiles.run({ input: {} });
    return answer;
  },
});

/** Signs a profile in: a terminal runs its CLI's login; the answer names it, for the app to open. */
export const signInProfile = operation({
  label: "paseo.profiles.signin.tab",
  input: z.object({
    id: z.string(),
    server: z.optional(z.string()),
    how: z.optional(z.enum(["login", "token"])),
  }),
  depends: { signIn: bridge.api["profiles.signin"] },
  run: async ({ signIn }, { input }) => signIn.run({ input }),
});

/** Keeps a profile's long-term token in its folder, then reads the profiles again: it shows signed in. */
export const saveToken = operation({
  label: "paseo.profiles.token.tab",
  input: z.object({ id: z.string(), token: z.string() }),
  depends: { save: bridge.api["profiles.token"], readProfiles },
  run: async ({ save, readProfiles }, { input }) => {
    const answer = await save.run({ input });
    if (answer.kind !== "saved") return answer;

    await readProfiles.run({ input: {} });
    return answer;
  },
});

/** The ref of the profiles' list: it reads them as it shows, each time Settings opens. */
export const profilesKit = resource({
  label: "paseo.profiles.kit",
  depends: { readProfiles },
  factory: ({ readProfiles }) => {
    const self = {
      shows: (box: HTMLElement | null) => {
        if (box) void readProfiles.run({ input: {} });
        return undefined;
      },
    };
    return self;
  },
});

export const changeAccount = operation({
  label: "accounts.change.tab",
  input: accountRequest,
  depends: { change: bridge.api["profiles.change"], readProfiles, providers: providers.controller },
  run: async ({ change, readProfiles, providers }, { input }) => {
    const result = await change.run({ input });
    if (input.action !== "check") providers.set(null);
    await readProfiles.run({ input: {} });
    return result;
  },
});
