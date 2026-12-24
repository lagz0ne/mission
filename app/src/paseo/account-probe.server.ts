import { operation, resource, capsule } from "@tinkered/core";
import { z } from "zod/mini";

import { HOST_MS, keptEnv, printOf, secretOf, targetsOf } from "./account-book.server";
import type { ProbeAnswer } from "./account-contract";
import {
  probeKeep,
  probeRoom,
  probesFile,
  probesMissed,
  probesRead,
  type Probe,
  type ProbeWindow,
} from "./account-probes.server";
import { link } from "./bridge.server";
import { paseoApi } from "./contract";
import { daemonEnv } from "./own.server";
import { snapshotSaid } from "./profile-cli.server";

// A probe of a token login (the human, 12-21: Success 5): Paseo cannot read usage for a Claude long-lived token, so the
// server makes the smallest request Claude Code makes with it (1 output token, the smallest model) and reads the
// anthropic-ratelimit-unified-* headers of the answer: the 5 h and 7 d windows, how full, when they reset. The token
// is read on the server from the daemon's config (or, on this server, the profile folder's settings.json), sent only
// to Anthropic, and never put in an answer, a file, a log or an error.

/** Where the probe goes, and what it sends besides the token (as Claude Code sends an OAuth token's requests). */
const PROBE_URL = "https://api.anthropic.com/v1/messages";

const PROBE_BODY = JSON.stringify({
  model: "claude-haiku-4-5",
  max_tokens: 1,
  system: "You are Claude Code, Anthropic's official CLI for Claude.",
  messages: [{ role: "user", content: "hi" }],
});

/** How long a probe waits for its answer. */
const PROBE_MS = 15_000;

/** How old a login's last probe is before the schedule probes it again (the human, 12-21: every 30 min). */
export const PROBE_EVERY = 30 * 60_000;

/** How often the schedule looks for a login that is due; the first look waits this long too, for the link to open. */
const LOOK_EVERY = 5 * 60_000;

/** The windows the unified headers name, as Claude Code reads them. */
const WINDOWS = ["5h", "7d"] as const;

/** What the probe reads of an answer: its status code and its headers. */
type Answer = { status: number; headers: { get: (name: string) => string | null } };

/** A request out, as the probe makes it. */
type Send = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<Answer>;

/** The network: fetch, with a time limit. A test puts a fake one in its place. */
export const probeFetch = resource({
  label: "paseo.accounts.probe.fetch",
  factory: () => {
    const send: Send = (url, init) =>
      fetch(url, { ...init, signal: AbortSignal.timeout(PROBE_MS) });
    return send;
  },
});

/** A number a header says; null when it is not there or is no number. */
export const headerNumber = operation({
  label: "paseo.accounts.probe.number",
  run: (_, { input: text }: { input: string | null }) => {
    if (text === null || text.trim() === "") return null;

    const value = Number(text);
    return Number.isFinite(value) ? value : null;
  },
});

/** When a window resets, as a date: its header says Unix seconds, or a date; "" when it says neither. */
export const headerReset = operation({
  label: "paseo.accounts.probe.reset",
  depends: { headerNumber },
  run: ({ headerNumber }, { input: text }: { input: string }) => {
    const seconds = headerNumber.run({ input: text });
    const at = seconds === null ? Date.parse(text) : seconds * 1000;
    return Number.isNaN(at) ? "" : new Date(at).toISOString();
  },
});

/** How full a window is, in %: its utilization (a fraction of 1), else 1 - its remaining; null when it says neither. */
export const headerUsed = operation({
  label: "paseo.accounts.probe.used",
  depends: { headerNumber },
  run: (
    { headerNumber },
    { input }: { input: { used: string | null; remaining: string | null } },
  ) => {
    const used = headerNumber.run({ input: input.used });
    const remaining = headerNumber.run({ input: input.remaining });
    const fraction = used ?? (remaining === null ? null : 1 - remaining);
    return fraction === null ? null : Math.round(fraction * 1000) / 10;
  },
});

/**
 * One window an answer's unified headers give: how full (utilization is a fraction of 1; else 1 - remaining), when it
 * resets, and its status word. None when the headers say nothing of it.
 */
