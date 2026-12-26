import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import type { LoginRoom } from "./account-contract";
import { daemonEnv, fsModule, jsonOf, textOf } from "./own.server";

// The probes of token logins (account-probe.server.ts), kept in Mission's own data folder: for each login key, the
// windows its last good probe read and when, and why its last probe failed. Never a token: a login is named by its
// key ("tok:" and 12 hex of the token's hash).

/** One window a probe read: the 5 h or the 7 d one, how full (null: not said), when it resets, and its status word. */
const windowKept = z.object({
  id: z.string(),
  usedPct: z.nullable(z.number()),
  resetsAt: z.string(),
  status: z.string(),
});

export type ProbeWindow = z.infer<typeof windowKept>;

/** A token login's probes: its last good read ("" at: none yet) and its last failure (null: the last one worked). */
const probeKept = z.object({
  key: z.string().check(z.regex(/^tok:[0-9a-f]{12}$/)),
  at: z.string(),
  windows: z.array(windowKept),
  pendingAt: z.optional(z.string()),
  /** where its last probe read the token: the server's id, the profile's id there and its name */
  on: z.optional(z.object({ server: z.string(), provider: z.string(), name: z.string() })),
  /** Mission took it off its server on the human's word: it is not missing */
  removed: z.optional(z.boolean()),
  failed: z.nullable(z.object({ why: z.string(), at: z.string() })),
});

export type Probe = z.infer<typeof probeKept>;

/** What becomes of a login: a probe sent (and where its token is), read or failed; or Mission took it off its server. */
export type ProbeOutcome =
  | { kind: "read"; windows: ProbeWindow[] }
  | { kind: "failed"; why: string }
  | { kind: "pending"; on?: Probe["on"] }
  | { kind: "removed" };

const probesFileSaid = z.object({ probes: z.array(probeKept) });

/**
 * The file of the probes: APP_STATE_DIR's account-probes.json, else the user's data folder's
 * mission/account-probes.json; "" with no home to put it in (then nothing is kept).
 */
export const probesFile = operation({
  label: "paseo.accounts.probes.file",
  depends: { env: daemonEnv },
  run: ({ env }) => {
    if (env.APP_STATE_DIR) return `${env.APP_STATE_DIR}/account-probes.json`;
    const data = env.XDG_DATA_HOME || (env.HOME ? `${env.HOME}/.local/share` : "");
    return data ? `${data}/mission/account-probes.json` : "";
  },
});

/** The probes kept; none when the file is not there or does not read. */
export const probesRead = operation({
  label: "paseo.accounts.probes.read",
  depends: { textOf, jsonOf },
  run: async ({ textOf, jsonOf }, { input: path }: { input: string }): Promise<Probe[]> => {
    if (!path) return [];
    const read = probesFileSaid.safeParse(jsonOf.run({ input: await textOf.run({ input: path }) }));
    return read.success ? read.data.probes : [];
  },
});

/** The probes as a write reads them first: none when there is no file yet; a read that fails says why. */
export const probesLoad = operation({
  label: "paseo.accounts.probes.load",
  depends: { fs: fsModule, jsonOf },
  run: async ({ fs, jsonOf }, { input: path }: { input: string }) => {
    const text = await fs.readFile(path, "utf8").then(
      (read) => ({ read, error: "" }),
      (failed: unknown) => ({
        read: "",
        error:
          failed instanceof Error && "code" in failed && failed.code === "ENOENT"
            ? ""
            : String(failed instanceof Error ? failed.message : failed),
      }),
    );
    if (text.error) return { kind: "failed", error: text.error } as const;

    // a file that is not the probes is no probes to lose: it is replaced
    const read = probesFileSaid.safeParse(jsonOf.run({ input: text.read }));
    return { kind: "read", probes: read.success ? read.data.probes : [] } as const;
  },
});

/**
 * One probe's outcome for a login, into what was kept: a good read replaces its windows and clears its failure; a
 * failed one keeps the last good read and says why.
 */
/**
 * Whether a probe's outcome ends late: a good read that started before the last good one, or a failure that started
 * before the last good one or the last failure. The newer one stays.
 */
