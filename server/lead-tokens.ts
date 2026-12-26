// The tokens of leads on other hosts (server/lead-mcp.ts serves them; the CLI reads them to know such a lead and where
// its checks run). A small module of its own, so a command that only reads the file loads no server.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { PaseoPort } from "./core/port.ts";
import type { RemoteCheckout } from "mission-core/types.ts";

/** A mission as a lead names it: <project>/<slug>, no path in it. */
export const MISSION = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/;

/** A sender's name, as `mission sender <host> <name>` takes it: its agent id is sender-<name>. */
export const SENDER = /^[a-z0-9-]{1,40}$/;

/** What a token names. name: the host's name in the config, for the ledger lines (else the start of its serverId). at:
 *  when it was made. kind "sender": a plain process on that host (a timer script, not a lead) that only sends to the
 *  missions of to; its mission is "", so no read of a mission's lead finds it. A file with no kind names a lead. */
export interface Lead { plugin?: string; mission: string; agentId: string; serverId: string; name?: string; at: string; kind?: "sender"; to?: string[]; checkout?: RemoteCheckout;
  /** a parked one whose start lost its answer: when. Its host may still make it */
  launched?: string;
  /** a parked one that a retire archived, but whose doers it could not archive, or not see: when. None: the lead itself may
   *  still run (an entry of an older build has none) */
  archived?: string;
  /** The crew known before a retire cleared its places. Left-behind agents cannot rejoin on reconnect. */
  crew?: string[]; leftBehind?: boolean }
export interface Tokens {
  /** a new token for this lead: it is given once; the file keeps only its hash. taken: the agent ids of this machine;
   *  an id among them, or one with the same first 7 signs (a ledger line names paseo-<id7>), is refused */
  mint(lead: Omit<Lead, "at" | "checkout">, opts?: { now?: Date; taken?: string[] }): string;
  find(token: string): Lead | null;
  /** Set the plugin only for the lead being launched, or clear it on fallback. */
  setPlugin(token: string, plugin?: string): void;
  setCheckout(token: string, checkout: RemoteCheckout): void;
  /** a lead that matches has a token (the command line takes a remote caller only then) */
  has(match: (l: Lead) => boolean): Lead | null;
  /** the tokens of the leads that match go; gives how many */
  revoke(match: (l: Lead) => boolean): number;
  /** a lead whose token went but that a retire could not archive (its host did not answer): kept, with no token, until a
   *  retire archives it (Host parkedOf) */
  park(lead: Omit<Lead, "at">, opts?: { now?: Date }): void;
  parked(match: (l: Lead) => boolean): Lead[];
  unpark(agentId: string): void;
  leaveBehind(mission: string, agentId: string, serverId: string): void;
  leftBehind(): Set<string>;
  /** a migrate's cutover: the tokens of the leads that match stop working (find and has skip them), but they are kept, so
   *  release gives the same tokens back if the new host does not start; gives how many */
  hold(match: (l: Lead) => boolean): number;
  /** the held tokens that match work again (a failed migrate); gives how many */
  release(match: (l: Lead) => boolean): number;
  /** the held tokens that match go for good (the migrate went through, or cannot go back); gives how many */
  drop(match: (l: Lead) => boolean): number;
  /** a held token: home answers it "held", not "taken back", so the host's command keeps its file */
  isHeld(token: string): boolean;
  held(match: (l: Lead) => boolean): Lead[];
}

/** Where the tokens of remote leads are kept: beside the ledgers, a file no project reads. */
export const leadTokensFile = (ledgerDir: string): string => `${ledgerDir}/.lead-tokens.json`;
/** The server core's farLeadOf over the tokens file of ledgerDir: the id of a mission's lead on another host, null for none. */
export const farLeadIdOf = (ledgerDir: string) => (mission: string): string | null => tokenStore(leadTokensFile(ledgerDir)).has((x) => x.mission === mission)?.agentId ?? null;

/** Even a valid birth record cannot restore an id that retire excluded. */
export const leftBehind = (ledgerDir: string, id: string): boolean => tokenStore(leadTokensFile(ledgerDir)).leftBehind().has(id);

/** An old lead can still be listed by its host, or mirrored at home. Both command cores and the
 * mediator read the same roster, excluding only the exact agent ids the human left behind. */
export function activeRoster(ledgerDir: string, port: PaseoPort): PaseoPort {
  const left = tokenStore(leadTokensFile(ledgerDir)).leftBehind();
  return left.size === 0 ? port : {
    ...port, agents: async (view) => (await port.agents(view)).filter((one) => !left.has(one.id)),
  };
}

