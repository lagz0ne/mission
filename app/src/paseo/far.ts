import { data } from "@tinkered/core";

import type { Agent } from "./contract";

// The leads that run on a host the daemon links to (make-mission-works-cross-hosts, 12-16: a lead started there with
// `mission start --host` has the same labels as one here). The home daemon does not list them: the server watches each
// online host's agents through its route and keeps their leads here (bridge.server.ts, farMirror).

/** A lead on a linked host: its agent, its host's server id and name, and whether that host is out of reach now. */
export type FarLead = { agent: Agent; server: string; host: string; stale: boolean };

/** The linked hosts' leads, one member each; a host out of reach keeps its last ones, stale. */
export const farLeads = data({
  label: "paseo.live.farLeads",
  mode: "keyed",
  key: (one: FarLead) => ({ id: one.agent.id }),
});

/**
 * The linked hosts' doers (the pair; the human, 12-22: a far mission's doer did not show), as farLeads keeps their
 * leads: a cell of its own, so what reads every far row as a lead (push notices, the waiting asks) does not take a doer.
 */
export const farDoers = data({
  label: "paseo.live.farDoers",
  mode: "keyed",
  key: (one: FarLead) => ({ id: one.agent.id }),
});

/** A linked host's reach: unread (listed and on, its leads not told yet), on (its leads told), out (off or lost). */
export type FarReach = "unread" | "on" | "out";

/**
 * A linked host as the board needs it: its server id, whether Paseo lists it now, and its reach (out when not).
 * `beside`: it is the daemon the server runs beside home (both.test.ts), so the agents here hold its agents too.
 */
export type FarHost = { server: string; listed: boolean; reach: FarReach; beside?: boolean };

/**
 * Each linked host by its name as `mission start --host` takes it (joinHosts, in its order): whether its leads are
 * known now. A ledger's "host: <name>" step keeps the name or server id given (findHost reads a name, then an id). A
 * mission whose host is not here, or not on, has a lead that is not known, never none (bugee xr2 item 8: after a
 * restart, or with its host off, a far mission read "No lead" and offered Start).
 */
export const farReach = data<Readonly<Record<string, FarHost>>>({ label: "paseo.live.farReach", initial: {} });
