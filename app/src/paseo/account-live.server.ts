import { channel, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import {
  applyOwner,
  type BookFrom,
  bookOf,
  directorySaid,
  type Placed,
  profileCheck,
  type Seen,
  seenFile,
  seenRead,
  seenWrite,
  type ServerRead,
  type ServerRows,
  type Target,
  targetsOf,
  timedLogins,
} from "./account-book.server";
import type { KeptLogin, LoginBook, LoginsFrame } from "./account-contract";
import { accountLogin, usageOf } from "./accounts.server";
import { link } from "./bridge.server";
import { paseoApi } from "./contract";
import { fsModule, jsonOf, textOf } from "./own.server";
import { type CheckedPlace, loginChecks, signedIn } from "./profile-cli.server";
import { usageReader } from "./profile-usage.server";
import { accountChecks } from "./profiles.server";

// One read of every server's accounts at a time for all who look (the human, 12-25: "Loading of accounts is super
// slow"): each server's rows show when it answers, and until then, or when it does not, the ones it had before. Those
// are kept in memory and in a file, so the list shows at once after a restart too.

/** How long a server's old rows show: a login's longest window, 7 days, is over then. */
const KEPT_MS = 7 * 24 * 60 * 60_000;

const failedKept = z.object({ why: z.string(), at: z.string() });

const roomKept = z.object({
  left: z.nullable(z.number()),
  resetsAt: z.string(),
  source: z.enum(["usage", "probe", "none"]),
  at: z.string(),
  // a file from before has neither
  of: z.optional(z.string()),
  windows: z.optional(
    z.array(z.object({ name: z.string(), left: z.number(), resetsAt: z.string() })),
  ),
  failed: z.optional(failedKept),
});

const missedKept = z.union([
  z.object({ kind: z.literal("silent"), servers: z.string() }),
  z.object({ kind: z.literal("nowhere") }),
]);

/** One row as the page gets it, with the hash it is known by. No agent, no path, no secret: they are not in it. */
const rowKept = z.object({
  key: z.string(),
  seenKey: z.string(),
  folderMark: z.optional(z.string()),
  kind: z.enum(["subscription", "token", "apikey"]),
  named: z.boolean(),
  live: z.boolean(),
  seenAt: z.string(),
  seenSeq: z.number(),
  harness: z.string(),
  name: z.string(),
  room: roomKept,
  place: z.object({
    server: z.string(),
    serverName: z.string(),
    provider: z.string(),
    enabled: z.boolean(),
    pendingSignIn: z.optional(z.boolean()),
    signedIn: z.nullable(z.boolean()),
    signedAt: z.optional(z.string()),
    leads: z.number(),
    chats: z.number(),
    signInLabel: z.optional(z.string()),
    profileLabel: z.optional(z.string()),
    usage: z.optional(z.literal("none")),
  }),
});

const readKept = z.object({
  server: z.string(),
  name: z.string(),
  at: z.string(),
  list: z.array(rowKept),
  managed: z.array(rowKept),
});

const bookFile = z.object({
  /** this server's own id */
  home: z.string(),
  servers: z.array(readKept),
  gone: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      room: z.extend(roomKept, { missed: z.optional(missedKept) }),
    }),
  ),
});

type Kept = { home: string; servers: ServerRead[]; gone: KeptLogin[] };

/** Where the last list is kept: beside the logins seen (account-logins.json); "" with no place for it. */
const keptFile = operation({
  label: "paseo.accounts.live.file",
  depends: { seenFile },
  run: ({ seenFile }) => seenFile.run().replace(/account-logins\.json$/, "account-book.json"),
});

/**
 * The last list from the file; nothing when it is not there, or is from another version of this app. A server's rows
 * from more than KEPT_MS away are left out, also those from ahead: the clock was wrong, so their age is not known.
 */
export const keptLoad = operation({
  label: "paseo.accounts.live.load",
  depends: { textOf, jsonOf, keptFile },
  run: async (
    { textOf, jsonOf, keptFile },
    { clock }: { clock: { currentTimeMillis: () => number } },
  ): Promise<Kept> => {
    const path = keptFile.run();
    const text = path ? await textOf.run({ input: path }) : "";
    const read = bookFile.safeParse(jsonOf.run({ input: text }));
    if (!read.success) return { home: "", servers: [], gone: [] };

    const now = clock.currentTimeMillis();
    const near = read.data.servers.filter((one) => Math.abs(now - Date.parse(one.at)) < KEPT_MS);
    const servers = near.map((one) => ({
      ...one,
      note: "",
      // before every read of this process
      seq: 0,
      // the agents it had then say nothing now
      list: one.list.map((row) => ({ ...row, agents: [] })),
      managed: one.managed.map((row) => ({ ...row, agents: [] })),
    }));
    return { home: read.data.home, servers, gone: read.data.gone };
  },
});

