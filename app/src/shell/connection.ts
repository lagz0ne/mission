import { capsule, data, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { board } from "@/board";
import { bridge } from "@/paseo/bridge";

// The tab's link to Mission, for the connection bar (connection-bar.tsx; the human: "We'll need page for offline and
// reconnecting for pwa"). It reads what is honestly there: the browser's online and offline events, the live data's
// faults (Tinker writes "link" while a stream is down and opens it again on its own, 50 ms doubling to 5 s) and
// whether the server reaches Paseo. A trouble under 2 s is a blip and shows nothing; after one that showed, "Back"
// shows for 2 s. While the link stays down the service worker asks for the page (cmds/public/sw.js, "probe"), at most
// every 15 s: a sign-in in its place means the session ran out (a proxy's sign-in redirects the socket too, so the
// socket alone says only "link"); the page loading means Mission's server has trouble with the socket itself.

/** A trouble shorter than this is a blip: the bar says nothing. */
const blip = 2_000;

/** How long "Back" stays. */
const backFor = 2_000;

/** How often, at most, a lasting link fault asks the worker how the page answers. */
const probeEvery = 15_000;

/** What the worker's probe found: the page, a sign-in, nothing, or no worker to ask. */
const probes = ["ok", "out", "down", "none"] as const;

export type Probe = (typeof probes)[number];

/** What the tab knows: since when each trouble lasts (ms, or none), the last probe, and whether the bar showed one. */
type Facts = {
  online: boolean;
  offSince: number | null;
  linkSince: number | null;
  paseoSince: number | null;
  probe: Probe;
  probedAt: number | null;
  shown: boolean;
  backAt: number | null;
};

/** What the bar says, in order: offline, signed out, reconnecting, Paseo out of reach; Back; nothing. */
export type Status =
  | { kind: "well" }
  | { kind: "back" }
  | { kind: "offline"; since: number }
  | { kind: "signed-out" }
  | { kind: "reconnecting"; since: number; server: "unknown" | "down" | "trouble" }
  | { kind: "paseo" };

const facts = data<Facts>({
  label: "connection.facts",
  initial: {
    online: true,
    offSince: null,
    linkSince: null,
    paseoSince: null,
    probe: "none",
    probedAt: null,
    shown: false,
    backAt: null,
  },
});

/** What the bar says now. The same words twice wake no reader. */
const status = data<Status>({
  label: "connection.status",
  initial: { kind: "well" },
  eq: (a, b) => JSON.stringify(a) === JSON.stringify(b),
});

/** Goes up at each Retry now, so the tab looks again at once. */
const nudge = data({ label: "connection.nudge", initial: 0 });

/** The slot that asks how the page answers: the worker's (workerProbe), or a test's. */
const asker = tag<Operation.Handle<Promise<Probe>, void>>({ label: "connection.asker" });

/** The slot that drops the socket, so the next try opens a new one: ws.client.reset. */
const resetter = tag<Operation.Handle<void | undefined, void>>({ label: "connection.resetter" });

/** The browser went off or on line (its offline and online events). */
const setOnline = operation({
  label: "connection.online",
  input: z.boolean(),
  depends: { facts: facts.controller },
  run: ({ facts }, { input, clock }) => {
    const was = facts.get();
    const offSince = input ? null : (was.offSince ?? clock.currentTimeMillis());
    facts.set({ ...was, online: input, offSince });
    return input;
  },
});

/** What the live data says now: a stream down ("link" fault), and Paseo out of reach. */
const seenNow = z.object({ link: z.boolean(), paseo: z.boolean() });

/** Since when the link and Paseo are down; a link back up forgets the probe. */
const mark = operation({
  label: "connection.mark",
  input: seenNow,
  depends: { facts: facts.controller },
  run: ({ facts }, { input: { link, paseo }, clock }) => {
    const now = clock.currentTimeMillis();
    const was = facts.get();
    const next: Facts = {
      ...was,
      linkSince: link ? (was.linkSince ?? now) : null,
      paseoSince: paseo ? (was.paseoSince ?? now) : null,
      probe: link ? was.probe : "none",
      probedAt: link ? was.probedAt : null,
    };
    facts.set(next);
    return next;
  },
});

/** What the probe says of the server, while the link is down. */
const servers = { ok: "trouble", down: "down", none: "unknown", out: "unknown" } as const;

/** The trouble that lasted past a blip, the first that applies: offline, signed out, reconnecting, Paseo. */
const pick = operation({
  label: "connection.pick",
  depends: { facts },
  run: ({ facts: seen }): Status => {
    if (!seen.online) {
      return { kind: "offline", since: Math.min(seen.offSince ?? Infinity, seen.linkSince ?? Infinity) };
    }
    if (seen.linkSince === null) return { kind: "paseo" };
    if (seen.probe === "out") return { kind: "signed-out" };
    return { kind: "reconnecting", since: seen.linkSince, server: servers[seen.probe] };
  },
});

/** No trouble: Back for 2 s after one that showed, then nothing. Answers when to look again. */
const back = operation({
  label: "connection.back",
  depends: { facts: facts.controller, status: status.controller },
  run: ({ facts, status }, { clock }) => {
    const now = clock.currentTimeMillis();
    const was = facts.get();
    const backAt = was.shown ? now : was.backAt;
    facts.set({ ...was, shown: false, backAt });

    const left = backAt === null ? 0 : backAt + backFor - now;
    status.set(left > 0 ? { kind: "back" } : { kind: "well" });
    return { wait: left > 0 ? left : null, probe: false };
  },
});

/** While reconnecting: whether the worker's probe is due, else when it will be. */
const due = operation({
  label: "connection.due",
  depends: { facts: facts.controller, status: status.controller },
  run: ({ facts, status }, { clock }) => {
    if (status.get().kind !== "reconnecting") return { wait: null, probe: false };
    const next = (facts.get().probedAt ?? -Infinity) + probeEvery - clock.currentTimeMillis();
    return { wait: Math.max(next, 0), probe: next <= 0 };
  },
});

/**
 * Looks at the link and says it: a trouble past its blip shows, one under it waits (the bar keeps what it says),
 * none says Back or nothing. Answers when to look again (ms, or only at the next change) and whether to probe.
 */
const look = operation({
  label: "connection.look",
  input: seenNow,
  depends: { mark, pick, back, due, facts: facts.controller, status: status.controller },
  run: ({ mark, pick, back, due, facts, status }, { input, clock }) => {
    const seen = mark.run({ input });
    const now = clock.currentTimeMillis();
    const first = Math.min(seen.offSince ?? Infinity, seen.linkSince ?? Infinity, seen.paseoSince ?? Infinity);
    if (first === Infinity) return back.run();
    if (now - first < blip) return { wait: first + blip - now, probe: false };

    status.set(pick.run());
    facts.set({ ...facts.get(), shown: true, backAt: null });
    return due.run();
  },
});

/** Asks the worker how the page answers, and keeps the answer. */
const probe = operation({
  label: "connection.probe",
  depends: { asker, facts: facts.controller },
  run: async ({ asker, facts }, { clock }) => {
    const said = await asker.run();
    facts.set({ ...facts.get(), probe: said, probedAt: clock.currentTimeMillis() });
    return said;
  },
});

/** Retry now: drops the socket, so the next try opens a new one, and asks the worker again at once. */
const retry = operation({
  label: "connection.retry",
  depends: { resetter, facts: facts.controller, nudge: nudge.controller },
  run: ({ resetter, facts, nudge }) => {
    resetter.run();
    facts.set({ ...facts.get(), probedAt: null });
    nudge.update((n) => n + 1);
  },
});

/**
 * The tab's link, in the bar. Its start hook takes the browser's online and offline events, and looks again at each
 * change of the faults, of Paseo's reach and at Retry now, and when a wait it named is up. All of it ends with the
 * scope.
 */
export const connection = capsule({
  label: "connection",
  config: { probe: asker.required, reset: resetter.required },
  exports: { status, retry },
  hooks: {
    async start({ next, run, load, clock, closing }) {
      const done = await next();
      const why = { role: "worker", explain: "The tab's link to Mission" } as const;
      // rings at each change: the loop below looks again
      const bell = new EventTarget();

      // The live data's cells as the hook reads them: an operation's own read of a remote cell can lag its watch.
      const faults = [await load(board.live.faults, why), await load(bridge.live.faults, why)];
      const reach = await load(bridge.live.reach, why);
      for (const cell of [...faults, reach, await load(nudge, why)]) {
        const stop = cell.watch(() => bell.dispatchEvent(new Event("ring")));
        closing.addEventListener("abort", stop, { once: true });
      }

      for (const type of ["online", "offline"] as const) {
        globalThis.addEventListener?.(
          type,
          () =>
            void run(setOnline, { input: type === "online" }, why).then(() =>
              bell.dispatchEvent(new Event("ring")),
            ),
          { signal: closing },
        );
      }
      await run(setOnline, { input: globalThis.navigator?.onLine ?? true }, why);

      // The loop runs after the start, until the scope closes.
      void Promise.resolve().then(async () => {
        while (!closing.aborted) {
          // the wait ends at the next ring, or when the time a look named is up; the other one goes
          const lap = new AbortController();
          const woke = new Promise<void>((go) => {
            bell.addEventListener("ring", () => go(), { once: true, signal: lap.signal });
          });

          const link = faults.some((cell) => Object.values(cell.get()).some((one) => one?.fault === "link"));
          const seen = await run(look, { input: { link, paseo: reach.get() === "out" } }, why);
          if (seen.probe) {
            lap.abort();
            await run(probe, {}, why).catch(() => undefined);
            continue;
          }

          const up = seen.wait === null ? [] : [clock.sleep(seen.wait, AbortSignal.any([closing, lap.signal]))];
          await Promise.race([woke, ...up]).catch(() => undefined);
          lap.abort();
        }
      }).catch(() => undefined);
      closing.addEventListener("abort", () => bell.dispatchEvent(new Event("ring")), { once: true });
      return done;
    },
  },
});

/**
 * Asks the service worker how the page answers (cmds/public/sw.js, "probe"), with 5 s for its answer. No worker in
 * charge of the tab (dev, or its first open): nothing is known.
 */
const ask = operation({
  label: "connection.ask",
  run: async (): Promise<Probe> => {
    const worker = globalThis.navigator?.serviceWorker?.controller;
    if (!worker) return "none";

    const channel = new MessageChannel();
    const answer = new Promise<Probe>((said) => {
      channel.port1.addEventListener("message", (event) => said(probes.find((one) => one === event.data) ?? "down"));
      channel.port1.start();
      setTimeout(() => said("down"), 5_000);
    });

    worker.postMessage("probe", [channel.port2]);
    return answer;
  },
});

/** The worker's probe, for the connection's slot: `connection({ probe: workerProbe.ask, ... })`. */
export const workerProbe = capsule({ label: "connection.worker", exports: { ask } });
