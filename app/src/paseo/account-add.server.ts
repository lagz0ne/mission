import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import {
  directorySaid,
  HOST_MS,
  keptEnv,
  printOf,
  secretOf,
  seenFile,
  seenRead,
  seenTick,
  seenWrite,
  targetsOf,
} from "./account-book.server";
import {
  PRIVATE_LOGIN,
  type AccountAdd,
  type AccountAdded,
  type AccountAddedOn,
} from "./account-contract";
import { forgetLogin } from "./account-probes.server";
import {
  liveAgents,
  blankClaude,
  isolatedLogin,
  PENDING_LABEL,
  subscriptionConflict,
  pendingProfile,
  type Provider,
  type Settings,
} from "./accounts.server";
import { link } from "./bridge.server";
import { configTurn } from "./config-turn.server";
import { paseoApi, type ProfileTokenSaved } from "./contract";
import { loginTerminal } from "./login-terminal.server";
import { fsModule, jsonOf, textOf } from "./own.server";
import { settingsSaid } from "./profile-cli.server";
import { usageReader } from "./profile-usage.server";
import {
  writeSettings,
  foldersChecked,
  linkedSettings,
  settingsReaders,
  claudeToken,
  codexToken,
  osModule,
  profilesHome,
  profileToken,
} from "./profiles.server";

// Accounts > Add an account (docs/research/horrible-account/ux.md 5.1): a profile on each server picked, named by the
// human, built on Claude Code or Codex. A subscription gets a folder of its own and signs in next; a token or an API
// key is saved with it. A token runs on one server (5.4): before it is saved, every server is asked for its
// fingerprint (account-book.server.ts), and in the last reads of the servers offline now; one found on another server
// stops the add, or moves it here (taken off there and confirmed gone, then saved here). The token is never in an answer, an error
// or a log.

type Target = { server: string | undefined; id: string; name: string };

/** What stops an add before it writes: refused, or a write that failed. */
type Stop = Extract<AccountAdded, { kind: "refused" | "failed" }>;

/** Where a token runs: a server (as the book names it, and as the link reaches it) and the profile there. */
type TokenPlace = {
  server: string;
  at: string | undefined;
  name: string;
  id: string;
  set: Provider;
};

const identity = z.object({ serverId: z.string() });

/** Whether the link reaches the server asked for: a linked server says its own id on its route (this server: yes). */
export const routeOk = operation({
  label: "accounts.add.route",
  depends: { link },
  run: async ({ link }, { input: at }: { input: string | undefined }) => {
    if (at === undefined) return true;

    const info = identity.safeParse(
      await link.call("getLastServerInfoMessage", [], at).catch(() => null),
    );
    return info.success && info.data.serverId === at;
  },
});

/**
 * One server's config, or why not: another server answers on its route, it failed, or it did not answer in HOST_MS.
 * Every read and write of a credential starts here, or checks the route itself.
 */
export const configAt = operation({
  label: "accounts.add.config",
  depends: { link, routeOk },
  run: async (
    { link, routeOk },
    {
      input: at,
      clock,
    }: {
      input: string | undefined;
      clock: { sleep: (ms: number, signal?: AbortSignal) => Promise<void> };
    },
  ): Promise<{ kind: "read"; config: Settings } | { kind: "failed"; error: string }> => {
    const stop = new AbortController();

    const late = clock.sleep(HOST_MS, stop.signal).then(
      () => ({ kind: "failed", error: `no answer in ${HOST_MS / 1000} s` }) as const,
      () => ({ kind: "failed", error: "" }) as const,
    );
    const ask = async () => {
      if (!(await routeOk.run({ input: at }))) {
        return { kind: "failed", error: "another server answered on its route" } as const;
      }

      const said = settingsSaid.safeParse(await link.call("getDaemonConfig", [], at));
      return said.success
        ? ({ kind: "read", config: said.data.config } as const)
        : ({ kind: "failed", error: "its config does not read" } as const);
    };
    const read = ask().catch(
      (failed: unknown) =>
        ({
          kind: "failed",
          error: failed instanceof Error ? failed.message : String(failed),
        }) as const,
    );

    const got = await Promise.race([read, late]);
    stop.abort();
    return got;
  },
});

/**
 * Each place whose token has this fingerprint, on every server Mission reads; or the first server that could not be
 * read (then no one can say the token is not there).
 */
export const tokenPlaces = operation({
  label: "accounts.add.where",
  depends: { configAt, keptEnv, secretOf, printOf, linkedSettings },
  run: async (
    { configAt, keptEnv, secretOf, printOf, linkedSettings },
    { input }: { input: { targets: readonly Target[]; print: string } },
  ): Promise<{ kind: "read"; places: TokenPlace[] } | { kind: "failed"; why: string }> => {
    const read = await Promise.all(
      input.targets.map(async (target) => {
        const keep = linkedSettings.begin(target.server, target.name);
        const got = await configAt.run({ input: target.server });
        if (got.kind === "failed") return { target, error: got.error, places: [] };

        const providers = got.config.providers ?? {};
        keep?.(providers);

        const places = await Promise.all(
          Object.entries(providers).map(async ([id, set]) => {
            const env = set.env ?? {};
            const kept = await keptEnv.run({
              input: { home: target.server === undefined, base: set.extends ?? id, env },
            });
            const secret = secretOf.run({ input: { ...kept, ...env } });
            const print =
              secret.kind === "token"
                ? printOf.run({ input: { prefix: "tok", secret: secret.secret } })
                : "";
            return print === input.print
              ? [{ server: target.id, at: target.server, name: target.name, id, set }]
              : [];
          }),
        );
        return { target, error: "", places: places.flat() };
      }),
    );

    const failed = read.find((one) => one.error);
    if (failed) {
      return {
        kind: "failed",
        why: `Could not check ${failed.target.name} for this token: ${failed.error}. A token runs on one server.`,
      };
    }
    return { kind: "read", places: read.flatMap((one) => one.places) };
  },
});

