// A review, never a reservation. Read the home roster and only the lead’s own host.
// listProviderUsage and listUsageReports can fetch new data. Use the last Accounts reading instead.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ASKED_MS } from "../../server/account-memory.ts";
import { bornHand } from "../../shared/doer-slots.ts";
import { operation, type Operation } from "@tinkered/core";
import { z } from "zod";
import { modelNow } from "../../shared/model-window.ts";
import { PROBE_OUT_MS } from "../../shared/beat-pace.ts";
import { REFUSED, roomsAt, turnLimits, MEMORY_FILE, PROBE_FILE } from "./accounts.ts";
import { liveAgentFiles } from "./ctx.ts";
import { cfg, host, paseo } from "./deps.ts";
import type { FarLeadInfo, PaseoPort, PortAgent } from "./types.ts";

/** Read the lead on its own host. Keep the port for any further checks on that same connection. */
export const leadOnHost = operation({
  label: "migrate.leadOnHost",
  run: async (_d, { input: { port, far } }: Operation.Ctx<{ port: PaseoPort; far: FarLeadInfo }>) => {
    const T = await port.host?.(far.serverId).catch(() => null);
    if (!T) return null;
    const all = await T.agents("all").catch(() => null);
    return all === null ? null : { port: T, agent: all.find((x) => x.id === far.agentId) };
  },
});

/** Why a lead on its host is not idle ("" when it is): null, its host does not answer; undefined, it does not list it. */
export const idleSays = operation({
  label: "migrate.idleSays",
  run: (_d, { input: x }: Operation.Ctx<PortAgent | null | undefined>): string =>
    x === null ? "its host does not answer" : x === undefined ? "its host does not list it" : x.status === "running" || x.busy ? "it is in a turn: let it end the turn, then migrate again"
      : x.status !== "idle" ? `its status is ${x.status}: migrate when it is idle` : "",
});

export interface MoveRead {
  moveAgents?(): Promise<(PortAgent & { usedModel?: string })[]>;
  moveQueueClear?(id: string): Promise<boolean>;
  moveProfiles?(from: string, to: string): Promise<{
    family: string | null; separate: boolean; enabled: boolean;
  } | null>;
}
type Check = { code: string; ok: boolean; message: string };
const profile = z.string().regex(/^(?!sk[-_]|gh[pousr]_|github_pat_|eyJ|[a-f0-9]{32})[a-z0-9][a-z0-9_.-]{0,63}$/i);
const pct = z.number().min(0).max(100);
// Keep labels, provider errors and login identifiers out of the result.
const login = z.object({
  key: z.string().regex(/^sub:[a-f0-9]{12}$/), kind: z.literal("subscription"), named: z.literal(true), live: z.literal(true),
  harness: z.string(), place: z.object({ server: z.string() }),
});
const signed = login.extend({
  place: login.shape.place.extend({ enabled: z.literal(true), signedIn: z.literal(true), signedAt: z.string() }),
  room: z.object({ at: z.string(), source: z.literal("usage"), failed: z.never().optional(), left: pct,
    windows: z.array(z.object({ name: z.string().min(1), left: pct, resetsAt: z.string() })).nonempty() }),
});
const book = z.object({ home: z.string(), servers: z.array(z.object({ server: z.string(), at: z.string(),
  list: z.array(z.looseObject({ place: z.looseObject({ provider: z.string() }) })) })) });
const limit = z.object({ until: z.number(), at: z.number() });
const ask = z.object({ at: z.number(), to: z.string().optional(), failed: z.boolean().optional() });
const memory = z.object({
  version: z.literal(1), asks: z.array(z.tuple([z.string(), z.array(ask)])),
  refused: z.array(z.tuple([z.string(), z.object({ at: z.number() })])).optional(),
  outs: z.array(z.tuple([z.string(), z.array(z.tuple([z.string(), limit]))])), models: z.array(limit.extend({ host: z.string(), id: z.string(), model: z.string().min(1) })).optional(),
});
const probes = z.record(z.string(), z.object({ shown: z.array(z.object({
  id: z.string(), host: z.string(), ok: z.boolean().nullable(), at: z.number(), by: z.enum(["usage", "heartbeat"]),
})) }));

