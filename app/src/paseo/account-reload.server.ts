import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { workName } from "./account-move.server";
import type { OldPlace, OldRead, Reloaded } from "./account-reload-contract";
import { busy, liveAgents, type Lead } from "./accounts.server";
import { link } from "./bridge.server";
import { paseoApi } from "./contract";
import { daemonEnv, fsModule, jsonOf, textOf } from "./own.server";
import { settingsSaid } from "./profile-cli.server";

// A chat reads its login once, when Paseo loads it: after a new token or sign-in, each loaded chat keeps the old login
// until it is reloaded. Paseo does not say which login a chat runs on, nor when it was loaded. It does give each loaded
// session a random key (usageScopeKey), and a reload gives a new one. So a change keeps the chats loaded then, by their
// key: a chat still runs on the old login while it has the same key. Kept in Mission's own data folder: ids and keys,
// never a token.

const HOST_MS = 8000;

/** A sign-in with no mark is given up after this long. */
const SIGN_MS = 60 * 60_000;

const chatKept = z.object({ id: z.string(), key: z.string() });

/** One change of an account: its profiles there (more than one when they share a login folder), and the chats then. */
const changeKept = z.object({
  id: z.string(),
  server: z.string(),
  providers: z.array(z.string()),
  at: z.number(),
  /** a sign-in in a terminal: the file it leaves in this folder when it worked; none: the change is made */
  sign: z.optional(z.object({ dir: z.string(), mark: z.string() })),
  chats: z.array(chatKept),
});

type Change = z.infer<typeof changeKept>;

const fileSaid = z.object({ changes: z.array(changeKept) });

const listed = z.object({ entries: z.array(z.object({ name: z.string() })) });

const identity = z.object({ serverId: z.string() });

/** The file of the changes, beside the probes' one; "" with no home to put it in (then nothing is kept). */
const changesFile = operation({
  label: "accounts.reload.file",
  depends: { env: daemonEnv },
  run: ({ env }) => {
    if (env.APP_STATE_DIR) return `${env.APP_STATE_DIR}/account-reloads.json`;
    const data = env.XDG_DATA_HOME || (env.HOME ? `${env.HOME}/.local/share` : "");
    return data ? `${data}/mission/account-reloads.json` : "";
  },
});

const changesRead = operation({
  label: "accounts.reload.kept",
  depends: { changesFile, textOf, jsonOf },
  run: async ({ changesFile, textOf, jsonOf }): Promise<Change[]> => {
    const path = changesFile.run();
    if (!path) return [];

    const read = fileSaid.safeParse(jsonOf.run({ input: await textOf.run({ input: path }) }));
    return read.success ? read.data.changes : [];
  },
});

/** One write of the file at a time, each on what the one before it left. */
const changesQueue = resource({
  label: "accounts.reload.queue",
  factory: () => {
    let tail: Promise<unknown> = Promise.resolve();
    return {
      run: <T>(work: () => Promise<T>): Promise<T> => {
        const next = tail.then(work, work);
        tail = next.catch(() => undefined);
        return next;
      },
    };
  },
});

const changesWrite = operation({
  label: "accounts.reload.write",
  depends: { fs: fsModule, changesFile, changesRead, changesQueue },
  run: (
    { fs, changesFile, changesRead, changesQueue },
    { input: edit, random }: { input: (was: Change[]) => Change[]; random: { uuid: () => string } },
  ): Promise<void> =>
    changesQueue.run(async () => {
      const path = changesFile.run();
      if (!path) return;

      const was = await changesRead.run();
      const text = JSON.stringify({ changes: edit(was) }, null, 2);
      if (text === JSON.stringify({ changes: was }, null, 2)) return;

      const temp = `${path}.${random.uuid()}.tmp`;
      await fs.mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true, mode: 0o700 });
      try {
        await fs.writeFile(temp, `${text}\n`, { mode: 0o600 });
        await fs.rename(temp, path);
      } catch (failed) {
        await fs.rm(temp, { force: true }).catch(() => undefined);
        throw failed;
      }
    }),
});