/** A Claude profile's settings.json without its token: the rest of the file stays; a file that does not read stays. */
export const claudeTokenOff = operation({
  label: "accounts.add.token.off",
  depends: { writeSettings, textOf, jsonOf },
  run: async (
    { writeSettings, textOf, jsonOf },
    { input: { folder, secret } }: { input: { folder: string; secret: string } },
  ) => {
    const file = `${folder}/settings.json`;
    const read = z
      .looseObject({ env: z.optional(z.record(z.string(), z.string())) })
      .safeParse(jsonOf.run({ input: await textOf.run({ input: file }) }));
    if (!read.success || read.data.env?.CLAUDE_CODE_OAUTH_TOKEN === undefined) return "kept";
    // a newer token was saved here since the guard read it: that one stays
    if (read.data.env.CLAUDE_CODE_OAUTH_TOKEN !== secret) return "newer";

    const env = Object.fromEntries(
      Object.entries(read.data.env).filter(([key]) => key !== "CLAUDE_CODE_OAUTH_TOKEN"),
    );
    return (await writeSettings(file, { ...read.data, env })) ? "removed" : "kept";
  },
});

/** Why a token cannot come off its place yet: the leads, else the chats, that run on it there ("" when none). */
export const leadsWhy = operation({
  label: "accounts.add.leads",
  depends: { liveAgents },
  run: async ({ liveAgents }, { input: place }: { input: TokenPlace }) => {
    const work = (await liveAgents.run({ input: place.server })).filter(
      (one) => one.provider === place.id,
    );
    if (!work.length) return "";

    // a chat left on it would have no login once the token leaves
    const leads = work.filter((one) => one.labels?.role === "lead").length;
    const said = leads ? [leads, "lead"] : [work.length, "chat"];
    const count = said[0] === 1 ? `1 ${said[1]} runs` : `${said[0]} ${said[1]}s run`;
    return `${count} on it on ${place.name}. Move them to another account there first (Move leads first opens its server row: Turn off moves them), then move the token.`;
  },
});

/**
 * The patch that takes a token off a profile: its env key left empty (Paseo merges env, so a key cannot go; no CLI
 * reads an empty one as a token; every other key stays), and the profile off when it has no other login (one built on
 * a harness; the harness's own provider keeps its CLI's login). null when there is nothing to write.
 */
export const offPatch = operation({
  label: "accounts.add.off.patch",
  run: (_, { input: place }: { input: TokenPlace }) => {
    const env = place.set.env ?? {};
    const own = (place.set.extends ?? place.id) !== place.id;
    const patch = {
      ...(env.CLAUDE_CODE_OAUTH_TOKEN ? { env: { ...env, CLAUDE_CODE_OAUTH_TOKEN: "" } } : {}),
      ...(own ? { enabled: false } : {}),
    };
    return Object.keys(patch).length ? patch : null;
  },
});

/** A text without the secret in it, even when Paseo's error holds it. */
export const scrubbed = operation({
  label: "accounts.add.scrub",
  run: (_, { input }: { input: { text: string; secret: string } }) =>
    input.secret ? input.text.split(input.secret).join("•••") : input.text,
});

/**
 * The token out of the folder of a profile on this server. True when a newer token was saved there since the guard read
 * it: the profile then has a login, and stays on.
 */
export const folderOff = operation({
  label: "accounts.add.folder.off",
  depends: { claudeTokenOff },
  run: async (
    { claudeTokenOff },
    { input: { place, secret } }: { input: { place: TokenPlace; secret: string } },
  ) => {
    const env = place.at === undefined ? place.set.env : undefined;
    if (!env?.CLAUDE_CONFIG_DIR) return false;

    const said = await claudeTokenOff.run({ input: { folder: env.CLAUDE_CONFIG_DIR, secret } });
    return said === "newer" && !env.CLAUDE_CODE_OAUTH_TOKEN;
  },
});

/**
 * Takes a token off one place: out of the profile's folder (this server) and its env, the profile off when it has no
 * other login. Written only when the server's route answers as that server.
 */
export const tokenOff = operation({
  label: "accounts.add.move",
  depends: { link, turn: configTurn, routeOk, offPatch, folderOff },
  run: async (
    { link, turn, routeOk, offPatch, folderOff },
    { input: { place, secret } }: { input: { place: TokenPlace; secret: string } },
  ): Promise<{ kind: "off" } | { kind: "failed"; error: string }> => {
    try {
      if (!(await routeOk.run({ input: place.at }))) {
        return { kind: "failed", error: "another server answered on its route" };
      }

      if (await folderOff.run({ input: { place, secret } })) return { kind: "off" };

      await turn.run(place.at, async () => {
        const said = settingsSaid.parse(await link.call("getDaemonConfig", [], place.at));
        const set = said.config.providers?.[place.id];
        // the profile left, or got a newer token since the guard read it: nothing of the old one to take off
        const old = place.set.env?.CLAUDE_CODE_OAUTH_TOKEN;
        if (!set || set.env?.CLAUDE_CODE_OAUTH_TOKEN !== old) return;

        const patch = offPatch.run({ input: { ...place, set } });
        if (patch) {
          await link.call("patchDaemonConfig", [{ providers: { [place.id]: patch } }], place.at);
        }
      });
      return { kind: "off" };
    } catch (failed) {
      return { kind: "failed", error: failed instanceof Error ? failed.message : String(failed) };
    }
  },
});

/** A profile id on a server: "<harness>-<name>", with -2, -3, ... when that one is taken there. */
export const freeId = operation({
  label: "accounts.add.id",
  run: (_, { input }: { input: { base: string; taken: readonly string[] } }) => {
    const { base, taken } = input;
    let id = base;
    for (let count = 2; taken.includes(id); count++) id = `${base}-${count}`;
    return id;
  },
});

