import { chmod, mkdir } from "node:fs/promises";

import { capsule, operation, resource, tag } from "@tinkered/core";
import { generateRequestDetails, generateVAPIDKeys } from "web-push";
import { z } from "zod/mini";

import { missions } from "@/board/contract";
import { type Agent, agents } from "@/paseo/contract";
import { farLeads } from "@/paseo/far";
import { termOwners } from "@/terms/contract";
import { termNames } from "@/terms/name";

import { pushApi, type Subscription, subscription } from "./contract";

/**
 * Push on the server. The VAPID key pair is made at the first start and kept in the machine's config, never in the
 * repo, beside the devices that subscribed (as the gate keeps its password). web-push (the reference library) builds
 * each request: the VAPID header and the payload encrypted for the device (aes128gcm); fetch sends it. A push service
 * that answers 404 or 410 has dropped the device: it is dropped here too.
 * The cmd gives its env:
 * - a built server (NODE_ENV=production) pushes; dev and tests do not, unless APP_PUSH_DIR names a folder;
 * - APP_PUSH_DIR: the folder of vapid.json and push.json; by default the user's config folder, mission;
 * - PUBLIC_ORIGIN: the VAPID subject (an https URL), so a push service knows whose pushes these are.
 */
export const env = tag<Readonly<Record<string, string | undefined>>>({
  label: "push.env",
  default: {},
});

const vapid = z.object({ publicKey: z.string(), privateKey: z.string() });

/** The folder of the keys and the devices, or null when this server does not push. */
const folder = resource({
  label: "push.folder",
  depends: { env },
  factory: ({ env }) => {
    if (env.APP_PUSH_DIR) return env.APP_PUSH_DIR;
    if (env.NODE_ENV !== "production") return null;

    return `${env.XDG_CONFIG_HOME || `${env.HOME}/.config`}/mission`;
  },
});

/** The key pair: read from vapid.json, or made at the first start and written there for this user only. */
export const keys = resource({
  label: "push.keys",
  depends: { folder, env },
  factory: async ({ folder, env }) => {
    if (folder === null) return null;

    const file = `${folder}/vapid.json`;
    const subject = env.PUBLIC_ORIGIN || "https://localhost";
    const kept = vapid.safeParse(
      await Bun.file(file)
        .json()
        .catch(() => null),
    );
    if (kept.success) return { subject, ...kept.data };

    const made = generateVAPIDKeys();
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await Bun.write(file, JSON.stringify(made) + "\n");
    await chmod(file, 0o600);
    return { subject, ...made };
  },
});

/** The devices that subscribed, by endpoint, kept in push.json. */
const devices = resource({
  label: "push.devices",
  depends: { folder },
  factory: async ({ folder }) => {
    if (folder === null) return null;

    const file = `${folder}/push.json`;
    const read = z.array(subscription).safeParse(
      await Bun.file(file)
        .json()
        .catch(() => []),
    );
    const kept = new Map((read.success ? read.data : []).map((one) => [one.endpoint, one]));
    const self = {
      all: () => [...kept.values()],
      save: async () => {
        await mkdir(folder, { recursive: true, mode: 0o700 });
        await Bun.write(file, JSON.stringify(self.all()) + "\n");
        await chmod(file, 0o600);
      },
      keep: async (one: Subscription) => {
        kept.set(one.endpoint, one);
        await self.save();
      },
      drop: async (endpoints: readonly string[]) => {
        for (const endpoint of endpoints) kept.delete(endpoint);
        if (endpoints.length) await self.save();
      },
    };
    return self;
  },
});

/** The server's public key, for a device to subscribe with. */
export const keyOf = operation({
  label: "push.key",
  input: pushApi["push.key"].input,
  depends: { keys },
  run: async ({ keys }) => {
    if (keys === null) return { kind: "off" } as const;

    return { kind: "on", key: keys.publicKey } as const;
  },
});

/** A device subscribes: it is kept until it leaves or its push service drops it. */
export const subscribe = operation({
  label: "push.subscribe",
  input: pushApi["push.subscribe"].input,
  depends: { devices },
  run: async ({ devices }, { input }) => {
    if (devices === null) return { kind: "off" } as const;

    await devices.keep(input);
    return { kind: "kept" } as const;
  },
});

