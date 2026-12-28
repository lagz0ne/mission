// A review, never a reservation. Read the home roster and only the lead’s own host.
// listProviderUsage and listUsageReports can fetch new data. The person's tap uses the last Accounts reading instead; only the controller's
// look before the switch asks for one account, when that page may be closed.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { START_MS } from "../../server/account-memory.ts";
import { bornHand, doerSince, ordered } from "../../shared/doer-slots.ts";
import { type Answer, type Agreed, agreedText, answerOf, bare, endMoves, holds, latestRequest, moveWords, ONLY_A_PERSON, type Part, profileId as profile, readRequest, REQUEST_FILE, requestFile, requestIdOf, requestText, sayOf, type Saved, Unreadable, unreadable } from "../../shared/move-request.ts";
import { operation, type Operation } from "@tinkered/core";
import { z } from "zod";
import { modelNow } from "../../shared/model-window.ts";
import { PROBE_OUT_MS } from "../../shared/beat-pace.ts";
import { fullOuts, REFUSED, roomsAt, turnLimits, MEMORY_FILE, PROBE_FILE } from "./accounts.ts";
import { liveAgentFiles } from "./ctx.ts";
import { caller, cfg, host, paseo } from "./deps.ts";
import type { Mission } from "./ctx.ts";
import { Die } from "./fail.ts";
import type { FarLeadInfo, PaseoPort, PortAgent, PortUsage } from "./types.ts";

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

type Profile = { family: string | null; separate: boolean; enabled: boolean };
type Reading = { key: string; at: string; windows: PortUsage["windows"] };
export type LastReading = { target: Profile; seen: Reading };
export interface MoveRead {
  moveAgents?(): Promise<(PortAgent & { usedModel?: string })[]>;
  moveQueueClear?(id: string): Promise<boolean>;
  moveProfiles?(from: string, to: string): Promise<Profile | null>;
  /** which login an account is now and its room, as its machine reads them (server/profile-usage.ts); null: no answer to go by */
  moveReading?(to: string, family: string): Promise<Reading | null>;
}
type Check = { code: string; ok: boolean; message: string };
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
const ask = z.object({ at: z.number(), by: z.string().optional() });
const memory = z.object({
  version: z.literal(1), asks: z.array(z.tuple([z.string(), z.array(ask)])),
  refused: z.array(z.tuple([z.string(), z.object({ at: z.number() })])).optional(),
  outs: z.array(z.tuple([z.string(), z.array(z.tuple([z.string(), limit]))])), models: z.array(limit.extend({ host: z.string(), id: z.string(), model: z.string().min(1) })).optional(),
});
const probes = z.record(z.string(), z.object({ shown: z.array(z.object({
  id: z.string(), host: z.string(), ok: z.boolean().nullable(), at: z.number(), by: z.enum(["usage", "heartbeat"]),
})) }));

/** Every saved move, the final ones too. One that does not read throws Unreadable, with its name: it may be open. */
export const savedMoves = operation({
  label: "move.saved",
  depends: { cfg, host: host.required },
  run: (d): Saved[] => {
    const h = d.host.get(), dir = d.cfg.ledgerDir, names = h.list(dir);
    if (!names) throw new Error("the saved moves do not read");
    return names.filter(n => REQUEST_FILE.test(n)).flatMap(n => {
      try { const s = readRequest(h.read(dir + "/" + n, true), n); return s ? [s] : []; }
      catch { throw new Unreadable(unreadable(REQUEST_FILE.exec(n)?.[1] ?? "")); }
    });
  },
});

/** A start, a migrate or a retire ends the moves of its mission that did not start yet, or is refused (shared/move-request.ts endMoves). Under the mission's lock. */
export const endOpenMoves = operation({
  label: "move.end",
  depends: { cfg, host: host.required },
  run: (d, { input: x, clock }: Operation.Ctx<{ m: Mission; word: "start" | "migrate" | "retire"; look?: boolean }>): void => {
    const h = d.host.get(), dir = d.cfg.ledgerDir;
    const no = endMoves({ list: () => h.list(dir) ?? [], read: (n) => h.read(dir + "/" + n), replace: (n, text) => { h.launchStore.replace(dir + "/" + n, text); } }, { mission: x.m.p + "/" + x.m.s, word: x.word, now: clock.currentTimeMillis(), ...(x.look ? { look: true } : {}) });
    if (no !== "") throw new Die(no);
  },
});

