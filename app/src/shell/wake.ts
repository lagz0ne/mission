import { capsule, operation, rpc, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

// The tab's socket, looked at when it may have died unseen (the human, 12-15: "The reconnection of app is pretty slow,
// and we need it to be very fast"). A phone that slept, or moved from Wi-Fi to the cell network, can keep a socket that
// says it is open but carries nothing: the browser learns of it only when TCP gives up, tens of seconds to minutes
// later, and Tinker reopens a socket only once it closes. So the tab pings the server when it shows again, when the
// network comes back or changes, and every 20 s while it shows; no answer in 2 s drops the socket (`ws.client.reset`),
// and Tinker's watches open again at once on a new one. Phoenix and Socket.IO do the same with a heartbeat; the wake
// events make the look come at once, and none run while the tab is hidden, which is kind to a phone's battery.

/** No answer in this long: the socket is dead. A false one costs one new socket. */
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

/** Pings the server: an answer in time, even a refusal, says the socket is alive; none drops it. */
export const check = operation({
  label: "shell.wake.check",
  depends: { ping: linkApi["link.ping"], drop: dropper },
  run: async ({ ping, drop }, { clock }) => {
    const over = new AbortController();
    const answered = await Promise.race([
      ping.run({ input: {}, signal: over.signal }).then(
        () => true,
        () => true,
      ),
      clock.sleep(deadline, over.signal).then(
        () => false,
        () => true,
      ),
    ]);
    over.abort();
    if (answered) return { kind: "alive" } as const;

    await drop.run();
    return { kind: "dead" } as const;
  },
});

/**
 * The wake check in the tab: `wake({ drop: ws.client.reset })`. Its start hook looks at a show of the tab, the
 * browser's online and pageshow events, a change of the network (Chrome's `navigator.connection`), and every 20 s
 * while the tab shows; one look at a time. All of it ends with the scope.
 */
export const wake = capsule({
  label: "wake",
  config: { drop: dropper.required },
  exports: { check },
  hooks: {
    async start({ next, run, clock, closing }) {
      const done = await next();
      const why = {
        role: "worker",
        explain: "The tab's socket, looked at when it may have died",
      } as const;
      let looking = false;
      const look = () => {
        if (looking || closing.aborted || globalThis.document?.visibilityState === "hidden") return;

        looking = true;
        void run(check, {}, why)
          .catch(() => undefined)
          .finally(() => {
            looking = false;
          });
      };

      globalThis.document?.addEventListener("visibilitychange", look, { signal: closing });
      for (const type of ["online", "pageshow"] as const) {
        globalThis.addEventListener?.(type, look, { signal: closing });
      }
      const network: unknown = Reflect.get(globalThis.navigator ?? {}, "connection");
      if (network instanceof EventTarget) {
        network.addEventListener("change", look, { signal: closing });
      }

      // The beat runs after the start, until the scope closes.
      void Promise.resolve()
        .then(async () => {
          while (!closing.aborted) {
            await clock.sleep(every, closing).catch(() => undefined);
            look();
          }
        })
        .catch(() => undefined);
      return done;
    },
  },
});
