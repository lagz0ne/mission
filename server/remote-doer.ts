import { flock } from "./core/lock.ts";
// Home-issued doer capabilities. This store is never consulted by lead discovery or by a proxy.
import { assigned, ordered, uniqueDoers } from "../shared/doer-slots.ts";
import type { Config } from "./core/config.ts";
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
    issue(b: Binding) {
      checkBinding(b);
      return store.mint({ mission: b.mission, agentId: b.agentId, serverId: b.serverId });
    },
    withdraw: (id: string) => store.revoke(b => b.agentId === id),
    find(secret: string) {
      const b = store.find(secret);
      requireFact(b && !b.kind && !b.plugin && !b.checkout);
      checkBinding(b);
      return b;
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
        const hosts = grants.hosts(), all = await snapshot(hosts);
        const matches = all.filter(a => a.id.slice(0,7) === agentId.slice(0,7));
        const me = matches[0];
        requireFact(matches.length === 1 && me?.id === agentId && me.host === serverId);
        const ours = all.filter(a => a.labels.project === p && a.labels.mission === s);
        const leads = ours.filter(a => a.labels.role === "lead");
        const lead = leads[0];
        requireFact(leads.length === 1 && lead && ["home","beside"].includes(lead.host) && lead.metadata.mission?.key === mission && lead.status !== "archived");
        const live = ours.filter(a => a.labels.role === "doer");
        requireFact(live.includes(me) && live.length <= 3 && uniqueDoers(live).length === live.length);
        for (const a of live) {
          const tag = a.metadata.mission;
          requireFact(a.status && !["archived","stopped","retired","deleted"].includes(a.status) && a.workspaceId && Number.isFinite(Date.parse(a.createdAt))
            && tag?.key === mission && tag.role === "doer" && tag.workspace === a.workspaceId);
        }
        const slots = ordered(live.map(a => ({ id: a.id, created: a.createdAt })));
        const guard = () => {
          const current = grants.find(secret);
          requireFact(current.agentId === agentId && current.serverId === serverId && current.mission === mission
            && !farLeadIdOf(cfg.ledgerDir)(mission) && grants.hosts().every(h => hosts.includes(h)));
          const hd = worktreeOf({ cfg }, { p,s }).dir || cfg.projects[p];
          requireFact(hd);
          const page = pageText({ hd,s });
          requireFact(page.match(/^Doer:/gm)?.length === 1 && slots.every((_,i) => assigned(page, slots, i)));
        };
        guard();
        const result = await runOnApp(argv, { cfg, agentId, tty: false, keysOnly: true, check: async () => { throw new Error("no home checks"); }, paseo: async () => { throw new Error("no daemon access"); } },
          { tool: false, doer: { mission, host: serverId, name: serverId, guard } });
        return { code: result.code, out: result.stdout, err: result.stderr };
      } finally { await release(); }
    },
  };
}
