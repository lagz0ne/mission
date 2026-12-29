import { ws } from "@tinkered/bun/client";
import { capsule, isEventFor, tag, transport } from "@tinkered/core";
import { linkNoteEvent, socketEvent } from "@/shell/connection";

import { builds } from "@/shell/build";

// The served build is unknown until the first socket reply. Seed that state so the
// scope can show the page's data immediately, still watching for updates and faults.
export const pageBuild = builds.live({ read: ws.client, initial: { build: "" } });

export type Dial = <S extends EventTarget>(
  url: string,
  wire: { current?: EventTarget; generation: number; dialedHidden?: boolean },
  handshakes: EventTarget,
  hidden: boolean,
  make: (url: string) => S,
) => S;

const link = tag<{
  events: EventTarget;
  pause?: AbortController;
  ready?: boolean;
  proven?: boolean;
  dial?: Dial;
}>({
  label: "browser.socket.link",
});

/** All watches share one recovery probe. A call must fail as unsent, never run later. navigator.onLine false is a hint,
 *  not a verdict: Chromium says it with only a loopback interface (no default route) while the local server on
 *  127.0.0.1 answers (b-loopback), so the same probe decides, and a health answer proves the link till it fails again. */
export const offlineSocket = capsule({
  label: "browser.offlineSocket",
  config: { link: link.required },
  govern: { call: ws.client.call, watch: ws.client.watch },
  hooks: {
    async start({ config: { link }, closing, clock, next }) {
      link.dial = (url, wire, handshakes, hidden, make) => {
        const socket = make(url);
        let opened = false;
        let proved = false;
        const began = Date.now();

        window.dispatchEvent(
          new CustomEvent(linkNoteEvent, { detail: `dial ${hidden ? "hidden" : "shown"}` }),
        );
        window.dispatchEvent(new CustomEvent(socketEvent, { detail: false }));

        socket.addEventListener("open", () => {
          opened = true;
          window.dispatchEvent(
            new CustomEvent(linkNoteEvent, { detail: `socket open +${Date.now() - began} ms` }),
          );
          if (wire.current !== socket) return;

          handshakes.dispatchEvent(new Event("open"));
          window.dispatchEvent(new CustomEvent(socketEvent, { detail: true }));
        });

        socket.addEventListener("message", () => {
          if (wire.current !== socket || proved) return;

          proved = true;
          delay = 500;
        });
        socket.addEventListener("close", (event) => {
          const close = event instanceof CloseEvent ? event : null;
          const how = `${close?.code ?? 0}${close?.reason ? ` ${close.reason}` : ""}`;
          const never = opened ? "" : ", never open";
          window.dispatchEvent(
            new CustomEvent(linkNoteEvent, {
              detail: `socket closed ${how} +${Date.now() - began} ms${never}`,
            }),
          );
        });
        socket.addEventListener("close", () => {
          if (wire.current !== socket) return;

          window.dispatchEvent(new CustomEvent(socketEvent, { detail: false }));
          const droppedOnShow = hidden && document.visibilityState === "visible";
          if (!proved && !droppedOnShow) handshakes.dispatchEvent(new Event("failed"));
        });

        wire.current = socket;
        wire.generation += 1;
        wire.dialedHidden = hidden;
        return socket;
      };

      let delay = 500;
      // proven: the probe got a health answer, so a browser that says offline does not hold the link
      const resume = (proven = false) => {
        if (!proven && navigator.onLine === false) return;
        link.pause?.abort();
        delete link.pause;
      };

      // one look at the server; true when the probe is done. Its health answer is the one proof of the link the
      // browser's word cannot give
      const look = async (signal: AbortSignal, once: boolean) => {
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
        if (signal.aborted) return true;

        if (once) {
          if (!alive) failed(true);
          return true;
        }
        if (!alive) return false;

        link.proven = navigator.onLine === false;
        resume(true);
        return true;
      };

      // An offline shell can start with navigator.onLine still true. A failed handshake stops
      // every watch from dialing independently until the server answers or the browser wakes.
      // now: the browser's offline word alone, so the first look goes at once (no handshake failed). once: the link is
      // proven and the browser says offline again: one look; a server that answers keeps the proof, else the pause
      const probe = async (signal: AbortSignal, now: boolean, once: boolean, first?: number) => {
        let wait = now ? 0 : (first ?? delay);
        while (!signal.aborted) {
          await clock.sleep(wait, signal).catch(() => undefined);
          if (signal.aborted || (await look(signal, once))) return;

          // only a look that found no server backs off (a single look never does)
          wait = delay;
          delay = Math.min(5_000, delay * 2);
        }
      };

      const failed = (now = false) => {
        link.proven = false;
        if (link.pause) return;

        const wait = now ? 0 : delay;
        if (!now) delay = Math.min(5_000, delay * 2);

        link.pause = new AbortController();
        void probe(AbortSignal.any([link.pause.signal, closing]), now, false, wait);
      };

      const opts = { signal: closing };
      link.events.addEventListener("failed", () => failed(), opts);
      // run() finds the browser offline with no proof: look at once
      link.events.addEventListener("hint", () => failed(true), opts);
      link.events.addEventListener("open", () => resume(), opts);
      window.addEventListener("online", () => resume(), opts);
      // the browser says offline again: the proof holds only if the server still answers, asked at once; the open
      // socket's calls go on meanwhile
      window.addEventListener(
        "offline",
        () => {
          if (link.proven) void probe(closing, true, true);
        },
        opts,
      );
      // a browser that starts offline: the probe looks for the server at once, as the reads begin
      if (navigator.onLine === false) failed(true);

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
      // the browser says offline and no health answer proves the link: pause, and let the probe look
      const paused = () => {
        if (navigator.onLine === false && !link.proven && !link.pause) {
          link.events.dispatchEvent(new Event("hint"));
        }
        return link.pause !== undefined;
      };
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
