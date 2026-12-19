import { capsule, data, operation, rpc, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

// The tab's socket, looked at when it may have died unseen (the human, 12-15: "The reconnection of app is pretty slow,
// and we need it to be very fast"). A phone that slept, or moved from Wi-Fi to the cell network, can keep a socket that
// says it is open but carries nothing: the browser learns of it only when TCP gives up, tens of seconds to minutes
// later, and Tinker reopens a socket only once it closes. So the tab pings the server when it shows again, when the
// network comes back or changes, and every 20 s while it shows. A silent wake takes 2 s. A network estimate
// change (Chrome also fires these on ordinary RTT shifts) or data arriving while the ping is in flight earns
// one more interval. Only the reply clears the check: a busy downlink can mask a broken uplink.

const deadline = 2_000;

/** While the tab shows, it looks this often. */
const every = 20_000;

/** The socket's ping: the server answers at once. */
export const linkApi = rpc({
  "link.ping": { input: z.object({}), output: z.literal("pong") },
});

/** The server's side of the ping. */
export const pong = operation({
  label: "shell.wake.pong",
  input: linkApi["link.ping"].input,
  run: () => "pong" as const,
});

/** The ping, on both sides: `link.api({ implement })` on the server, `link.api({ remote })` in the tab. */
export const link = capsule({ label: "link", exports: { api: linkApi } });

/** Drops the socket, so the next call opens a new one: `ws.client.reset` in the tab. */
const dropper = tag<Operation.Handle<unknown, void>>({ label: "shell.wake.drop" });

/** A check belongs to one socket. Never reset a replacement because of the old one's timeout. */
const socket = tag<{ current?: EventTarget; generation: number; dialedHidden?: boolean }>({
  label: "shell.wake.socket",
});

/** The first successful round trip per socket can wake a waiting chat before subscriptions recover. */
export const pongRounds = data({ label: "shell.wake.pongRounds", initial: 0 });

/**
 * A socket still dialing when the tab looks: on a phone, one the page made while hidden, frozen half open (the tab's
 * record, 12-19: the link came back 3.3 s after a show, the ping waiting the whole 2 s behind it). Drops it now, and
 * the ping opens a new one. Only a dial made while the page was hidden (dialedHidden): a fresh one made while it
 * shows (a load, a beat) is left to finish, its queued calls kept. A look after a network change (input: its grace)
 * leaves a dial alone too.
 */
const unfreeze = operation({
  label: "shell.wake.unfreeze",
  input: z.boolean(),
  depends: { drop: dropper, socket },
  run: async ({ drop, socket }, { input }) => {
    const wire = socket.current;
    const dialing = wire instanceof WebSocket && wire.readyState === WebSocket.CONNECTING;
    if (input || !dialing || !socket.dialedHidden) return false;
    await drop.run();
    return true;
  },
});

/** Even a refusal proves the round trip worked. */
export const check = operation({
  label: "shell.wake.check",
  input: z.boolean(),
  depends: { ping: linkApi["link.ping"], drop: dropper, socket, unfreeze, rounds: pongRounds.controller },
  run: async ({ ping, drop, socket, unfreeze, rounds }, { clock, input, signal }) => {
    const over = new AbortController();
    const stop = AbortSignal.any([signal, over.signal]);
    const wire = socket.current;
    await unfreeze.run({ input });
    let grace = input;
    const heard = () => {
      grace = true;
    };
    const once = { signal: stop, once: true };
    if (wire) {
      wire.addEventListener("message", heard, once);
      wire.addEventListener("open", heard, once);
    }
    // Chrome can report a new estimate after the wake ping left. Give that same ping its one extra interval.
    const network: unknown = Reflect.get(globalThis.navigator, "connection");
    if (network instanceof EventTarget) network.addEventListener("change", heard, once);

    // A ping sent after a close opens a new socket. Ignore a late answer on a socket since replaced.
    const expected = () =>
      !wire || (wire instanceof WebSocket && wire.readyState >= WebSocket.CLOSING)
        ? socket.generation + 1
        : socket.generation;
    const mine = expected();
    const confirm = () => {
      if (stop.aborted || !socket.current || socket.generation !== mine) return true;
      if (rounds.get() !== mine) rounds.set(mine);
      return true;
    };
    const reply = ping.run({ input: {}, signal: stop }).then(confirm, () => true);
    const wait = () =>
      clock.sleep(deadline, stop).then(
        () => false,
        () => true,
      );
    let answered = await Promise.race([reply, wait()]);
    if (!answered && grace) answered = await Promise.race([reply, wait()]);
    over.abort();
    if (answered || signal.aborted || wire !== socket.current) return { kind: "alive" } as const;

    await drop.run();
    return { kind: "dead" } as const;
  },
});

/** One check at a time, and only while visible. */
export const wake = capsule({
  label: "wake",
  config: { drop: dropper.required, socket: socket.required },
  exports: { check },
  hooks: {
    async start({ next, run, clock, closing }) {
      const done = await next();
      const why = {
        role: "worker",
        explain: "The tab's socket, looked at when it may have died",
      } as const;
      let looking: AbortController | undefined;
      const look = (grace = false) => {
        if (looking || closing.aborted || globalThis.document?.visibilityState === "hidden") return;

        const probe = new AbortController();
        looking = probe;
        void run(check, { input: grace, signal: probe.signal }, why)
          .catch(() => undefined)
          .finally(() => {
            if (looking === probe) looking = undefined;
          });
      };

      const visible = () => {
        if (document.visibilityState !== "hidden") return look();
        looking?.abort();
        looking = undefined;
      };
      globalThis.document?.addEventListener("visibilitychange", visible, { signal: closing });
      for (const type of ["online", "pageshow"] as const) {
        globalThis.addEventListener?.(type, () => look(), { signal: closing });
      }
      let changed = -Infinity;
      const network: unknown = Reflect.get(globalThis.navigator ?? {}, "connection");
      if (network instanceof EventTarget) {
        network.addEventListener(
          "change",
          () => {
            changed = clock.currentTimeMillis();
            look(true);
          },
          { signal: closing },
        );
      }

      // The beat runs after the start, until the scope closes.
      void Promise.resolve()
        .then(async () => {
          while (!closing.aborted) {
            await clock.sleep(every, closing).catch(() => undefined);
            look(clock.currentTimeMillis() - changed <= every);
          }
        })
        .catch(() => undefined);
      return done;
    },
  },
});