/** A device leaves. */
export const unsubscribe = operation({
  label: "push.unsubscribe",
  input: pushApi["push.unsubscribe"].input,
  depends: { devices },
  run: async ({ devices }, { input }) => {
    if (devices === null) return { kind: "off" } as const;

    await devices.drop([input.endpoint]);
    return { kind: "dropped" } as const;
  },
});

/** What a notification says: a title, a line, the screen a tap opens, and a tag (a newer one replaces it). */
export const note = z.object({
  title: z.string(),
  body: z.string(),
  url: z.string(),
  tag: z.string(),
});

/** Sends a notification to each device; a device its push service no longer knows is dropped. */
export const notify = operation({
  label: "push.notify",
  input: note,
  depends: { keys, devices },
  run: async ({ keys, devices }, { input }) => {
    if (keys === null || devices === null) return { kind: "off" } as const;

    const { subject, publicKey, privateKey } = keys;
    const payload = JSON.stringify(input);
    const replies = await Promise.all(
      devices.all().map(async (device) => {
        const request = generateRequestDetails(device, payload, {
          vapidDetails: { subject, publicKey, privateKey },
          contentEncoding: "aes128gcm",
          TTL: 24 * 3600,
          urgency: "high",
        });
        const reply = await fetch(request.endpoint, {
          method: request.method,
          headers: request.headers,
          body: new Uint8Array(request.body),
        }).catch(() => new Response(null, { status: 599 }));
        return { endpoint: device.endpoint, status: reply.status };
      }),
    );
    const gone = replies.filter((one) => one.status === 404 || one.status === 410);
    await devices.drop(gone.map((one) => one.endpoint));
    return {
      kind: "sent",
      sent: replies.filter((one) => one.status < 300).length,
      dropped: gone.length,
    } as const;
  },
});

type Note = z.infer<typeof note>;

/** A test note, from Settings: the human sees at once that this device gets notes. */
export const testOf = operation({
  label: "push.test",
  input: pushApi["push.test"].input,
  depends: { notify },
  run: ({ notify }) =>
    notify.run({
      input: {
        title: "Mission",
        body: "Notifications reach this device.",
        url: "/settings",
        tag: "test",
      },
    }),
});

/**
 * What the alerts saw last: the open asks, when the first scan ran (the server's start), each lead's status and
 * permissions.
 */
export const seen = resource({
  label: "push.seen",
  depends: { names: termNames },
  factory: ({ names }) => {
    const state: {
      asks: Set<string>;
      started: number;
      leads: Map<string, { status: string; asks: number; told: number }>;
      terms: Map<string, string>;
    } = { asks: new Set(), started: 0, leads: new Map(), terms: new Map() };
    const self = {
      /**
       * The asks open now; those to tell: not seen before, and made since the server started (a minute of slack). An
       * ask that already waited when it started was told before; the ledgers come in after the first scan.
       */
      asks: (open: readonly { key: string; since: string; note: Note }[], now: number) => {
        const before = state.asks;
        state.started ||= now;
        state.asks = new Set(open.map((one) => one.key));
        return open
          .filter((one) => !before.has(one.key) && Date.parse(one.since) >= state.started - 60_000)
          .map((one) => one.note);
      },
      /**
       * A lead as it is now; what to tell: its turn ended (or failed), or it waits on a new permission. A turn that
       * ended quiet is not in `told` (turn-end.server.ts).
       */
      lead: (lead: Agent) => {
        const now = { status: lead.status, asks: lead.asks.length, told: lead.told ?? 0 };
        // an end told before the lead was first seen here is still to be told
        const before = state.leads.get(lead.id) ?? { ...now, status: "", told: 0 };
        state.leads.set(lead.id, now);

        const where = `${lead.labels.project}/${lead.labels.mission}`;
        const failed = before.status === "running" && lead.status === "error";
        const told = [
          failed ? "The lead stopped on an error." : "",
          // a failure has its own word: the end that is told with it says nothing more
          !failed && now.told > before.told ? "The lead finished its turn." : "",
          lead.asks.length > before.asks ? "The lead waits on your permission." : "",
        ];
        return told
          .filter(Boolean)
          .map((body) => ({ title: where, body, url: `/m/${where}`, tag: `lead:${where}` }));
      },
      /** A lead that waits on the human in a terminal it did not wait in before: the note opens that terminal. */
      terminal: (lead: Agent, owned?: string) => {
        const now = lead.terminal ?? null;
        const before = state.terms.get(lead.id) ?? "";
        state.terms.set(lead.id, now?.id ?? "");
        if (now === null || now.id === before) return [];

        const where = `${lead.labels.project}/${lead.labels.mission}`;
        return [
          {
            title: where,
            body: `The lead waits for you in a terminal: ${names.of({ id: now.id, names: [owned, now.name] })}`,
            url: `/terminals/${now.id}?space=${now.workspace}`,
            tag: `term:${where}`,
          },
        ];
      },
    };
    return self;
  },
});

