import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { accountRequest, harnessChange, type AccountBook } from "./account-contract";
import { loginBook, loginsWait, readLogins } from "./account-logins";
import { readOld } from "./account-reload";
import { bridge } from "./bridge";
import type { HostUsage, Profile } from "./contract";
import { readHarnesses, setHarness } from "./harness";
import { providers } from "./start-agent";

/** The profiles as last read; `state` says if a read runs or failed. */
export type ProfileList = {
  book?: AccountBook;
  homePending?: boolean;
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

type Loaded = { kind: "read"; count: number } | { kind: "failed"; error: string };

/** A visible tab prepares Accounts once. Navigation can join a warmup. Explicit checks
 * and mutations always supersede it, even if an earlier host is still replying. */
const profileReader = resource({
  label: "paseo.profiles.reader",
  depends: {
    read: bridge.api["profiles.read"],
    list: profileList.controller,
    logins: loginBook.controller,
    wait: loginsWait.controller,
    readLogins,
    readOld,
  },
  factory: ({ read, list, logins, wait, readLogins, readOld }, { clock }) => {
    let pending: Promise<Loaded> | undefined;
    let generation = 0;
    let freshUntil = 0;

    const self = {
      forget: () => {
        freshUntil = 0;
        generation++;
        pending = undefined;
      },
      section: async (section: "home" | "hosts", turn: number) => {
        const answer = await read
          .run({ input: { section } })
          .catch(
            () => ({ kind: "failed", error: "Connection lost. Refresh to try again." }) as const,
          );
        if (turn !== generation) return "";
        if (answer.kind === "failed") return answer.error;

        const fields =
          section === "home"
            ? { profiles: answer.profiles, book: answer.book, homePending: false }
            : { hosts: answer.hosts };
        list.set({ ...list.get(), ...fields });
        return "";
      },
      load: async (turn: number, automatic: boolean): Promise<Loaded> => {
        list.set({
          ...list.get(),
          state: "loading",
          homePending: true,
          error: "",
        });
        // the logins of Accounts come from the same profiles: a new or changed one shows there too
        // Start the shared refresh before its consumers.
        const [, home, hosts] = await Promise.all([
          readLogins.run({ input: { automatic } }),
          self.section("home", turn),
          self.section("hosts", turn),
          // an account that just changed: the chats still on its old login
          readOld.run({ input: {} }),
        ]);
        const error = home || hosts;

        if (turn === generation) {
          pending = undefined;
          freshUntil = error ? 0 : clock.currentTimeMillis() + 15_000;
          list.set({
            ...list.get(),
            state: error ? "failed" : "done",
            homePending: false,
            error,
          });
        }
        return error
          ? { kind: "failed", error }
          : { kind: "read", count: list.get().profiles.length };
      },
      /** The last read of the logins failed, or a server did not answer it: its logins are not there. */
      short: () => {
        const got = logins.get();
        return got.kind !== "read" || got.servers.some((one) => one.note);
      },
      /** Reads the logins alone. One that runs is not asked twice: each new read drops the answer of the one before. */
      logins: async (): Promise<Loaded> => {
        if (wait.get() !== "running") await readLogins.run({ input: { automatic: true } });
        return { kind: "read", count: list.get().profiles.length };
      },
      run: (automatic?: boolean): Promise<Loaded> => {
        if (automatic && pending) {
          // the read under way asked for the logins once: a short answer to that would stay until it ends
          if (self.short()) void self.logins();
          return pending;
        }
        // the profiles are fresh; the logins are read alone, once
        if (automatic && clock.currentTimeMillis() < freshUntil) return self.logins();

        pending = self.load(++generation, automatic === true);
        return pending;
      },
    };
    return self;
  },
});

export const readProfiles = operation({
  label: "paseo.profiles.load",
  input: z.object({ automatic: z.optional(z.boolean()) }),
  depends: { reader: profileReader },
  run: ({ reader }, { input }) => reader.run(input.automatic),
});

/** Signs a profile in: a terminal runs its CLI's login; the answer names it, for the app to open. */
export const signInProfile = operation({
  label: "paseo.profiles.signin.tab",
  input: z.object({
    id: z.string(),
    server: z.optional(z.string()),
    how: z.optional(z.enum(["login", "token"])),
  }),
  depends: { signIn: bridge.api["profiles.signin"], reader: profileReader },
  run: async ({ signIn, reader }, { input }) => {
    const result = await signIn.run({ input });
    if (result.kind === "opened") reader.forget();
    return result;
  },
});

/**
 * Keeps a profile's long-term token, in its folder here or in its server's Paseo config, then reads the profiles again:
 * it shows signed in.
 */
export const saveToken = operation({
  label: "paseo.profiles.token.tab",
  input: z.object({ id: z.string(), token: z.string(), server: z.optional(z.string()) }),
  depends: { save: bridge.api["profiles.token"], readProfiles },
  run: async ({ save, readProfiles }, { input }) => {
    const answer = await save.run({ input });
    if (answer.kind !== "saved") return answer;

    await readProfiles.run({ input: {} });
    return answer;
  },
});

export const changeAccount = operation({
  label: "accounts.change.tab",
  input: accountRequest,
  depends: {
    change: bridge.api["profiles.change"],
    readProfiles,
    readHarnesses,
    providers: providers.controller,
  },
  run: async ({ change, readProfiles, readHarnesses, providers }, { input }) => {
    const result = await change.run({ input });
    if (input.action !== "check") providers.set(null);

    // an account turned on or off comes or goes on its harness in Engines > Harnesses too
    await Promise.all([readProfiles.run({ input: {} }), readHarnesses.run({ input: {} })]);
    return result;
  },
});

/**
 * Sets a harness's pins or compact, or turns it on or off (Engines > Harnesses), then reads the accounts again: a pin
 * moves a model up in each account's defaults picker, and a harness on or off changes its accounts.
 */
export const saveHarness = operation({
  label: "paseo.profiles.harness",
  input: harnessChange,
  depends: { setHarness, readProfiles },
  run: async ({ setHarness, readProfiles }, { input }) => {
    const answer = await setHarness.run({ input });
    if (answer.kind === "refused") return answer;

    await readProfiles.run({ input: {} });
    return answer;
  },
});