/** Keeps the list for the next start: replaced whole (0600, in a 0700 folder). It fails quietly: the next read shows. */
const keptWrite = operation({
  label: "paseo.accounts.live.write",
  depends: { fs: fsModule, keptFile },
  run: async (
    { fs, keptFile },
    { input, random }: { input: Kept; random: { uuid: () => string } },
  ) => {
    const path = keptFile.run();
    if (!path) return;

    // only what the schema names is written
    const text = JSON.stringify(bookFile.parse(input)) + "\n";
    const temp = `${path}.${random.uuid()}.tmp`;
    try {
      await fs.mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true, mode: 0o700 });
      await fs.writeFile(temp, text, { mode: 0o600 });
      await fs.rename(temp, path);
    } catch {
      await fs.rm(temp, { force: true }).catch(() => undefined);
    }
  },
});

/** One read of every server. */
type Scan = {
  follow?: { check?: { server: string; provider: string } | undefined };
  before: Seen[];
  directory: BookFrom["directory"];
  targets: Target[];
  /** what each target said, by its id in `targets` */
  said: Map<string, ServerRead>;
  note: string;
  /** counts each change; `wakes` are called on one */
  tick: number;
  wakes: Set<() => void>;
  done: boolean;
  /** why it broke off; none: it did not */
  error: unknown;
};

/** The servers a book shows while a read runs and after it: this one first, then the linked ones in their order. */
const rowsOf = operation({
  label: "paseo.accounts.live.rows",
  run: (
    _,
    {
      input: { scan, kept, home, now },
    }: {
      input: { scan: Scan; kept: ReadonlyMap<string, ServerRead>; home: string; now: number };
    },
  ): ServerRows[] => {
    const { targets, directory, said } = scan;
    const had = (server: string) => {
      const read = kept.get(server);
      return read && now - Date.parse(read.at) < KEPT_MS ? read : undefined;
    };

    const asked = targets.map((target): ServerRows => {
      const answer = said.get(target.id);
      const server = answer?.server || target.id || home;
      return {
        server,
        name: target.name,
        note: answer?.note ?? "",
        reading: !answer,
        old: !answer || answer.note !== "",
        read: had(server),
      };
    });
    // the servers this read does not ask, or not yet: this one, and the linked ones (not online, or the list of them did not come): as they were before;
    // a server that was taken off, or turned off, is not one
    const on = new Set(
      (directory?.hosts ?? []).filter((one) => one.enabled).map((one) => one.serverId),
    );
    const there = new Set(asked.map((one) => one.server));
    const reading = !targets.length;
    const note = reading ? "" : directory ? "offline" : "not read";
    // they are kept as they answered: this server first here too
    const all = [...kept.values()].toSorted(
      (a, b) => Number(b.server === home) - Number(a.server === home),
    );
    const rest = all.flatMap(({ server, name }): ServerRows[] => {
      const read = there.has(server) || (directory && !on.has(server)) ? undefined : had(server);
      return read ? [{ server, name, note, reading, old: true, read }] : [];
    });
    return [...asked, ...rest];
  },
});

/** What each server said last, and the read that runs: one for all who look. */
export const accountsLive = resource({
  label: "paseo.accounts.live",
  factory: () => {
    const kept = new Map<string, ServerRead>();
    const gone: readonly KeptLogin[] = [];
    const loading: { now?: Promise<void> } = {};
    let last: Scan | undefined;

    return {
      kept,
      /** this server's own id, as it said it last */
      home: "",
      /** the token logins that went, as the last whole read had them */
      gone,
      loading,
      /**
       * What a server said stays until a later read of it answers; an answer that comes late never undoes that one. By
       * the order the reads began in, never by their times: the clock may have been wrong when the list was kept.
       */
      keep: (read: ServerRead) => {
        const was = kept.get(read.server);
        if (!was || was.seq <= read.seq) kept.set(read.server, read);
      },
      /** The read that runs now, when one does. */
      running: () => (last?.done === false ? last : undefined),
      /** A new read, for all who look from now on. */
      open: (): Scan => {
        last = {
          before: [],
          directory: undefined,
          targets: [],
          said: new Map(),
          note: "",
          tick: 0,
          wakes: new Set(),
          done: false,
          error: undefined,
        };
        return last;
      },
      wake: (scan: Scan) => {
        scan.tick++;
        for (const wake of scan.wakes) wake();
      },
      /** The next change of a read after `tick`; at once when it has changed, or the one who looks has left. */
      next: (scan: Scan, tick: number, left: AbortSignal) =>
        new Promise<void>((done) => {
          const end = () => {
            scan.wakes.delete(end);
            left.removeEventListener("abort", end);
            done();
          };
          if (scan.tick !== tick || left.aborted) return done();

          scan.wakes.add(end);
          left.addEventListener("abort", end);
        }),
    };
  },
});