/** What the review found. at: what the person agrees to, when it may go: now, or after this turn (canWait). */
export interface Review {
  /** Controller only. Keep the local evidence until the synchronous check at the write. */
  proof?: { agent: PortAgent; home: string; family: string; since: number; until: number; files: Map<string, string> };
  /** the agent that was looked at; null until it is confirmed that it is the one */
  agentId: string | null;
  from: string; to: string; checks: Check[]; stays: { kind: "workspace"; name: string; why: string }[]; canMove: boolean; canWait: boolean;
  requestId: string | null; until: string | null; checkId: string; at?: Agreed;
}
const WHY = "Files, services and container data stay on the same machine.";

const NO_ANSWER = "A required check did not answer. Check again.";
/** How old the app's list may be when the controller looks again: it was at most 10 minutes old at the tap, and a request waits for an hour. */
const LIST_MS = PROBE_OUT_MS + 60 * 60_000;

/** The whole look before a move of one agent. It reads only: the move itself looks again with it, under the mission's lock. own: the
 *  request that is looked at again, which does not stand in its own way. For it the list of the accounts page says only which login each
 *  account is, as the page may be closed since the tap; who the new one is now, and its room, are read from its machine. */
type Question = { mission: string; part: Part; to: string; bookFile?: string; own?: string };