export const headerWindow = operation({
  label: "paseo.accounts.probe.window",
  depends: { headerUsed, headerReset },
  run: (
    { headerUsed, headerReset },
    { input }: { input: { id: string; headers: Answer["headers"] } },
  ): ProbeWindow[] => {
    const said = (name: string) =>
      input.headers.get(`anthropic-ratelimit-unified-${input.id}-${name}`);
    const usedPct = headerUsed.run({
      input: { used: said("utilization"), remaining: said("remaining") },
    });
    const reset = said("reset") ?? "";
    const status = said("status") ?? "";
    if (usedPct === null && !reset && !status) return [];

    return [{ id: input.id, usedPct, resetsAt: headerReset.run({ input: reset }), status }];
  },
});

/** The windows an answer's unified headers give, 5 h and 7 d; none when the limiter did not run on this request. */
export const probeHeaders = operation({
  label: "paseo.accounts.probe.headers",
  depends: { headerWindow },
  run: ({ headerWindow }, { input: headers }: { input: Answer["headers"] }): ProbeWindow[] =>
    WINDOWS.flatMap((id) => headerWindow.run({ input: { id, headers } })),
});

/** One probe request with a token: the windows it read, or why not (a status code only; never the token). */
export const probeRequest = operation({
  label: "paseo.accounts.probe.request",
  depends: { send: probeFetch, probeHeaders },
  run: async ({ send, probeHeaders }, { input: token }: { input: string }) => {
    const answer = await send(PROBE_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "anthropic-version": "2023-06-01",
        "anthropic-beta": "oauth-2025-04-20",
        "content-type": "application/json",
      },
      body: PROBE_BODY,
    }).catch(() => null);
    if (!answer) return { kind: "failed", why: "request failed: no answer" } as const;

    if (answer.status === 401 || answer.status === 403) {
      return { kind: "failed", why: `request failed: status ${answer.status}` } as const;
    }

    // a refused request (429) still says its windows: the limit is reached. An answer with no figure (no utilization,
    // no remaining, no rejected window) is no read: it must not replace the last good one
    const windows = probeHeaders.run({ input: answer.headers });
    const figured = windows.some((one) => one.usedPct !== null || one.status === "rejected");
    if (figured) return { kind: "read", windows } as const;
    return { kind: "failed", why: `request failed: status ${answer.status}` } as const;
  },
});

/** The daemon's providers, as far as the probe reads them: each one's base and env. */
const configSaid = z.object({
  config: z.object({
    providers: z.optional(
      z.record(
        z.string(),
        z.object({
          extends: z.optional(z.string()),
          label: z.optional(z.string()),
          enabled: z.optional(z.boolean()),
          env: z.optional(z.record(z.string(), z.string())),
        }),
      ),
    ),
  }),
});

/** This daemon's own server id, as listHosts says it; "" when it does not say. */
const selfSaid = z.object({ self: z.object({ serverId: z.string() }) });

/**
 * One server's daemon config for a pass of the schedule (undefined: this daemon): its providers, or null when it fails
 * or does not answer in HOST_MS, as Accounts waits for a host; the others go on.
 */
export const configWithin = operation({
  label: "paseo.accounts.probe.configWithin",
  depends: { link },
  run: async (
    { link },
    {
      input: { server, listed },
      clock,
    }: {
      input: { server: string | undefined; listed: boolean };
      clock: { sleep: (ms: number, signal?: AbortSignal) => Promise<void> };
    },
  ): Promise<Providers | null> => {
    const stop = new AbortController();
    const late = clock.sleep(HOST_MS, stop.signal).then(
      () => null,
      () => null,
    );

    // Only the schedule needs the list. Probe now already names a profile.
    const asked = Promise.all([
      link
        .call("getDaemonConfig", [], server)
        .then((data) => configSaid.parse(data).config.providers ?? {}),
      listed
        ? link
            .call("getProvidersSnapshot", [{}], server)
            .then((data) => snapshotSaid.parse(data).entries)
        : null,
    ])
      .then(([providers, entries]) => {
        if (!entries) return providers;
        const enabled: Providers = {};
        for (const entry of entries) {
          const set = providers[entry.provider];
          if (set && (set.enabled ?? entry.enabled ?? true)) enabled[entry.provider] = set;
        }
        return enabled;
      })
      .catch(() => null);

    const got = await Promise.race([asked, late]);
    stop.abort();
    return got;
  },
});