/** The last list from the file, once, for the first who looks after a start. */
const keptOnce = operation({
  label: "paseo.accounts.live.once",
  depends: { live: accountsLive, keptLoad },
  run: ({ live, keptLoad }) =>
    (live.loading.now ??= keptLoad.run().then((read) => {
      live.gone = read.gone;
      live.home = read.home;
      read.servers.forEach(live.keep);
    })),
});

/** This server's id as it says it, as Paseo's list of servers has it, or as an earlier read had it; "" when none did. */
const homeOf = operation({
  label: "paseo.accounts.live.home",
  depends: { live: accountsLive },
  run: ({ live }, { input: { targets, said } }: { input: Scan }) => {
    const own = targets.find((one) => one.server === undefined);
    return (own && said.get(own.id)?.server) || own?.id || live.home;
  },
});

/**
 * The book of a read as it stands. `strict`: only what the servers said in it, nothing from before; `whole`: each has
 * answered or its time is up, so it can say which logins went.
 */
const bookNow = operation({
  label: "paseo.accounts.live.book",
  depends: { live: accountsLive, homeOf, rowsOf, bookOf },
  run: (
    { live, homeOf, rowsOf, bookOf },
    {
      input: { scan, management, strict, whole = false },
      clock,
    }: {
      input: { scan: Scan; management: boolean; strict: boolean; whole?: boolean };
      clock: { currentTimeMillis: () => number };
    },
  ): Promise<LoginBook> => {
    const said = scan.targets.map(({ id, name }): ServerRows => {
      const read = scan.said.get(id);
      const server = read?.server ?? id;
      return { server, name, note: read?.note ?? "", reading: false, old: false, read };
    });
    const home = homeOf.run({ input: scan });
    const servers = strict
      ? said
      : rowsOf.run({
          input: { scan, kept: live.kept, home, now: clock.currentTimeMillis() },
        });

    const { before, directory, note } = scan;
    const kept = strict || whole || scan.done ? null : live.gone;
    return bookOf.run({ input: { management, home, servers, before, directory, kept, note } });
  },
});

/** The logins one read saw, for the next: a subscription's key, and where each token and key is. */
const seenNow = operation({
  label: "paseo.accounts.live.seen",
  run: (_, { input: scan }: { input: Scan }): Seen[] =>
    // each with the time its server was read; a token or a key is kept by its fingerprint, so the token guard knows
    // where it runs while that server is offline (account-add.server.ts)
    scan.targets.flatMap((target) =>
      (scan.said.get(target.id)?.managed ?? []).flatMap((one) => {
        const { server, provider } = one.place;
        const when = {
          at: one.seenAt,
          seq: one.seenSeq,
          folderMark: one.folderMark,
        };
        if (one.live || one.kind !== "subscription") {
          return [{ server, provider, key: one.seenKey, ...when }];
        }

        // Bind a legacy match once without making its reading look newer.
        if (!one.named || !one.folderMark) return [];
        const old = scan.before.find(
          (row) => row.server === server && row.provider === provider && row.key === one.seenKey,
        );
        return old && !old.folderMark ? [{ ...old, folderMark: one.folderMark }] : [];
      }),
    ),
});

/** Ask only about the folder of the subscription in this read. A linked question
 * uses a hidden terminal for a remembered login that lost its reading, or on Check. */
const askProfile = operation({
  label: "paseo.accounts.live.profile",
  depends: { signedIn, accountLogin },
  run: async (
    { signedIn, accountLogin },
    { input: { id, base, folder, server } }: { input: CheckedPlace },
  ) => {
    const own = base === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
    const env = folder ? { [own]: folder } : {};
    if (!server) return signedIn.run({ input: { base, env, custom: id !== base } });

    let email: string | undefined;
    const onEmail = (name: string) => {
      email = name;
    };
    const word = await accountLogin.run({
      input: { server, entry: { id, base }, set: { env }, onEmail },
    });
    return { signedIn: word, email };
  },
});