/** A lead on another host as the commands name it. */
export const leadInfo = (l: Lead): { agentId: string; serverId: string; name: string; launched?: string; archived?: string; crew?: string[] } => ({ agentId: l.agentId, serverId: l.serverId, name: l.name || l.serverId.slice(0, 12), ...(l.launched ? { launched: l.launched } : {}), ...(l.archived ? { archived: l.archived } : {}), ...(l.crew ? { crew: l.crew } : {}) });
/** The leads of a mission on other hosts, as farLines takes them: the one of its token, else one a migrate holds; and
 *  the parked ones. A tokens file that does not read throws: it is never "no leads". */
export function farLeads(ledgerDir: string, mission: string): { far: ReturnType<typeof leadInfo> | null; parked: ReturnType<typeof leadInfo>[] } {
  const t = tokenStore(leadTokensFile(ledgerDir)), mine = (l: Lead): boolean => l.mission === mission, far = t.has(mine) ?? t.held(mine)[0];
  return { far: far ? leadInfo(far) : null, parked: t.parked(mine).map(leadInfo) };
}

/** a parked entry as park writes it; a hand-edited one that is not is left out */
const isLead = (x: unknown): x is Lead => x !== null && typeof x === "object" && "mission" in x && typeof x.mission === "string"
  && "agentId" in x && typeof x.agentId === "string" && "serverId" in x && typeof x.serverId === "string";

const hash = (token: string): string => createHash("sha256").update(token).digest("hex");

/** The tokens of remote leads, in a file of this machine (mode 0600), by the hash of each token, as a server keeps the
 *  hash of an API token and never the token. */