/** The providers of one server's daemon config, and whether it is this one; null when its config cannot be read. */
export const probeConfig = operation({
  label: "paseo.accounts.probe.config",
  depends: { link, configWithin },
  run: async ({ link, configWithin }, { input: server }: { input: string }) => {
    const self = selfSaid.safeParse(await link.call("listHosts", []).catch(() => null));
    const home = self.success && self.data.self.serverId === server;
    // as a pass of the schedule, it waits HOST_MS for the server's daemon config
    const providers = await configWithin.run({
      input: { server: home ? undefined : server, listed: false },
    });
    return providers === null ? null : { home, providers };
  },
});

/** Why a profile with no token is refused: on a host, a Claude profile's folder cannot be read; else it is no token. */
export const tokenWhy = operation({
  label: "paseo.accounts.probe.why",
  run: (
    _,
    {
      input,
    }: { input: { home: boolean; base: string; env: Record<string, string>; secret: string } },
  ) => {
    const { home, base, env, secret } = input;
    // a Claude profile on a host keeps its folder there: Mission cannot read a token in it
    const unread =
      !home && base === "claude" && Boolean(env.CLAUDE_CONFIG_DIR) && secret === "none";
    return unread ? "token not readable on that server" : "not a token";
  },
});

/** A daemon config's providers, as the probe reads them. */
type Providers = NonNullable<z.infer<typeof configSaid>["config"]["providers"]>;

/**
 * The token one profile signs in with, from its server's daemon config (read once), or on this server from the profile
 * folder's settings.json too. Its login key with it. Refused, with why, when there is none.
 */
export const tokenIn = operation({
  label: "paseo.accounts.probe.tokenIn",
  depends: { keptEnv, secretOf, printOf, tokenWhy },
  run: async (
    { keptEnv, secretOf, printOf, tokenWhy },
    { input }: { input: { home: boolean; providers: Providers; provider: string } },
  ) => {
    const { home, providers } = input;
    const set = providers[input.provider] ?? {};
    const env = set.env ?? {};
    const base = set.extends ?? input.provider;
    const kept = await keptEnv.run({ input: { home, base, env } });
    const secret = secretOf.run({ input: { ...kept, ...env } });
    if (secret.kind === "token") {
      const key = printOf.run({ input: { prefix: "tok", secret: secret.secret } });
      const name = set.label?.trim() || input.provider;
      return { kind: "token", token: secret.secret, key, name } as const;
    }

    const why = tokenWhy.run({ input: { home, base, env, secret: secret.kind } });
    return { kind: "refused", why } as const;
  },
});

/** The token one profile on a server signs in with: that server's daemon config, then tokenIn. */
export const probeToken = operation({
  label: "paseo.accounts.probe.token",
  depends: { probeConfig, tokenIn },
  run: async (
    { probeConfig, tokenIn },
    { input }: { input: { server: string; provider: string } },
  ) => {
    const read = await probeConfig.run({ input: input.server });
    if (!read) return { kind: "refused", why: "token not readable on that server" } as const;

    return tokenIn.run({ input: { ...read, provider: input.provider } });
  },
});

/**
 * The probes in this process: the one in flight for each login key (a second ask joins it, so an older probe never ends
 * after a newer one), and when each key was last tried, so the schedule still waits when the file cannot be kept.
 */
export const probesLive = resource({
  label: "paseo.accounts.probe.live",
  factory: () => ({
    flying: new Map<string, Promise<ProbeAnswer>>(),
    tried: new Map<string, { at: number; why: string }>(),
  }),
});

/**
 * Probes a token already read (no config read here) and keeps what it read: its new room; refused, with why, when the
 * request failed (then the last good probe is kept, with why this one failed).
 */