/** Both the command and the keeper decide here. At the gate the usage read precedes ownership and roster checks. */
export const moveDecision = operation({
  label: "move.decision",
  depends: { cfg, host: host.required, idleSays, leadOnHost, fullOuts, roomsAt, turnLimits, liveAgentFiles, savedMoves },
  run: async (d, { input: { mission, part, to: requested, bookFile, own, open: connect, lastReading }, clock }: Operation.Ctx<Question & { open: () => Promise<PaseoPort>; lastReading?: LastReading }>): Promise<Review> => {
    const h = d.host.get(), c = d.cfg, dir = c.ledgerDir, [project = "", slug = ""] = mission.split("/");
    const role = part === "lead" ? "lead" : "doer", the = "The " + role;
    const checks: Check[] = [];
    const files = new Map<string, string>();
    let proof: Review["proof"];
    let from = "", to = "", machine = "This machine", turn = false, agentId: Review["agentId"] = null, at: Review["at"];
    // with no words of its own it has those of a saved refusal (shared/move-request.ts)
    const finish = (code: string, message = sayOf("refused", code, from, requested, part), more: { open?: string; until?: string; ok?: true } = {}): Review => {
      const ok = more.ok === true;
      checks.push({ code, ok, message });
      // a turn is the only thing in the way, or it is not: that answer is the same, but for canWait
      const canWait = turn && ok;
      const rows = turn ? [{ code: "running", ok: false, message: the + " is in a turn. Check again when the turn ends." }] : checks;
      if (turn && !ok) from = to = "";
      const canMove = !turn && ok;
      const checkId = createHash("sha256").update(ok && at ? agreedText(at) : JSON.stringify([1, mission, part, from, to, rows])).digest("hex");
      return { agentId, from, to, checks: rows, stays: [{ kind: "workspace", name: machine, why: WHY }], canMove, canWait, requestId: more.open ?? null, until: more.until ?? null, checkId, ...(ok && at ? { at } : {}), ...(proof ? { proof } : {}) };
    };
    const read = (file: string): string => {
      const text = h.read(file, true) ?? "null";
      files.set(file, text);
      return text;
    };
    try {
      if (!Object.hasOwn(c.projects, project) || !h.exists(dir + "/" + mission + ".jsonl"))
        return finish("mission");
      if (c.otherHome) return finish("host", `Two Paseos run on this machine, so one ${role} can not be confirmed.`);
      if (!h.farLeadOf || !h.parkedOf || !h.heldOf ||
          h.parkedOf(mission).length || h.heldOf(mission).length)
        return finish("host", "A single active machine could not be confirmed for the lead.");
      const launches = h.list(dir + "/" + project), intents = h.list(dir);
      if (!launches || !intents || launches.includes("." + slug + ".home-launch"))
        return finish("pending", "A start or another move may still be in progress.");
      const far = h.farLeadOf(mission);
      const home: PaseoPort & MoveRead = await connect();
      const here = await home.serverId?.();
      if (!here || !home.moveAgents || (far && (!far.serverId || far.serverId === here || !far.agentId)))
        return finish("host", "The lead’s machine could not be identified.");
      // Give migrate’s lookup the same guarded roster as the rest of this review.
      const guarded = async (id: string) => {
        const peer: (PaseoPort & MoveRead) | undefined = await home.host?.(id);
        if (!peer?.moveAgents || await peer.serverId?.() !== id) throw new Error("Incomplete roster");
        return { ...peer, agents: peer.moveAgents };
      };
      const matchesLead = (a: PortAgent) => a.labels.project === project && a.labels.mission === slug && a.labels.role === "lead" && !bornHand(a.metadata?.mission) && a.status !== "closed";
      const matchesDoer = (a: PortAgent) => a.labels.project === project && a.labels.mission === slug && a.labels.role === "doer";
      let p: PaseoPort & MoveRead = home, place = "home", agent: PortAgent | undefined, first: PortAgent | undefined;
      type Route = { id: string; port: PaseoPort & MoveRead };
      const ports: Route[] = [];
      // Each host supplies one roster per pass for the slot, the lead and the assignment.
      const position = async (last?: PortAgent[]) => {
        const routes = await Promise.all(ports.map(async ({ id, port }) => {
          const rows = last && id === place ? last : await port.agents("all");
          return { id, rows, port: { ...port, agents: async () => rows } };
        }));
        const team: (PortAgent & { at: string })[] = [];
        for (const x of routes) for (const a of x.rows) if (matchesDoer(a) && (x.id === "home" || a.status !== "closed")) team.push({ ...a, at: x.id });
        const n = part === "doer" ? 0 : Number(part.slice(5)) - 1, id = ordered(team.map(a => ({ id: a.id, created: doerSince(a) })))[n]?.id;
        const its = team.find(a => a.id === id);
        const no = its && (h.leftBehind(dir, its.id) ? "it was left behind by a retire" : await h.doerStands?.(routes, its.at, its.id));
        return { its, no };
      };
      if (role === "lead") {
        if (far) machine = "Linked machine";
        const owner = far ? await d.leadOnHost.run({ input: { port: { ...home, host: guarded }, far } }) : null;
        if (far && (!owner?.agent || await owner.port.serverId?.() !== far.serverId))
          return finish("host", "The linked machine did not confirm this lead.");
        p = owner?.port ?? home;
        place = far?.serverId ?? "home";
        if (!p.moveProfiles || !p.moveAgents || !await p.movesOnce?.()) return finish("daemon", "This server cannot confirm a safe switch.");
        if (far && (await home.moveAgents()).some(a => matchesLead(a) && a.id !== far.agentId))
          return finish("conflict");
        const leads = (await p.moveAgents()).filter(matchesLead);
        agent = leads.length === 1 ? structuredClone(leads[0]) : undefined;
        first = owner?.agent;
        if (!agent?.id || !agent.workspaceId || !/^[1-9]\d*$/.test(agent.labels.gen ?? "") || h.leftBehind(dir, agent.id) ||
            (far ? agent.id !== far.agentId || agent.labels.gen !== first?.labels.gen : agent.labels.missionLink))
          return finish("lead");
      } else {
        // Its places are in the order of the page's Doer line. Every machine that may have one of them must answer.
        if (!h.doerHosts || !h.doerStands) return finish("doer", "This command cannot confirm a doer.");
        ports.push({ id: "home", port: { ...home, agents: home.moveAgents } });
        for (const id of new Set([...(far ? [far.serverId] : []), ...h.doerHosts(mission)])) ports.push({ id, port: await guarded(id) });
        const { its, no } = await position();
        if (!its) return finish("doer", part === "doer" ? "The mission has no doer." : `The mission has no ${part}.`);
        const { at: on, ...row } = its;
        agent = structuredClone(row); place = on; p = ports.find(x => x.id === on)?.port ?? home;
        if (place !== "home") machine = "Linked machine";
        if (!p.moveProfiles || !p.moveAgents || !await p.movesOnce?.()) return finish("daemon", "This server cannot confirm a safe switch.");
        if (no !== "" || !agent.workspaceId) return finish("doer", "This doer could not be confirmed" + (!no ? "." : ": " + no + "."));
      }
      agentId = agent.id;
      // its birth time is one of the proofs after the move
      if (!agent.createdAt) return finish("read", NO_ANSWER);
      // the switch names the model: with none the new account would take its own
      if (!agent.model) return finish("no_model");
      const lead = agent, server = place === "home" ? here : place;
      const same = (a: PortAgent) => (role === "lead" ? matchesLead(a) : a.id === lead.id && matchesDoer(a));
      const slot = place + "\n" + lead.id;
      const moves = d.savedMoves.run(), agreed = moves.find(s => s.requestId === own);
      if (own && !agreed) return finish("read", NO_ANSWER);
      const history = moves.filter(s => s.place === place && s.agentId === lead.id);
      const asked = history.filter(s => s !== agreed), lastId = latestRequest(asked);
      if (lastId === null || (agreed && latestRequest(history) !== own)) return finish("read", NO_ANSWER);
      const open = asked.find(s => holds(s, clock.currentTimeMillis()));
      if (open) return finish("other", "A move of this " + role + " is open already.", { open: open.requestId });
      // The interrupted move file is scoped to the daemon and the agent (server/interrupt.ts).
      if (intents.includes(".move-" + createHash("sha256").update(slot).digest("hex").slice(0, 32) + ".json"))
        return finish("pending", "Another account switch may still be in progress.");
      if (role === "doer") {
        const name = slug + ".heal-" + createHash("sha256").update(JSON.stringify(lead.id)).digest("hex");
        if (launches.includes(name + ".tmp")) return finish("pending", "Another account switch may still be in progress.");
        if (launches.includes(name)) {
          const text = read(dir + "/" + project + "/" + name);
          if (!/^[0-9a-f]{64}$/.test(text)) {
            const prior = JSON.parse(text);
            if (prior.version !== 1 || typeof prior.event !== "string" || !prior.event.trim() ||
                !Number.isFinite(Date.parse(prior.at)) || (prior.taken !== undefined && !z.iso.datetime().safeParse(prior.taken).success) ||
                !(prior.target === null || typeof prior.target === "string" && prior.target)) return finish("read", NO_ANSWER);
            if (prior.target && !prior.taken && clock.currentTimeMillis() - Date.parse(prior.at) < START_MS) return finish("pending", "Another account switch may still be in progress.");
          }
        }
      }
      if (first && (!matchesLead(first) || first.workspaceId !== lead.workspaceId || first.provider !== lead.provider ||
          first.model !== lead.model || first.mode !== lead.mode || first.thinking !== lead.thinking))
        return finish("changed", the + " changed during the check. Check again.");
      // The other checks run too: a turn alone can be waited for.
      turn = lead.status === "running";
      if (place === "home") {
        // The daemon can also list a mirror. Match the exact live record, without agentIndex (which writes a cache).
        const name = lead.id + ".json";
        const files = d.liveAgentFiles.run({ input: { start: name, end: ".json" } }).filter(f => f.endsWith("/" + name));
        const file = files.length === 1 ? files[0] : undefined;
        const record = file && JSON.parse(read(file));
        if (!record || record.id !== lead.id || record.workspaceId !== lead.workspaceId || record.archivedAt != null || !(record.lastStatus === "idle" || (turn && record.lastStatus === "running")) || record.provider !== lead.provider ||
            record.labels?.role !== role || record.labels.project !== project || record.labels.mission !== slug || record.labels.gen !== lead.labels.gen)
          return finish("record");
      }
      if (!lead.provider || !profile.safeParse(lead.provider).success) return finish("source");
      from = lead.provider;
      if (from === requested) return finish("same");
      if (!turn && (d.idleSays.run({ input: lead }) || (first && d.idleSays.run({ input: first })) || lead.busy !== false) ||
          lead.asks?.length || await p.moveQueueClear?.(lead.id) !== true)
        return finish("busy", "Wait for the " + role + " to be idle with no permissions or messages waiting.");
      const agents = await p.moveAgents(), after = agents.filter(same), then = after[0];
      // in a turn its times and its use change at each look
      const [was, is] = (turn && then ? [lead, then] : []).map(a => [a.id, a.workspaceId, a.provider, a.model, a.mode, a.thinking, a.labels, a.createdAt, a.asks?.length ?? 0]);
      if (after.length !== 1 || !then || !(turn ? isDeepStrictEqual(was, is) : isDeepStrictEqual(lead, then)))
        return finish("changed", the + " changed during the check. Check again.");
      if (role === "doer") {
        const { its, no } = await position(agents);
        if (its?.id !== lead.id || its.at !== place || no !== "") return finish("changed", the + " changed during the check. Check again.");
      }
      checks.push({ code: "agent", ok: true, message: place !== "home" ? the + " is idle on its linked machine." : the + " is idle on this machine." });
      const target = lastReading?.target ?? await p.moveProfiles(from, requested);
      if (!target) return finish("profile");
      to = requested;
      if (!target.family || !target.separate) return finish("tool");
      if (!target.enabled) return finish("disabled");
      const now = clock.currentTimeMillis(), fresh = (at: number) => at <= now && now - at < PROBE_OUT_MS;
      const recent = (at: string) => fresh(Date.parse(at));
      // Rotation checks the model’s limits. It does not need a prior session on the new account.
      const model = modelNow(lead);
      const usage = agents.find(a => a.provider === to && model && a.usedModel === model &&
        recent(a.lastUserMessageAt ?? "") && recent(a.updatedAt ?? ""));
      checks.push({ code: "model", ok: true, message: usage ? "This model ran on that account a short time ago."
        : "No recent session shows this model on that account yet." });

      const accounts = book.safeParse(JSON.parse(read(bookFile ?? c.home + "/.local/share/mission/account-book.json"))).data;
      const matches = accounts?.home === here ? accounts.servers.filter(row => row.server === server) : [];
      const local = matches.length === 1 ? matches[0] : undefined;
      if (!local || !(recent(local.at) || (agreed && Date.parse(local.at) <= now && now - Date.parse(local.at) < LIST_MS))) return finish("accounts");
      const row = (id: string) => {
        const found = local.list.filter(entry => entry.place.provider === id);
        return found.length === 1 ? found[0] : undefined;
      };
      const old = login.safeParse(row(from)).data, next = login.safeParse(row(to)).data, listed = agreed ? undefined : signed.safeParse(row(to)).data;
      if (!old || !next || !(agreed ? agreed.logins[0] === old.key && agreed.logins[1] === next.key : listed) || old.key === next.key ||
          [old, next].some(x => x.place.server !== server || x.harness !== target.family))
        return finish("login");
      if (listed && (!recent(listed.place.signedAt) || !recent(listed.room.at) || listed.room.windows.some(w => w.resetsAt && !(Date.parse(w.resetsAt) > now))))
        return finish("room_old");
      const last = probes.safeParse(JSON.parse(read(dir + "/" + PROBE_FILE))).data;
      // Rotation keys the book by server ID. The host on a probe is a display name.
      const proofs = last?.[place]?.shown.filter(x => x.id === to);
      const probe = proofs?.length === 1 ? proofs[0] : undefined;
      if (!probe?.ok || !fresh(probe.at)) return finish("probe");
      const kept = memory.safeParse(JSON.parse(read(dir + "/" + MEMORY_FILE))).data;
      if (!kept) return finish("controller");
      // The 6 hours of the keepers are not for a person. A switch that a keeper asked for a moment ago may not be in the queue yet.
      const lastAsk = kept.asks.find(([id]) => id === slot)?.[1].findLast(x => x.by !== "person" && now - x.at < START_MS);
      if (lastAsk) {
        const until = new Date(Math.min(now, lastAsk.at) + START_MS).toISOString();
        return finish("pending", "Mission asked to move this " + role + " a moment ago. Check again at " + until.slice(11, 16) + " UTC.", { until });
      }
      if (kept.refused?.some(([id]) => id === place + "\n" + to) ||
          agents.some(a => a.provider === to && REFUSED.test(a.lastError ?? "") && Date.parse(a.updatedAt ?? "") > probe.at))
        return finish("refused");
      const limits = d.turnLimits.run({ input: { agents, now } });
      for (const [host, list] of kept.outs) if (host === place) for (const [id, x] of list) limits.push({ id, until: x.until });
      for (const x of kept.models ?? []) if (x.host === place) limits.push(x);
      // The saved window names are display labels. Count every one, including a model-specific window.
      let reading: PortUsage[] | null = null, windows = listed ? [{ left: listed.room.left, resetsAt: "" }, ...listed.room.windows].map(w => ({ id: "all", usedPct: 100 - w.left, resetsAt: w.resetsAt })) : [];
      if (agreed) {
        const seen = lastReading ? lastReading.seen : await p.moveReading?.(to, target.family), when = clock.currentTimeMillis(), age = when - Date.parse(seen?.at ?? "");
        // somebody signed the profile into another login since the list was made
        if (seen && seen.key !== agreed.logins[1]) return finish("login");
        const shown = seen?.windows ?? [];
        windows = shown.map(w => ({ id: "all", usedPct: w.usedPct ?? 100, resetsAt: w.resetsAt }));
        // No answer about the room is no refusal of the account: the controller looks again. One window without a number counts as none
        // (seen live: the five hours read and the week did not, at 98 %).
        if (!shown.length || shown.some(w => w.usedPct === null) || !(age >= 0 && age < PROBE_OUT_MS) || windows.some(w => w.resetsAt && !(Date.parse(w.resetsAt) > when))) return finish("read", NO_ANSWER);
        const stamp = when - age;
        proof = { files, home: here, family: target.family, agent: lead,
          since: Math.max(stamp, probe.at, Date.parse(local.at)),
          until: Math.min(stamp + PROBE_OUT_MS, probe.at + PROBE_OUT_MS, Date.parse(local.at) + LIST_MS,
            ...windows.filter(w => w.resetsAt).map(w => Date.parse(w.resetsAt))) };
        reading = [{ id: to, status: "available", error: "", at: when - age, windows: shown }];
      }
      // a window that the controller read full holds until its reset, when this reading says nothing newer of it
      limits.push(...d.fullOuts.run({ input: { host: place, now: clock.currentTimeMillis(), usage: reading } }));
      const switchAt = c.rotation?.switchAt ?? 95;
      const [result] = d.roomsAt.run({ input: { now, ids: [to], switchAt, limits, model,
        usage: [{ id: to, status: "available", error: "", windows }] } });
      if (!result || result.out || result.room === null) return finish("room");
      at = { mission, part, from, to, logins: [old.key, next.key], server, place, agentId: lead.id, born: lead.createdAt, gen: lead.labels.gen ?? "", workspace: lead.workspaceId ?? "",
        model: lead.model ?? null, mode: lead.mode ?? null, thinking: lead.thinking ?? null, last: lastId };
      return finish("account", the + " can move to " + to + " now, with " + Math.floor(result.room) + "% left. This holds only for this moment: the move itself looks again.", { ok: true });
    } catch (e) { return e instanceof Unreadable ? finish("unreadable", e.message) : finish("read", NO_ANSWER); }
  },
});