export const probeLate = operation({
  label: "paseo.accounts.probes.late",
  run: (_, { input }: { input: { was: Probe; at: string; good: boolean } }) => {
    const { was, at, good } = input;
    const failedAt = was.failed?.at ?? "";
    return good ? was.at > at : was.at > at || failedAt > at;
  },
});

/** A login as a probe of it goes out: when, and where its token is; on a server again, it is not removed. */
const probeSent = operation({
  label: "paseo.accounts.probes.sent",
  run: (_, { input }: { input: { was: Probe; at: string; on: Probe["on"] } }): Probe => {
    const { removed: _removed, ...was } = input.was;
    return { ...was, pendingAt: input.at, on: input.on ?? was.on };
  },
});

export const probeNext = operation({
  label: "paseo.accounts.probes.next",
  depends: { probeLate, probeSent },
  run: (
    { probeLate, probeSent },
    {
      input,
    }: {
      input: {
        before: Probe[];
        key: string;
        at: string;
        outcome: ProbeOutcome;
      };
    },
  ): Probe[] => {
    const { before, key, at, outcome } = input;
    if (outcome.kind === "removed") {
      return before.map((one) => (one.key === key ? { ...one, removed: true } : one));
    }

    const was = before.find((one) => one.key === key) ?? { key, at: "", windows: [], failed: null };
    if (probeLate.run({ input: { was, at, good: outcome.kind === "read" } })) return before;

    // Record dispatch separately so it cannot refresh or invalidate the last good windows.
    if (outcome.kind === "pending") {
      const sent = probeSent.run({ input: { was, at, on: outcome.on } });
      return [...before.filter((one) => one.key !== key), sent];
    }

    // a good read clears only a failure older than itself
    const newerFailure = () => (was.failed && was.failed.at > at ? was.failed : null);
    const next: Probe =
      outcome.kind === "read"
        ? { key, at, windows: outcome.windows, failed: newerFailure() }
        : { key, at: was.at, windows: was.windows, failed: { why: outcome.why, at } };
    if (was.pendingAt && was.pendingAt > at) next.pendingAt = was.pendingAt;
    next.on = was.on;
    return [...before.filter((one) => one.key !== key), next];
  },
});

/** The servers the last pass of the schedule could not read, each with when: their logins got no new number. */
export const probesMissed = resource({
  label: "paseo.accounts.probes.missed",
  factory: () => new Map<string, number>(),
});

/** One file write at a time in this server, so two probes never lose each other. */
export const probesQueue = resource({
  label: "paseo.accounts.probes.queue",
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

/**
 * Keeps one probe's outcome: in the queue, it reads the file again, merges, and replaces it whole (a temp file, 0600,
 * in a 0700 folder, then a rename; a temp file that fails is removed). A file that is there but does not read is left
 * as it is. Never fails: "" when kept, else why not.
 */
export const probeKeep = operation({
  label: "paseo.accounts.probes.keep",
  depends: { fs: fsModule, probesQueue, probesLoad, probeNext },
  run: (
    { fs, probesQueue, probesLoad, probeNext },
    {
      input,
      random,
    }: {
      input: {
        path: string;
        key: string;
        at: string;
        outcome: ProbeOutcome;
      };
      random: { uuid: () => string };
    },
  ): Promise<string> => {
    const { path, ...one } = input;
    if (!path) return Promise.resolve("");

    const keep = async () => {
      const loaded = await probesLoad.run({ input: path });
      if (loaded.kind === "failed") {
        return `Could not read the probes, so they stay as they were: ${loaded.error}`;
      }

      const probes = probeNext.run({ input: { before: loaded.probes, ...one } });
      const temp = `${path}.${random.uuid()}.tmp`;
      await fs.mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true, mode: 0o700 });
      try {
        await fs.writeFile(temp, `${JSON.stringify({ probes }, null, 2)}\n`, { mode: 0o600 });
        await fs.rename(temp, path);
      } catch (failed) {
        await fs.rm(temp, { force: true }).catch(() => undefined);
        throw failed;
      }
      return "";
    };
    return probesQueue
      .run(keep)
      .catch(
        (failed: unknown) =>
          `Could not keep the probe: ${failed instanceof Error ? failed.message : String(failed)}`,
      );
  },
});

/**
 * Mission took a profile's token off its server, or put another in its place, on the human's word: the login its last
 * probe found there did not go missing. A probe of it on another server undoes this.
 */