/** Where a profile keeps its sign-in on this server: its own folder, where this server keeps profiles' folders. */
export const folderOf = operation({
  label: "accounts.add.folder",
  depends: { os: osModule, profilesHome },
  run: async ({ os, profilesHome }, { input: id }: { input: string }) =>
    `${await profilesHome.run()}${os.platform() === "win32" ? "\\" : "/"}${id}`,
});

/**
 * A fresh profile id on one server, with its folder: an id no profile has there, and on this server a folder made new
 * (0700) for it, so an add never takes up the folder of one that failed.
 */
export const freshFolder = operation({
  label: "accounts.add.mkdir",
  depends: { fs: fsModule, folderOf, profilesHome, freeId },
  run: async (
    { fs, folderOf, profilesHome, freeId },
    {
      input,
    }: {
      input: {
        base: string;
        taken: readonly string[];
        at: string | undefined;
        request?: string;
        suffix?: string;
      };
    },
  ) => {
    const taken = [...input.taken];
    if (input.at === undefined) {
      await fs.mkdir(await profilesHome.run(), { recursive: true, mode: 0o700 });
    }

    const oldFolder = async (id: string) =>
      input.suffix && (await fs.lstat(await folderOf.run({ input: id })).catch(() => undefined));
    for (let tries = 0; tries < 50; tries++) {
      const id = freeId.run({ input: { base: input.base, taken } });
      if (await oldFolder(id)) {
        taken.push(id);
        continue;
      }
      const name = input.request
        ? input.request + "-" + crypto.randomUUID() + (input.suffix ?? "")
        : id;
      const folder = await folderOf.run({ input: name });
      // mkdir without recursive fails on a folder that is there: that id is taken
      const made =
        input.at !== undefined ||
        (await fs.mkdir(folder, { mode: 0o700 }).then(
          () => true,
          () => false,
        ));
      if (made) return { id, folder };

      taken.push(id);
    }
    throw new Error("no free folder for this name");
  },
});

// A new, random directory only. Paseo resolves its own home. Keep the
// terminal private and wait for permissions before putting any login there.
const linkedFolder = operation({
  label: "accounts.add.linkedFolder",
  depends: { link, loginTerminal },
  run: async (
    { link, loginTerminal },
    {
      input: { server, name },
      clock,
    }: { input: { server: string; name: string }; clock: { sleep: (ms: number) => Promise<void> } },
  ) => {
    const made = z
      .object({
        directoryPath: z.string(),
        error: z.nullish(z.string()),
        errorCode: z.nullish(z.string()),
      })
      .parse(await link.call("createProjectDirectory", [{ parentPath: "~", name }], server));

    const dir = made.directoryPath;
    const valid = () =>
      !made.error &&
      !made.errorCode &&
      dir.startsWith("/") &&
      dir.endsWith("/" + name) &&
      !dir.split("/").includes("..");
    if (!valid()) return "";

    const command =
      'test ! -L "$1" && test -d "$1" && chmod 700 "$1" 2>/dev/null && echo PRIVATE_OK || echo PRIVATE_FAILED; sleep 15';
    const { id } = await loginTerminal(server, PRIVATE_LOGIN, ["-c", command, "private", dir]);

    try {
      for (let attempt = 0; attempt < 20; attempt++) {
        await clock.sleep(400);
        const { lines } = z
          .object({ lines: z.array(z.string()) })
          .parse(await link.call("captureTerminal", [id, { stripAnsi: true }], server));
        const words = lines.map((line) => line.trim());
        if (words.includes("PRIVATE_OK")) return dir;
        if (words.includes("PRIVATE_FAILED")) break;
      }
      return "";
    } finally {
      await link.call("killTerminal", [id], server).catch(() => undefined);
    }
  },
});

/** A linked subscription starts disabled. Only a verified sign-in may activate it. */
export const profileWrite = operation({
  label: "accounts.add.write",
  depends: { link },
  run: async (
    { link },
    {
      input,
    }: {
      input: {
        at: string | undefined;
        ask: AccountAdd;
        id: string;
        folder: string;
        secret: string;
        additionalModels?: unknown[];
      };
    },
  ) => {
    const { at, ask, id, folder, secret } = input;
    const own = ask.harness === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
    const key = ask.kind === "token" ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY";
    const claude = ask.harness === "claude" && ask.kind === "subscription";
    const pending = claude || (at !== undefined && ask.kind === "subscription");
    const env = () =>
      at === undefined || pending
        ? { [own]: folder, ...(claude ? blankClaude : {}) }
        : { [key]: secret };
    const models = () =>
      claude && input.additionalModels ? { additionalModels: input.additionalModels } : {};
    const label = ask.name.trim() + (pending ? PENDING_LABEL : "");
    const profile = {
      extends: ask.harness,
      label,
      env: env(),
      ...models(),
      ...(pending ? { enabled: false } : {}),
    };

    return link.call("patchDaemonConfig", [{ providers: { [id]: profile } }], at).then(
      () => "",
      (failed: unknown) => (failed instanceof Error ? failed.message : String(failed)),
    );
  },
});

/** A token or a key kept in a profile's folder on this server, as Settings keeps one: "" when kept (or none to keep). */
export const secretKeep = operation({
  label: "accounts.add.keep",
  depends: { claudeToken, codexToken },
  run: async (
    { claudeToken, codexToken },
    {
      input,
    }: { input: { at: string | undefined; ask: AccountAdd; folder: string; secret: string } },
  ) => {
    const { at, ask, folder, secret } = input;
    // a subscription keeps no secret; a linked server keeps it in its env
    if (at !== undefined || ask.kind === "subscription") return "";

    const name = ask.kind === "token" ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY";
    const kept =
      ask.harness === "claude"
        ? await claudeToken.run({ input: { folder, token: secret, name } })
        : await codexToken.run({ input: { folder, token: secret } });

    switch (kept.kind) {
      case "saved":
        return "";
      case "refused":
        return kept.why;
      case "failed":
        return kept.error;
    }
  },
});

