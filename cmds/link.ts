// The way to Paseo the cmd gives the app: an opener (the daemon, or a made-up Paseo in a test) behind the rules every
// command relies on. It opens on the first call that needs Paseo, once for a command, and closes with the scope. Each
// failure of a call comes out as a PaseoFail. Reads are kept for the length of one command; a change drops them.
import { resource, type Resource, tag } from "@tinkered/core";

import { PaseoFail } from "../src/mission/fail.ts";
import type { PaseoLink, PaseoPort, PortAgent, PortSchedule, PortWorkspace, View } from "../src/mission/types.ts";

export interface Opened { port: PaseoPort; close(): Promise<void> }
export interface Opener { open(): Promise<Opened> }
const opener = tag<Resource.Handle<Opener>>({ label: "host.opener" });

// gen counts the changes: a read is kept under the count it was made at
interface Memo { opened: Promise<Opened> | null; gen: number; agents: Map<string, Promise<PortAgent[]>>; spaces: Map<string, Promise<PortWorkspace[]>>; plans: Map<number, Promise<PortSchedule[]>> }

export const paseoLink = resource({
  label: "host.paseoLink",
  config: { opener: opener.required },
  depends: (c) => ({ o: c.opener }),
  factory: ({ o }, ctx): PaseoLink => {
    const memo: Memo = { opened: null, gen: 0, agents: new Map(), spaces: new Map(), plans: new Map() };
    ctx.defer(() => memo.opened?.then((d) => d.close()).catch(() => {}));
    return {
      open: async (): Promise<PaseoPort> => {
        memo.opened ??= o.open();
        const p = (await memo.opened.catch((e: unknown) => { throw new PaseoFail(e); })).port;        // after a change, Paseo is not what the reads saw: they are made again
        const cancel = p.cancelAgent, setA = p.setAgent, answer = p.answerAgent, creation = p.creation?.bind(p), patch = p.patchProviders?.bind(p);
        return {
          agents: (v) => { const k = `${memo.gen} ${v}`, hit = memo.agents.get(k) ?? p.agents(v).catch((e: unknown) => { throw new PaseoFail(e); }); memo.agents.set(k, hit); return hit; },
          workspaces: (v) => { const k = `${memo.gen} ${v}`, hit = memo.spaces.get(k) ?? p.workspaces(v).catch((e: unknown) => { throw new PaseoFail(e); }); memo.spaces.set(k, hit); return hit; },
          schedules: () => { const hit = memo.plans.get(memo.gen) ?? p.schedules().catch((e: unknown) => { throw new PaseoFail(e); }); memo.plans.set(memo.gen, hit); return hit; },
          run: (r) => p.run(r).catch((e: unknown) => { throw new PaseoFail(e); }).finally(() => { memo.gen++; }),
          send: (a, t, h) => p.send(a, t, h).catch((e: unknown) => { throw new PaseoFail(e); }).finally(() => { memo.gen++; }),
          updateAgent: (a, ch) => p.updateAgent(a, ch).catch((e: unknown) => { throw new PaseoFail(e); }).finally(() => { memo.gen++; }),
          setAgentMetadata: (a, m) => p.setAgentMetadata(a, m).catch((e: unknown) => { throw new PaseoFail(e); }).finally(() => { memo.gen++; }),
          archiveAgent: (a) => p.archiveAgent(a).catch((e: unknown) => { throw new PaseoFail(e); }).finally(() => { memo.gen++; }),
          createWorkspace: (dir, t, m) => p.createWorkspace(dir, t, m).catch((e: unknown) => { throw new PaseoFail(e); }).finally(() => { memo.gen++; }),
          setWorkspaceMetadata: (i, m) => p.setWorkspaceMetadata(i, m).catch((e: unknown) => { throw new PaseoFail(e); }).finally(() => { memo.gen++; }),
          setWorkspaceTitle: (i, t) => p.setWorkspaceTitle(i, t).catch((e: unknown) => { throw new PaseoFail(e); }).finally(() => { memo.gen++; }),
          archiveWorkspace: (i) => p.archiveWorkspace(i).catch((e: unknown) => { throw new PaseoFail(e); }).finally(() => { memo.gen++; }),
          createWorktree: (r) => p.createWorktree(r).catch((e: unknown) => { throw new PaseoFail(e); }).finally(() => { memo.gen++; }),
          pauseSchedule: (i, agentId) => p.pauseSchedule(i, agentId).catch((e: unknown) => { throw new PaseoFail(e); }).finally(() => { memo.gen++; }),
          // a doer's turn and settings (mission doer): only a port on a daemon has them
          ...(cancel ? { cancelAgent: (a: string) => cancel(a).catch((e: unknown) => { throw new PaseoFail(e); }).finally(() => { memo.gen++; }) } : {}),
          ...(setA ? { setAgent: (a: string, ch: { model?: string; thinking?: string; mode?: string }) => setA(a, ch).catch((e: unknown) => { throw new PaseoFail(e); }).finally(() => { memo.gen++; }) } : {}),
          ...(answer ? { answerAgent: (a: string, r: string, x: { allow: boolean; why: string }) => answer(a, r, x).catch((e: unknown) => { throw new PaseoFail(e); }).finally(() => { memo.gen++; }) } : {}),
          // no change, but the lists are read again after it: what it says may be newer than they are
          ...(creation ? { creation: (key: string, w?: string) => creation(key, w).catch((e: unknown) => { throw new PaseoFail(e); }).finally(() => { memo.gen++; }) } : {}),
          // terminals: only a port on the daemon has them; they change no read the link keeps, and mission term words
          // their failures (src/mission/term.ts)
          openTerminal: p.openTerminal,
          followTerminal: p.followTerminal,
          killTerminal: p.killTerminal,
          listTerminals: p.listTerminals,
          captureTerminal: p.captureTerminal,
          typeTerminal: p.typeTerminal,
          // accounts (mission/account-auto-rotation): a read the link does not keep, and a move that changes no read it keeps
          usage: p.usage,
          providers: p.providers?.bind(p),
          rotationProfiles: p.rotationProfiles?.bind(p),
          agentProviderBases: p.agentProviderBases,
          providerBases: p.providerBases,
          providerEntries: p.providerEntries?.bind(p),
          ...(patch ? { patchProviders: (x: { providers?: Record<string, unknown>; removeProviders?: string[] }) => patch(x).catch((e: unknown) => { throw new PaseoFail(e); }).finally(() => { memo.gen++; }) } : {}),
          providerModels: p.providerModels,
          moveModels: p.moveModels?.bind(p),
          providerModes: p.providerModes?.bind(p),
          workspacePort: p.workspacePort,
          workspaceHost: p.workspaceHost,
          serverId: p.serverId,
          connected: p.connected,
          startsOnce: p.startsOnce,
          messageSeen: p.messageSeen?.bind(p),
          localAgent: p.localAgent,
          // a host's own daemon, for a start there (its reads are not kept: a start reads it once)
          host: p.host,
          silent: p.silent,
          switchProvider: p.switchProvider,
        };
      },
    };
  },
});
