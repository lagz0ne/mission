import { ws } from "@tinkered/bun/client";
import { capsule, isEventFor, tag, transport } from "@tinkered/core";

import { builds } from "@/shell/build";

// The served build is unknown until the first socket reply. Seed that state so the
// scope can show the page's data immediately, still watching for updates and faults.
export const pageBuild = builds.live({ read: ws.client, initial: { build: "" } });

const link = tag<{ events: EventTarget; pause?: AbortController; ready?: boolean }>({
  label: "browser.socket.link",
});

/** All watches share one recovery probe. A call must fail as unsent, never run later. */
export const offlineSocket = capsule({
  label: "browser.offlineSocket",
  config: { link: link.required },
  govern: { call: ws.client.call, watch: ws.client.watch },
  hooks: {
    async start({ config: { link }, closing, clock, next }) {
      let delay = 500;
      const resume = () => {
        if (navigator.onLine === false) return;
        link.pause?.abort();
        delete link.pause;
      };

      // An offline shell can start with navigator.onLine still true. A failed handshake stops
      // every watch from dialing independently until the server answers or the browser wakes.
      const probe = async (signal: AbortSignal) => {
        while (!signal.aborted) {
          await clock.sleep(delay, signal).catch(() => undefined);
          if (signal.aborted || navigator.onLine === false) return;
          delay = Math.min(5000, delay * 2);

          const alive = await fetch("/api/health", {
            signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
            cache: "no-store",
            redirect: "error",
            headers: { Accept: "application/json" },
          }).then(
            (response) =>
              response.ok && response.headers.get("content-type")?.includes("application/json"),
            () => false,
          );
          if (signal.aborted) return;
          if (alive) return resume();
        }
      };

      const failed = () => {
        if (link.pause) return;
        link.pause = new AbortController();
        void probe(AbortSignal.any([link.pause.signal, closing]));
      };

      const opts = { signal: closing };
      link.events.addEventListener("failed", failed, opts);
      link.events.addEventListener(
        "open",
        () => {
          delay = 500;
        },
        opts,
      );
      window.addEventListener("online", resume, opts);

      // A sleeping tab can miss online. A normal first pageshow must not undo a failed handshake.
      const visible = () => {
        if (document.visibilityState === "visible") resume();
      };
      document.addEventListener("visibilitychange", visible, opts);
      window.addEventListener(
        "pageshow",
        (event) => {
          if (event.persisted) visible();
        },
        opts,
      );

      const done = await next();
      link.ready = true;
      return done;
    },

    async run(event) {
      const { link } = event.config;
      const paused = () => link.pause || navigator.onLine === false;
      if (!paused()) return event.next();
      const lost = transport.lost({ ok: false, kind: "link", sent: false });
      if (isEventFor(event, ws.client.call)) return lost;

      // An unseeded cell needs a value or a fault before its remoteData capsule can finish
      // starting. Report the same fault as a failed dial, then hold the automatic retries.
      if (!link.ready && isEventFor(event, ws.client.watch)) {
        event.input.push(lost);
        return;
      }

      const stop = AbortSignal.any([event.signal, event.closing]);
      const wait = () => {
        link.pause ??= new AbortController();
        const ready = AbortSignal.any([stop, link.pause.signal]);
        return new Promise<void>((done) =>
          ready.addEventListener("abort", () => done(), { once: true }),
        );
      };
      while (!stop.aborted && paused()) await wait();
      if (!stop.aborted) return event.next();
    },
  },
});
