import { resource } from "@tinkered/core";

import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import type { Agent } from "@/paseo/contract";
import { homes } from "@/paseo/homes";
import { hostRead, leadOf } from "@/paseo/lead-of";

import { board } from "./index";

type Request = {
  project: string;
  slug: string;
  host?: string;
  server?: string;
  known: readonly string[];
  lead?: string;
};

type Progress = { error?: string; agent?: Agent; server?: string; ready?: boolean };

/** Resolve a ledger host name to the route the mission chat actually uses. No catalog refresh or launch here. */
export const placement = resource({
  label: "board.placement",
  depends: {
    agents: agents.controller,
    far: bridge.live.farLeads.where({}),
    hosts: bridge.live.farReach,
    reach: bridge.live.reach,
    routes: homes.controller,
    rows: board.live.missions.where({}),
    hostRead,
    leads: leadOf,
  },
  factory: ({ agents, far, hosts, reach, routes, rows, hostRead, leads }) => {
    const location = (host?: string) => {
      const all = hosts.get();
      const target = hostRead.run({ input: { host, hosts: all } });
      const selected = Object.values(all).find((one) => one.server === target.server);
      return {
        server: target.server,
        offline: reach.get() === "out" || selected?.reach === "out",
        ready: target.read && reach.get() === "on",
      };
    };
    const current = (input: Request, server?: string) => {
      const result = leads.of({
        ...input,
        hosts: hosts.get(),
        reach: reach.get(),
        agents: agents.get(),
        far: far.get(),
      });
      if (result.kind === "many") return "ambiguous";
      if (result.kind !== "one") return;

      const one = result.lead;
      if (one.server !== server || one.stale || one.agent.status === "closed") return;
      if (input.known.includes(one.agent.id)) return;
      return one.agent;
    };

    const routed = (input: Request, agent: Agent, server?: string): Progress => {
      const { project, slug, host } = input;
      const { id } = agent;
      if (input.lead && input.lead !== id) {
        return { error: "The original lead is no longer listed." };
      }

      if ((routes.get()[id] ?? "") !== server) return {};
      const row = rows.get().find((one) => one.project === project && one.slug === slug);
      const ready = row && !row.retired && row.host === host;
      return { agent, server, ready: Boolean(ready) };
    };
    return {
      first: ({ project, slug }: Pick<Request, "project" | "slug">, signal: AbortSignal) => {
        const found = Promise.withResolvers<{ host?: string } | undefined>();
        const look = () => {
          const row = rows.get().find((one) => one.project === project && one.slug === slug);
          if (row && !row.retired) found.resolve(row);
        };

        const stop = rows.watch(look);
        signal.addEventListener("abort", () => found.resolve(undefined), { once: true });
        look();
        return found.promise.finally(stop);
      },
      watch: (look: () => void) => {
        const stops = [agents, far, hosts, reach, routes, rows].map((source) => source.watch(look));
        return () => stops.forEach((stop) => stop());
      },
      check: (input: Request): Progress => {
        const { host } = input;
        const at = location(host);
        if (at.offline) {
          return {
            error:
              "The connection to " + (host ?? "Home") + " was lost. Check again when it is back.",
          };
        }
        if (!at.ready) return {};
        if (input.server && input.server !== at.server) {
          return {
            error:
              "The selected server does not match the mission ledger. Check the mission in the menu.",
          };
        }

        const agent = current(input, at.server);
        if (agent === "ambiguous") {
          return { error: "More than one lead is listed. Check the mission before opening it." };
        }
        if (!agent) return {};
        return routed(input, agent, at.server);
      },
    };
  },
});
