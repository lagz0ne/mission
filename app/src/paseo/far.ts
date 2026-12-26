import { data, resource } from "@tinkered/core";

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
 * `off`: the day it was switched off for good, YYYY-MM-DD, as the config's host entry says it ("switchedOff"): out, and
 * nothing tries to reach it (bridge.server.ts, link). One that Paseo lists no more has its name as its server id.
 */
export type FarHost = {
  server: string;
  listed: boolean;
  reach: FarReach;
  beside?: boolean;
  off?: string;
};

/** What the app says of a server that was switched off, by its day (YYYY-MM-DD, UTC). */
export const offWords = resource({
  label: "paseo.far.offWords",
  factory: () => {
    const day = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
    return (off: string) => `This server was switched off on ${day.format(new Date(off))}.`;
  },
});

/**
 * The day a host was switched off, by the name a ledger gives it or by its server id, as hostRead finds it
 * (lead-of.ts); "" while it is on, for a host not known, and for home.
 */
export const offDay = resource({
  label: "paseo.far.offDay",
  factory: () => (hosts: Readonly<Record<string, FarHost>>, host: string | null | undefined) => {
    if (!host) return "";
    const known = hosts[host] ?? Object.values(hosts).find((one) => one.server === host);
    return known?.off ?? "";
  },
});

/** What the app says of a host that was switched off (offWords), found as offDay finds it; "" while it is on. */
export const offSaid = resource({
  label: "paseo.far.offSaid",
  depends: { offDay, offWords },
  factory:
    ({ offDay, offWords }) =>
    (hosts: Readonly<Record<string, FarHost>>, host: string | null | undefined) => {
      const off = offDay(hosts, host);
      return off && offWords(off);
    },
});

/**
 * Each linked host by its name as `mission start --host` takes it (joinHosts, in its order): whether its leads are
 * known now. A ledger's "host: <name>" step keeps the name or server id given (findHost reads a name, then an id). A
 * mission whose host is not here, or not on, has a lead that is not known, never none (bugee xr2 item 8: after a
 * restart, or with its host off, a far mission read "No lead" and offered Start).
 */
export const farReach = data<Readonly<Record<string, FarHost>>>({ label: "paseo.live.farReach", initial: {} });
