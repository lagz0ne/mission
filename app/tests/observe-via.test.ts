import type { ConnectionState } from "@getpaseo/client";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { observeVia } from "@/paseo/bridge.server";

// A watch by name of a host's daemon, through its route (bugee xr2 item 9): daemon.observe dropped the host, so a far
// lead's sub-agents were watched on home. A route that drops, or cannot open, ends the watch with why; the tab opens it
// again (watchSubagents), as a far chat's follow does (timelineVia).

type Status = (state: ConnectionState) => void;

/** A daemon's client: each watch kept by its args, each status watch told the state now; `drop` loses its link. */
const client = () => {
  const watches = new Set<Status>();
  const watched: unknown[] = [];
  const released: unknown[] = [];
  return {
    watched,
    released,
    drop: () => watches.forEach((one) => one({ status: "disconnected" })),
    observeEvents: (...args: unknown[]) => {
      watched.push(args);
      return {
        ready: Promise.resolve(),
        subscribe: (observer: { snapshot: (value: unknown) => void }) =>
          observer.snapshot({ subscriptionId: "s" }),
        release: async () => void released.push(args),
      };
    },
    subscribeConnectionStatus: (listener: Status) => {
      watches.add(listener);
      listener({ status: "connected" });
      return () => void watches.delete(listener);
    },
  };
};

test("a host's route that drops, or cannot open, ends the watch once, with why; home's never; a stop before the route opens watches nothing", async () => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  const home = client();
  const far = client();
  const late: { open?: (one: ReturnType<typeof client>) => void } = {};
  const routes: Record<string, Promise<ReturnType<typeof client>>> = {
    "srv-far": Promise.resolve(far),
    "srv-late": new Promise((done) => {
      late.open = done;
    }),
  };
  const via = (server?: string) =>
    server === undefined
      ? Promise.resolve(home)
      : (routes[server] ?? Promise.reject(new Error(`no route to ${server}`)));
  const watch = (server?: string) => {
    const said: string[] = [];
    const stop = scope.run(observeVia, {
      input: {
        via,
        method: "observeEvents",
        args: [["agent.provider_subagents.update"]],
        observer: {
          snapshot: () => void said.push("snapshot"),
          update: () => void said.push("update"),
          binary: () => void said.push("binary"),
          error: (error: unknown) =>
            void said.push(error instanceof Error ? error.message : String(error)),
        },
        server,
      },
    });
    return { said, stop };
  };

  // the host's route drops: the watch ends with why, once
  const there = watch("srv-far");
  await expect.poll(() => there.said).toEqual(["snapshot"]);
  expect(far.watched).toEqual([[["agent.provider_subagents.update"]]]);
  far.drop();
  far.drop();
  expect(there.said).toEqual(["snapshot", "Host srv-far out of reach: its route dropped"]);
  there.stop();
  await expect.poll(() => far.released.length).toBe(1);

  // home's link drops: it comes back by itself, so its watch goes on
  const here = watch();
  await expect.poll(() => here.said).toEqual(["snapshot"]);
  home.drop();
  expect(here.said).toEqual(["snapshot"]);
  here.stop();

  // no route: it ends at once, with why
  const away = watch("srv-gone");
  await expect.poll(() => away.said).toEqual(["Host srv-gone out of reach: no route to srv-gone"]);

  // let go before its route opens: nothing is watched, nothing ends
  const before = watch("srv-late");
  before.stop();
  const lateClient = client();
  late.open?.(lateClient);
  await new Promise((done) => setTimeout(done, 0));
  lateClient.drop();
  expect(before.said).toEqual([]);
  expect(lateClient.watched).toEqual([]);

  // a watch that throws as it opens (a method an older host lacks): it ends with that why, once
  const old = {
    ...client(),
    observeEvents: () => {
      throw new Error("this host has no events");
    },
  };
  routes["srv-old"] = Promise.resolve(old);
  const older = watch("srv-old");
  await expect.poll(() => older.said).toEqual(["this host has no events"]);

  // ready fails after the route dropped: the watch said its end once; one let go says nothing more
  const failing = client();
  const refuse: { now?: (error: Error) => void } = {};
  failing.observeEvents = (...args: unknown[]) => {
    failing.watched.push(args);
    return {
      ready: new Promise<void>((_, no) => {
        refuse.now = no;
      }),
      subscribe: () => undefined,
      release: async () => undefined,
    };
  };
  routes["srv-fail"] = Promise.resolve(failing);
  const dropped = watch("srv-fail");
  await expect.poll(() => failing.watched.length).toBe(1);
  failing.drop();
  refuse.now?.(new Error("not ready"));
  await new Promise((done) => setTimeout(done, 0));
  expect(dropped.said).toEqual(["Host srv-fail out of reach: its route dropped"]);
  await scope.close();
});
