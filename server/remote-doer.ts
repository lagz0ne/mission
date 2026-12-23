import { flock } from "./core/lock.ts";
// Home-issued doer capabilities. This store is never consulted by lead discovery or by a proxy.
import { exactRoster, ordered, uniqueDoers } from "../shared/doer-slots.ts";
import type { Config } from "./core/config.ts";
import { leadOf } from "./core/who.ts";
import { worktreeOf } from "./core/ctx.ts";
import { pageText } from "./core/pair.ts";
import type { PortAgent } from "./core/port.ts";
import { MISSION, tokenStore, farLeadIdOf } from "./lead-tokens.ts";
import { runOnApp } from "./send-app.ts";

type Binding = { mission: string; agentId: string; serverId: string };
type Evidence = Pick<PortAgent, "id" | "metadata" | "labels" | "workspaceId" | "createdAt" | "status"> & { host: string };
function requireFact(ok: unknown): asserts ok {
  if (!ok) throw new Error("remote doer unavailable");
}
function checkBinding(b: Binding) {
  requireFact(MISSION.test(b.mission) && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(b.agentId)
    && /^[A-Za-z0-9_-]+$/.test(b.serverId) && !["home","beside"].includes(b.serverId));
}

export function doerCredentials(dir: string) {
  const store = tokenStore(dir + "/.doer-tokens.json");
  return {
    issue(b: Binding & { createdAt: string }) {
      checkBinding(b);
      return store.mint({ mission: b.mission, agentId: b.agentId, serverId: b.serverId }, { now: new Date(b.createdAt) });
    },
    withdraw: (id: string) => store.revoke(b => b.agentId === id),
    find(secret: string) {
      const b = store.find(secret);
      requireFact(b && !b.kind && !b.plugin && !b.checkout);
      checkBinding(b);
      return b;
    },
    assignments(mission: string) {
      const bindings: (Binding & { at: string })[] = [];
      store.has(b => { checkBinding(b); if (b.mission === mission) bindings.push(b); return false; });
      return bindings;
    },
    hosts() {
      const hosts = new Set<string>();
      store.has(b => { checkBinding(b); hosts.add(b.serverId); return false; });
      return [...hosts];
    },
  };
}

export function doerAccess(cfg: Config, snapshot: (hosts: string[]) => Promise<Evidence[]>) {
  const grants = doerCredentials(cfg.ledgerDir);
  return {
    find: grants.find,
    async run(secret: string, argv: string[]) {
      const { mission, agentId, serverId } = grants.find(secret);
      requireFact(argv[1] === mission && !argv.includes("--check") && !argv.includes("--verify"));
      const [p,s] = mission.split("/") as [string,string];
      const release = await flock(`${cfg.ledgerDir}/${p}/.${s}.lock`, 0, () => { throw new Error("mission busy"); });
      try {
        const active = (a: Evidence) => !!a.status && !["archived","stopped","retired","deleted","unknown"].includes(a.status);
        let guard = () => requireFact(false);
        const refresh = async () => {
          const all = await snapshot(grants.hosts());
          const matches = all.filter(a => a.id.slice(0,7) === agentId.slice(0,7));
          const me = matches[0];
          requireFact(matches.length === 1 && me?.id === agentId && me.host === serverId);
          const ours = all.filter(a => a.labels.project === p && a.labels.mission === s);
          const leads = ours.filter(a => a.labels.role === "lead");
          const lead = leads[0];
          requireFact(leads.length === 1 && lead && ["home","beside"].includes(lead.host)
            && leadOf(lead, mission) && active(lead));
          const live = ours.filter(a => a.labels.role === "doer");
          requireFact(live.includes(me) && live.length <= 3 && uniqueDoers(live).length === live.length);
          for (const a of live) {
            const tag = a.metadata.mission;
            requireFact(active(a) && a.workspaceId && Number.isFinite(Date.parse(a.createdAt))
              && tag?.key === mission && tag.role === "doer" && tag.workspace === a.workspaceId);
          }
          const slots = ordered(live.map(a => ({ id: a.id, created: a.createdAt })));
          guard = () => {
            const current = grants.find(secret);
            requireFact(current.agentId === agentId && current.serverId === serverId && current.mission === mission
              && !farLeadIdOf(cfg.ledgerDir)(mission));
            for (const b of grants.assignments(mission)) {
              requireFact(live.some(a => a.id === b.agentId && a.host === b.serverId && Date.parse(a.createdAt) === Date.parse(b.at)));
            }
            const hd = worktreeOf({ cfg }, { p,s }).dir || cfg.projects[p];
            requireFact(hd && exactRoster(slots, pageText({ hd,s })));
          };
          guard();
        };
        await refresh();
        const result = await runOnApp(argv, { cfg, agentId, tty: false, keysOnly: true, check: async () => { throw new Error("no home checks"); }, paseo: async () => { throw new Error("no daemon access"); } },
          { tool: false, doer: { mission, host: serverId, name: serverId, guard: () => guard(), refresh } });
        return { code: result.code, out: result.stdout, err: result.stderr };
      } finally { await release(); }
    },
  };
}
