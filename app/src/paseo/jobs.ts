import { data, operation, type Operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import { agents } from "./chat";
import { agentCall, chatHost, homes } from "./homes";
import { hostViews } from "./hosts";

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
  server?: string;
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

/**
 * Each agent's newest read of its jobs, by its number: an answer to an older one lands too late and is dropped; and the
 * agents whose last read failed, so the list reads them again until one is read, with the time each left Paseo's list
 * if it is gone. Not a cell: a read starts inside a render (the list's first read), where no cell may be written. An
 * agent with no read out and no jobs has no entry.
 */
export const reads = resource({
  label: "paseo.jobs.reads",
  factory: () => {
    const newest = new Map<string, number>();
    // the agent whose last read failed: null while Paseo lists it, else the time it left the list
    const failing = new Map<string, number | null>();
    // one count for all agents, so a number is never given twice, even after an agent's entry goes
    let count = 0;
    return {
      // a read starts: its number, the agent's newest
      start: (agent: string) => {
        count += 1;
        newest.set(agent, count);
        return count;
      },
      // whether the agent's last read failed, so it is read again
      marked: (agent: string) => failing.has(agent),
      // whether no read of the agent started after this one
      last: (agent: string, read: number) => newest.get(agent) === read,
      // the newest read ended: failed, the agent is read again; read with no jobs, its entry goes
      end: (agent: string, read: boolean, jobs: number) => {
        if (!read) return void failing.set(agent, failing.get(agent) ?? null);

        failing.delete(agent);
        if (jobs === 0) newest.delete(agent);
      },
      // Paseo lists the agent: a failed read it had while gone makes it due, so its jobs are read once it is back; one
      // gone longer than `kept` is forgotten here too, as a hidden tab does not check the agents while they are gone
      failed: (agent: string, now: number) => {
        if (!failing.has(agent)) return false;

        const since = failing.get(agent);
        if (since !== null && since !== undefined && now - since > kept) {
          failing.delete(agent);
          return false;
        }

        failing.set(agent, null);
        return true;
      },
      // the agent's list closed: nothing reads it now, so its marks go (a read still out lands stale), and the map
      // does not grow by one for each agent viewed whose read failed
      drop: (agent: string) => {
        failing.delete(agent);
        newest.delete(agent);
      },
      // the agent is not in Paseo's list (its daemon may be out of reach): its failed read is kept from the time it
      // left; one gone longer than `kept` is forgotten, so the map does not grow with agents that never come back
      gone: (agent: string, now: number) => {
        const since = failing.get(agent);
        if (since === null) failing.set(agent, now);
        for (const [each, left] of failing) {
          if (left !== null && now - left > kept) failing.delete(each);
        }
      },
    };
  },
});

/** A failed read of an agent gone from Paseo's list this long is forgotten: it is not read when it comes back. */
const kept = 10 * 60_000;

/** The list reads again this often while it shows. */
const every = 5_000;

/** A read that fails waits twice as long as the last before the next one, up to this. */
const most = 60_000;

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

/** A list as the daemon gives it, read: its jobs, or why it cannot be read. */
const listOf = operation({
  label: "paseo.jobs.list.read",
  run: (_, { input }: Operation.Ctx<unknown>) => {
    const read = z.array(described).safeParse(input);
    return read.success
      ? ({ kind: "listed", items: read.data } as const)
      : ({ kind: "failed", error: "Paseo listed jobs in a shape Mission does not read" } as const);
  },
});

/** An agent's jobs are these, whole: one not among them leaves. */
const putJobs = operation({
  label: "paseo.jobs.put",
  depends: { entry: jobOf, all: jobs.controller },
  run: (
    { entry, all },
    {
      input: { agent, items, server },
    }: Operation.Ctx<{ agent: string; server?: string; items: z.infer<typeof described>[] }>,
  ) => {
    const kept = new Set(items.map((one) => one.id));
    for (const one of [...all.where({ agent }).get()]) {
      if (!kept.has(one.id)) all.delete({ agent, id: one.id });
    }
    for (const item of items) {
      const row = entry.run({ input: { agent, item } });
      all.set(server ? { ...row, server } : row);
    }
    return items.length;
  },
});

/** The chat route wins even if Home lists the same id. Only the matching server can supply a far row. */
const workSource = resource({
  label: "paseo.jobs.source",
  depends: {
    routes: homes.controller,
    leads: bridge.live.farLeads.where({}),
    doers: bridge.live.farDoers.where({}),
    hosts: bridge.live.farReach,
    reach: bridge.live.reach,
    views: hostViews.controller,
  },
  factory: ({ routes, leads, doers, hosts, reach, views }) => {
    const offline = (server: string) =>
      reach.get() === "out" ||
      Object.values(hosts.get()).some((one) => one.server === server && one.reach === "out");

    return (agent: string) => {
      const routesNow = routes.get();
      const server = Object.hasOwn(routesNow, agent) ? routesNow[agent] : undefined;
      if (!server) return undefined;

      const row = [...leads.get(), ...doers.get()].find(
        (one) => one.server === server && one.agent.id === agent,
      );
      const view = views.get()[server];
      const last = () => row?.agent ?? view?.agents.find((one) => one.id === agent);
      const away = offline(server) || (row?.stale ?? view?.out);
      return { server, away, agent: away ? undefined : last() };
    };
  },
});

/** A failed remote read keeps the last list, marked until a new answer arrives. */
export const staleJobs = data({
  label: "paseo.jobs.stale",
  mode: "keyed",
  key: (one: { agent: string; server: string }) => ({ agent: one.agent }),
});

/** Only the newest answer counts. A failed Home read clears the jobs as before. */
export const loadJobs = operation({
  label: "paseo.jobs.load",
  input: z.object({ agent: z.string() }),
  depends: {
    call: agentCall,
    list: listOf,
    put: putJobs,
    numbers: reads,
    source: workSource,
    stale: staleJobs.controller,
  },
  run: async ({ call, list, put, numbers, source, stale }, { input: { agent } }) => {
    const remote = source(agent);
    if (remote?.away) return { kind: "failed", error: "Server out of reach" } as const;

    const mine = numbers.start(agent);
    const answer = await call.run({
      input: { agent, method: "listAgentBackgroundWork", args: [agent] },
    });
    const superseded = () => !numbers.last(agent, mine) || source(agent)?.server !== remote?.server;
    if (superseded()) return { kind: "stale" } as const;

    const read = answer.kind === "failed" ? answer : list.run({ input: answer.value });
    const keep = () => {
      if (!remote) return undefined;
      if (read.kind === "failed" || source(agent)?.away) {
        stale.set({ agent, server: remote.server });
        numbers.end(agent, false, 0);
        return read.kind === "failed" ? read : ({ kind: "stale" } as const);
      }
      stale.delete({ agent });
      return undefined;
    };
    const kept = keep();
    if (kept) return kept;

    const rows = () => ({
      agent,
      server: remote?.server,
      items: read.kind === "failed" ? [] : read.items,
    });
    const count = put.run({ input: rows() });
    numbers.end(agent, read.kind !== "failed", count);
    return read.kind === "failed" ? read : ({ kind: "read", count } as const);
  },
});

/** Stops a job, as Paseo's Stop does; then the list reads again. One that cannot stop, or is gone, is not asked. */
export const stopJob = operation({
  label: "paseo.jobs.stop",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { call: agentCall, all: jobs.controller, load: loadJobs, routes: homes.controller },
  run: async ({ call, all, load, routes }, { input: { agent, id } }) => {
    const one = all.of({ agent, id }).get();
    const now = routes.get();
    const server = Object.hasOwn(now, agent) ? now[agent] : undefined;
    if (one?.server !== server || !one?.item.canStop || !one.item.stopToken) {
      return { kind: "unstoppable" } as const;
    }

    const answer = await call.run({
      input: { agent, method: "stopAgentBackgroundWork", args: [agent, one.item] },
    });
    if (answer.kind === "failed") return answer;

    await load.settle({ input: { agent } });
    return { kind: "stopped" } as const;
  },
});

/**
 * Whether the list reads again now: the agent works, Paseo or the list says it has jobs, or its last read failed (the
 * rows went with it; an idle agent Paseo gives no count for would not be read again). An agent gone from Paseo's list
 * is never due, as each read of it would fail; its failed mark is kept (up to 10 min), so it is read once when it is
 * back, as when its daemon was out of reach.
 */
const jobsDue = operation({
  label: "paseo.jobs.due",
  depends: { all: agents, mine: jobs.controller, numbers: reads, source: workSource },
  run: (
    { all, mine, numbers, source },
    { input: { agent }, clock }: Operation.Ctx<{ agent: string }>,
  ) => {
    const remote = source(agent);
    const one = remote ? remote.agent : all.find((each) => each.id === agent);
    const now = clock.currentTimeMillis();
    if (!one) {
      numbers.gone(agent, now);
      return false;
    }

    // the failed mark is read first, so an agent back from gone is marked as listed even while it works
    return (
      numbers.failed(agent, now) ||
      one.status === "running" ||
      (one.background ?? 0) > 0 ||
      mine
        .where({ agent })
        .get()
        .some((job) => job.server === remote?.server)
    );
  },
});

/** A wait on the scope's clock, cut short when the list lets go. */
const nap = operation({
  label: "paseo.jobs.nap",
  run: (_, { input: ms, clock, signal }: Operation.Ctx<number>) =>
    clock.sleep(ms, signal).catch((error: unknown) => {
      if (!signal.aborted || error !== signal.reason) throw error;
    }),
});

const agentId = tag<string>({ label: "paseo.jobs.agent" });

/**
 * Reads an agent's jobs while something shows them: at once, then every 5 s while the agent works or has jobs, and
 * not while the tab hides. An idle agent with none is not asked again. A read that fails or is not answered waits twice
 * as long before the next (10 s, 20 s, up to 60 s), and the list reads again until one is read; one that is read, or a
 * check with nothing to read, goes back to 5 s.
 */
export const pollJobs = resource({
  label: "paseo.jobs.poll",
  config: { agent: agentId.required },
  depends: (c) => ({
    route: chatHost({ agent: c.agent }),
    load: loadJobs,
    due: jobsDue,
    nap,
    numbers: reads,
  }),
  factory: ({ load, due, nap, numbers }, { config: { agent }, defer }) => {
    const left = new AbortController();
    defer(() => {
      left.abort();
      numbers.drop(agent);
    });

    const signal = left.signal;
    // a read at once, then one each 5 s while it is due; a read the daemon does not answer is given up at the deadline
    let wait = every;
    const loop = async () => {
      for (let first = true; !signal.aborted; first = false) {
        const hidden = typeof document !== "undefined" && document.hidden;
        if (first || (!hidden && due.run({ input: { agent } }))) {
          // a read given up at the deadline counts as failed, so the list tries again even with nothing to show; an
          // answer that lands later still ends the read
          let done = false;
          const read = await Promise.race([
            load.settle({ input: { agent } }).then((out) => {
              done = true;
              return out.status === "success" && out.value.kind !== "failed";
            }),
            nap.run({ input: deadline, signal }).then(() => {
              if (!done && !signal.aborted) numbers.end(agent, false, 0);
              return false;
            }),
          ]);
          wait = read ? every : Math.min(wait * 2, most);
        } else {
          // no read now: a turn that starts later is read in 5 s, not after a long wait left by a failed read
          wait = every;
        }
        if (!signal.aborted) await nap.run({ input: wait, signal });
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
    route: chatHost({ agent: c.agent }),
    mine: jobs.where({ agent: c.agent }),
    poll: pollJobs({ agent: c.agent }),
  }),
  factory: ({ mine, route }) =>
    [...mine.get()]
      .filter((job) => (job.server ?? "") === route.get())
      .sort((a, b) => a.item.startedAt.localeCompare(b.item.startedAt)),
});
