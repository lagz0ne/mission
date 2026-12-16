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
