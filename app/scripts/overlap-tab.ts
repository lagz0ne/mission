// The tab's side of a plugin call, for ../scripts/ops-overlap.ts: the page's own relay and card code (src/paseo) on a real
// socket to a real server, with no browser around it. It reads one JSON line for each order and answers with one.
//   bun scripts/overlap-tab.ts <ws url>
import { ws } from "@tinkered/bun/client";
import { createScope, operation } from "@tinkered/core";

import { board } from "@/board";
import { bridge } from "@/paseo/bridge";
import { openPanel } from "@/paseo/card-sends";
import { outbox } from "@/paseo/outbox";
import { relay } from "@/paseo/relay";
import { sendAgain } from "@/paseo/sending";

const url = process.argv[2] ?? "";

const app = createScope({
  capsules: [
    ws.client({ url }),
    board.live({ read: ws.client }),
    board.api({ remote: ws.client }),
    bridge.live({ read: ws.client }),
    bridge.api({ remote: ws.client }),
  ],
});

const opened = operation({
  label: "overlap.tab.opened",
  depends: { relay },
  run: async ({ relay }) => ({ client: relay.client }),
});

const live = await app.ready;
const { client } = await live.run(opened);
const say = (line: unknown) => process.stdout.write(JSON.stringify(line) + "\n");

const seen: string[] = [];
const why = (error: unknown) => (error instanceof Error ? error.message : String(error));

const rows = () =>
  [...live.controller(outbox).get()].map(({ id, stand, error, waitingLink }) => ({
    id,
    stand,
    error,
    waitingLink: !!waitingLink,
  }));

type Order = { id: number; cmd: string; agent: string; text: string; row: string };

/** What an order does: a plugin's plain call, a card's reply from an open panel, its Send again, a watch, a look. */
const act = async ({ cmd, agent, text, row }: Order): Promise<unknown> => {
  switch (cmd) {
    case "send":
      return client.sendAgentMessage(agent, text);
    case "card":
      live.controller(openPanel).set({ id: "panel", lead: agent });
      return client.sendAgentMessage(agent, text);
    case "again":
      return live.run(sendAgain, { input: { agent, id: row } });
    case "watch": {
      const watch = client.observeAgents({});
      watch.subscribe({
        snapshot: () => void seen.push("snapshot"),
        update: () => void seen.push("update"),
        error: (error: unknown) => void seen.push("error: " + why(error)),
      });
      return null;
    }
    case "seen":
      return [...seen];
    default:
      return rows();
  }
};

say({ ready: true });

for await (const line of console) {
  const order: Order = { agent: "", text: "", row: "", ...JSON.parse(line) };
  if (order.cmd === "end") break;

  const began = Date.now();
  void act(order).then(
    (value) => say({ id: order.id, ok: true, value: value ?? null, ms: Date.now() - began }),
    (error) => say({ id: order.id, ok: false, error: why(error), ms: Date.now() - began }),
  );
}

await live.close();
process.exit(0);