export const forgetLogin = operation({
  label: "paseo.accounts.probes.forget",
  depends: { probesFile, probesRead, probeKeep },
  run: async (
    { probesFile, probesRead, probeKeep },
    { input: { server, provider } }: { input: { server: string; provider: string } },
  ) => {
    const path = probesFile.run();
    const probes = await probesRead.run({ input: path });
    for (const { key, at, on } of probes) {
      if (on?.server !== server || on.provider !== provider) continue;
      await probeKeep.run({ input: { path, key, at, outcome: { kind: "removed" } } });
    }
  },
});

/** The limits by the names a person knows: Paseo's report says Session, Weekly or 5-hour, a probe 5h or 7d. */
const NAMES: Readonly<Record<string, string>> = {
  five_hour: "5 hours",
  Session: "5 hours",
  "5-hour": "5 hours",
  "5h": "5 hours",
  weekly: "Week",
  Weekly: "Week",
  "7d": "Week",
};

/** A window's name for the page: "5 hours", "Week", "Week · Opus"; another one as Paseo names it. */
export const windowName = operation({
  label: "paseo.accounts.window.name",
  run: (_, { input }: { input: { id?: string | null; label?: string | null } }) =>
    (input.label || input.id || "")
      .split(" · ")
      .map((part) => NAMES[part] ?? part)
      .join(" · "),
});

/**
 * The room of a login's windows: 100 - the most used one whose reset has not passed. `measured`: as it was when read,
 * with that window's name and each window; else a window that has reset since counts as empty.
 */
export const fullestOf = operation({
  label: "paseo.accounts.window.fullest",
  run: (
    _,
    {
      input: { windows, when, measured },
    }: {
      input: {
        windows: readonly { name: string; pct: number; resetsAt: string }[];
        when: number;
        measured?: boolean | undefined;
      };
    },
  ): Pick<LoginRoom, "left" | "resetsAt" | "of" | "windows"> => {
    const read = windows
      .filter((one) => !measured || (one.pct >= 0 && one.pct <= 100))
      .map((one) => ({ ...one, left: Math.max(0, Math.min(100, 100 - one.pct)) }));
    const used = read.flatMap((one) => {
      if (!one.resetsAt || Date.parse(one.resetsAt) > when) return [one];
      return measured ? [] : [{ ...one, pct: 0, left: 100, resetsAt: "" }];
    });
    const [first, ...others] = used;
    if (!first) return { left: null, resetsAt: "" };

    const most = others.reduce((top, one) => (one.pct > top.pct ? one : top), first);
    const room = { left: most.left, resetsAt: most.resetsAt };
    if (!measured) return room;

    const named = read.filter((one) => one.name);
    return {
      ...room,
      ...(most.name ? { of: most.name } : {}),
      ...(named.length
        ? {
            windows: named.map(({ name, left, resetsAt }) => ({ name, left, resetsAt })),
          }
        : {}),
    };
  },
});

/**
 * The room a probe gives: 100 - its most used window whose reset has not passed (a window the limiter "rejected" with
 * no figure counts as full), source "probe", at the probe's time; with why its last probe failed. A login that no
 * probe has read yet has no room, source "none".
 */
export const probeRoom = operation({
  label: "paseo.accounts.probes.room",
  depends: { fullestOf, windowName },
  run: (
    { fullestOf, windowName },
    { input }: { input: { probe: Probe; now: number; measured?: boolean } },
  ): LoginRoom => {
    const { probe, now } = input;
    const failed = probe.failed ? { failed: probe.failed } : {};
    if (!probe.at) {
      return {
        left: null,
        resetsAt: "",
        source: "none",
        at: new Date(now).toISOString(),
        ...failed,
      };
    }

    const when = input.measured ? Date.parse(probe.at) : now;
    const windows = probe.windows.flatMap((one) => {
      const pct = one.usedPct ?? (one.status === "rejected" ? 100 : null);
      const name = windowName.run({ input: { id: one.id } });
      return pct === null ? [] : [{ name, pct, resetsAt: one.resetsAt }];
    });
    return {
      ...fullestOf.run({ input: { windows, when, measured: input.measured } }),
      source: "probe",
      at: probe.at,
      ...failed,
    };
  },
});
