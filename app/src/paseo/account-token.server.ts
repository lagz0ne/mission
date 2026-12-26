import { operation } from "@tinkered/core";

import {
  configAt,
  placedKeep,
  printLocks,
  replaceWhy,
  scrubbed,
  tokenGuard,
  tokenReplace,
} from "./account-add.server";
import { directorySaid, printOf, secretOf, targetsOf } from "./account-book.server";
import { forgetLogin } from "./account-probes.server";
import { noteChange } from "./account-reload.server";
import { link } from "./bridge.server";
import { configTurn } from "./config-turn.server";
import { paseoApi, type ProfileTokenSaved } from "./contract";

// Replace token on a linked server: Mission cannot reach the folders there, so the token is the one Add an account put
// in the profile's env in that server's Paseo config. Paseo (0.21 and 0.22) has one call for it, patchDaemonConfig. It
// answers nothing of what it kept, so a read back by the token's fingerprint decides. The token goes over the link to
// that server only: no error, no file and no trace of Mission holds it, so an error of Paseo is caught and cleaned here.

type Far = { server: string; id: string; token: string };

/** What a linked server holds for a profile after the write: the new token, the one before, another login, or no read. */
const farBack = operation({
  label: "accounts.token.back",
  depends: { configAt, secretOf, printOf },
  run: async (
    { configAt, secretOf, printOf },
    { input }: { input: { server: string; id: string; print: string; was: string } },
  ): Promise<"kept" | "was" | "other" | "unread"> => {
    const got = await configAt.run({ input: input.server });
    if (got.kind === "failed") return "unread";

    const { kind, secret } = secretOf.run({ input: got.config.providers?.[input.id]?.env ?? {} });
    if (kind !== "token") return "other";
    const print = printOf.run({ input: { prefix: "tok", secret } });
    if (print === input.print) return "kept";
    return print === input.was ? "was" : "other";
  },
});

/** The env to write with the new token, and the fingerprint of the token before; or why none is written. */
const farEnv = operation({
  label: "accounts.token.env",
  depends: { configAt, secretOf, printOf },
  run: async (
    { configAt, secretOf, printOf },
    { input: { server, id, token, name } }: { input: Far & { name: string } },
  ) => {
    const got = await configAt.run({ input: server });
    if (got.kind === "failed") return got;

    const set = got.config.providers?.[id] ?? {};
    const old = secretOf.run({ input: set.env ?? {} });
    if (old.kind !== "token" || (set.extends ?? id) !== "claude") {
      return {
        kind: "refused",
        why: `Mission can replace only a Claude token on ${name}.`,
      } as const;
    }
    return {
      kind: "ready",
      env: { ...set.env, CLAUDE_CODE_OAUTH_TOKEN: token },
      was: printOf.run({ input: { prefix: "tok", secret: old.secret } }),
    } as const;
  },
});

/** A failure that changed nothing, in words without the token. */
const farStays = operation({
  label: "accounts.token.stays",
  depends: { scrubbed },
  run: (
    { scrubbed },
    { input: { error, token, name } }: { input: { error: string; token: string; name: string } },
  ) => {
    const text = scrubbed.run({ input: { text: error, secret: token } }).replace(/\.$/, "");
    return { kind: "failed", error: `${text}. The old token stays on ${name}.` } as const;
  },
});

/**
 * The new token in the profile's env there, in the server's config turn, then read back. Only that one key changes; the
 * other keys of the env go with it as read, for Paseo keeps on disk only those a patch has. Its hash is kept, so
 * Accounts knows where the token is, and when that server shows another login than the one set here.
 */
const farWrite = operation({
  label: "accounts.token.write",
  depends: { link, turn: configTurn, farEnv, farStays, farBack, placedKeep },
  run: (
    { link, turn, farEnv, farStays, farBack, placedKeep },
    { input }: { input: Far & { name: string; print: string } },
  ): Promise<ProfileTokenSaved> => {
    const { server, id, token, name, print } = input;
    const place = { server, provider: id, key: print };
    const stays = (error: string) => farStays.run({ input: { error, token, name } });

    return turn.run(server, async () => {
      const next = await farEnv.run({ input: { server, id, token, name } });
      if (next.kind === "failed") return stays(next.error);
      if (next.kind === "refused") return next;

      const { env, was } = next;
      const remember = async (set: boolean) => {
        if (print !== was) await placedKeep.run({ input: [{ ...place, set }] });
      };
      const threw = await link
        .call("patchDaemonConfig", [{ providers: { [id]: { env } } }], server)
        .then(
          () => "Paseo did not keep it",
          (failed: unknown) => (failed instanceof Error ? failed.message : String(failed)),
        );

      switch (await farBack.run({ input: { server, id, print, was } })) {
        case "kept":
          await remember(true);
          return { kind: "saved" };
        case "was":
          return stays(threw);
        case "other":
          return { kind: "refused", why: "This server uses another login now." };
        case "unread":
          // it may be there: no other server takes it, and the login set there before is no longer waited for
          await remember(false);
          return {
            kind: "refused",
            why: `Not sure the token arrived on ${name}. Open the account again to check.`,
          };
      }
    });
  },
});

/**
 * A new token for a Claude profile of a linked server, in its fingerprint's lock: the token guard first, as on this
 * server; then written there.
 */
const tokenFar = operation({
  label: "accounts.token.far",
  depends: {
    link,
    targetsOf,
    printOf,
    printLocks,
    tokenGuard,
    replaceWhy,
    farWrite,
    forgetLogin,
  },
  run: async (
    { link, targetsOf, printOf, printLocks, tokenGuard, replaceWhy, farWrite, forgetLogin },
    { input }: { input: Far },
  ): Promise<ProfileTokenSaved> => {
    const { server, id } = input;
    const token = input.token.trim();
    if (!/^\S{8,}$/.test(token)) {
      return { kind: "refused", why: "A token is one word of 8 signs or more." };
    }

    const print = printOf.run({ input: { prefix: "tok", secret: token } });
    return printLocks.run(print, async () => {
      const listed = await link.call("listHosts", []).catch(() => null);
      if (!directorySaid.safeParse(listed).success) {
        return { kind: "refused", why: "Mission cannot read the servers it links to. Try again." };
      }

      const targets = targetsOf.run({ input: listed });
      const here = targets.find((one) => one.server === server);
      if (!here) return { kind: "refused", why: "This server is not online now." };

      const guard = await tokenGuard.run({
        input: { targets, here, print, move: false, listed, self: id },
      });
      if (guard.kind === "refused" || guard.kind === "elsewhere") {
        return replaceWhy.run({ input: guard });
      }

      const saved = await farWrite.run({ input: { server, id, token, name: here.name, print } });
      if (saved.kind === "saved") await forgetLogin.run({ input: { server, provider: id } });
      return saved;
    });
  },
});

/** Replace token as a tab asks it, here or on a linked server: once saved, the chats loaded now are on the old login. */
export const tokenSave = operation({
  label: "accounts.token.save",
  input: paseoApi["profiles.token"].input,
  depends: { tokenReplace, tokenFar, noteChange },
  run: async ({ tokenReplace, tokenFar, noteChange }, { input }): Promise<ProfileTokenSaved> => {
    const { server, id, token } = input;
    const saved =
      server === undefined
        ? await tokenReplace.run({ input })
        : await tokenFar.run({ input: { server, id, token } });
    if (saved.kind === "saved") await noteChange.run({ input: { server, provider: id } });
    return saved;
  },
});
