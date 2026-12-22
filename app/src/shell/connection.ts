import { capsule, data, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "@/paseo/bridge";

import { builds } from "./build";

// The tab's link to Mission, for the connection bar (connection-bar.tsx; the human: "We'll need page for offline and
// reconnecting for pwa"). It reads what is honestly there: the browser's online and offline events, the live data's
// faults (Tinker writes "link" while a stream is down and opens it again on its own, 50 ms doubling to 5 s) and
// whether the server reaches Paseo. Each trouble under 2 s is a blip and shows nothing; after one that showed, "Back"
// shows for 2 s. While the link stays down the service worker asks for the page (cmds/public/sw.js, "probe"), every
// 30 s, and at a tap of Retry now no sooner than 15 s after the last: a sign-in in its place means the session ran out
// (a proxy's sign-in redirects the socket too, so the socket alone says only "link"); the page loading means Mission's
// server has trouble with the socket itself. Retry now leaves the socket alone: Tinker's own tries go on, and a reset
// would fail the calls still on their way.

/**
 * The tab's own record of its link (the human, 12-19: "Reconnecting banner showing a lot"): each drop and return of the
 * link, each change of the bar, the page hidden or shown, off or on line; the last 200 rows of [ISO time, what], in
 * localStorage under this key. The operator reads it with the inspect socket, what "storage".
 */
export const linkLogKey = "mission.linkLog";

/**
 * A window event whose detail says the tab's socket is open (true) or not (false): sent at each dial, open and close of
 * the socket in use (cmds/browser.tsx). An open gives the streams their grace (socketOpened; the tab's record, 12-20
 * 01:00: the socket open 0.26 s after a show, the streams back 3.1 s later, and the bar up between).
 */
export const socketEvent = "mission:socket";

/** A window event whose detail is one more row for the record: the socket's dial, open and close (cmds/browser.tsx). */
export const linkNoteEvent = "mission:link-note";

/** Adds one row to the record. Storage that is full, blocked or missing keeps no row, and the tab goes on. */
const record = operation({
  label: "connection.record",
  input: z.string(),
  run: (_, { input }) => {
    const store = globalThis.localStorage;
    if (!store) return false;
    try {
      const was: unknown = JSON.parse(store.getItem(linkLogKey) ?? "[]");
      const rows = Array.isArray(was) ? was : [];
      rows.push([new Date().toISOString(), input]);
      store.setItem(linkLogKey, JSON.stringify(rows.slice(-200)));
      return true;
    } catch {
      return false;
    }
  },
});

/** A trouble shorter than this is a blip: the bar says nothing. */
const blip = 2_000;

/** How long "Back" stays. */
const backFor = 2_000;

/** How often a lasting link fault asks the worker how the page answers. */
const probeEvery = 30_000;

/** A tap of Retry now asks no sooner than this after the last ask. */
const tapGap = 15_000;

/**
 * The browser's onLine is only a hint (mission/bugee b-offline-bar, with mission/app 12-22): Chromium says false on a
 * box with only a loopback link, while the server on that box answers. So off line starts a check of the server's
 * health, and Offline counts only from a check that failed. A check with no answer in this time failed: a phone that is
 * really off line says so soon.
 */
const healthWait = 3_000;

/** While off line, the health is checked again this long after the last check began. */
const healthEvery = 10_000;

/** What the worker's probe found: the page, a sign-in, nothing, or no worker to ask. */
const probes = ["ok", "out", "down", "none"] as const;

export type Probe = (typeof probes)[number];

/** What the tab knows: since when each trouble lasts (ms, or none), the last probe, and whether the bar showed one. */
type Facts = {
  online: boolean;
  offSince: number | null;
  /** Since when the bar may say Offline: offSince, once a check of the server's health failed; else none. */
  offlineSince: number | null;
  /** When the last health check began (ms), or none since the browser went off line. */
  healthAt: number | null;
  linkSince: number | null;
  paseoSince: number | null;
  probe: Probe;
  probedAt: number | null;
  askAt: number | null;
  shown: boolean;
  backAt: number | null;
  /** Since when the page shows (ms; 0: from the start), or none while it is hidden. */
  shownFrom: number | null;
  /** The link counts its blip from no sooner than this: 4 s after the socket in use opened (socketEvent). */
  linkFrom: number;
  /** The link outage (its linkSince) that already had its grace: one grace for each outage. */
  graceFor: number | null;
};

/** A trouble the bar says, in order: offline, signed out, reconnecting, Paseo out of reach. */
type Trouble =
  | { kind: "offline"; since: number | null }
  | { kind: "signed-out" }
  | { kind: "reconnecting"; since: number; server: "unknown" | "down" | "trouble"; next: number }
  | { kind: "paseo" };

/** What the bar says: a trouble; Back; nothing. */
export type Status = { kind: "well" } | { kind: "back" } | Trouble;

const facts = data<Facts>({
  label: "connection.facts",
  initial: {
    online: true,
    offSince: null,
    offlineSince: null,
    healthAt: null,
    linkSince: null,
    paseoSince: null,
    probe: "none",
    probedAt: null,
    askAt: null,
    shown: false,
    backAt: null,
    shownFrom: 0,
    linkFrom: 0,
    graceFor: null,
  },
});

/** What the bar says now. The same words twice wake no reader. */
const status = data<Status>({
  label: "connection.status",
  initial: { kind: "well" },
  eq: (a, b) => JSON.stringify(a) === JSON.stringify(b),
});

/**
 * How many times the link came back. A read that failed while it was down reads again at the next (its key holds
 * this count: src/chats/brief-more.tsx). Read only; the start hook's look writes it.
 */
export const linkRounds = data({ label: "connection.linkRounds", initial: 0 });

/** The toast's long words open under it (connection-bar.tsx): a tap or a key on its line, so a phone reaches them too. */
const detail = data({ label: "connection.detail", initial: false });

/** Opens or shuts the toast's long words. */
const showDetail = operation({
  label: "connection.showDetail",
  input: z.boolean(),
  depends: { detail: detail.controller },
  run: ({ detail }, { input }) => {
    detail.set(input);
    return input;
  },
});

/** Goes up at each Retry now, so the tab looks again at once. */
const nudge = data({ label: "connection.nudge", initial: 0 });

/** The slot that asks how the page answers: the worker's (workerProbe), or a test's. */
const asker = tag<Operation.Handle<Promise<Probe>, void>>({ label: "connection.asker" });

/**
 * The slot that checks the server's health (serverHealth.check, cmds/server-health.ts), or a test's. A tab without one cannot check: off line
 * counts as Offline at once.
 */
const checker = tag<Operation.Handle<Promise<boolean>, void>>({ label: "connection.checker" });

/** The browser went off or on line (its offline and online events). */
const setOnline = operation({
  label: "connection.online",
  input: z.boolean(),
  depends: { facts: facts.controller },
  run: ({ facts }, { input, clock }) => {
    const was = facts.get();
    const offSince = input ? null : (was.offSince ?? clock.currentTimeMillis());
    // a change starts over: back on line forgets the health, and newly off line checks it at once
    const fresh = input !== was.online ? { offlineSince: null, healthAt: null } : {};
    facts.set({ ...was, online: input, offSince, ...fresh });
    return input;
  },
});

/**
 * The page hidden or shown (its visibilitychange). A phone drops the socket of a hidden page, and the tab opens it
 * again when it shows (the human, 12-19: "Reconnecting banner showing a lot"; the tab's record: the bar was up at each
 * return, and the link was back 1 to 5 s on). So a hidden page says nothing, and Back is not owed for it; a shown page
 * counts each trouble from when it showed, and says it only past its blip.
 */
const setShown = operation({
  label: "connection.shown",
  input: z.boolean(),
  depends: { facts: facts.controller },
  run: ({ facts }, { input, clock }) => {
    const was = facts.get();
    if (!input) facts.set({ ...was, shownFrom: null, shown: false, backAt: null });
    else facts.set({ ...was, shownFrom: was.shownFrom ?? clock.currentTimeMillis() });
    return input;
  },
});

/** Since when each trouble counts, for the blip: from its start, or from when the page showed; none while hidden. */
const starts = operation({
  label: "connection.starts",
  depends: { facts },
  run: ({ facts: seen }) => {
    const from = seen.shownFrom;
    if (from === null) return [];
    // a grace counts only for the outage it was given to (socketOpened)
    const grace = seen.graceFor === seen.linkSince ? seen.linkFrom : 0;
    const link = seen.linkSince === null ? null : Math.max(seen.linkSince, grace);
    return [seen.offlineSince, link, seen.paseoSince]
      .filter((at) => at !== null)
      .map((at) => Math.max(at, from));
  },
});

/** How long a stream may still wait out its retry after the socket opened, before its link fault counts. */
const streamGrace = 4_000;

/**
 * The socket in use opened: a stream that still waits out its retry (Tinker's 50 ms doubling to 5 s) gets streamGrace
 * more before its link fault counts, so Reconnecting shows no sooner than 6 s after the open. Only the blip moves: the
 * fault stays, and a stream that never comes back still shows (a hung server, a refused watch). One grace for each
 * outage: a socket that opens and is shut again every few seconds does not push it on and on. Only while the page
 * shows, and only in an outage: an open while hidden, or with the link up, keeps the grace for the outage it is for.
 */
const socketOpened = operation({
  label: "connection.socketOpened",
  depends: { facts: facts.controller },
  run: ({ facts }, { clock }) => {
    const was = facts.get();
    const outage = was.linkSince;
    if (outage === null || was.shownFrom === null || was.graceFor === outage) return false;
    facts.set({ ...was, linkFrom: clock.currentTimeMillis() + streamGrace, graceFor: outage });
    return true;
  },
});

/** What the live data says now: a stream down ("link" fault), and Paseo out of reach. */
const seenNow = z.object({ link: z.boolean(), paseo: z.boolean() });

/** The link up now, and since when it was down before (or never): up after down is one more return. Answers whether it was one. */
const countBack = operation({
  label: "connection.countBack",
  input: z.object({ link: z.boolean(), since: z.nullable(z.number()) }),
  depends: { rounds: linkRounds.controller },
  run: ({ rounds }, { input }) => {
    const back = !input.link && input.since !== null;
    if (back) rounds.update((n) => n + 1);
    return back;
  },
});

/** Since when the link and Paseo are down; a link back up forgets the probe, and counts one more return. */
const mark = operation({
  label: "connection.mark",
  input: seenNow,
  depends: { facts: facts.controller, countBack },
  run: ({ facts, countBack }, { input: { link, paseo }, clock }) => {
    const now = clock.currentTimeMillis();
    const was = facts.get();
    const back = countBack.run({ input: { link, since: was.linkSince } });

    const next: Facts = {
      ...was,
      linkSince: link ? (was.linkSince ?? now) : null,
      paseoSince: paseo ? (was.paseoSince ?? now) : null,
      ...(link ? {} : { probe: "none" as const, probedAt: null, askAt: null }),
      // the link back after an outage: off line, the server's health is checked again at once (a restart is over)
      healthAt: back ? null : was.healthAt,
    };
    facts.set(next);
    return next;
  },
});

/** What the probe says of the server, while the link is down. */
const servers = { ok: "trouble", down: "down", none: "unknown", out: "unknown" } as const;

/**
 * When the worker is asked next: 30 s after the last ask, or sooner at a tap of Retry now. Due now (it is asked, or
 * about to be): none (-Infinity), so the bar names no time that is past.
 */
const nextCheck = operation({
  label: "connection.nextCheck",
  depends: { facts },
  run: ({ facts: seen }, { clock }) => {
    const at = Math.min((seen.probedAt ?? -Infinity) + probeEvery, seen.askAt ?? Infinity);
    return at > clock.currentTimeMillis() ? at : -Infinity;
  },
});

/**
 * The first trouble that lasted past its own blip (it started no later than the input): offline, signed out,
 * reconnecting, Paseo. Offline says how old the data is only when the link is down too.
 */
const pick = operation({
  label: "connection.pick",
  input: z.number(),
  depends: { facts, nextCheck },
  run: ({ facts: seen, nextCheck }, { input: cut }): Trouble => {
    const off = (seen.offlineSince ?? Infinity) <= cut;
    const grace = seen.graceFor === seen.linkSince ? seen.linkFrom : 0;
    const link = Math.max(seen.linkSince ?? Infinity, grace) <= cut;
    if (off) return { kind: "offline", since: seen.linkSince };
    if (!link) return { kind: "paseo" };
    if (seen.probe === "out") return { kind: "signed-out" };

    const since = seen.linkSince ?? cut;
    return { kind: "reconnecting", since, server: servers[seen.probe], next: nextCheck.run() };
  },
});

/**
 * No trouble: Back for 2 s after one that showed, then nothing; with nothing, the toast's long words shut, so the next
 * toast opens on its line alone. Answers when to look again.
 */
const back = operation({
  label: "connection.back",
  depends: { facts: facts.controller, status: status.controller, detail: detail.controller },
  run: ({ facts, status, detail }, { clock }) => {
    const now = clock.currentTimeMillis();
    const was = facts.get();
    const backAt = was.shown ? now : was.backAt;
    facts.set({ ...was, shown: false, backAt });

    const left = backAt === null ? 0 : backAt + backFor - now;
    status.set(left > 0 ? { kind: "back" } : { kind: "well" });
    if (left <= 0) detail.set(false);
    return { wait: left > 0 ? left : null, probe: false };
  },
});

/** While reconnecting: whether the worker's probe is due, else when it will be. */
const due = operation({
  label: "connection.due",
  depends: { status: status.controller, nextCheck },
  run: ({ status, nextCheck }, { clock }) => {
    if (status.get().kind !== "reconnecting") return { wait: null, probe: false };
    const next = nextCheck.run() - clock.currentTimeMillis();
    return { wait: Math.max(next, 0), probe: next <= 0 };
  },
});

/**
 * Looks at the link and says it: each trouble shows once past its own blip; while none has, the bar keeps what it
 * says; none at all says Back or nothing. Answers when to look again (ms, or only at the next change: the next blip's
 * end, or the next check) and whether to probe. Exported only so a test can read its answer (tests/connection.test.ts);
 * the page never runs it: the start hook does.
 */
const look = operation({
  label: "connection.look",
  input: seenNow,
  depends: { mark, starts, pick, back, due, facts: facts.controller, status: status.controller },
  run: ({ mark, starts: since, pick, back, due, facts, status }, { input, clock }) => {
    mark.run({ input });
    const now = clock.currentTimeMillis();
    const starts = since.run();
    if (!starts.length) return back.run();

    const young = starts.filter((at) => at > now - blip).map((at) => at + blip - now);
    const blipEnd = young.length ? Math.min(...young) : null;
    if (young.length === starts.length) return { wait: blipEnd, probe: false };

    status.set(pick.run({ input: now - blip }));
    facts.set({ ...facts.get(), shown: true, backAt: null });
    // a settled trouble names no time: the tab looks again at the next change (an Infinity sleep is 0 in a browser)
    const next = due.run();
    const wait = Math.min(next.wait ?? Infinity, blipEnd ?? Infinity);
    return { probe: next.probe, wait: Number.isFinite(wait) ? wait : null };
  },
});

/**
 * Asks the worker how the page answers, and keeps the answer. The ask counts from its start, even when it throws: no
 * spin. A tap of Retry now while it runs is kept for after it.
 */
const probe = operation({
  label: "connection.probe",
  depends: { asker, facts: facts.controller },
  run: async ({ asker, facts }, { clock }) => {
    const began = clock.currentTimeMillis();
    facts.set({ ...facts.get(), probedAt: began, askAt: null });
    const said = await asker.run();
    facts.set({ ...facts.get(), probe: said });
    return said;
  },
});

/** Asks the health slot, with 3 s for its answer: no answer, an error or no slot at all is a fail. */
const askHealth = operation({
  label: "connection.askHealth",
  depends: { checker: checker.optional },
  run: async ({ checker }, { clock }) => {
    if (!checker.present) return false;

    const timer = new AbortController();
    const late = clock.sleep(healthWait, timer.signal).then(() => false);
    const ok = await Promise.race([
      checker.value.run().catch(() => false),
      late.catch(() => false),
    ]);
    timer.abort();
    return ok;
  },
});

/**
 * While off line and shown: checks the server's health when due, no answer in 3 s being a fail. Answers when it is due
 * next (ms, or none: on line, or hidden, nothing checks) and whether it checked. An answer that comes after the tab is
 * back on line is not kept.
 */
const checkHealth = operation({
  label: "connection.checkHealth",
  depends: { facts: facts.controller, askHealth },
  run: async ({ facts, askHealth }, { clock }) => {
    const was = facts.get();
    const now = clock.currentTimeMillis();
    const left = (was.healthAt ?? -Infinity) + healthEvery - now;
    if (was.online || was.shownFrom === null) return { wait: null, checked: false };
    if (left > 0) return { wait: left, checked: false };

    facts.set({ ...was, healthAt: now });
    const ok = await askHealth.run();

    const after = facts.get();
    if (after.healthAt === now) facts.set({ ...after, offlineSince: ok ? null : after.offSince });
    return { wait: healthEvery - (clock.currentTimeMillis() - now), checked: true };
  },
});

/**
 * Retry now: asks the worker again at once, or 15 s after its last ask; answers when. The socket is left alone:
 * Tinker's own tries go on (at least every 5 s), and a reset would fail the calls still on their way.
 */
const retry = operation({
  label: "connection.retry",
  depends: { facts: facts.controller, nudge: nudge.controller },
  run: ({ facts, nudge }, { clock }) => {
    const was = facts.get();
    const at = Math.max(clock.currentTimeMillis(), (was.probedAt ?? -Infinity) + tapGap);
    facts.set({ ...was, askAt: at });
    nudge.update((n) => n + 1);
    return { at };
  },
});

/**
 * The tab's link, in the bar. Its start hook takes the browser's online and offline events, and looks again at each
 * change of the faults, of Paseo's reach and at Retry now, and when a wait it named is up. All of it ends with the
 * scope.
 */
export const connection = capsule({
  label: "connection",
  config: { probe: asker.required, health: checker.optional },
  exports: { status, retry, look, detail, showDetail },
  hooks: {
    async start({ next, run, load, clock, closing }) {
      const done = await next();
      const why = { role: "worker", explain: "The tab's link to Mission" } as const;
      // rings at each change: the loop below looks again
      const bell = new EventTarget();

      // The live data's cells as the hook reads them: an operation's own read of a remote cell can lag its watch.
      // The link is down while Paseo's reach or the served build has a link fault: plain keys, their streams open
      // with the tab and stay, so their fault clears as soon as the socket is back. Two of them: a stream that ends on
      // another fault (refused, failed) never asks again, and so says nothing more of the link. A keyed part's link
      // fault outlives its last reader (no stream asks for it again), so a screen that went while the link was down
      // would keep the bar up for good: those are not read here.
      const paseoFaults = load(bridge.live.faults, why);
      const buildFaults = load(builds.live.faults, why);
      const reach = load(bridge.live.reach, why);
      for (const cell of [paseoFaults, buildFaults, reach, load(nudge, why)]) {
        const stop = cell.watch(() => bell.dispatchEvent(new Event("ring")));
        closing.addEventListener("abort", stop, { once: true });
      }

      const note = (what: string) => void run(record, { input: what }, why).catch(() => undefined);
      // a row at each drop and return of the link, called with the link's fault at each look
      let wasLink = false;
      const noteLink = (link: boolean) => {
        if (link !== wasLink) note(link ? "link down" : "link up");
        wasLink = link;
      };
      // a row at each change of the bar, and when the page hides or shows
      const bar = load(status, why);
      let said = bar.get().kind;
      const sayBar = () => {
        const now = bar.get();
        if (now.kind === said) return;
        said = now.kind;
        note(
          now.kind === "reconnecting"
            ? `bar reconnecting, server ${now.server}`
            : `bar ${now.kind}`,
        );
      };
      const stopBar = bar.watch(sayBar);
      const fromSocket = (event: Event) => note(String(Reflect.get(event, "detail")));
      globalThis.addEventListener(linkNoteEvent, fromSocket, { signal: closing });
      // the socket in use opened (socketEvent, true): the streams get their grace, and the tab looks again
      const fromWire = (event: Event) => {
        if (Reflect.get(event, "detail") !== true) return;
        void run(socketOpened, {}, why).then(() => bell.dispatchEvent(new Event("ring")));
      };
      globalThis.addEventListener(socketEvent, fromWire, { signal: closing });
      closing.addEventListener("abort", stopBar, { once: true });
      // the page hidden or shown: a row, and the bar counts from when it shows (setShown)
      const page = globalThis.document;
      const showing = () => {
        note(`page ${page.visibilityState}`);
        void run(setShown, { input: page.visibilityState !== "hidden" }, why).then(() =>
          bell.dispatchEvent(new Event("ring")),
        );
      };
      page?.addEventListener("visibilitychange", showing, { signal: closing });
      await run(setShown, { input: page?.visibilityState !== "hidden" }, why);

      for (const type of ["online", "offline"] as const) {
        globalThis.addEventListener?.(
          type,
          () => {
            note(type);
            void run(setOnline, { input: type === "online" }, why).then(() =>
              bell.dispatchEvent(new Event("ring")),
            );
          },
          { signal: closing },
        );
      }
      await run(setOnline, { input: globalThis.navigator?.onLine ?? true }, why);

      // The health loop: while off line and shown, checks the server's health when due, and rings when it checked.
      void Promise.resolve()
        .then(async () => {
          while (!closing.aborted) {
            const lap = new AbortController();
            const woke = new Promise<void>((go) => {
              bell.addEventListener("ring", () => go(), { once: true, signal: lap.signal });
            });

            const health = await run(checkHealth, {}, why);
            if (health.checked) bell.dispatchEvent(new Event("ring"));
            const up =
              health.wait === null
                ? []
                : [clock.sleep(health.wait, AbortSignal.any([closing, lap.signal]))];
            await Promise.race([woke, ...up]).catch(() => undefined);
            lap.abort();
          }
        })
        .catch(() => undefined);

      // The loop runs after the start, until the scope closes.
      void Promise.resolve()
        .then(async () => {
          while (!closing.aborted) {
            // the wait ends at the next ring, or when the time a look named is up; the other one goes
            const lap = new AbortController();
            const woke = new Promise<void>((go) => {
              bell.addEventListener("ring", () => go(), { once: true, signal: lap.signal });
            });

            const link =
              paseoFaults.get().reach?.fault === "link" ||
              buildFaults.get().build?.fault === "link";
            const turned = link !== wasLink;
            noteLink(link);
            const seen = await run(look, { input: { link, paseo: reach.get() === "out" } }, why);
            // the link turned: the health loop looks again (mark asks a new check when it is back)
            if (turned) bell.dispatchEvent(new Event("ring"));
            if (seen.probe) {
              lap.abort();
              await run(probe, {}, why).catch(() => undefined);
              continue;
            }

            const up =
              seen.wait === null
                ? []
                : [clock.sleep(seen.wait, AbortSignal.any([closing, lap.signal]))];
            await Promise.race([woke, ...up]).catch(() => undefined);
            lap.abort();
          }
        })
        .catch(() => undefined);
      closing.addEventListener("abort", () => bell.dispatchEvent(new Event("ring")), {
        once: true,
      });
      return done;
    },
  },
});

/**
 * Asks the service worker how the page answers (cmds/public/sw.js, "probe"), with 5 s for its answer. No worker in
 * charge of the tab (dev, or its first open), or no answer in time: nothing is known.
 */
const ask = operation({
  label: "connection.ask",
  run: async (): Promise<Probe> => {
    const worker = globalThis.navigator?.serviceWorker?.controller;
    if (!worker) return "none";

    const channel = new MessageChannel();
    const answer = new Promise<Probe>((said) => {
      const timer = setTimeout(() => said("none"), 5_000);
      channel.port1.addEventListener("message", (event) => {
        clearTimeout(timer);
        said(probes.find((one) => one === event.data) ?? "down");
      });
      channel.port1.start();
    });

    worker.postMessage("probe", [channel.port2]);
    return answer.finally(() => channel.port1.close());
  },
});

/** The worker's probe, for the connection's slot: `connection({ probe: workerProbe.ask, ... })`. */
export const workerProbe = capsule({ label: "connection.worker", exports: { ask } });