/**
 * Whether a profile's env (and, here, its folder) holds the token with this fingerprint: kept, other, or unread. Here
 * the token sits in a file whose read can fail as empty, so no token found here is unread, not a mismatch.
 */
export const printKept = operation({
  label: "accounts.add.kept.print",
  depends: { keptEnv, secretOf, printOf },
  run: async (
    { keptEnv, secretOf, printOf },
    {
      input,
    }: {
      input: {
        at: string | undefined;
        harness: string;
        env: Record<string, string>;
        print: string;
      };
    },
  ): Promise<"kept" | "other" | "unread"> => {
    const { at, harness, env, print } = input;
    const kept = await keptEnv.run({ input: { home: at === undefined, base: harness, env } });
    const secret = secretOf.run({ input: { ...kept, ...env } });
    if (secret.kind === "none") return at === undefined ? "unread" : "other";

    // a token's fingerprint is "tok:", an API key's "key:", as the book names them
    const prefix = secret.kind === "token" ? "tok" : "key";
    const same = printOf.run({ input: { prefix, secret: secret.secret } }) === print;
    return same ? "kept" : "other";
  },
});

/**
 * What a server's config, read back, says of the profile: kept (on its harness, and a token by its fingerprint), absent
 * (the read worked and the profile is not there), other (there, but not as written), or unread (no read: not known).
 * The daemon says nothing of what it kept, so only this read tells.
 */
export const keptBack = operation({
  label: "accounts.add.kept",
  depends: { configAt, printKept },
  run: async (
    { configAt, printKept },
    { input }: { input: { at: string | undefined; id: string; harness: string; print: string } },
  ): Promise<"kept" | "absent" | "other" | "unread"> => {
    const { at, id, harness, print } = input;
    const after = await configAt.run({ input: at });
    if (after.kind === "failed") return "unread";
    const set = after.config.providers?.[id];
    if (!set) return "absent";
    if (set.extends !== harness) return "other";
    if (!print) return "kept";

    const env = set.env ?? {};
    return printKept.run({ input: { at, harness, env, print } });
  },
});

/**
 * The profile's secret and its place in Paseo's config: the secret first (a profile Paseo shows never lacks its
 * login), then the config. failed: the secret was not kept, so nothing reached Paseo and the new folder goes again.
 * sent: Paseo's write threw, which does not prove it did not keep it (the line can drop after it saved); the folder
 * stays until a read proves the profile is not there.
 */
export const placeOn = operation({
  label: "accounts.add.place",
  depends: { fs: fsModule, secretKeep, profileWrite, usageReader },
  run: async (
    { fs, secretKeep, profileWrite, usageReader },
    {
      input,
    }: {
      input: {
        at: string | undefined;
        ask: AccountAdd;
        id: string;
        folder: string;
        secret: string;
        additionalModels?: unknown[];
      };
    },
  ) => {
    const { at, ask, folder, secret } = input;
    const lost = await secretKeep.run({ input: { at, ask, folder, secret } });
    if (lost) {
      if (at === undefined) await fs.rm(folder, { recursive: true, force: true });
      return { kind: "failed", why: lost } as const;
    }

    const why = await profileWrite.run({ input });
    usageReader.drop(at);
    return why ? ({ kind: "sent", why } as const) : ({ kind: "written" } as const);
  },
});

/**
 * After Paseo was asked to write (written, or sent: the call threw), only the read back decides: kept is added; absent
 * is failed, and the new folder here goes; a read that fails is unknown, and the folder stays.
 */
export const verdictOf = operation({
  label: "accounts.add.verdict",
  depends: { fs: fsModule, keptBack },
  run: async (
    { fs, keptBack },
    {
      input,
    }: {
      input: {
        at: string | undefined;
        id: string;
        folder: string;
        harness: string;
        print: string;
        name: string;
        /** why the write threw, already without the secret ("" when it did not) */
        threw: string;
      };
    },
  ): Promise<Pick<AccountAddedOn, "state" | "why" | "key">> => {
    const { at, id, folder, harness, print, name, threw } = input;
    const back = await keptBack
      .run({ input: { at, id, harness, print } })
      .catch(() => "unread" as const);
    if (back === "kept") return { state: "added", why: "" };
    // a token's fingerprint goes with it (never the token), so Check again knows it by its login
    if (back === "unread") {
      return {
        state: "unknown",
        why: `Not sure it arrived on ${name}.`,
        ...(print ? { key: print } : {}),
      };
    }

    // the read proves the profile is not there: its new folder (a token in it) goes
    if (back === "absent" && at === undefined) {
      await fs.rm(folder, { recursive: true, force: true });
    }
    return { state: "failed", why: threw || "Paseo did not keep the profile" };
  },
});

/**
 * The account on one server: its profile with a fresh id there (the server's route checked first), its secret kept in
 * its folder on this server before Paseo shows the profile, then read back, a token by its fingerprint. Once Paseo was
 * asked to write, only the read back decides: kept is added; absent is failed, and its new folder goes; a read that
 * fails is unknown ("not sure it arrived"), and the folder stays. An error never holds the secret, even when Paseo's
 * does.
 */
