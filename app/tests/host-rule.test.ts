import { exits } from "@tinkered/cli/test";
import { expect, test } from "vite-plus/test";

import { bridge } from "@/paseo/bridge";
import { plainRefused } from "@/paseo/host-rule";

import { fakeLink, joined } from "./browser/paseo-side";

// Which hosts the server lets the daemon add: ssh:// and pairing links prove which daemon answers; unix:// is one on this
// machine; a plain address (host:port, tcp://, ws://, wss://) is refused before the daemon sees it.

async function adding() {
  const asked: string[] = [];
  const fake = fakeLink([], false, {
    call: async (method, args) => {
      asked.push(`${method} ${JSON.stringify(args)}`);
      return { registrationId: "h1" };
    },
  });
  const live = await joined(fake.link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [],
  });
  const add = (args: unknown[]) =>
    live.run(bridge.api["daemon.call"], { input: { method: "addHost", args } });
  return { asked, live, add };
}

test("a plain address is refused before the daemon sees it", async () => {
  const { asked, live, add } = await adding();

  for (const plain of [
    "box.example:6767",
    "6767",
    "tcp://box.example:6767",
    "ws://box.example:6767/ws",
    "wss://box.example/ws",
  ]) {
    expect(await add([{ connection: plain }])).toEqual({ kind: "failed", error: plainRefused });
  }
  expect(plainRefused).not.toMatch(/\bhosts?\b/i);
  expect(asked).toEqual([]);

  await live.close();
});

test("ssh, a pairing link and a socket on this machine pass on to the daemon", async () => {
  const { asked, live, add } = await adding();

  expect(await add([{ connection: "ssh://me@box.example", label: "box" }])).toEqual({
    kind: "done",
    value: { registrationId: "h1" },
  });
  expect(await add([{ connection: "unix:///run/paseo/paseo.sock" }])).toMatchObject({
    kind: "done",
  });
  // what Paseo cannot read, and an ask with no connection, are the daemon's to refuse in its own words
  expect(await add([{ connection: "ssh://" }])).toMatchObject({ kind: "done" });
  expect(await add([{ label: "no connection" }])).toMatchObject({ kind: "done" });
  expect(asked).toEqual([
    'addHost [{"connection":"ssh://me@box.example","label":"box"}]',
    'addHost [{"connection":"unix:///run/paseo/paseo.sock"}]',
    'addHost [{"connection":"ssh://"}]',
    'addHost [{"label":"no connection"}]',
  ]);

  await live.close();
});

test("a pairing link passes on to the daemon", async () => {
  const { asked, live, add } = await adding();
  const offer = {
    v: 2,
    serverId: "srv-box",
    daemonPublicKeyB64: "a2V5",
    relay: { endpoint: "relay.example:443", useTls: true },
  };
  const link = `https://app.paseo.sh/#offer=${btoa(JSON.stringify(offer)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")}`;

  expect(await add([{ connection: link }])).toMatchObject({ kind: "done" });
  expect(asked).toHaveLength(1);

  await live.close();
});