/** The key of a chat's session: Paseo sends "<session>:<model>"; "" when it sends none. */
const sessionOf = operation({
  label: "accounts.reload.session",
  run: (_, { input: agent }: { input: Lead }) => (agent.usageScopeKey ?? "").split(":")[0] ?? "",
});

/** The chats of these profiles that are loaded now. A closed one reads its login when it opens. */
const loadedOn = operation({
  label: "accounts.reload.loaded",
  depends: { sessionOf },
  run: (
    { sessionOf },
    { input }: { input: { agents: readonly Lead[]; providers: readonly string[] } },
  ) =>
    input.agents
      .filter((one) => input.providers.includes(one.provider) && one.status !== "closed")
      .map((one) => ({ id: one.id, key: sessionOf.run({ input: one }) })),
});

/** Whether a reload of this chat stops nothing: no turn, no question open, no job in the background. */
export const atRest = operation({
  label: "accounts.reload.rest",
  run: (_, { input: agent }: { input: Lead }) => {
    const work = { count: 0, ...agent.backgroundWork };
    const jobs = work.runningCount ?? work.count;
    const asks = agent.pendingPermissions?.length ?? 0;
    return (agent.status === "idle" || agent.status === "error") && !jobs && !asks;
  },
});

/** The profiles that share this one's login folder on its server, itself with them. */
const sameLogin = operation({
  label: "accounts.reload.shared",
  depends: { link },
  run: async ({ link }, { input }: { input: { server: string; provider: string } }) => {
    const { server, provider } = input;
    const said = settingsSaid.parse(await link.call("getDaemonConfig", [], server));
    const sets = said.config.providers ?? {};
    const folder = (id: string) => sets[id]?.env?.CODEX_HOME || sets[id]?.env?.CLAUDE_CONFIG_DIR;
    const own = folder(provider);

    const others = Object.keys(sets).filter((id) => id !== provider && own && folder(id) === own);
    return [provider, ...others];
  },
});

/**
 * Keeps which chats run on an account as it changes. After a change: its chats loaded now run on the old login. With
 * sign: a sign-in opened in a terminal, which counts only once it left its mark. Never fails: the change itself is made.
 */
export const noteChange = operation({
  label: "accounts.reload.note",
  depends: { link, liveAgents, sameLogin, loadedOn, changesWrite },
  run: async (
    { link, liveAgents, sameLogin, loadedOn, changesWrite },
    {
      input,
      clock,
      random,
    }: {
      input: { server: string | undefined; provider: string; sign?: Change["sign"] };
      clock: { currentTimeMillis: () => number };
      random: { uuid: () => string };
    },
  ) => {
    const { provider, sign } = input;
    try {
      const info = identity.parse(await link.call("getLastServerInfoMessage", [], input.server));
      const server = info.serverId;
      const [providers, agents] = await Promise.all([
        sameLogin.run({ input: { server, provider } }),
        liveAgents.run({ input: server }),
      ]);
      const chats = loadedOn.run({ input: { agents, providers } });
      if (!chats.length && !sign) return { kind: "none" } as const;

      const at = clock.currentTimeMillis();
      const change: Change = {
        id: random.uuid(),
        server,
        providers,
        at,
        ...(sign ? { sign } : {}),
        chats,
      };
      await changesWrite.run({ input: (was) => [...was, change] });
      return { kind: "noted" } as const;
    } catch {
      return { kind: "failed" } as const;
    }
  },
});

/** A server's agents, or null when it does not answer in time. */
const agentsSoon = operation({
  label: "accounts.reload.agents",
  depends: { liveAgents },
  run: async (
    { liveAgents },
    {
      input: server,
      clock,
    }: {
      input: string;
      clock: { sleep: (ms: number, signal?: AbortSignal) => Promise<void> };
    },
  ) => {
    const stop = new AbortController();
    const none = () => null;

    const late = clock.sleep(HOST_MS, stop.signal).then(none, none);
    const got = await Promise.race([liveAgents.run({ input: server }).catch(none), late]);
    stop.abort();
    return got;
  },
});

