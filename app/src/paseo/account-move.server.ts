import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { AccountEntry } from "./account-contract";
import type { AccountMoved, MoveLine, Work, WorkRead } from "./account-move-contract";
import {
  accountInventory,
  busy,
  eligible,
  liveAgents,
  type Lead,
  type Settings,
} from "./accounts.server";
import { link } from "./bridge.server";
import { paseoApi } from "./contract";

// Accounts > Move work here (docs/research/horrible-account/ux.md 5.2). Paseo's switchAgentProvider moves an agent to
// another profile of its own daemon, so a move stays on one server. A running agent is never switched mid-turn: the
// switch waits in Paseo's queue ("queue") and runs when its turn ends. A move is verified when the agent, read back,
// is on the new profile.

/** The note the agent gets with the switch: it is a move only. */
const NOTE =
  "Account migration only. Keep the current mission role. Do not run tools or start new work.";

const switchSaid = z.object({ deliveryStatus: z.optional(z.string()) });

/** What an agent is called in the dialog: a lead by its mission, a chat by its title. */
export const workName = operation({
  label: "accounts.work.name",
  run: (_, { input: agent }: { input: Lead }) =>
    agent.labels?.role === "lead"
      ? [agent.labels.project, agent.labels.mission].filter(Boolean).join("/") || agent.id
      : agent.title || agent.id,
});

/** The profiles whose work may move onto `to`: the same harness, not `to`, not the same login folder. */
export const workFrom = operation({
  label: "accounts.work.from",
  run: (_, { input }: { input: { entries: AccountEntry[]; to: AccountEntry } }) => {
    const { entries, to } = input;
    return entries.filter(
      (one) =>
        one.id !== to.id &&
        one.base === to.base &&
        !one.shared.includes(to.id) &&
        !to.shared.includes(one.id),
    );
  },
});

/** The leads and chats on one server that could move onto its profile `to`, and the ones already on it. */
export const accountWork = operation({
  label: "accounts.work",
  input: paseoApi["accounts.work"].input,
  depends: { accountInventory, workName, workFrom },
  run: async ({ accountInventory, workName, workFrom }, { input }): Promise<WorkRead> => {
    const { server, to } = input;
    try {
      const { book, agents } = await accountInventory.run({ input: { server } });
      if (book.server !== server) return { kind: "failed", error: "This server did not answer." };
      const target = book.entries.find((one) => one.id === to);
      if (!target) return { kind: "refused", why: "This account is not on this server." };

      const from = workFrom.run({ input: { entries: book.entries, to: target } });
      const label = (provider: string) =>
        book.entries.find((one) => one.id === provider)?.label ?? provider;
      const work: Work[] = agents
        .filter((one) => one.provider === to || from.some((entry) => entry.id === one.provider))
        .map((one) => ({
          id: one.id,
          name: workName.run({ input: one }),
          lead: one.labels?.role === "lead",
          on: one.provider,
          onName: label(one.provider),
          running: one.status === "running",
        }));
      return { kind: "read", server, to, work };
    } catch {
      return { kind: "failed", error: "Could not read the work on this server." };
    }
  },
});

/** Reads the agent back until it is on `to` (verified), or gives up. */
export const movedTo = operation({
  label: "accounts.move.verify",
  depends: { liveAgents },
  run: async (
    { liveAgents },
    {
      input,
      clock,
    }: {
      input: { server: string; id: string; to: string };
      clock: { sleep: (ms: number) => Promise<void> };
    },
  ) => {
    const { server, id, to } = input;
    for (let attempt = 0; attempt < 6; attempt++) {
      const now = await liveAgents.run({ input: server });
      if (now.some((one) => one.id === id && one.provider === to)) return true;
      await clock.sleep(500);
    }
    return false;
  },
});

/** Whether `to` may take work from `from`: eligible, asked once for each profile the work comes from. */
export const canTake = operation({
  label: "accounts.move.can",
  depends: { eligible },
  run: async (
    { eligible },
    {
      input,
    }: {
      input: {
        server: string;
        from: AccountEntry;
        to: AccountEntry;
        config: Settings;
        ready: Map<string, boolean>;
      };
    },
  ) => {
    const { server, from, to, config, ready } = input;
    const known = ready.get(from.id);
    if (known !== undefined) return known;

    const fine = await eligible.run({
      input: { server, from, to, set: config.providers?.[to.id] },
    });
    ready.set(from.id, fine);
    return fine;
  },
});

