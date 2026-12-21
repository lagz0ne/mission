import type { ConnectionState } from "@getpaseo/client";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { timelineVia } from "@/paseo/bridge.server";

// An agent's timeline followed through a host's route (bugee xr2 item 6): a route that drops left the follow open and
// silent, so a far chat stopped at its last line. A drop, or a route that cannot open, ends it; the tab opens it again.

type Status = (state: ConnectionState) => void;

/** A daemon's client: each follow kept as its agent, each status watch told the state now; `drop` loses its link. */
const client = () => {
  const watches = new Set<Status>();
  const followed: string[] = [];
  const stopped: string[] = [];
  return {
    followed,
    stopped,
    drop: () => watches.forEach((one) => one({ status: "disconnected" })),
    subscribeAgentTimeline: (agent: string) =>
      Object.assign((followed.push(agent), () => void stopped.push(agent)), {
        ready: Promise.resolve(),
        subscriptionId: null,
        release: async () => undefined,
      }),
    subscribeConnectionStatus: (listener: Status) => {
      watches.add(listener);
      listener({ status: "connected" });
      return () => void watches.delete(listener);
    },
  };
};

test("a host's route that drops, or cannot open, ends the follow; home's never; a stop before the route opens follows nothing", async () => {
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
  const follow = (agent: string, server?: string) => {
    const ended: string[] = [];
    const stop = scope.run(timelineVia, {
      input: {
        via: async (one?: string) => {
          const on = await via(one);
          return {
            subscribeAgentTimeline: (id: string) => on.subscribeAgentTimeline(id),
            subscribeConnectionStatus: on.subscribeConnectionStatus,
          };
        },
        agent,
        server,
        listener: () => undefined,
        ended: () => void ended.push(agent),
      },
    });
    return { ended, stop };
  };

  // the host's route drops: the follow ends, once told
  const there = follow("a-far", "srv-far");
  await expect.poll(() => far.followed).toEqual(["a-far"]);
  far.drop();
  expect(there.ended).toEqual(["a-far"]);
  there.stop();
  expect(far.stopped).toEqual(["a-far"]);

  // home's link drops: it comes back by itself, so its follow goes on
  const here = follow("a-home");
  await expect.poll(() => home.followed).toEqual(["a-home"]);
  home.drop();
  expect(here.ended).toEqual([]);
  here.stop();

  // no route: it ends at once
  const away = follow("a-gone", "srv-gone");
  await expect.poll(() => away.ended).toEqual(["a-gone"]);

  // let go before its route opens: nothing is followed, nothing ends
  const before = follow("a-late", "srv-late");
  before.stop();
  const lateClient = client();
  late.open?.(lateClient);
  await new Promise((done) => setTimeout(done, 0));
  lateClient.drop();
  expect(before.ended).toEqual([]);
  expect(lateClient.followed).toEqual([]);
  expect(lateClient.stopped).toEqual([]);
  await scope.close();
});
