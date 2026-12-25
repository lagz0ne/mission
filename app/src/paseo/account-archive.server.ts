import { operation } from "@tinkered/core";

import { workFacts, workName } from "./account-move.server";
import type { AccountArchived, ArchiveAsk, ArchiveLine } from "./account-retire-contract";
import { busy, liveAgents, type Lead } from "./accounts.server";
import { link } from "./bridge.server";
import { paseoApi } from "./contract";

// Accounts > Hand-over: the chats of an account that need not stay are archived before it changes (the human, 12-25:
// "not all of those actualy needed to be kept, can surely clean those as well"). It is Paseo's own archive, so a chat
// can come back with Unarchive. Paseo stops a turn that runs and archives the chats a chat started with it, so each one
// is read again right before.

/** Why a chat may not be archived now; "" when it may. */
const archiveWhy = operation({
  label: "accounts.archive.why",
  depends: { workFacts, workName },
  run: (
    { workFacts, workName },
    { input }: { input: { agents: readonly Lead[]; agent: Lead; ask: ArchiveAsk } },
  ) => {
    const { agents, agent, ask } = input;
    if (agent.provider !== ask.from) return "It is on another account now.";

    const { state, under } = workFacts.run({ input: agents })(agent);
    if (state === "works") return "It works now.";
    if (state === "asks") return "It waits for you.";

    const stays = agents.find((one) => under.includes(one.id) && ask.keep.includes(one.id));
    return stays ? `It started ${workName.run({ input: stays })}, which stays.` : "";
  },
});

/** One chat archived, after a fresh read; one that is gone was archived already, with the chat that started it. */
const archiveOne = operation({
  label: "accounts.archive.one",
  depends: { link, liveAgents, archiveWhy, workName },
  run: async (
    { link, liveAgents, archiveWhy, workName },
    { input: { ask, id } }: { input: { ask: ArchiveAsk; id: string } },
  ): Promise<ArchiveLine> => {
    const agents = await liveAgents.run({ input: ask.server });
    const agent = agents.find((one) => one.id === id);
    if (!agent) return { id, name: id, state: "archived", why: "" };

    const name = workName.run({ input: agent });
    const why = archiveWhy.run({ input: { agents, agent, ask } });
    if (why) return { id, name, state: "failed", why };

    return link.call("archiveAgent", [id], ask.server).then(
      () => ({ id, name, state: "archived", why: "" }) as const,
      () => ({ id, name, state: "failed", why: "Paseo did not archive it. Try again." }) as const,
    );
  },
});

/** The chats on the account that the human did not see: they came after the list was read. */
const cameSince = operation({
  label: "accounts.archive.came",
  depends: { workName },
  run: (
    { workName },
    { input: { ask, agents } }: { input: { ask: ArchiveAsk; agents: readonly Lead[] } },
  ) => {
    const seen = new Set([...ask.agents, ...ask.keep]);
    return agents
      .filter((one) => one.provider === ask.from && !seen.has(one.id))
      .map((one) => workName.run({ input: one }));
  },
});

/** Archives the picked chats of one profile on one server, one at a time; each is read back at the end. */
export const accountArchive = operation({
  label: "accounts.archive",
  input: paseoApi["accounts.archive"].input,
  depends: { busy, liveAgents, cameSince, archiveOne },
  run: async (
    { busy, liveAgents, cameSince, archiveOne },
    { input: ask },
  ): Promise<AccountArchived> => {
    const { server } = ask;
    if (busy.has(server)) {
      return { kind: "refused", why: "Another account change is in progress on this server." };
    }
    busy.add(server);
    try {
      const came = cameSince.run({
        input: { ask, agents: await liveAgents.run({ input: server }) },
      });
      if (came.length) {
        return { kind: "refused", why: `New on this account: ${came.join(", ")}. Look again.` };
      }

      const lines: ArchiveLine[] = [];
      const why = "Could not check it on this server. Try again.";
      for (const id of new Set(ask.agents)) {
        const line = await archiveOne.run({ input: { ask, id } }).catch(() => null);
        lines.push(line ?? { id, name: id, state: "failed", why });
      }

      const left = new Set((await liveAgents.run({ input: server })).map((one) => one.id));
      return {
        kind: "archived",
        lines: lines.map((line) =>
          line.state === "archived" && left.has(line.id)
            ? { ...line, state: "failed", why: "Paseo did not archive it. Try again." }
            : line,
        ),
      };
    } catch {
      return { kind: "failed", error: "Could not reach this server. Refresh and check it." };
    } finally {
      busy.delete(server);
    }
  },
});