/** Whether a sign-in left its mark: its CLI ended well. */
const signDone = operation({
  label: "accounts.reload.signed",
  depends: { link },
  run: async ({ link }, { input: change }: { input: Change }) => {
    const { sign, server } = change;
    if (!sign) return true;

    const said = await link.call("listDirectory", [sign.dir, "."], server).catch(() => null);
    const read = listed.safeParse(said);
    return read.success && read.data.entries.some((one) => one.name === sign.mark);
  },
});

/**
 * One kept change as its server's agents show it now: a sign-in that runs keeps the chats loaded now; a change that is
 * made keeps those still on the old login. null: nothing is left of it.
 */
const changeNow = operation({
  label: "accounts.reload.now",
  depends: { loadedOn, signDone },
  run: async (
    { loadedOn, signDone },
    {
      input: { change, agents },
      clock,
    }: {
      input: { change: Change; agents: readonly Lead[] };
      clock: { currentTimeMillis: () => number };
    },
  ): Promise<Change | null> => {
    const { sign, ...made } = change;
    const loaded = loadedOn.run({ input: { agents, providers: change.providers } });
    if (sign && !(await signDone.run({ input: change }))) {
      const old = clock.currentTimeMillis() - change.at > SIGN_MS;
      return old ? null : { ...change, chats: loaded };
    }

    const chats = made.chats.filter((one) =>
      loaded.some((now) => now.id === one.id && now.key === one.key),
    );
    return chats.length ? { ...made, chats } : null;
  },
});

/** What the file keeps of a change after a read of it (next; null: nothing), as another write may have left it since. */
const keptNext = operation({
  label: "accounts.reload.next",
  run: (_, { input: { one, next } }: { input: { one: Change; next: Change | null } }): Change[] => {
    if (!next) return [];
    if (one.sign) return [next];
    // another read saw its sign-in end
    if (next.sign) return [one];

    // a chat reloaded since this read stays out
    const chats = next.chats.filter((chat) => one.chats.some((was) => was.id === chat.id));
    return chats.length ? [{ ...next, chats }] : [];
  },
});

/** Each kept change as it is now, kept again; the agents by server (null: the server did not answer). */
const changesNow = operation({
  label: "accounts.reload.changes",
  depends: { changesRead, changesWrite, agentsSoon, changeNow, keptNext },
  run: async ({ changesRead, changesWrite, agentsSoon, changeNow, keptNext }) => {
    const kept = await changesRead.run();
    const servers = [...new Set(kept.map((one) => one.server))];
    const agents = new Map(
      await Promise.all(
        servers.map(async (server) => [server, await agentsSoon.run({ input: server })] as const),
      ),
    );

    const now = new Map(
      await Promise.all(
        kept.map(async (change) => {
          const on = agents.get(change.server);
          const next = on ? await changeNow.run({ input: { change, agents: on } }) : change;
          return [change.id, next] as const;
        }),
      ),
    );
    await changesWrite
      .run({
        input: (was) =>
          was.flatMap((one) => {
            const next = now.get(one.id);
            return next === undefined ? [one] : keptNext.run({ input: { one, next } });
          }),
      })
      .catch(() => undefined);
    return { changes: [...now.values()].filter((one) => one !== null), agents };
  },
});