/** Tells each device of the asks that are new since the last read: a mission waits on the human. */
export const scanAsks = operation({
  label: "push.scan.asks",
  depends: { missions: missions.controller, seen, notify },
  run: async ({ missions, seen, notify }, { clock }) => {
    const open = missions.get().flatMap((one) =>
      one.legs
        .filter((leg) => leg.state === "ask")
        .map((leg) => ({
          key: `${one.project}/${one.slug}/${leg.leg}/${leg.since}`,
          since: leg.since,
          note: {
            title: `${one.project}/${one.slug} asks you`,
            body: leg.text,
            url: `/m/${one.project}/${one.slug}`,
            tag: `ask:${one.project}/${one.slug}`,
          },
        })),
    );
    const fresh = seen.asks(open, clock.currentTimeMillis());
    for (const one of fresh) await notify.run({ input: one });
    return { kind: "told", count: fresh.length } as const;
  },
});

/**
 * Tells each device of a lead whose turn ended or that waits on a new permission: the home daemon's leads and those on
 * linked hosts (farLeads; bugee xr2 item 2). A note's tag is by mission: there is one lead for each. A far lead's
 * terminal is on its host: no terminal note for it.
 */
export const scanLeads = operation({
  label: "push.scan.leads",
  depends: {
    agents: agents.controller,
    far: farLeads.controller,
    owners: termOwners.controller,
    seen,
    notify,
  },
  run: async ({ agents, far, owners, seen, notify }) => {
    // a terminal's owner record names it first, as every screen does (src/terms/term-label.tsx)
    const owned = new Map([...owners.get()].map((one) => [one.id, one.name]));
    const here = agents
      .get()
      .filter((one) => one.labels.role === "lead")
      .flatMap((lead) => [
        ...seen.lead(lead),
        ...seen.terminal(lead, owned.get(lead.terminal?.id ?? "")),
      ]);
    const fresh = [...here, ...far.get().flatMap((one) => seen.lead(one.agent))];
    for (const one of fresh) await notify.run({ input: one });
    return { kind: "told", count: fresh.length } as const;
  },
});

/**
 * Follows the board and the agents from the server's start: each change is read once the writes of its turn are in
 * (a ledger read writes every mission in one go), then the asks and the leads are scanned.
 */
export const alerts = resource({
  label: "push.alerts",
  depends: {
    missions: missions.controller,
    agents: agents.controller,
    far: farLeads.controller,
    scanAsks,
    scanLeads,
  },
  factory: ({ missions, agents, far, scanAsks, scanLeads }, { defer, closing }) => {
    const waiting = new Map<string, ReturnType<typeof setTimeout>>();
    const self = {
      later: (name: string, scan: () => Promise<unknown>) => {
        clearTimeout(waiting.get(name));
        waiting.set(
          name,
          setTimeout(() => {
            waiting.delete(name);
            if (!closing.aborted) void scan().catch(() => undefined);
          }, 0),
        );
      },
      asks: () => self.later("asks", () => scanAsks.run({})),
      leads: () => self.later("leads", () => scanLeads.run({})),
    };

    defer(missions.watch(self.asks));
    defer(agents.watch(self.leads));
    defer(far.watch(self.leads));
    self.asks();
    self.leads();
    defer(() => {
      for (const timer of waiting.values()) clearTimeout(timer);
    });
    return self;
  },
});

/**
 * Push on the server: its key, the devices, and the notifications. The cmd fills the calls:
 * `push.api({ implement: { "push.key": pushed.key, "push.subscribe": pushed.subscribe, … } })`.
 */
export const pushServer = capsule({
  label: "push.server",
  config: { env },
  exports: {
    key: keyOf,
    subscribe,
    unsubscribe,
    test: testOf,
    notify,
    alerts,
    scanAsks,
    scanLeads,
  },
  hooks: {
    async start({ next, load }) {
      const done = await next();
      await load(alerts, {
        role: "worker",
        explain: "Tells each device when a mission asks or a lead's turn ends",
      });
      return done;
    },
  },
});