export const probeExecute = operation({
  label: "paseo.accounts.probe.execute",
  depends: { probeRequest, probesFile, probeKeep, probesRead, probeRoom, probesLive },
  run: async (
    { probeRequest, probesFile, probeKeep, probesRead, probeRoom, probesLive },
    {
      input: read,
      clock,
    }: {
      input: { key: string; token: string; scheduled?: boolean; on?: Probe["on"] };
      clock: { currentTimeMillis: () => number };
    },
  ): Promise<ProbeAnswer> => {
    // one probe in flight for a login: a second ask gets the same answer
    const flying = probesLive.flying.get(read.key);
    if (flying) return flying;

    const started = clock.currentTimeMillis();
    const attempt = { at: started, why: "" };
    probesLive.tried.set(read.key, attempt);
    const at = new Date(started).toISOString();
    const probe = async (): Promise<ProbeAnswer> => {
      const path = probesFile.run();
      const error = await probeKeep.run({
        input: { path, key: read.key, at, outcome: { kind: "pending", on: read.on } },
      });
      if (read.scheduled && (!path || error)) {
        return { kind: "refused", why: "Could not save the scheduled attempt" };
      }
      const outcome = await probeRequest.run({ input: read.token });
      if (outcome.kind === "failed") attempt.why = outcome.why;
      await probeKeep.run({ input: { path, key: read.key, at, outcome } });
      if (outcome.kind === "failed") return { kind: "refused", why: outcome.why };

      const kept = (await probesRead.run({ input: path })).find((one) => one.key === read.key);
      const last: Probe =
        kept?.at === at ? kept : { key: read.key, at, windows: outcome.windows, failed: null };
      return {
        kind: "probed",
        room: probeRoom.run({ input: { probe: last, now: clock.currentTimeMillis() } }),
      };
    };
    const answer = probe().finally(() => probesLive.flying.delete(read.key));
    probesLive.flying.set(read.key, answer);
    return answer;
  },
});

/**
 * Probes one token login by hand: a fresh read of its server's daemon config (HOST_MS at most), then probeExecute.
 * Refused, with why, when it is not a token or its token cannot be read.
 */
export const probeOne = operation({
  label: "paseo.accounts.probe.one",
  depends: { probeToken, probeExecute },
  run: async (
    { probeToken, probeExecute },
    { input }: { input: { server: string; provider: string } },
  ): Promise<ProbeAnswer> => {
    const read = await probeToken.run({ input });
    if (read.kind === "refused") return { kind: "refused", why: read.why };

    const on = { ...input, name: read.name };
    return probeExecute.run({ input: { key: read.key, token: read.token, on } });
  },
});

/** "Probe now": the screen's probe of one token login (RPC accounts.probe). */
export const accountProbe = operation({
  label: "paseo.accounts.probe",
  input: paseoApi["accounts.probe"].input,
  depends: { probeOne },
  run: ({ probeOne }, { input }): Promise<ProbeAnswer> => probeOne.run({ input }),
});

/** The last attempt can be newer than the file if saving it failed. A refused login waits a day. */
const probeReady = operation({
  label: "paseo.accounts.probe.ready",
  depends: { probesLive },
  run: (
    { probesLive },
    { input: { key, one, now } }: { input: { key: string; one?: Probe; now: number } },
  ) => {
    if (one?.pendingAt && now - Date.parse(one.pendingAt) < PROBE_EVERY) return false;

    const savedAttempt = () => one?.failed ?? { at: one?.at ?? "", why: "" };
    const kept = savedAttempt();
    const saved = Date.parse(kept.at) || 0;

    const tried = probesLive.tried.get(key);
    const last = tried && tried.at >= saved ? tried : { at: saved, why: kept.why };

    const delay = () =>
      /^request failed: status (401|403)$/.test(last.why) ? 24 * 60 * 60_000 : PROBE_EVERY;
    return now - last.at >= delay();
  },
});