/** The switch of one agent onto `to`, queued behind a running turn, then read back. */
export const switchTo = operation({
  label: "accounts.move.switch",
  depends: { link, movedTo },
  run: async (
    { link, movedTo },
    { input }: { input: { server: string; agent: Lead; to: string } },
  ): Promise<Pick<MoveLine, "state" | "why">> => {
    const { server, agent, to } = input;
    const options = {
      provider: to,
      model: agent.model,
      modeId: agent.currentModeId,
      thinkingOptionId: agent.thinkingOptionId,
      text: NOTE,
      activeTurnBehavior: "queue",
    };
    const said = await link
      .call("switchAgentProvider", [agent.id, options], server)
      .then((answer) => switchSaid.safeParse(answer))
      .catch(() => null);
    if (!said?.success) return { state: "failed", why: "Paseo did not switch it. Try again." };
    if (said.data.deliveryStatus === "queued") {
      return { state: "queued", why: "Waits for its turn to end." };
    }

    return (await movedTo.run({ input: { server, id: agent.id, to } }))
      ? { state: "moved", why: "" }
      : { state: "failed", why: "Switched, but not seen on this account. Refresh and check it." };
  },
});

/** One agent onto `to`: read again, on another account that `to` may take work from, then switched. */
export const moveOne = operation({
  label: "accounts.move.one",
  depends: { liveAgents, canTake, switchTo, workName },
  run: async (
    { liveAgents, canTake, switchTo, workName },
    {
      input,
    }: {
      input: {
        server: string;
        entries: AccountEntry[];
        config: Settings;
        to: AccountEntry;
        id: string;
        ready: Map<string, boolean>;
      };
    },
  ): Promise<MoveLine> => {
    const { server, entries, config, to, id, ready } = input;
    // read now, not from the batch's first read: an earlier move took time, and the agent may have changed since
    const agent = (await liveAgents.run({ input: server })).find((one) => one.id === id);
    if (!agent) return { id, name: id, state: "failed", why: "Not found on this server." };

    const name = workName.run({ input: agent });
    if (agent.provider === to.id) return { id, name, state: "moved", why: "" };
    const from = entries.find((one) => one.id === agent.provider);
    if (!from) return { id, name, state: "failed", why: "Its account is not on this server." };

    if (!(await canTake.run({ input: { server, from, to, config, ready } }))) {
      const why =
        "This account cannot take it: another harness, the same login, signed out, or out of room.";
      return { id, name, state: "failed", why };
    }
    return { id, name, ...(await switchTo.run({ input: { server, agent, to: to.id } })) };
  },
});

/** Move work here: each picked agent onto `to`, one at a time, on one server. */
export const accountMove = operation({
  label: "accounts.move",
  input: paseoApi["accounts.move"].input,
  depends: { busy, accountInventory, moveOne },
  run: async ({ busy, accountInventory, moveOne }, { input }): Promise<AccountMoved> => {
    const { server, to, agents: picked } = input;
    if (busy.has(server)) {
      return { kind: "refused", why: "Another account change is in progress on this server." };
    }
    busy.add(server);
    try {
      const { book, config } = await accountInventory.run({ input: { server } });
      if (book.server !== server) return { kind: "failed", error: "This server did not answer." };
      const target = book.entries.find((one) => one.id === to);
      if (!target) return { kind: "refused", why: "This account is not on this server." };

      const ready = new Map<string, boolean>();
      const lines: MoveLine[] = [];
      // a line that cannot be checked fails alone: the lines before it keep their word, the rest still run
      const why = "Could not check it on this server. Refresh and check it.";
      for (const id of new Set(picked)) {
        const input = { server, entries: book.entries, config, to: target, id, ready };
        const line = await moveOne.run({ input }).catch(() => null);
        lines.push(line ?? { id, name: id, state: "failed", why });
      }
      return { kind: "moved", lines };
    } catch {
      return { kind: "failed", error: "Could not reach this server. Refresh and check each lead." };
    } finally {
      busy.delete(server);
    }
  },
});