export const cmdMove = operation({
  label: "cmd.move",
  depends: { cfg, host: host.required, paseo: paseo.required, idleSays, leadOnHost, roomsAt, turnLimits, liveAgentFiles },
  run: async (d, { input: { argv, bookFile }, clock }: Operation.Ctx<{ argv: string[]; bookFile?: string }>): Promise<number> => {
    const h = d.host.get(), c = d.cfg, dir = c.ledgerDir;
    const refuse = (line: string) => { h.err(line + "\n"); return 2; };
    if (!argv.includes("--check")) return refuse("Moving is not available yet, only the check.");
    const [mission = "", ...args] = argv, [project = "", slug = ""] = mission.split("/");
    const part = args[args.indexOf("--part") + 1], requested = args[args.indexOf("--to") + 1];
    const json = args.includes("--json");
    const usage = "Use mission move <project/slug> --part lead --to <profile> --check [--json].";
    if (!/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/.test(mission) || !requested || !profile.safeParse(requested).success ||
        args.length !== (json ? 6 : 5) || !args.includes("--part") || !args.includes("--to") ||
        !part || args.filter(word => word.startsWith("--")).length !== (json ? 4 : 3)) return refuse(usage);
    if (part === "machine") return refuse("Moving to another machine is not available yet.");
    if (/^doer(-[2-5])?$/.test(part)) return refuse("Checking a doer is not available yet.");
    if (part !== "lead") return refuse(usage);

    const checks: Check[] = [], since = new Date(clock.currentTimeMillis()).toISOString();
    let from = "", to = "", machine = "This machine";
    const finish = (code: string, message: string, evidence?: unknown) => {
      checks.push({ code, ok: evidence !== undefined, message });
      const canMove = checks.every(x => x.ok);
      const why = "Files, services and container data stay on the same machine.";
      const stays = [{ kind: "workspace", name: machine, why }];
      const checkId = createHash("sha256").update(JSON.stringify([1, mission, part, from, to, checks, evidence])).digest("hex");
      if (json) h.say(JSON.stringify({ version: 1, mission, part, from, to, checks, stays, canMove, checkId, since }));
      else if (!canMove) h.say(message);
      else {
        for (const row of checks) h.say(row.message);
        h.say("The chat stays. The new session gets the end of the conversation. " + why);
      }
      return 0;
    };
    const read = (file: string): unknown => JSON.parse(h.read(file, true) ?? "null");
    try {
      if (!Object.hasOwn(c.projects, project) || !h.exists(dir + "/" + mission + ".jsonl"))
        return finish("mission", "The mission could not be found.");
      if (c.otherHome) return finish("host", "Two Paseos run on this machine, so one lead can not be confirmed.");
      if (!h.farLeadOf || !h.parkedOf || !h.heldOf ||
          h.parkedOf(mission).length || h.heldOf(mission).length)
        return finish("host", "A single active machine could not be confirmed for the lead.");
      const launches = h.list(dir + "/" + project), intents = h.list(dir);
      if (!launches || !intents || launches.includes("." + slug + ".home-launch"))
        return finish("pending", "A start or another move may still be in progress.");
      const far = h.farLeadOf(mission);
      if (far) machine = "Linked machine";
      const home: PaseoPort & MoveRead = await d.paseo.get().open();
      const here = await home.serverId?.();
      if (!here || !home.moveAgents || (far && (!far.serverId || far.serverId === here || !far.agentId)))
        return finish("host", "The lead’s machine could not be identified.");
      // Give migrate’s lookup the same guarded roster as the rest of this review.
      const guarded = async (id: string) => {
        const peer: (PaseoPort & MoveRead) | undefined = await home.host?.(id);
        if (!peer?.moveAgents) throw new Error("Incomplete roster");
        return { ...peer, agents: peer.moveAgents };
      };
      const owner = far ? await d.leadOnHost.run({ input: { port: { ...home, host: guarded }, far } }) : null;
      if (far && (!owner?.agent || await owner.port.serverId?.() !== far.serverId))
        return finish("host", "The linked machine did not confirm this lead.");
      const p: PaseoPort & MoveRead = owner?.port ?? home;
      const server = far?.serverId ?? here, place = far?.serverId ?? "home";
      if (!p.moveProfiles || !p.moveAgents || !await p.movesOnce?.()) return finish("daemon", "This server cannot confirm a safe switch.");
      const matchesLead = (a: PortAgent) => a.labels.project === project && a.labels.mission === slug && a.labels.role === "lead" && !bornHand(a.metadata?.mission) && a.status !== "closed";
      if (far && (await home.moveAgents()).some(a => matchesLead(a) && a.id !== far.agentId))
        return finish("conflict", "Another lead is listed on this machine.");
      const leads = (await p.moveAgents()).filter(matchesLead);
      const lead = leads.length === 1 ? structuredClone(leads[0]) : undefined;
      if (!lead?.id || !lead.workspaceId || !/^[1-9]\d*$/.test(lead.labels.gen ?? "") || h.leftBehind(dir, lead.id) ||
          (far ? lead.id !== far.agentId || lead.labels.gen !== owner?.agent?.labels.gen : lead.labels.missionLink))
        return finish("lead", "One active lead could not be confirmed.");
      const slot = place + "\n" + lead.id;
      // The interrupted move file is scoped to the daemon and the agent (server/interrupt.ts).
      if (intents.includes(".move-" + createHash("sha256").update(slot).digest("hex").slice(0, 32) + ".json"))
        return finish("pending", "Another account switch may still be in progress.");
      const first = owner?.agent;
      if (first && (!matchesLead(first) || first.workspaceId !== lead.workspaceId || first.provider !== lead.provider ||
          first.model !== lead.model || first.mode !== lead.mode || first.thinking !== lead.thinking))
        return finish("changed", "The lead changed during the check. Check again.");
      if (lead.status === "running") return finish("running", "The lead is in a turn. Check again when the turn ends.");
      if (!far) {
        // The daemon can also list a mirror. Match the exact live record, without agentIndex (which writes a cache).
        const name = lead.id + ".json";
        const files = d.liveAgentFiles.run({ input: { start: name, end: ".json" } }).filter(f => f.endsWith("/" + name));
        const file = files.length === 1 ? files[0] : undefined;
        const record = file && JSON.parse(h.read(file, true) ?? "null");
        if (!record || record.id !== lead.id || record.workspaceId !== lead.workspaceId || record.archivedAt != null || record.lastStatus !== "idle" || record.provider !== lead.provider ||
            record.labels?.role !== "lead" || record.labels.project !== project || record.labels.mission !== slug || record.labels.gen !== lead.labels.gen)
          return finish("record", "The local record does not confirm this idle lead.");
      }
      if (!lead.provider || !profile.safeParse(lead.provider).success) return finish("source", "The lead’s current account is unknown.");
      from = lead.provider;
      if (from === requested) return finish("same", "The lead is already on that account.");
      if (d.idleSays.run({ input: lead }) || (owner && d.idleSays.run({ input: owner.agent })) ||
          lead.busy !== false || lead.asks?.length || await p.moveQueueClear?.(lead.id) !== true)
        return finish("busy", "Wait for the lead to be idle with no permissions or messages waiting.");
      const agents = await p.moveAgents(), after = agents.filter(matchesLead);
      if (after.length !== 1 || !isDeepStrictEqual(lead, after[0]))
        return finish("changed", "The lead changed during the check. Check again.");
      checks.push({ code: "agent", ok: true, message: far ? "The lead is idle on its linked machine." : "The lead is idle on this machine." });
      const target = await p.moveProfiles(from, requested);
      if (!target) return finish("profile", "The new profile is not on this machine.");
      to = requested;
      if (!target.family || !target.separate) return finish("tool", "Choose a separate login for the same tool.");
      if (!target.enabled) return finish("disabled", "The new profile must be enabled.");
      const now = clock.currentTimeMillis(), fresh = (at: number) => at <= now && now - at < PROBE_OUT_MS;
      const recent = (at: string) => fresh(Date.parse(at));
      // Rotation checks the model’s limits. It does not need a prior session on the new account.
      const model = modelNow(lead);
      const usage = agents.find(a => a.provider === to && model && a.usedModel === model &&
        recent(a.lastUserMessageAt ?? "") && recent(a.updatedAt ?? ""));
      checks.push({ code: "model", ok: true, message: usage ? "This model ran on that account a short time ago."
        : "No recent session shows this model on that account yet." });

      const accounts = book.safeParse(read(bookFile ?? c.home + "/.local/share/mission/account-book.json")).data;
      const matches = accounts?.home === here ? accounts.servers.filter(row => row.server === server) : [];
      const local = matches.length === 1 ? matches[0] : undefined;
      if (!local || !recent(local.at)) return finish("accounts", "There is no recent account list for this machine.");
      const row = (id: string) => {
        const found = local.list.filter(entry => entry.place.provider === id);
        return found.length === 1 ? found[0] : undefined;
      };
      const old = login.safeParse(row(from)).data, next = signed.safeParse(row(to)).data;
      if (!old || !next || old.key === next.key || [old, next].some(x => x.place.server !== server || x.harness !== target.family))
        return finish("login", "Two distinct logins and room on the new account could not be confirmed.");
      const { room } = next;
      if (!recent(next.place.signedAt) || !recent(room.at) || room.windows.some(w => w.resetsAt && !(Date.parse(w.resetsAt) > now)))
        return finish("room_old", "The last login or usage check is too old.");
      const last = probes.safeParse(read(dir + "/" + PROBE_FILE)).data;
      // Rotation keys the book by server ID. The host on a probe is a display name.
      const proofs = last?.[place]?.shown.filter(x => x.id === to);
      const proof = proofs?.length === 1 ? proofs[0] : undefined;
      if (!proof?.ok || !fresh(proof.at)) return finish("probe", "The controller has no recent successful login check.");
      const kept = memory.safeParse(read(dir + "/" + MEMORY_FILE)).data;
      if (!kept) return finish("controller", "The controller’s move and limit records could not be checked.");
      const lastAsk = kept.asks.find(([id]) => id === slot)?.[1].findLast(x => now - x.at < ASKED_MS);
      if (lastAsk) {
        if (lastAsk.failed !== false || lastAsk.to !== from)
          return finish("pending", "Another account switch may still be in progress.");
        const when = new Date(lastAsk.at).toISOString().slice(0, 16) + "Z";
        return finish("pending", "The lead was moved at " + when + " and stays there for 6 h.");
      }
      if (kept.refused?.some(([id]) => id === place + "\n" + to) ||
          agents.some(a => a.provider === to && REFUSED.test(a.lastError ?? "") && Date.parse(a.updatedAt ?? "") > proof.at))
        return finish("refused", "The new login was refused.");
      const limits = d.turnLimits.run({ input: { agents, now } });
      for (const [host, list] of kept.outs) if (host === place) for (const [id, x] of list) limits.push({ id, until: x.until });
      for (const x of kept.models ?? []) if (x.host === place) limits.push(x);
      // The saved window names are display labels. Count every one, including a model-specific window.
      const windows = [{ left: room.left, resetsAt: "" }, ...room.windows].map(w => ({ id: "all", usedPct: 100 - w.left, resetsAt: w.resetsAt }));
      const switchAt = c.rotation?.switchAt ?? 95;
      const [result] = d.roomsAt.run({ input: { now, ids: [to], switchAt, limits, model,
        usage: [{ id: to, status: "available", error: "", windows }] } });
      if (!result || result.out || result.room === null) return finish("room", "The new account has reached a usage limit.");
      return finish("account", "The lead can move to " + to + " now, with " + Math.floor(result.room) + "% left. This holds only for this moment: the move itself looks again.", [
        server, lead.id, lead.labels.gen, lead.workspaceId, lead.model, lead.mode, lead.thinking, model, usage?.id, usage?.updatedAt, old.key, next.key,
        local.at, next.place.signedAt, room, proof.at, switchAt, c.rotationStrategy,
      ]);
    } catch { return finish("read", "A required check did not answer. Check again."); }
  },
});
