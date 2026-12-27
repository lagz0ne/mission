import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import type { AccountEntry } from "./account-contract";
import { forgetLogin } from "./account-probes.server";
import type { AccountRetired, RetireAsk } from "./account-retire-contract";
import { accountInventory, busy, type Lead, type Settings } from "./accounts.server";
import { link } from "./bridge.server";
import { paseoApi } from "./contract";
import { fsModule } from "./own.server";
import { settingsSaid } from "./profile-cli.server";
import { osModule, profilesHome } from "./profiles.server";
import { sameRules } from "./same-rules.server";

// Accounts > Hand-over (docs/research/horrible-account/ux.md 5.5). The work moves first (accounts.move); then this call
// pauses or removes the profile on one server, only when a read now shows no lead or chat left on it. A write that
// Paseo did not confirm is decided by a read of the config: never guessed. A login folder is deleted only on the
// human's own tick, only on this server, only inside the folder Mission keeps profiles in, and only after a read shows
// the profile gone.

const identity = z.object({ serverId: z.string() });

/** The work still on the profile: "" when none, else why the account cannot change yet. */
export const workLeft = operation({
  label: "accounts.retire.left",
  run: (_, { input }: { input: { agents: readonly Lead[]; id: string } }) => {
    const left = input.agents.filter((one) => one.provider === input.id).length;
    if (!left) return "";

    const count = left === 1 ? "1 lead or chat still runs" : `${left} leads and chats still run`;
    return `${count} on it here. Move them first.`;
  },
});

/** Why this change may not run now ("" when it may): the work left on it, its harness's own login, a wipe not here. */
export const retireWhy = operation({
  label: "accounts.retire.why",
  depends: { link, workLeft },
  run: async (
    { link, workLeft },
    { input }: { input: { ask: RetireAsk; entry: AccountEntry; agents: readonly Lead[] } },
  ) => {
    const { ask, entry, agents } = input;
    if (ask.mode === "remove" && entry.id === entry.base) {
      return "This is the harness's own login. Pause it instead.";
    }
    if (ask.wipe && ask.mode !== "remove") {
      return "Only a removed account's login folder can be deleted.";
    }

    const home = identity.safeParse(await link.call("getLastServerInfoMessage", []));
    if (ask.wipe && (!home.success || home.data.serverId !== ask.server)) {
      return "Mission deletes a login folder only on this server.";
    }
    return workLeft.run({ input: { agents, id: entry.id } });
  },
});

/** Whether a read of the config now shows the change: yes, no, or unread (the read failed). */
export const retireKept = operation({
  label: "accounts.retire.kept",
  depends: { link },
  run: async ({ link }, { input }: { input: { ask: RetireAsk } }) => {
    const { server, id, mode } = input.ask;
    const read = await link
      .call("getDaemonConfig", [], server)
      .then((answer) => settingsSaid.safeParse(answer))
      .catch(() => null);
    if (!read?.success) return "unread" as const;

    const set = read.data.config.providers?.[id];
    const kept = mode === "remove" ? set === undefined : set?.enabled === false;
    return kept ? ("yes" as const) : ("no" as const);
  },
});

/** Node's path helpers, in the host's own spelling. */
export const pathModule = resource({
  label: "module:node:path",
  factory: async () => {
    const { resolve, relative, isAbsolute, sep } = await import("node:path");
    return { resolve, relative, isAbsolute, sep };
  },
});

/**
 * Deletes a removed profile's login folder on this server: only one name right under the folder Mission keeps profiles
 * in, and used by no other profile (its folder is not this one, inside it, or around it). Paths are compared where
 * they really are: links followed, the host's spelling (case too on Windows). "" when deleted, else why it stays.
 */
export const wipeFolder = operation({
  label: "accounts.retire.wipe",
  depends: { fs: fsModule, path: pathModule, os: osModule, profilesHome },
  run: async (
    { fs, path, os, profilesHome },
    { input }: { input: { folder: string; others: readonly string[] } },
  ) => {
    // where a path really is (links followed; case too on Windows); "" when it is not there
    const real = async (one: string) => {
      const at = one ? await fs.realpath(one).catch(() => "") : "";
      return os.platform() === "win32" ? at.toLowerCase() : at;
    };
    // inner is outer or inside it ("..name" is a name: only ".." itself goes up)
    const under = (inner: string, outer: string) => {
      const rel = path.relative(outer, inner);
      return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
    };

    const home = await real(await profilesHome.run());
    const own = await real(input.folder);
    const name = path.relative(home, own);
    // the folder must really be there, one name right under the profiles folder: never a guess
    const one = Boolean(home && own && name) && under(own, home) && !name.includes(path.sep);
    if (!one) return "it is not a folder Mission made, so it stays.";
    if ((await fs.lstat(input.folder)).isSymbolicLink()) return "it is a link, so it stays.";

    // another profile's folder: where it really is, else as written
    const seen = async (other: string) => (await real(other)) || path.resolve(other);
    const others = await Promise.all(input.others.filter(Boolean).map(seen));
    if (others.some((other) => under(other, own) || under(own, other))) {
      return "another account uses it, so it stays.";
    }
    return fs.rm(own, { recursive: true, force: true }).then(
      () => "",
      () => "Mission could not delete it. It stays.",
    );
  },
});

/** The login folders of a config's profiles: the one of `id`, and every other one. */
export const foldersOf = operation({
  label: "accounts.retire.folders",
  run: (_, { input }: { input: { config: Settings; id: string } }) => {
    const sets = input.config.providers ?? {};
    const folder = (id: string) =>
      sets[id]?.env?.CLAUDE_CONFIG_DIR || sets[id]?.env?.CODEX_HOME || "";
    return {
      folder: folder(input.id),
      others: Object.keys(sets)
        .filter((id) => id !== input.id)
        .map(folder),
    };
  },
});

