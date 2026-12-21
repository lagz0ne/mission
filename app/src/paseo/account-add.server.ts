import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { HOST_MS, keptEnv, printOf, secretOf, targetsOf } from "./account-book.server";
import type { AccountAdd, AccountAdded, AccountAddedOn } from "./account-contract";
import { leadInventory, type Provider, type Settings } from "./accounts.server";
import { link } from "./bridge.server";
import { paseoApi } from "./contract";
import { fsModule, jsonOf, textOf } from "./own.server";
import { settingsSaid } from "./profile-cli.server";
import { claudeToken, codexToken, osModule, profilesHome } from "./profiles.server";

// Accounts > Add an account (docs/research/horrible-account/ux.md 5.1): a profile on each server picked, named by the
// human, built on Claude Code or Codex. A subscription gets a folder of its own and signs in next; a token or an API
// key is saved with it. A token runs on one server (5.4): before it is saved, every server is asked for its
// fingerprint (account-book.server.ts), and one found on another server stops the add, or moves it here. The token is
// never in an answer, an error or a log.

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

/** One server's config, or why not: it failed, or did not answer in HOST_MS. */
export const configAt = operation({
  label: "accounts.add.config",
  depends: { link },
  run: async (
    { link },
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
    const read = link.call("getDaemonConfig", [], at).then(
      (data) => {
        const said = settingsSaid.safeParse(data);
        return said.success
          ? ({ kind: "read", config: said.data.config } as const)
          : ({ kind: "failed", error: "its config does not read" } as const);
      },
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
  depends: { configAt, keptEnv, secretOf, printOf },
  run: async (
    { configAt, keptEnv, secretOf, printOf },
    { input }: { input: { targets: readonly Target[]; print: string } },
  ): Promise<{ kind: "read"; places: TokenPlace[] } | { kind: "failed"; why: string }> => {
    const read = await Promise.all(
      input.targets.map(async (target) => {
        const got = await configAt.run({ input: target.server });
        if (got.kind === "failed") return { target, error: got.error, places: [] };

        const places = await Promise.all(
          Object.entries(got.config.providers ?? {}).map(async ([id, set]) => {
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
  depends: { fs: fsModule, textOf, jsonOf },
  run: async ({ fs, textOf, jsonOf }, { input: folder }: { input: string }) => {
    const file = `${folder}/settings.json`;
    const read = z
      .looseObject({ env: z.optional(z.record(z.string(), z.string())) })
      .safeParse(jsonOf.run({ input: await textOf.run({ input: file }) }));
    if (!read.success || read.data.env?.CLAUDE_CODE_OAUTH_TOKEN === undefined) return "kept";

    const env = Object.fromEntries(
      Object.entries(read.data.env).filter(([key]) => key !== "CLAUDE_CODE_OAUTH_TOKEN"),
    );
    await fs.writeFile(file, `${JSON.stringify({ ...read.data, env }, null, 2)}\n`, {
      mode: 0o600,
    });
    await fs.chmod(file, 0o600);
    return "removed";
  },
});

/** Why a token cannot come off its place yet: the leads that run on it there ("" when none). */
export const leadsWhy = operation({
  label: "accounts.add.leads",
  depends: { leadInventory },
  run: async ({ leadInventory }, { input: place }: { input: TokenPlace }) => {
    const leads = (await leadInventory.run({ input: place.server })).filter(
      (one) => one.provider === place.id,
    );
    if (!leads.length) return "";

    const count = leads.length === 1 ? "1 lead runs" : `${leads.length} leads run`;
    return `${count} on it on ${place.name}. Move them to another account on ${place.name} first (its server row: Turn off moves them), then move the token.`;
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

/**
 * Takes a token off its place: out of the profile's folder (this server) and its env, the profile off when it has no
 * other login. Held while a lead runs on it there.
 */
export const tokenOff = operation({
  label: "accounts.add.move",
  depends: { link, leadsWhy, offPatch, claudeTokenOff },
  run: async (
    { link, leadsWhy, offPatch, claudeTokenOff },
    { input: place }: { input: TokenPlace },
  ): Promise<
    { kind: "off" } | { kind: "held"; why: string } | { kind: "failed"; error: string }
  > => {
    try {
      const why = await leadsWhy.run({ input: place });
      if (why) return { kind: "held", why };

      const folder = place.at === undefined ? place.set.env?.CLAUDE_CONFIG_DIR : undefined;
      if (folder) await claudeTokenOff.run({ input: folder });

      const patch = offPatch.run({ input: place });
      if (patch) {
        await link.call("patchDaemonConfig", [{ providers: { [place.id]: patch } }], place.at);
      }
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

/** Where a profile keeps its sign-in: its own folder, where this server keeps profiles' folders. */
export const folderOf = operation({
  label: "accounts.add.folder",
  depends: { os: osModule, profilesHome },
  run: async ({ os, profilesHome }, { input: id }: { input: string }) =>
    `${await profilesHome.run()}${os.platform() === "win32" ? "\\" : "/"}${id}`,
});

/**
 * The profile in Paseo's config on one server: built on its harness, with its name; its folder (made 0700 on this
 * server) for a subscription or a secret kept here; on a linked server a token or a key in its env.
 */
export const profileWrite = operation({
  label: "accounts.add.write",
  depends: { link, fs: fsModule },
  run: async (
    { link, fs },
    {
      input,
    }: {
      input: {
        at: string | undefined;
        ask: AccountAdd;
        id: string;
        folder: string;
        secret: string;
      };
    },
  ) => {
    const { at, ask, id, folder, secret } = input;
    if (at === undefined) {
      await fs.mkdir(folder, { recursive: true, mode: 0o700 });
      await fs.chmod(folder, 0o700);
    }

    const own = ask.harness === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
    const key = ask.kind === "token" ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY";
    const subscription = ask.kind === "subscription";
    const env = {
      ...(at === undefined || subscription ? { [own]: folder } : {}),
      ...(at !== undefined && !subscription ? { [key]: secret } : {}),
    };
    await link.call(
      "patchDaemonConfig",
      [{ providers: { [id]: { extends: ask.harness, label: ask.name.trim(), env } } }],
      at,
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

/** Whether a server's config, read back, holds the profile on its harness: the daemon says nothing of what it kept. */
export const keptBack = operation({
  label: "accounts.add.kept",
  depends: { configAt },
  run: async (
    { configAt },
    { input }: { input: { at: string | undefined; id: string; harness: string } },
  ) => {
    const after = await configAt.run({ input: input.at });
    return after.kind === "read" && after.config.providers?.[input.id]?.extends === input.harness;
  },
});

/**
 * The account on one server: its profile with a free id there, a secret kept in its folder on this server, then read
 * back (the daemon says nothing of what it kept). An error never holds the secret, even when Paseo's does.
 */
export const addOn = operation({
  label: "accounts.add.one",
  depends: { configAt, freeId, folderOf, profileWrite, secretKeep, keptBack },
  run: async (
    { configAt, freeId, folderOf, profileWrite, secretKeep, keptBack },
    { input }: { input: { target: Target; ask: AccountAdd; slug: string; secret: string } },
  ): Promise<AccountAddedOn> => {
    const { target, ask, slug, secret } = input;
    const at = target.server;
    const said = { server: target.id, name: target.name, id: "" };
    const plain = (text: string) => (secret ? text.split(secret).join("•••") : text);

    try {
      const got = await configAt.run({ input: at });
      if (got.kind === "failed") return { ...said, state: "failed", why: got.error };

      const taken = Object.keys(got.config.providers ?? {});
      const id = freeId.run({ input: { base: `${ask.harness}-${slug}`, taken } });
      const folder = await folderOf.run({ input: id });
      await profileWrite.run({ input: { at, ask, id, folder, secret } });

      const why = await secretKeep.run({ input: { at, ask, folder, secret } });
      if (why) return { ...said, id, state: "failed", why: plain(why) };

      return (await keptBack.run({ input: { at, id, harness: ask.harness } }))
        ? { ...said, id, state: "added", why: "" }
        : { ...said, id, state: "failed", why: "Paseo did not keep the profile" };
    } catch (failed) {
      const error = failed instanceof Error ? failed.message : String(failed);
      return { ...said, state: "failed", why: plain(error) };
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

/**
 * The servers picked, as the link reaches them; or why not: one is not online, or a Codex key is asked on a linked
 * server (Codex keeps its key in its folder, which Mission writes only here).
 */
export const pickedOf = operation({
  label: "accounts.add.picked",
  run: (_, { input }: { input: { ask: AccountAdd; targets: readonly Target[] } }) => {
    const { ask, targets } = input;
    const missing = ask.servers.find((id) => !targets.some((one) => one.id === id));
    if (missing !== undefined) {
      return { kind: "refused", why: `${missing} is not online now.` } as const;
    }

    const chosen = targets.filter((one) => ask.servers.includes(one.id));
    const far = chosen.some((one) => one.server !== undefined);
    if (ask.harness === "codex" && ask.kind === "apikey" && far) {
      return {
        kind: "refused",
        why: "Codex keeps its key in its own folder; Mission writes it there only on this server.",
      } as const;
    }
    return { kind: "picked", chosen } as const;
  },
});

/** Each place the token is on, taken off; null when all are off, else the answer that stops the add. */
export const takeOff = operation({
  label: "accounts.add.takeoff",
  depends: { tokenOff },
  run: async (
    { tokenOff },
    { input }: { input: { places: readonly TokenPlace[]; secret: string } },
  ): Promise<Stop | null> => {
    for (const place of input.places) {
      const off = await tokenOff.run({ input: place });
      switch (off.kind) {
        case "off":
          break;
        case "held":
          return { kind: "refused", why: off.why };
        case "failed":
          // never the token, even when Paseo's error holds it
          return { kind: "failed", error: off.error.split(input.secret).join("•••") };
      }
    }
    return null;
  },
});

/** After a move: the token must be gone from every server before it is saved here; null when it is. */
export const goneCheck = operation({
  label: "accounts.add.gone",
  depends: { tokenPlaces },
  run: async (
    { tokenPlaces },
    { input }: { input: { targets: readonly Target[]; print: string } },
  ): Promise<Extract<Stop, { kind: "refused" }> | null> => {
    const again = await tokenPlaces.run({ input });
    const still = again.kind === "read" ? again.places[0]?.name : "a server Mission cannot read";
    return still
      ? { kind: "refused", why: `The token is still on ${still}; nothing was saved here.` }
      : null;
  },
});

/**
 * The token guard: the token looked for on every server. Here already, or a server not read: refused; on another
 * server: "elsewhere", unless the ask moves it (taken off there, and gone everywhere after). null: it may be saved.
 */
export const tokenGuard = operation({
  label: "accounts.add.guard",
  depends: { printOf, tokenPlaces, takeOff, goneCheck },
  run: async (
    { printOf, tokenPlaces, takeOff, goneCheck },
    {
      input,
    }: { input: { targets: readonly Target[]; here: Target; secret: string; move: boolean } },
  ): Promise<Exclude<AccountAdded, { kind: "added" }> | null> => {
    const { targets, here, secret, move } = input;
    const print = printOf.run({ input: { prefix: "tok", secret } });
    const found = await tokenPlaces.run({ input: { targets, print } });
    if (found.kind === "failed") return { kind: "refused", why: found.why };

    const same = found.places.find((one) => one.server === here.id);
    if (same) {
      const as = same.set.label || same.id;
      return { kind: "refused", why: `This token already runs on ${here.name} as ${as}.` };
    }

    const [elsewhere] = found.places;
    if (!elsewhere) return null;
    if (!move) return { kind: "elsewhere", server: elsewhere.name, provider: elsewhere.id };

    const stopped = await takeOff.run({ input: { places: found.places, secret } });
    return stopped ?? (await goneCheck.run({ input: { targets, print } }));
  },
});

/** The token guard for a token's one server; null for a subscription or a key (a key may sit on many servers). */
export const guardOf = operation({
  label: "accounts.add.guard.of",
  depends: { tokenGuard },
  run: async (
    { tokenGuard },
    {
      input,
    }: {
      input: {
        ask: AccountAdd;
        targets: readonly Target[];
        chosen: readonly Target[];
        secret: string;
      };
    },
  ) => {
    const { ask, targets, chosen, secret } = input;
    const [here] = chosen;
    if (ask.kind !== "token" || !here) return null;

    return tokenGuard.run({ input: { targets, here, secret, move: ask.move === true } });
  },
});

/**
 * Adds an account: a profile with its name on each server picked. A token is first looked for on every server: on
 * another one it stops here ("elsewhere"), unless the ask moves it (taken off there, then saved here).
 */
export const accountAdd = operation({
  label: "accounts.add",
  input: paseoApi["accounts.add"].input,
  depends: { link, targetsOf, askWhy, pickedOf, guardOf, addOn },
  run: async (
    { link, targetsOf, askWhy, pickedOf, guardOf, addOn },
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

    const targets = targetsOf.run({ input: await link.call("listHosts", []).catch(() => null) });
    const picked = pickedOf.run({ input: { ask, targets } });
    if (picked.kind === "refused") return picked;

    const stopped = await guardOf.run({ input: { ask, targets, chosen: picked.chosen, secret } });
    if (stopped) return stopped;

    const servers = [];
    for (const target of picked.chosen) {
      servers.push(await addOn.run({ input: { target, ask, slug, secret } }));
    }
    return { kind: "added", servers };
  },
});