export function tokenStore(file: string): Tokens {
  /** the file: none is no leads; one that cannot be read is an error, never "no leads" (a lead there would then count as
   *  none, and its checks would run here) */
  const load = (): { leads: Record<string, Lead>; parked: Lead[]; held: Record<string, Lead> } => {
    let text: string;
    try { text = readFileSync(file, "utf8"); } catch (e) {
      if (e instanceof Error && "code" in e && e.code === "ENOENT") return { leads: {}, parked: [], held: {} };
      throw new Error(`the lead tokens file ${file} cannot be read: ${e instanceof Error ? e.message : String(e)}`);
    }
    let v: unknown;
    try { v = JSON.parse(text); } catch { throw new Error(`the lead tokens file ${file} is not JSON: fix it, or remove it (each lead on another host then needs a new start)`); }
    const leads = v !== null && typeof v === "object" && "leads" in v ? v.leads : null;
    const parked = v !== null && typeof v === "object" && "parked" in v && Array.isArray(v.parked) ? v.parked.filter(isLead) : [];
    if (leads === null || typeof leads !== "object" || Array.isArray(leads)) throw new Error(`the lead tokens file ${file} has no leads: fix it, or remove it`);
    const h0 = v !== null && typeof v === "object" && "held" in v ? v.held : null;
    const held: Record<string, Lead> = {};
    if (h0 !== null && typeof h0 === "object" && !Array.isArray(h0)) for (const [k, x] of Object.entries(h0)) if (isLead(x)) held[k] = x;
    return { leads: leads as Record<string, Lead>, parked: parked as Lead[], held };
  };
  const read = (): Record<string, Lead> => load().leads;
  /** one change of the file at a time, across processes: a folder is the lock; one older than a minute was left behind */
  const locked = <T>(f: () => T): T => {
    const d = `${file}.lock`;
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    for (let i = 0; ; i++) {
      try { mkdirSync(d); break; } catch {
        try { if (Date.now() - statSync(d).mtimeMs > 60_000) { rmdirSync(d); continue; } } catch { continue; }
        if (i > 200) throw new Error(`the token file is locked: ${d}`);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
    try { return f(); } finally { try { rmdirSync(d); } catch { /* gone */ } }
  };
  const save = (leads: Record<string, Lead>, parked: Lead[] = load().parked, held: Record<string, Lead> = load().held): void => {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ version: 1, leads, ...(parked.length > 0 ? { parked } : {}), ...(Object.keys(held).length > 0 ? { held } : {}) }, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  };
  return {
    mint: (lead, opts = {}) => {
      const sender = lead.kind === "sender";
      if (sender) {
        if (!lead.agentId.startsWith("sender-") || !SENDER.test(lead.agentId.slice(7)) || lead.serverId === "") throw new Error("a sender token needs an agent id sender-<name> (a-z, 0-9, -, at most 40) and a host");
        if (!lead.to || lead.to.length === 0 || !lead.to.every((m) => MISSION.test(m))) throw new Error("a sender token needs the missions it sends to, each <project>/<slug>");
      } else if (!MISSION.test(lead.mission) || lead.agentId === "" || lead.serverId === "") throw new Error("a lead token needs a mission <project>/<slug>, an agent id and a host");
      const clash = (opts.taken ?? []).find((id) => id.slice(0, 7) === lead.agentId.slice(0, 7));
      if (clash !== undefined) throw new Error(`the agent id ${lead.agentId} is, or reads in a ledger as, an agent of this machine (${clash.slice(0, 7)})`);
      const token = randomBytes(32).toString("base64url");
      locked(() => {
        const leads = read();
        leads[hash(token)] = { mission: sender ? "" : lead.mission, agentId: lead.agentId, serverId: lead.serverId, ...(lead.name ? { name: lead.name } : {}), ...(!sender && lead.plugin ? { plugin: lead.plugin } : {}), at: (opts.now ?? new Date()).toISOString(), ...(sender ? { kind: "sender" as const, to: [...new Set(lead.to)] } : {}) };
        save(leads);
      });
      return token;
    },
    find: (token) => (token === "" ? null : read()[hash(token)] ?? null),
    setCheckout: (token, checkout) => locked(() => {
      const leads = read(), lead = leads[hash(token)];
      if (!lead || lead.kind === "sender") throw new Error("mission: no active lead for this checkout");
      lead.checkout = checkout;
      save(leads);
    }),
    setPlugin: (token, plugin) => locked(() => {
      const leads = read(), lead = leads[hash(token)];
      if (!lead || lead.kind === "sender") throw new Error("mission: no active lead for this link");
      if (plugin) lead.plugin = plugin;
      else delete lead.plugin;
      save(leads);
    }),
    has: (match) => Object.values(read()).find(match) ?? null,
    revoke: (match) => locked(() => {
      const leads = read();
      let n = 0;
      for (const [k, l] of Object.entries(leads)) if (match(l)) { delete leads[k]; n++; }
      if (n > 0) save(leads);
      return n;
    }),
    park: (lead, opts = {}) => locked(() => {
      const { leads, parked } = load();
      // a retire parks by the token, which does not say when a start of that lead lost its answer: the entry does
      const crew = lead.crew ?? parked.find((x) => x.agentId === lead.agentId)?.crew;
      const launched = lead.launched ?? parked.find((x) => x.agentId === lead.agentId)?.launched, archived = lead.archived;
      save(leads, [...parked.filter((x) => x.agentId !== lead.agentId), { mission: lead.mission, agentId: lead.agentId, serverId: lead.serverId, ...(lead.name ? { name: lead.name } : {}), ...(launched ? { launched } : {}), ...(archived ? { archived } : {}), ...(crew?.length ? { crew } : {}), at: (opts.now ?? new Date()).toISOString() }]);
    }),
    parked: (match) => load().parked.filter((x) => x.leftBehind !== true && match(x)),
    // One locked write turns the hold into a permanent exclusion. Older readers keep the hold.
    leaveBehind: (mission, agentId, serverId) => locked(() => {
      const { leads, parked } = load();
      const entry = parked.find((x) => x.agentId === agentId && x.mission === mission && x.serverId === serverId);
      if (!entry) throw new Error("the parked lead changed during retire");
      entry.leftBehind = true;
      save(leads, parked);
    }),
    leftBehind: () => new Set(load().parked.filter((x) => x.leftBehind === true).flatMap((x) => [x.agentId, ...(x.crew ?? [])])),

    unpark: (agentId) => locked(() => {
      const { leads, parked } = load();
      if (parked.some((x) => x.agentId === agentId)) save(leads, parked.filter((x) => x.agentId !== agentId));
    }),
    hold: (match) => locked(() => {
      const { leads, parked, held } = load();
      let n = 0;
      for (const [k, l] of Object.entries(leads)) if (l.kind !== "sender" && match(l)) { held[k] = l; delete leads[k]; n++; }
      if (n > 0) save(leads, parked, held);
      return n;
    }),
    release: (match) => locked(() => {
      const { leads, parked, held } = load();
      let n = 0;
      for (const [k, l] of Object.entries(held)) if (match(l)) { leads[k] = l; delete held[k]; n++; }
      if (n > 0) save(leads, parked, held);
      return n;
    }),
    drop: (match) => locked(() => {
      const { leads, parked, held } = load();
      let n = 0;
      for (const [k, l] of Object.entries(held)) if (match(l)) { delete held[k]; n++; }
      if (n > 0) save(leads, parked, held);
      return n;
    }),
    isHeld: (token) => token !== "" && load().held[hash(token)] !== undefined,
    held: (match) => Object.values(load().held).filter(match),
  };
}