export const moveReview = operation({
  label: "move.review",
  depends: { moveDecision, paseo: paseo.required },
  run: (d, { input }: Operation.Ctx<Question>): Promise<Review> => d.moveDecision.run({ input: { ...input, open: () => d.paseo.get().open() } }),
});

/** A tap waits so long for the mission's lock, and has its answer after so long: the app ends the command after 12 s. */
const LOCK_S = 3, ANSWER_MS = 9_000;

export const cmdMove = operation({
  label: "cmd.move",
  depends: { cfg, host: host.required, caller: caller.controller, moveReview },
  run: async (d, { input: { argv, bookFile }, clock }: Operation.Ctx<{ argv: string[]; bookFile?: string }>): Promise<number> => {
    const h = d.host.get(), dir = d.cfg.ledgerDir, who = d.caller.get();
    const refuse = (line: string) => { h.err(line + "\n"); return 2; };
    const w = moveWords(argv);
    if ("no" in w) return refuse(w.no);
    // The app calls as a person (MISSION_HUMAN=1). A lead, a doer, a sender, a tool, a host's command and a script do not move an account.
    if (who.tty === false || who.agentId || who.remote || who.sender || who.tool || who.farDoer) return refuse(ONLY_A_PERSON);
    if (w.kind === "check") {
      const since = new Date(clock.currentTimeMillis()).toISOString(), r = await d.moveReview.run({ input: { mission: w.mission, part: w.part, to: w.to, bookFile } });
      if (w.json) h.say(JSON.stringify({ version: 1, mission: w.mission, part: w.part, agentId: r.agentId, from: r.from, to: r.to, checks: r.checks, stays: r.stays, canMove: r.canMove, canWait: r.canWait, requestId: r.requestId, until: r.until, checkId: r.checkId, since }));
      else if (!r.canMove) h.say(r.checks.at(-1)?.message ?? "");
      else {
        for (const row of r.checks) h.say(row.message);
        h.say("The chat stays. The new session gets the end of the conversation. " + WHY);
      }
      return 0;
    }
    const say = (a: Answer) => { h.say(w.json ? JSON.stringify(a) : a.reason.message); return 0; }, now = () => clock.currentTimeMillis();
    const find = (id: string): Saved | "unreadable" | null => { const n = requestFile(id); try { return readRequest(h.exists(dir + "/" + n) ? h.read(dir + "/" + n, true) : null, n); } catch { return "unreadable"; } };
    // one that is there and does not read may be open: it is never taken for none, and never written over
    const told = (id: string, s: Saved | "unreadable") => say(s === "unreadable" ? bare({ mission: w.mission, state: "unknown", code: s, message: unreadable(id), open: id }, now()) : answerOf(s, now()));
    if (w.kind === "status") {
      const s = find(w.request);
      return s === "unreadable" || s?.mission === w.mission ? told(w.request, s) : say(bare({ mission: w.mission, state: "unknown", code: "no_request" }, now()));
    }
    const id = requestIdOf(w.checkId), began = now(), late = () => now() - began >= ANSWER_MS;
    const no = (code: string, more: { from?: string; message?: string; open?: string } = {}) => say(bare({ mission: w.mission, part: w.part, to: w.to, state: "refused", code, ...more }, now()));
    // a second tap has the first one's answer; an id that only begins the same is another agreement
    const again = (s: Saved | "unreadable") => (s === "unreadable" || (s.checkId === w.checkId && s.mission === w.mission && s.part === w.part && s.to === w.to) ? told(id, s) : no("check"));
    const had = find(id);
    if (had) return again(had);
    const [project = "", slug = ""] = w.mission.split("/");
    if (!h.isDir(dir + "/" + project)) return no("mission", { message: "The mission could not be found." });
    const free = await h.flock(`${dir}/${project}/.${slug}.lock`, LOCK_S);
    if (free === "busy") return no("busy");
    try {
      // the first of two taps may have saved it while this one waited
      const theirs = find(id);
      if (theirs) return again(theirs);
      let ring: ReturnType<typeof setTimeout> | undefined;
      const r = await Promise.race([d.moveReview.run({ input: { mission: w.mission, part: w.part, to: w.to, bookFile } }), new Promise<null>(done => { ring = setTimeout(done, ANSWER_MS - (now() - began), null); })]);
      clearTimeout(ring);
      if (!r || late()) return no("busy");
      const why = r.checks.at(-1);
      if (r.requestId) return no("other", { from: r.from, open: r.requestId });
      if (!r.at || !(r.canMove || r.canWait)) return no(why?.code ?? "read", { from: r.from, message: why?.message });
      if (r.checkId !== w.checkId) return no("check", { from: r.from });
      const stamp = new Date(now()).toISOString();
      const s: Saved = { version: 1, requestId: id, checkId: w.checkId, ...r.at, state: "pending", code: r.canWait ? "turn" : "queued", revision: 1, at: stamp, since: stamp, looked: stamp, asked: "account-" + id };
      const mine = h.once?.(dir + "/" + requestFile(id), requestText(s)) ?? false, kept = mine ? s : find(id);
      return kept ? again(kept) : no("busy");
    } finally { await free(); }
  },
});
