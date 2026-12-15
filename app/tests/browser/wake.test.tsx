import { exits } from "@tinkered/cli/test";
import { capsule, createScope, data, operation } from "@tinkered/core";
import { makeTestClock, memory } from "@tinkered/core/testing";
import { act } from "react";
import { expect, test } from "vite-plus/test";

import { link, pong, wake } from "@/shell/wake";

// The wake check (the human, 12-15: "The reconnection of app is pretty slow, and we need it to be very fast"): a socket
// that died unseen is dropped within 2 s of the tab showing again, of the network coming back, or of a beat while the
// tab shows; one that answers stays.

const mute = data({ label: "test.wake.mute", initial: false });
const drops = data({ label: "test.wake.drops", initial: 0 });

/** The server's ping: the real answer, late while muted (a socket that carries nothing). */
const answer = operation({
  label: "test.wake.answer",
  input: link.api["link.ping"].input,
  depends: { mute, pong },
  run: async ({ mute, pong }) => {
    if (mute) await new Promise((done) => setTimeout(done, 300));
    return pong.run({ input: {} });
  },
});

/** The socket's drop, counted. */
const socket = capsule({
  label: "test.wake",
  exports: {
    drop: operation({
      label: "test.wake.drop",
      depends: { drops: drops.controller },
      run: ({ drops }) => {
        drops.update((n) => n + 1);
      },
    }),
  },
});

test("a dead socket is dropped within 2 s of a show, of the network, of a beat; a live one stays", async () => {
  const clock = makeTestClock({ now: 0 });
  const server = await createScope({
    capsules: [
      exits({ store: localStorage }),
      link.api({ implement: { "link.ping": answer } }),
      memory.server({ services: [link.api] }),
    ],
  }).ready;
  const tab = await createScope({
    clock,
    capsules: [
      exits({ store: localStorage }),
      memory.client({ peer: server }),
      link.api({ remote: memory.client }),
      socket(),
      wake({ drop: socket.drop }),
    ],
  }).ready;
  const dropped = () => tab.controller(drops).get();
  const pass = async (ms: number) => {
    await act(async () => {
      await new Promise((done) => setTimeout(done, 30));
      clock.advance(ms);
      await new Promise((done) => setTimeout(done, 30));
    });
  };

  // the network comes back, the socket answers: it stays
  window.dispatchEvent(new Event("online"));
  await pass(2_000);
  expect(dropped()).toBe(0);

  // the tab shows again on a socket that carries nothing: dropped once the 2 s are up, not before
  await act(async () => server.controller(mute).set(true));
  document.dispatchEvent(new Event("visibilitychange"));
  await pass(1_900);
  expect(dropped()).toBe(0);
  await pass(100);
  await expect.poll(dropped).toBe(1);

  // while the tab shows, the beat finds it too
  await pass(18_000);
  await pass(2_000);
  await expect.poll(dropped).toBe(2);

  await tab.close();
  await server.close();
});