/** The list has already been sent. Tell it each definite answer as soon as it comes. */
const fillProfiles = operation({
  label: "paseo.accounts.live.profiles",
  depends: { live: accountsLive, loginChecks, askProfile, applyOwner, accountChecks, profileCheck },
  run: async (
    { live, loginChecks, askProfile, applyOwner, accountChecks, profileCheck },
    { input: { scan, read } }: { input: { scan: Scan; read: ServerRead } },
  ) => {
    const profiles = read.pending;
    if (!scan.follow || !profiles?.length) return;
    const { check } = scan.follow;
    const manual = (p: CheckedPlace) => check?.server === read.server && check.provider === p.id;
    const canAsk = (p: CheckedPlace, one: Placed) =>
      !p.server || (one.place.enabled && (one.named || !!loginChecks.get(p)?.email));
    const wanted = profiles.filter(({ profile: p, list: one, index }) => {
      if (manual(p) || p.recheck || read.list[index]?.cliRefused) return true;
      if (one.place.signedIn !== null) return false;
      return canAsk(p, one);
    });
    if (!wanted.length) return;
    const checks = await accountChecks.run().catch(() => undefined);
    const advice = (p: CheckedPlace, row: Placed) =>
      profileCheck.run({
        input: { rows: read.list, row, check: checks?.[p.server ?? "home"]?.[p.id] },
      });

    await Promise.all(
      wanted.map(async ({ profile: p, index }) => {
        const row = read.list[index];
        if (!row) return;
        const { check: known, recheck } = advice(p, row);
        if (recheck) p.recheck = true;
        if (!manual(p) && !p.recheck && !p.server && typeof known?.ok === "boolean") return;

        await loginChecks.ask(p, () => askProfile.run({ input: p }), manual(p));
        // Two profile names can use the same login folder.
        profiles.forEach((other) => {
          if (loginChecks.same(p, other.profile)) {
            applyOwner.run({ input: { read, reading: other } });
          }
        });
        live.wake(scan);
      }),
    );
  },
});

/** Asks every server together; each answer is kept, and told to all who look, as it comes. */
const askAll = operation({
  label: "paseo.accounts.live.ask",
  depends: {
    live: accountsLive,
    link,
    targetsOf,
    timedLogins,
    applyOwner,
    fillProfiles,
    seenFile,
    seenRead,
    seenWrite,
    keptOnce,
    seenNow,
  },
  run: async (d, { input: scan }: { input: Scan }) => {
    const path = d.seenFile.run();
    const [before, directory] = await Promise.all([
      d.seenRead.run({ input: path }),
      d.link.call("listHosts", []).catch(() => null),
      d.keptOnce.run(),
    ]);
    const targets = d.targetsOf.run({ input: directory });
    Object.assign(scan, { before, targets, directory: directorySaid.safeParse(directory).data });

    // a subscription's key only: a token's or a key's is kept for the token guard (account-add.server.ts)
    const saved = Object.fromEntries(
      before.flatMap((one) =>
        one.key.startsWith("sub:")
          ? [[`${one.server}/${one.provider}/${one.folderMark ?? ""}`, one.key]]
          : [],
      ),
    );
    const keep = (read: ServerRead, checking = false) => {
      for (const reading of read.pending ?? []) {
        d.applyOwner.run({ input: { read, reading, checking } });
      }
      d.live.keep(read);
    };
    const ask = async (target: Target) => {
      const { read, later } = await d.timedLogins.run({ input: { ...target, saved } });
      if (!read.note) keep(read, !!scan.follow);
      if (!read.note && target.server === undefined) d.live.home = read.server;
      // one that answers after its time: its rows are there for the next look
      void later?.then((one) => one && keep(one));

      scan.said.set(target.id, read);
      d.live.wake(scan);
      await d.fillProfiles.run({ input: { scan, read } });
    };
    await Promise.all(targets.map(ask));

    scan.note = await d.seenWrite.run({ input: { path, now: d.seenNow.run({ input: scan }) } });
  },
});

