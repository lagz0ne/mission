import { data, operation, type Operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import { agents } from "./chat";

// An agent's jobs in the background (a shell it left running, a monitor), as Paseo's app lists them: the daemon
// answers listAgentBackgroundWork, and stopAgentBackgroundWork stops one that says it can stop. The list over the
// composer (subagent-list.tsx) shows them beside the sub-agents, read when it shows, then every few seconds while the
// agent works or has jobs.

/** A job as the daemon describes it (AgentBackgroundWorkItem); a stop sends it back as it came. */
const described = z.object({
  id: z.string(),
  kind: z.string(),
  description: z.nullable(z.string()),
  command: z.optional(z.string()),
  startedAt: z.string(),
  canStop: z.optional(z.boolean()),
  stopToken: z.optional(z.string()),
});

/** A job of an agent, as the list keeps it: its kind as Paseo draws one (a kind it does not know is "other"). */
export type Job = {
  agent: string;
  id: string;
  kind: "shell" | "monitor" | "other";
  item: z.infer<typeof described>;
};

/** Each agent's jobs, by the agent and the job's id. */
export const jobs = data({
  label: "paseo.jobs",
  mode: "keyed",
  key: (one: Job) => ({ agent: one.agent, id: one.id }),
});

/** The list reads again this often while it shows. */
const every = 5_000;

/** A list the daemon has not answered in this long is given up, so the next one can go. */
const deadline = 15_000;

/** What the list keeps of a job the daemon describes. */
const jobOf = operation({
  label: "paseo.jobs.of",
  run: (
    _,
    { input: { agent, item } }: Operation.Ctx<{ agent: string; item: z.infer<typeof described> }>,
  ): Job => ({
    agent,
    id: item.id,
    kind: item.kind === "shell" || item.kind === "monitor" ? item.kind : "other",
    item,
  }),
});

/** Reads an agent's jobs whole: one the daemon no longer lists leaves; a list that fails keeps what the list has. */
export const loadJobs = operation({
  label: "paseo.jobs.load",
  input: z.object({ agent: z.string() }),
  depends: { call: bridge.api["daemon.call"], entry: jobOf, all: jobs.controller },
  run: async ({ call, entry, all }, { input: { agent } }) => {
    const answer = await call.run({ input: { method: "listAgentBackgroundWork", args: [agent] } });
    if (answer.kind === "failed") return answer;

    const read = z.array(described).safeParse(answer.value);
    if (!read.success) {
      return {
        kind: "failed",
        error: "Paseo listed jobs in a shape Mission does not read",
      } as const;
    }

    const kept = new Set(read.data.map((one) => one.id));
    for (const one of [...all.where({ agent }).get()]) {
      if (!kept.has(one.id)) all.delete({ agent, id: one.id });
    }
    for (const item of read.data) all.set(entry.run({ input: { agent, item } }));
    return { kind: "read", count: read.data.length } as const;
  },
});

/** Stops a job, as Paseo's Stop does; then the list reads again. One that cannot stop, or is gone, is not asked. */
export const stopJob = operation({
  label: "paseo.jobs.stop",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { call: bridge.api["daemon.call"], all: jobs.controller, load: loadJobs },
  run: async ({ call, all, load }, { input: { agent, id } }) => {
    const one = all.of({ agent, id }).get();
    if (!one?.item.canStop || !one.item.stopToken) return { kind: "unstoppable" } as const;

    const answer = await call.run({
      input: { method: "stopAgentBackgroundWork", args: [agent, one.item] },
    });
    if (answer.kind === "failed") return answer;

    await load.settle({ input: { agent } });
    return { kind: "stopped" } as const;
  },
});

/** Whether the list reads again now: the agent works, or Paseo or the list says it has jobs. */
const jobsDue = operation({
  label: "paseo.jobs.due",
  depends: { all: agents, mine: jobs.controller },
  run: ({ all, mine }, { input: { agent } }: Operation.Ctx<{ agent: string }>) => {
    const one = all.find((each) => each.id === agent);
    return (
      one?.status === "running" ||
      (one?.background ?? 0) > 0 ||
      mine.where({ agent }).get().length > 0
    );
  },
});

/** A wait on the scope's clock, cut short when the list lets go. */
const nap = operation({
  label: "paseo.jobs.nap",
  run: (_, { input: ms, clock, signal }: Operation.Ctx<number>) => clock.sleep(ms, signal),
});

const agentId = tag<string>({ label: "paseo.jobs.agent" });

/**
 * Reads an agent's jobs while something shows them: at once, then every 5 s while the agent works or has jobs, and
 * not while the tab hides. An idle agent with none is not asked again.
 */
export const pollJobs = resource({
  label: "paseo.jobs.poll",
  config: { agent: agentId.required },
  depends: { load: loadJobs, due: jobsDue, nap },
  factory: ({ load, due, nap }, { config: { agent }, defer }) => {
    const left = new AbortController();
    defer(left.abort.bind(left));

    const signal = left.signal;
    // a read at once, then one each 5 s while it is due; a read the daemon does not answer is given up at the deadline
    const loop = async () => {
      for (let first = true; !signal.aborted; first = false) {
        const hidden = typeof document !== "undefined" && document.hidden;
        if (first || (!hidden && due.run({ input: { agent } }))) {
          await Promise.race([
            load.settle({ input: { agent } }),
            nap.run({ input: deadline, signal }),
          ]);
        }
        await nap.run({ input: every, signal });
      }
    };
    void loop().catch(() => undefined);
    return agent;
  },
});

/** An agent's jobs for the list, the oldest first; reading it keeps them read. */
export const jobList = resource({
  label: "paseo.jobs.list",
  config: { agent: agentId.required },
  depends: (c) => ({
    mine: jobs.where({ agent: c.agent }),
    poll: pollJobs({ agent: c.agent }),
  }),
  factory: ({ mine }) =>
    [...mine.get()].sort((a, b) => a.item.startedAt.localeCompare(b.item.startedAt)),
});