/** The old chats of the changes that are made, by server and the profile each is on now; each chat once. */
const placesOf = operation({
  label: "accounts.reload.places",
  depends: { workName, atRest },
  run: (
    { workName, atRest },
    { input }: { input: { changes: Change[]; agents: Map<string, Lead[] | null> } },
  ): OldPlace[] => {
    const { changes, agents } = input;
    const places = new Map<string, OldPlace>();

    for (const [server, on] of agents) {
      const made = changes.filter((one) => one.server === server && !one.sign);
      const old = new Set(made.flatMap((one) => one.chats.map((chat) => chat.id)));

      for (const agent of (on ?? []).filter((one) => old.has(one.id))) {
        const { id, provider } = agent;
        const key = `${server}/${provider}`;
        const place = places.get(key) ?? { server, provider, chats: [] };

        const name = workName.run({ input: agent });
        place.chats.push({ id, name, rest: atRest.run({ input: agent }) });
        places.set(key, place);
      }
    }
    return [...places.values()];
  },
});

/** The chats that still run on an account's old login, by server and profile. */
export const oldChats = operation({
  label: "accounts.reload.read",
  input: paseoApi["accounts.old"].input,
  depends: { changesNow, placesOf },
  run: async ({ changesNow, placesOf }): Promise<OldRead> => {
    try {
      const { changes, agents } = await changesNow.run();
      return {
        kind: "read",
        places: placesOf.run({ input: { changes, agents } }),
        signing: changes.some((one) => one.sign),
        silent: [...agents].flatMap(([server, on]) => (on ? [] : [server])),
      };
    } catch (failed) {
      return { kind: "failed", error: failed instanceof Error ? failed.message : String(failed) };
    }
  },
});

/**
 * One chat onto the new login. Paseo's reload stops a turn that runs, so the chat is read again right before it: one
 * that works, or that is off the old login already, is left as it is ("").
 */
const reloadOne = operation({
  label: "accounts.reload.one",
  depends: { link, agentsSoon, changesRead, sessionOf, atRest, changesWrite },
  run: async (
    { link, agentsSoon, changesRead, sessionOf, atRest, changesWrite },
    { input: { server, id } }: { input: { server: string; id: string } },
  ): Promise<string> => {
    const agents = await agentsSoon.run({ input: server });
    if (!agents) return "This server did not answer.";
    const agent = agents.find((one) => one.id === id);
    if (!agent || !atRest.run({ input: agent })) return "";

    const key = sessionOf.run({ input: agent });
    const old = (await changesRead.run()).some(
      (one) =>
        one.server === server &&
        !one.sign &&
        one.chats.some((chat) => chat.id === id && chat.key === key),
    );
    if (!old) return "";

    const why = await link.call("refreshAgent", [id], server).then(
      () => "",
      (failed: unknown) => (failed instanceof Error ? failed.message : "") || "Paseo refused.",
    );
    if (why) return why;

    await changesWrite.run({
      input: (was) =>
        was.map((one) =>
          one.server === server && !one.sign
            ? { ...one, chats: one.chats.filter((chat) => chat.id !== id) }
            : one,
        ),
    });
    return "";
  },
});

/** Reloads the old chats of one account on one server that are at rest, one at a time. */
export const reloadChats = operation({
  label: "accounts.reload",
  input: paseoApi["accounts.reload"].input,
  depends: { busy, oldChats, reloadOne },
  run: async ({ busy, oldChats, reloadOne }, { input }): Promise<Reloaded> => {
    const { server, provider } = input;
    if (busy.has(server)) {
      return { kind: "refused", why: "Another account change is in progress on this server." };
    }
    busy.add(server);
    try {
      const read = await oldChats.run({ input: {} });
      if (read.kind === "failed") return { kind: "refused", why: read.error };
      if (read.silent.includes(server)) {
        return { kind: "refused", why: "This server did not answer." };
      }

      const place = read.places.find((one) => one.server === server && one.provider === provider);
      const failed = [];
      for (const { id, name } of place?.chats.filter((one) => one.rest) ?? []) {
        const why = await reloadOne
          .run({ input: { server, id } })
          .catch(() => "Could not check it. Try again.");
        if (why) failed.push({ name, why });
      }
      return { kind: "done", failed };
    } finally {
      busy.delete(server);
    }
  },
});