/** Runs a read to its end; then the list is kept for the next look, also after a restart. */
const runScan = operation({
  label: "paseo.accounts.live.run",
  depends: { live: accountsLive, askAll, bookNow, keptWrite },
  run: async ({ live, askAll, bookNow, keptWrite }, { input: scan }: { input: Scan }) => {
    try {
      await askAll.run({ input: scan });
      const { kept = [] } = await bookNow.run({
        input: { scan, management: false, strict: false, whole: true },
      });
      live.gone = kept;

      // in the order the page has them, this server first
      const order = scan.targets.map(({ id }) => scan.said.get(id)?.server ?? id);
      const rank = (server: string) => order.indexOf(server) >>> 0;
      const servers = [...live.kept.values()].toSorted((a, b) => rank(a.server) - rank(b.server));
      // the next look has them in this order from its first moment
      live.kept.clear();
      for (const one of servers) live.kept.set(one.server, one);
      await keptWrite.run({ input: { home: live.home, servers, gone: kept } });
    } catch (failed) {
      scan.error = failed;
    }
    scan.done = true;
    live.wake(scan);
  },
});

/**
 * Every server read again, and only what they say now: this daemon's profiles and each online linked host's, one row
 * for each login with its servers. A server that fails or does not answer in time shows none, and says why.
 */
export const accountScan = operation({
  label: "paseo.accounts.scan",
  input: paseoApi["accounts.book"].input,
  depends: { live: accountsLive, runScan, bookNow },
  run: async ({ live, runScan, bookNow }, { input }) => {
    const scan = live.open();
    await runScan.run({ input: scan });
    if (scan.error) throw scan.error;

    const management = input.management === true;
    const field = management ? "managed" : "list";
    const placed = scan.targets.flatMap(({ id }) => scan.said.get(id)?.[field] ?? []);
    const book = await bookNow.run({ input: { scan, management, strict: true } });
    return { book, placed, directory: scan.directory };
  },
});

export const accountBook = operation({
  label: "paseo.accounts.book",
  input: paseoApi["accounts.book"].input,
  depends: { accountScan },
  run: async ({ accountScan }, { input }): Promise<LoginBook> =>
    (await accountScan.run({ input })).book,
});

/** Runs the reads for the server, not for the one who asked first: it goes on when that one leaves. */
const scanRunner = resource({
  label: "paseo.accounts.live.runner",
  depends: { runScan },
  factory:
    ({ runScan }) =>
    (scan: Scan) =>
      void runScan.run({ input: scan }),
});

/** Whether a book has something to show: a row, or a server that has answered. */
const saysSome = operation({
  label: "paseo.accounts.live.some",
  run: (_, { input: { logins, servers, reading = [] } }: { input: LoginsFrame["book"] }) =>
    logins.length > 0 || servers.length > reading.length,
});

/** Tells a tab the book of a read: as it stands, then after each change, until the read is over. */
const tellBook = operation({
  label: "paseo.accounts.live.tell",
  depends: { live: accountsLive, bookNow, saysSome, channel },
  run: async (
    { live, bookNow, saysSome, channel },
    { input: { scan, management } }: { input: { scan: Scan; management: boolean } },
  ) => {
    while (!channel.closed.aborted) {
      const { tick, done } = scan;
      if (scan.error) throw scan.error;

      const book = await bookNow.run({ input: { scan, management, strict: false } });
      if (done || saysSome.run({ input: book })) channel.send({ book, done });
      if (done) return;

      await live.next(scan, tick, channel.closed);
    }
  },
});

/**
 * The accounts as they come: at once the list as it was, then again after each server's answer, until each has
 * answered or its time is up. Who looks while a read runs shares it; `fresh` (after a change) starts a new one.
 */
export const accountFollow = operation({
  label: "paseo.accounts.follow",
  input: paseoApi["accounts.follow"].input,
  depends: { live: accountsLive, keptOnce, start: scanRunner, tellBook, usageReader, usageOf },
  run: async ({ live, keptOnce, start, tellBook, usageReader, usageOf }, { input }) => {
    // Read again warms only servers whose usage was requested. A slow one
    // must not delay the first frame of Accounts.
    const refill = () => {
      for (const server of usageReader.active()) {
        void usageOf.run({ input: { server, fresh: true } }).catch(() => undefined);
      }
    };
    if (input.fresh && !input.check) refill();

    const latest = input.fresh ? undefined : live.running();
    const running = latest?.follow ? latest : undefined;
    const scan = running ?? live.open();
    if (!running) {
      scan.follow = { check: input.check };
      start(scan);
    }

    await keptOnce.run();
    await tellBook.run({ input: { scan, management: input.management === true } });
  },
});