/** Each enabled token login listed by Accounts, once across all online servers. */
export const probesDue = operation({
  label: "paseo.accounts.probe.due",
  depends: {
    link,
    targetsOf,
    configWithin,
    tokenIn,
    probesFile,
    probesRead,
    probeReady,
    probesMissed,
  },
  run: async (
    { link, targetsOf, configWithin, tokenIn, probesFile, probesRead, probeReady, probesMissed },
    { clock }: { clock: { currentTimeMillis: () => number } },
  ) => {
    const servers = targetsOf.run({ input: await link.call("listHosts", []).catch(() => null) });
    const probes = await probesRead.run({ input: probesFile.run() });
    const now = clock.currentTimeMillis();

    // each server's daemon config once in this pass; one that fails or is slow is left out of it, and Accounts says so
    const snapshots = await Promise.all(
      servers
        .filter((one) => one.id !== "")
        .map(async (one) => ({
          ...one,
          providers: await configWithin.run({ input: { server: one.server, listed: true } }),
        })),
    );
    for (const { id, providers } of snapshots) {
      if (providers === null) probesMissed.set(id, now);
      else probesMissed.delete(id);
    }

    const places = snapshots.flatMap(({ server, id, providers }) =>
      providers === null
        ? []
        : Object.keys(providers).map((provider) => ({
            server: id,
            home: server === undefined,
            providers,
            provider,
          })),
    );
    const read = await Promise.all(
      places.map(async ({ server, provider, ...rest }) => ({
        server,
        provider,
        token: await tokenIn.run({ input: { ...rest, provider } }),
      })),
    );
    // one probe for each token, however many profiles and servers share it
    const keys = new Set<string>();
    return read.flatMap(({ server, provider, token }) => {
      if (token.kind !== "token" || keys.has(token.key)) return [];
      keys.add(token.key);
      const one = probes.find((probe) => probe.key === token.key);
      const due = probeReady.run({ input: { key: token.key, one, now } });
      const { name } = token;

      return due ? [{ server, provider, key: token.key, token: token.token, name }] : [];
    });
  },
});

/**
 * One round of the schedule: probes each due login, one after another, with the token its pass read (no second config
 * read); what each probe said.
 */
export const probeRound = operation({
  label: "paseo.accounts.probe.round",
  depends: { probesDue, probeExecute, probeReady, probesRead, probesFile },
  run: async ({ probesDue, probeExecute, probeReady, probesRead, probesFile }, { clock }) => {
    const said: { server: string; provider: string; answer: ProbeAnswer }[] = [];
    for (const { server, provider, key, token, name } of await probesDue.run()) {
      // Another server may have probed this login while this round waited on an earlier one.
      const saved = await probesRead.run({ input: probesFile.run() });
      const one = saved.find((probe) => probe.key === key);
      if (!probeReady.run({ input: { key, one, now: clock.currentTimeMillis() } })) continue;

      const on = { server, provider, name };
      const answer = await probeExecute.run({ input: { key, token, scheduled: true, on } });
      said.push({ server, provider, answer });
    }
    return said;
  },
});

/** The schedule: every LOOK_EVERY, a round of probes for enabled token logins that are due, until it closes. */
export const probeSchedule = resource({
  label: "paseo.accounts.probe.schedule",
  depends: { probeRound, env: daemonEnv },
  factory: ({ probeRound, env }, { closing, clock }) => {
    // A staging build can share the live daemon. Only the live service opts into automatic requests.
    if (env.NODE_ENV !== "production" || env.APP_TOKEN_PROBES !== "1") return { every: 0 };
    void Promise.resolve()
      .then(async () => {
        while (!closing.aborted) {
          await clock.sleep(LOOK_EVERY, closing).catch(() => undefined);
          if (closing.aborted) return;
          await probeRound.run({}).catch(() => undefined);
        }
      })
      .catch(() => undefined);
    return { every: LOOK_EVERY };
  },
});

/** The schedule of the probes on the server ("Probe now" is accountProbe, an RPC of its own). */
export const accountProbes = capsule({
  label: "paseo.accounts.probes",
  exports: { schedule: probeSchedule },
  hooks: {
    async start({ next, load }) {
      const done = await next();
      await load(probeSchedule, {
        role: "worker",
        explain: "Probes enabled token accounts every 30 minutes",
      });
      return done;
    },
  },
});