export const addOn = operation({
  label: "accounts.add.one",
  depends: {
    configAt,
    freshFolder,
    placeOn,
    verdictOf,
    scrubbed,
    linkedFolder,
    freeId,
    turn: configTurn,
    pendingProfile,
    isolatedLogin,
    subscriptionConflict,
  },
  run: async (
    {
      configAt,
      freshFolder,
      placeOn,
      verdictOf,
      scrubbed,
      linkedFolder,
      freeId,
      turn,
      pendingProfile,
      isolatedLogin,
      subscriptionConflict,
    },
    {
      input,
    }: {
      input: { target: Target; ask: AccountAdd; slug: string; secret: string; print: string };
    },
  ): Promise<AccountAddedOn> => {
    const { target, ask, slug, secret, print } = input;
    const at = target.server;
    const said = { server: target.id, name: target.name, id: "" };
    const plain = (text: string) => scrubbed.run({ input: { text, secret } });

    // The name lock surrounds this read and the write. A lost reply, even
    // across a restart, finds the original profile by its private folder.
    const request = () =>
      ask.kind === "subscription" && ask.requestId
        ? ".mission-profile-" + ask.requestId
        : undefined;
    const prefix = request();
    const suffix = () =>
      ask.harness === "claude" && ask.kind === "subscription"
        ? ask.sameRules === false
          ? "-own"
          : "-rules"
        : "";
    const mark = suffix();
    const local = () => prefix || (mark ? ".mission-profile" : undefined);
    const repeated = (config: Settings): AccountAddedOn | undefined => {
      if (!prefix) return undefined;
      const own = ask.harness === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
      const previous = Object.entries(config.providers ?? {}).find(([, set]) => {
        const name = set.env?.[own]?.split(/[/\\]/).at(-1);
        return name === prefix || name?.startsWith(prefix + "-");
      });
      if (!previous) return undefined;

      const [id, set] = previous;
      const label = pendingProfile.run({ input: set }) || set.label;
      if (set.extends !== ask.harness || label !== ask.name.trim()) {
        return { ...said, state: "failed", why: "This request already added a different profile." };
      }
      return { ...said, id, state: "added", why: "" };
    };

    const read = async () => {
      const got = await configAt.run({ input: at });
      if (got.kind === "failed" || !at || ask.kind !== "subscription") return got;
      const error = await subscriptionConflict.run({
        input: {
          server: at,
          name: target.name,
          base: ask.harness,
          provider: got.config.providers?.[ask.harness],
        },
      });
      return error ? { kind: "failed" as const, error } : got;
    };

    const confirm = async (id: string, folder: string): Promise<AccountAddedOn> => {
      const back = await configAt.run({ input: at });
      if (back.kind === "failed") {
        return {
          ...said,
          id,
          state: "unknown",
          why: "Not sure it arrived on " + target.name + ".",
        };
      }

      const set = back.config.providers?.[id];
      const own = ({ claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME" } as const)[ask.harness];
      const invalid = () =>
        set?.extends !== ask.harness ||
        set.env?.[own] !== folder ||
        !isolatedLogin.run({ input: { base: ask.harness, env: set.env, strict: true } }) ||
        pendingProfile.run({ input: set }) !== ask.name.trim();
      if (invalid()) {
        return {
          ...said,
          id,
          state: "failed",
          why: "Paseo did not keep the new profile switched off.",
        };
      }
      return { ...said, id, state: "added", why: "" };
    };

    const write = async (remote?: string): Promise<AccountAddedOn> => {
      const got = await read();
      if (got.kind === "failed") return { ...said, state: "failed", why: got.error };

      const prior = repeated(got.config);
      if (prior) return prior;

      const providers = got.config.providers ?? {};
      const taken = Object.keys(providers);
      const models = () => providers.claude?.additionalModels;
      const base = `${ask.harness}-${slug}`;
      const { id, folder } = remote
        ? { id: freeId.run({ input: { base, taken } }), folder: remote }
        : await freshFolder.run({ input: { base, taken, at, request: local(), suffix: mark } });
      const placed = await placeOn.run({
        input: {
          at,
          ask,
          id,
          folder,
          secret,
          additionalModels: models(),
        },
      });
      if (placed.kind === "failed") return { ...said, id, state: "failed", why: plain(placed.why) };

      const threw = placed.kind === "sent" ? plain(placed.why) : "";
      const name = target.name;
      const pending = () => remote || mark;
      if (pending()) return confirm(id, folder);
      const verdict = await verdictOf.run({
        input: { at, id, folder, harness: ask.harness, print, name, threw },
      });
      return { ...said, id, ...verdict };
    };
    const linked = async (at: string): Promise<AccountAddedOn> => {
      const before = await read();
      if (before.kind === "failed") return { ...said, state: "failed", why: before.error };
      const prior = repeated(before.config);
      if (prior) return prior;

      // The previous attempt may have created a directory but saved no profile.
      // Never take over a directory, even one named for this request.
      const name = (prefix ? prefix + "-" : ".mission-profile-") + crypto.randomUUID() + mark;
      const dir = await linkedFolder.run({ input: { server: at, name } }).catch(() => "");
      if (!dir) {
        return {
          ...said,
          state: "failed",
          why: "Paseo could not make a private sign-in folder.",
        };
      }
      return turn.run(at, () => write(dir));
    };
    try {
      if (at !== undefined && ask.kind === "subscription") return await linked(at);
      // Different names can compete for the same numbered profile id.
      return await turn.run(at, () => write());
    } catch (failed) {
      return {
        ...said,
        state: "failed",
        why: plain(String(failed instanceof Error ? failed.message : failed)),
      };
    }
  },
});

/** Why this ask cannot be added as it is ("" when it can). */
export const askWhy = operation({
  label: "accounts.add.why",
  run: (_, { input }: { input: { ask: AccountAdd; slug: string; secret: string } }) => {
    const { ask, slug, secret } = input;
    const token = ask.kind === "token";
    const why = [
      [!slug, "A name needs a letter or a digit."],
      [
        token && ask.harness !== "claude",
        "Codex has no long-term token: add its subscription or an API key.",
      ],
      [token && ask.servers.length !== 1, "A token runs on one server."],
      [
        ask.kind !== "subscription" && !/^\S{8,}$/.test(secret),
        "A token or a key is one word of 8 signs or more.",
      ],
    ] as const;

    return why.find(([holds]) => holds)?.[1] ?? "";
  },
});

/** Codex API keys are written to a local file. */
export const farWhy = operation({
  label: "accounts.add.far",
  run: (_, { input }: { input: { ask: AccountAdd; chosen: readonly Target[] } }) => {
    const { ask, chosen } = input;
    const far = chosen.find((one) => one.server !== undefined);
    if (!far) return "";

    return ask.harness === "codex" && ask.kind === "apikey"
      ? "Codex keeps its key in its own folder; Mission writes it there only on this server."
      : "";
  },
});

/** The servers picked, as the link reaches them; or why not: one is not online, or one cannot take this ask. */
export const pickedOf = operation({
  label: "accounts.add.picked",
  depends: { farWhy },
  run: ({ farWhy }, { input }: { input: { ask: AccountAdd; targets: readonly Target[] } }) => {
    const { ask, targets } = input;
    const missing = ask.servers.find((id) => !targets.some((one) => one.id === id));
    if (missing !== undefined) {
      return { kind: "refused", why: `${missing} is not online now.` } as const;
    }

    const chosen = targets.filter((one) => ask.servers.includes(one.id));
    const why = farWhy.run({ input: { ask, chosen } });
    return why ? ({ kind: "refused", why } as const) : ({ kind: "picked", chosen } as const);
  },
});

/** Each place the token is on, taken off: "" when all are off, else why not (never the token). */
export const takeOff = operation({
  label: "accounts.add.takeoff",
  depends: { tokenOff, scrubbed },
  run: async (
    { tokenOff, scrubbed },
    { input }: { input: { places: readonly TokenPlace[]; secret: string } },
  ) => {
    for (const place of input.places) {
      const off = await tokenOff.run({ input: { place, secret: input.secret } });
      switch (off.kind) {
        case "off":
          break;
        case "failed":
          return `Could not take the token off ${place.name}: ${scrubbed.run({ input: { text: off.error, secret: input.secret } })}.`;
      }
    }
    return "";
  },
});

/**
 * The servers Mission did not read now whose last read had this token, by the file of the logins seen
 * (account-book.server.ts): a server offline now may still run it.
 */
export const savedPlaces = operation({
  label: "accounts.add.saved",
  depends: { seenFile, seenRead },
  run: async (
    { seenFile, seenRead },
    { input }: { input: { print: string; read: readonly string[]; listed: unknown } },
  ) => {
    const seen = await seenRead.run({ input: seenFile.run() });
    const listed = directorySaid.safeParse(input.listed);
    const hosts = listed.success ? listed.data.hosts : [];
    return seen
      .filter((one) => one.key === input.print && !input.read.includes(one.server))
      .map((one) => hosts.find((host) => host.serverId === one.server)?.label || one.server);
  },
});

/** Before a move: the first place a lead runs on, refused (its server row moves them); else the places to move from. */
export const heldOf = operation({
  label: "accounts.add.held",
  depends: { leadsWhy },
  run: async (
    { leadsWhy },
    { input: places }: { input: readonly TokenPlace[] },
  ): Promise<
    | { kind: "refused"; why: string; leads: { server: string; provider: string } }
    | { kind: "move"; places: readonly TokenPlace[] }
  > => {
    for (const place of places) {
      const why = await leadsWhy.run({ input: place });
      if (why) return { kind: "refused", why, leads: { server: place.server, provider: place.id } };
    }
    return { kind: "move", places };
  },
});

/**
 * The token guard: the token looked for on every server online, and in the last reads of those offline. Here already,
 * on a server offline, or a server not read: refused; on another server: "elsewhere", unless the ask moves it (no lead
 * on it there). free: nobody has it.
 */
export const tokenGuard = operation({
  label: "accounts.add.guard",
  depends: { tokenPlaces, savedPlaces, heldOf },
  run: async (
    { tokenPlaces, savedPlaces, heldOf },
    {
      input,
    }: {
      input: {
        targets: readonly Target[];
        here: Target;
        print: string;
        move: boolean;
        listed: unknown;
        /** the profile a replace writes to: its own place is not another one */
        self?: string;
      };
    },
  ) => {
    const { targets, here, print, move, listed, self } = input;
    const found = await tokenPlaces.run({ input: { targets, print } });
    if (found.kind === "failed") return { kind: "refused", why: found.why } as const;
    const places = found.places.filter((one) => one.server !== here.id || one.id !== self);

    const read = targets.map((one) => one.id);
    const [offline] = await savedPlaces.run({ input: { print, read, listed } });
    if (offline) {
      return {
        kind: "refused",
        why: `This token runs on ${offline}, offline now. A token runs on one server.`,
      } as const;
    }

    const same = places.find((one) => one.server === here.id);
    if (same) {
      return {
        kind: "refused",
        why: `This token already runs on ${here.name} as ${same.set.label || same.id}.`,
      } as const;
    }

    const [elsewhere] = places;
    // With no other match, the only possible hit is the profile being saved again.
    if (!elsewhere) return { kind: "free", unchanged: found.places.length > 0 } as const;
    if (!move) {
      return { kind: "elsewhere", server: elsewhere.name, provider: elsewhere.id } as const;
    }
    return heldOf.run({ input: places });
  },
});

/** Keeps where tokens are now in the file of the logins seen, so the guard knows them while a server is offline. */
export const placedKeep = operation({
  label: "accounts.add.placed",
  depends: { seenFile, seenWrite, seenTick },
  run: (
    { seenFile, seenWrite, seenTick },
    {
      input,
      clock,
    }: {
      /** set: a verified save put this login there; else what one set before is no longer waited for */
      input: readonly { server: string; provider: string; key: string; set?: boolean }[];
      clock: { currentTimeMillis: () => number };
    },
  ) => {
    const at = new Date(clock.currentTimeMillis()).toISOString();
    const now = input.map(({ set, ...one }) => ({
      ...one,
      at,
      seq: seenTick.next(),
      set: set ? { key: one.key, at } : undefined,
    }));
    return seenWrite.run({ input: { path: seenFile.run(), now } });
  },
});

/**
 * Move it here, step 1: the token taken off every other place, then those servers read again to confirm it left.
 * Nothing is written here until it has. null: it left.
 */
export const leaveFrom = operation({
  label: "accounts.add.move.off",
  depends: { takeOff, tokenPlaces, placedKeep },
  run: async (
    { takeOff, tokenPlaces, placedKeep },
    {
      input,
    }: {
      input: {
        places: readonly TokenPlace[];
        here: Target;
        targets: readonly Target[];
        print: string;
        secret: string;
      };
    },
  ): Promise<Stop | null> => {
    const { places, here, targets, print, secret } = input;
    if (!places.length) return null;

    const nothing = `Nothing was written on ${here.name}.`;
    const stopped = await takeOff.run({ input: { places, secret } });
    if (stopped) return { kind: "failed", error: `${stopped} ${nothing}` };

    const there = targets.filter((one) => places.some((place) => place.server === one.id));
    const names = there.map((one) => one.name).join(", ");
    const again = await tokenPlaces.run({ input: { targets: there, print } });
    if (again.kind === "failed") {
      return { kind: "refused", why: `Could not confirm it left ${names}. ${nothing}` };
    }
    const [still] = again.places;
    if (still) return { kind: "refused", why: `The token is still on ${still.name}. ${nothing}` };

    await placedKeep.run({
      input: places.map((place) => ({ server: place.server, provider: place.id, key: "" })),
    });
    return null;
  },
});

/** One add of a token at a time for each fingerprint in this server: the guard through the write, moves too. */
export const printLocks = resource({
  label: "accounts.add.locks",
  factory: () => {
    const tails = new Map<string, Promise<unknown>>();
    return {
      run: <T>(key: string, work: () => Promise<T>): Promise<T> => {
        const next = (tails.get(key) ?? Promise.resolve()).then(work, work);
        const tail = next.catch(() => undefined);
        tails.set(key, tail);
        void tail.then(() => (tails.get(key) === tail ? tails.delete(key) : false));
        return next;
      },
    };
  },
});

/**
 * What a token's add says once it was saved here (kept in the file of the logins seen), or not: a move's token then is
 * on no server (adrift, with the server it left; the dialog still holds it). Not known (unknown): it may be here, so it
 * is kept as here too (the guard then stops a second copy while here is offline), and a move says where it came from;
 * no recovery write is offered until a read says.
 */
export const savedHere = operation({
  label: "accounts.add.saved.here",
  depends: { placedKeep },
  run: async (
    { placedKeep },
    {
      input,
    }: {
      input: { one: AccountAddedOn; from: TokenPlace | undefined; here: Target; print: string };
    },
  ): Promise<Extract<AccountAdded, { kind: "added" | "adrift" }>> => {
    const { one, from, here, print } = input;
    if (one.state === "unknown") {
      await placedKeep.run({ input: [{ server: here.id, provider: one.id, key: print }] });
      const left = from ? { from: { server: from.server, name: from.name } } : {};
      return { kind: "added", servers: [one], ...left };
    }
    if (one.state === "failed" && from) {
      return {
        kind: "adrift",
        why: `Not saved on ${here.name}: ${one.why}. The token left ${from.name}, so it is on no server now.`,
        from: { server: from.server, name: from.name },
      };
    }
    if (one.state === "failed") return { kind: "added", servers: [one] };

    await placedKeep.run({ input: [{ server: here.id, provider: one.id, key: print, set: true }] });
    return { kind: "added", servers: [one] };
  },
});

/**
 * A token on its one server, in its fingerprint's lock: the guard; a move takes it off its other places first and
 * confirms it left; then it is saved and read back here, and kept in the file of the logins seen. A move whose save here
 * fails leaves the token on no server: adrift, with the server it left (the dialog still holds the token).
 */
export const tokenAdd = operation({
  label: "accounts.add.token",
  depends: { tokenGuard, leaveFrom, addOn, savedHere },
  run: async (
    { tokenGuard, leaveFrom, addOn, savedHere },
    {
      input,
    }: {
      input: {
        ask: AccountAdd;
        targets: readonly Target[];
        here: Target;
        slug: string;
        secret: string;
        print: string;
        listed: unknown;
      };
    },
  ): Promise<AccountAdded> => {
    const { ask, targets, here, slug, secret, print, listed } = input;
    const move = ask.move === true;
    const guard = await tokenGuard.run({ input: { targets, here, print, move, listed } });
    if (guard.kind !== "free" && guard.kind !== "move") return guard;

    const places = guard.kind === "move" ? guard.places : [];
    const left = await leaveFrom.run({ input: { places, here, targets, print, secret } });
    if (left) return left;

    const one = await addOn.run({
      input: { target: here, ask, slug, secret, print },
      tags: [foldersChecked(true)],
    });
    return savedHere.run({ input: { one, from: places[0], here, print } });
  },
});

/** A Claude API key's fingerprint, to read it back by (codex login confirms a Codex key itself); none: "". */
const keyPrint = operation({
  label: "accounts.add.keyprint",
  depends: { printOf },
  run: ({ printOf }, { input: { ask, secret } }: { input: { ask: AccountAdd; secret: string } }) =>
    secret && ask.harness === "claude" ? printOf.run({ input: { prefix: "key", secret } }) : "",
});

/**
 * Adds an account: a profile with its name on each server picked. A token is added in its fingerprint's lock, after the
 * token guard (tokenAdd).
 */
export const accountAdd = operation({
  label: "accounts.add",
  input: paseoApi["accounts.add"].input,
  depends: { link, targetsOf, askWhy, pickedOf, printOf, printLocks, tokenAdd, addOn, keyPrint },
  run: async (
    { link, targetsOf, askWhy, pickedOf, printOf, printLocks, tokenAdd, addOn, keyPrint },
    { input: ask },
  ): Promise<AccountAdded> => {
    const slug = ask.name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    // a subscription pastes nothing
    const secret = ask.kind === "subscription" ? "" : (ask.secret || "").trim();
    const why = askWhy.run({ input: { ask, slug, secret } });
    if (why) return { kind: "refused", why };

    const listed = await link.call("listHosts", []).catch(() => null);
    const targets = targetsOf.run({ input: listed });
    const picked = pickedOf.run({ input: { ask, targets } });
    if (picked.kind === "refused") return picked;

    // one add of a name at a time: the second reads the first's profile, and takes the next id
    const named = <T>(work: () => Promise<T>) => printLocks.run(`${ask.harness}-${slug}`, work);
    const [here] = picked.chosen;
    if (ask.kind === "token" && here) {
      const print = printOf.run({ input: { prefix: "tok", secret } });
      const input = { ask, targets, here, slug, secret, print, listed };
      return printLocks.run(print, () => named(() => tokenAdd.run({ input })));
    }

    const print = keyPrint.run({ input: { ask, secret } });
    return named(async () => {
      const servers = [];
      for (const target of picked.chosen) {
        servers.push(await addOn.run({ input: { target, ask, slug, secret, print } }));
      }
      return { kind: "added", servers };
    });
  },
});

/**
 * Whether a replace on this profile needs no token guard: not on Claude (its base as profileToken finds it, so Paseo's
 * own claude with a folder is guarded too), or a Claude profile that holds an API key, not a token (a replace keeps its
 * kind, and a key is not a token that runs on one server).
 */
const unguarded = operation({
  label: "accounts.add.replace.key",
  depends: { keptEnv },
  run: async ({ keptEnv }, { input: { id, set } }: { input: { id: string; set?: Provider } }) => {
    if ((set?.extends ?? id) !== "claude") return true;

    // the folder's settings alone, as the writer reads them (claudeToken): a key only in the provider's env is not kept
    // there, and the writer puts a token in its place (codex on the live.p2 review)
    const env = set?.env ?? {};
    const kept = await keptEnv.run({ input: { home: true, base: "claude", env } });
    return Boolean(kept.ANTHROPIC_API_KEY) && !kept.CLAUDE_CODE_OAUTH_TOKEN;
  },
});

/** What a replace says when the token guard stops it: why, never the token. */
export const replaceWhy = operation({
  label: "accounts.add.replace.why",
  run: (
    _,
    {
      input: guard,
    }: {
      input:
        | { kind: "refused"; why: string }
        | { kind: "elsewhere"; server: string; provider: string };
    },
  ): Extract<ProfileTokenSaved, { kind: "refused" }> =>
    guard.kind === "refused"
      ? guard
      : {
          kind: "refused",
          why: `This token runs on ${guard.server} as ${guard.provider}. A token runs on one server: Add an account moves it here.`,
        },
});

/**
 * A new token for a Claude profile of this server (an account's Replace token): the token guard first, in its
 * fingerprint's lock, as an add has it (codex on the ship review: a replace could run a token on two servers). The
 * profile's own place does not count; a Codex key has no fingerprint, and goes as it is.
 */
export const tokenReplace = operation({
  label: "accounts.add.replace",
  input: paseoApi["profiles.token"].input,
  depends: {
    link,
    configAt,
    targetsOf,
    printOf,
    printLocks,
    tokenGuard,
    replaceWhy,
    profileToken,
    settingsReaders,
    unguarded,
    forgetLogin,
    placedKeep,
  },
  run: async (
    {
      link,
      configAt,
      targetsOf,
      printOf,
      printLocks,
      tokenGuard,
      replaceWhy,
      profileToken,
      settingsReaders,
      unguarded,
      forgetLogin,
      placedKeep,
    },
    { input },
  ): Promise<ProfileTokenSaved> => {
    const got = await configAt.run({ input: undefined });
    if (got.kind === "failed") return { kind: "failed", error: got.error };
    const set = got.config.providers?.[input.id];
    if (await unguarded.run({ input: { id: input.id, set } })) return profileToken.run({ input });

    // A silent server also stops the token guard. If it was a known reader,
    // give the person the specific conflict instead of just a connection error.
    const conflict = async () => {
      const folder = set?.env?.CLAUDE_CONFIG_DIR;
      if (!folder) return "";
      const saved = { folder, id: input.id, providers: got.config.providers ?? {} };
      return settingsReaders.run({ input: saved, tags: [foldersChecked(true)] }).then(
        (result) => result.why,
        () => "",
      );
    };

    const print = printOf.run({ input: { prefix: "tok", secret: input.token.trim() } });
    return printLocks.run(print, async () => {
      // no list of the servers: no one can say the token is not on one of them
      const listed = await link.call("listHosts", []).catch(() => null);
      const targets = targetsOf.run({ input: listed });
      const [here] = targets;
      if (!directorySaid.safeParse(listed).success || !here?.id) {
        return { kind: "refused", why: "Mission cannot read the servers it links to. Try again." };
      }

      const self = input.id;
      const guard = await tokenGuard.run({
        input: { targets, here, print, move: false, listed, self },
      });
      if (guard.kind === "refused") {
        return { kind: "refused", why: (await conflict()) || guard.why };
      }
      if (guard.kind === "elsewhere") return replaceWhy.run({ input: guard });

      // Only a different token starts a new history of plan checks on this profile.
      const replaced = async () => {
        if (guard.kind !== "free" || guard.unchanged) return;
        const place = { server: here.id, provider: input.id };
        await forgetLogin.run({ input: place });
        await placedKeep.run({ input: [{ ...place, key: print, set: true }] });
      };
      const saved = await profileToken.run({ input, tags: [foldersChecked(true)] });
      if (saved.kind === "saved") await replaced();
      return saved;
    });
  },
});
