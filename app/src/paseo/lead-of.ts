import { operation, type Operation, resource } from "@tinkered/core";

import type { Agent } from "./contract";
import type { FarHost, FarLead } from "./far";

// Which agent is a mission's lead (bugee xr2 item 4; the human, 12-17 03:21: "one lead per mission no matter what").
// Twelve places took the first agent with the labels, home before far, closed or not: after a move to a host, an old
// closed lead here took the page, and a message woke it. The CLI refuses more than one (src/mission/lead-cmds.ts).

/** A lead and where it runs: server "" is the home daemon; stale: its host is out of reach, its row is the last seen. */
export type LeadAt = { agent: Agent; server: string; host: string; stale: boolean };

/**
 * A mission's lead: one (the one not closed; with none, the newest closed: a lead that sleeps, which a message wakes);
 * many (more than one not closed: the page refuses send, start and retire); none; unknown (the home daemon is not read
 * yet, or out of reach, and no host shows one: no lead is not known).
 */
export type LeadPick =
  | { kind: "one"; lead: LeadAt }
  | { kind: "many"; leads: LeadAt[] }
  | { kind: "none" }
  | { kind: "unknown" };

export type LeadOfInput = {
  project: string;
  slug: string;
  agents: readonly Agent[];
  far: Iterable<FarLead>;
  reach: "unknown" | "on" | "out";
  /** the linked host its ledger names (mission start --host), with each host's reach (farReach): a named host whose
   *  leads are not known now (not read yet, off, out, or no longer listed) has a lead not known, never none */
  host?: string | null;
  hosts?: Readonly<Record<string, FarHost>>;
};

/**
 * Where a mission's lead runs, as its ledger names it: whether that host's leads are read now, and its server id. None
 * named: here, read. Its ledger not read yet (null): not read, no server. The host as findHost finds it
 * (server/host-list.ts): by its name, else by its server id.
 */
export const hostRead = operation({
  label: "paseo.leadOf.hostRead",
  run: (
    _,
    { input: { host, hosts } }: Operation.Ctx<Pick<LeadOfInput, "host" | "hosts">>,
  ): { read: boolean; server?: string } => {
    if (host === undefined) return { read: true, server: "" };
    if (host === null) return { read: false };

    const named = hosts?.[host] ?? Object.values(hosts ?? {}).find((one) => one.server === host);
    return { read: named?.reach === "on", server: named?.server };
  },
});

/** The one picker of a mission's lead: `useResource(leadOf).of({ project, slug, agents, far, reach })`. */
export const leadOf = resource({
  label: "paseo.leadOf",
  depends: { hostRead },
  factory: ({ hostRead }) => ({
    of: ({ project, slug, agents, far, reach, host, hosts }: LeadOfInput): LeadPick => {
      // each agent with the mission's lead labels, here and on the linked hosts
      const ours = (agent: Agent) =>
        agent.labels.role === "lead" &&
        agent.labels.project === project &&
        agent.labels.mission === slug;
      const all = [
        ...agents.filter(ours).map((agent) => ({ agent, server: "", host: "", stale: false })),
        ...[...far].filter((one) => ours(one.agent)),
      ];
      // one agent counts once: a linked host that is the daemon beside home (Mission's own links the live one) lists the
      // same agents here and far; its first row, the here one, stays (live 12-22: "2 leads run (here, smith)")
      const running = all.filter((one) => one.agent.status !== "closed");
      const open = running.filter(
        (one, at) => running.findIndex((each) => each.agent.id === one.agent.id) === at,
      );
      if (open.length > 1) return { kind: "many", leads: open };

      // one not closed; else the newest closed (an old one of a gone generation never wins over it). Its host not read:
      // only a lead that host showed last; an old one elsewhere (here, before a move) is not its lead now
      const where = hostRead.run({ input: { host, hosts } });
      const closed = all.filter((one) => where.read || one.server === where.server);
      const [lead = closed.sort((a, b) => b.agent.updatedAt.localeCompare(a.agent.updatedAt))[0]] =
        open;
      if (lead) return { kind: "one", lead };

      return reach === "on" && where.read ? { kind: "none" } : { kind: "unknown" };
    },
    /** the one lead's agent; many, none or unknown: undefined */
    agentOf: (pick: LeadPick) => (pick.kind === "one" ? pick.lead.agent : undefined),
    /** the same pick for a screen: kind, and each lead by id, change time, status, terminal and host (useData's isEqual) */
    same: (a: LeadPick, b: LeadPick) => {
      const [x, y] = [a, b].map((pick) =>
        [
          pick.kind,
          ...(pick.kind === "one" ? [pick.lead] : pick.kind === "many" ? pick.leads : []).map(
            (one) =>
              `${one.agent.id} ${one.agent.updatedAt} ${one.agent.status} ${one.agent.terminal?.id ?? ""} ${one.server} ${one.host} ${one.stale}`,
          ),
        ].join("|"),
      );
      return x === y;
    },
    /** the one lead when it runs on a linked host; here, many, none or unknown: undefined */
    farOf: (pick: LeadPick) =>
      pick.kind === "one" && pick.lead.server !== "" ? pick.lead : undefined,
    /**
     * A retire's lead (retiring, src/board/admin.ts) is shown over this pick: it holds one, and the pick has no open
     * lead (none, not known, or an older closed one); never over many, and never over an open lead, the retire's own
     * before `mission retire` archives it, or a new one started after.
     */
    heldOver: (pick: LeadPick, held: string) =>
      held !== "" &&
      pick.kind !== "many" &&
      !(pick.kind === "one" && pick.lead.agent.status !== "closed"),
    /** the one lead's agent when it runs here (the home daemon); on a host, many, none or unknown: undefined */
    homeOf: (pick: LeadPick) =>
      pick.kind === "one" && pick.lead.server === "" ? pick.lead.agent : undefined,
    /**
     * How a mission's row says its lead: its status (many: error, a fault the foot names; not known: unknown), the host
     * it runs on ("" here), and the id of the terminal it waits in.
     */
    said: (pick: LeadPick) => {
      if (pick.kind !== "one") {
        const status = { many: "error", unknown: "unknown", none: "" }[pick.kind];
        return { status, host: "", terminal: "" };
      }

      const { agent, stale, host } = pick.lead;
      return { status: stale ? "unknown" : agent.status, host, terminal: agent.terminal?.id ?? "" };
    },
  }),
});
