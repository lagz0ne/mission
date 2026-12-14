import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { memory } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { bridge } from "@/paseo/bridge";
import type { Agent } from "@/paseo/contract";

import { fakeLink, serverSide } from "./browser/paseo-side";

// The tab's agents start from the page's first data (b-recover-shift): offline, or before the link answers, a mission
// with a lead draws its chat at once, not the no-lead brief, so nothing moves when the link comes back.

/** The lead of mission/app, as the page's HTML gives it. */
const lead: Agent = JSON.parse(
  JSON.stringify({
    id: "a1",
    title: "m: mission/app",
    status: "idle",
    provider: "claude",
    project: "mission",
    workspaceId: "w1",
    cwd: "/repo",
    model: "a-model",
    createdAt: "2026-12-11T10:00:00Z",
    updatedAt: "2026-12-11T12:00:00Z",
    attention: false,
    labels: { role: "lead", project: "mission", mission: "app" },
    asks: [],
  }),
);

test("the agents hold the page's first data at start, while the link is out of reach", async () => {
  // the daemon is out of reach: no list and no change ever comes
  const side = serverSide(fakeLink([], true).link);
  const backend = paseo({
    store: { getItem: () => null, setItem: () => undefined },
    go: () => undefined,
  });
  const first = () => exits({ file: process.env.TINKER_EXITS });
  const server = await createScope({
    capsules: [first(), ...side.capsules, memory.server({ services: side.services })],
    presets: side.presets,
  }).ready;
  const tab = await createScope({
    capsules: [
      first(),
      memory.client({ peer: server }),
      bridge.live({
        read: memory.client,
        initial: { agents: [{ read: "where", part: {}, members: [lead] }] },
      }),
      bridge.api({ remote: memory.client }),
      backend,
    ],
  }).ready;

  const list = tab.resolve(backend.agents).get();
  expect(list.map((one) => one.id)).toEqual(["a1"]);

  await tab.close();
  await server.close();
});