/**
 * The change written, then read back: what the read says decides, also when Paseo's answer did not come. A login the
 * human removed does not show in Accounts as one that went missing.
 */
export const retireWrite = operation({
  label: "accounts.retire.write",
  depends: { link, retireKept, forgetLogin },
  run: async ({ link, retireKept, forgetLogin }, { input }: { input: { ask: RetireAsk } }) => {
    const { server, id, mode } = input.ask;
    const patch =
      mode === "remove" ? { removeProviders: [id] } : { providers: { [id]: { enabled: false } } };
    const error = await link.call("patchDaemonConfig", [patch], server).then(
      () => "",
      (failed: unknown) => (failed instanceof Error ? failed.message : String(failed)),
    );

    const kept = await retireKept.run({ input });
    if (mode === "remove" && kept === "yes") {
      await forgetLogin.run({ input: { server, provider: id } });
    }
    return { kept, error };
  },
});

/**
 * What the read after the write says: not read (unknown), not kept (failed, with Paseo's error), or done; a removed
 * profile's folder then deleted on the tick (wipeFolder).
 */
export const retireSaid = operation({
  label: "accounts.retire.said",
  depends: { wipeFolder },
  run: async (
    { wipeFolder },
    {
      input,
    }: {
      input: {
        ask: RetireAsk;
        kept: "yes" | "no" | "unread";
        error: string;
        folder: string;
        others: readonly string[];
      };
    },
  ): Promise<Exclude<AccountRetired, { kind: "refused" }>> => {
    const { ask, kept, error, folder, others } = input;
    if (kept === "unread") {
      return { kind: "unknown", why: "Not sure it changed on this server. Check again." };
    }
    if (kept === "no") return { kind: "failed", error: error || "Paseo did not keep the change." };
    if (ask.mode === "pause") return { kind: "done", said: "Paused on this server." };
    if (!ask.wipe) return { kind: "done", said: "Removed from this server." };

    const stays = folder ? await wipeFolder.run({ input: { folder, others } }) : "it has none.";
    const said = stays ? `Its login folder: ${stays}` : "Its login folder is deleted.";
    return { kind: "done", said: `Removed from this server. ${said}` };
  },
});

/**
 * The answer when Paseo does not list the profile: removed already (a remove asked again, and the config has it no
 * more); failed when the config still has it; refused for a pause.
 */
export const goneSaid = operation({
  label: "accounts.retire.gone",
  run: (
    _,
    { input: { ask, configured } }: { input: { ask: RetireAsk; configured: boolean } },
  ): Extract<AccountRetired, { kind: "done" | "refused" | "failed" }> => {
    if (ask.mode !== "remove") {
      return { kind: "refused", why: "This account is not on this server." };
    }
    // Paseo does not list it, but its config still has it: not removed
    if (configured) {
      return {
        kind: "failed",
        error:
          "Paseo does not list this account, but its config still has it. Refresh and check it.",
      };
    }

    const folder = ask.wipe ? " Its login folder stays: Mission no longer knows where it is." : "";
    return { kind: "done", said: `Removed from this server.${folder}` };
  },
});

/** Pause or remove an account on one server, once no work is left on it there. */
export const accountRetire = operation({
  label: "accounts.retire",
  input: paseoApi["accounts.retire"].input,
  depends: {
    busy,
    accountInventory,
    goneSaid,
    retireWhy,
    retireWrite,
    foldersOf,
    retireSaid,
    sameRules,
    link,
  },
  run: async (
    {
      busy,
      accountInventory,
      goneSaid,
      retireWhy,
      retireWrite,
      foldersOf,
      retireSaid,
      sameRules,
      link,
    },
    { input: ask },
  ): Promise<AccountRetired> => {
    const { server, id } = ask;
    if (busy.has(server)) {
      return { kind: "refused", why: "Another account change is in progress on this server." };
    }
    busy.add(server);
    try {
      const { book, config, agents } = await accountInventory.run({ input: { server } });
      if (book.server !== server) return { kind: "failed", error: "This server did not answer." };
      const entry = book.entries.find((one) => one.id === id);
      // asked again after an answer that did not come: a profile gone is a remove that took
      const configured = () => config.providers?.[id] !== undefined;
      if (!entry) return goneSaid.run({ input: { ask, configured: configured() } });

      const why = await retireWhy.run({ input: { ask, entry, agents } });
      if (why) return { kind: "refused", why };

      const folders = foldersOf.run({ input: { config, id } });
      const wrote = await retireWrite.run({ input: { ask } });
      const result = await retireSaid.run({ input: { ask, ...wrote, ...folders } });
      const shared = () =>
        entry.base === "claude" &&
        folders.folder.endsWith("-rules") &&
        !folders.others.includes(folders.folder);
      const clean = () => result.kind === "done" && ask.mode === "remove" && !ask.wipe && shared();
      const unlink = async () => {
        const home = identity.parse(await link.call("getLastServerInfoMessage", [])).serverId;
        return sameRules.run({
          input: {
            folder: folders.folder,
            server: home === server ? undefined : server,
            first: config.providers?.claude?.env?.CLAUDE_CONFIG_DIR,
            remove: true,
          },
        });
      };
      const missed = async () => clean() && (await unlink().catch(() => true));
      if (await missed()) {
        return { kind: "done", said: "Removed from this server. Couldn’t remove shared links." };
      }
      return result;
    } catch {
      return { kind: "failed", error: "Could not reach this server. Refresh and check it." };
    } finally {
      busy.delete(server);
    }
  },
});
