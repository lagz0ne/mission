// The controller looks at every daemon for the agents of its missions (mission/mediator-2, slice crew-see): who holds a place,
// and who works for a mission without one. What it saw goes to .<slug>.strays beside the ledger (shared/crew-see.ts), so
// mission status and mission road read a file and wait for no daemon. The lead hears of each such agent once: the message id
// is on disk before the message goes. It never stops an agent by itself; it ends only one that the lead closed while its host
// did not answer (mission doer close).
import { existsSync, readdirSync } from "node:fs";

import type { PaseoPort } from "mission-core/types.ts";
import { crewBook, leadsIn, noAgent, older, ownKey, placeOf, REST, reviewerPlace } from "../shared/crew.ts";
import { AGAIN_MS, type Held, holdersOf, nothingSeen, type Row, sameSeen, type Seen, seenBook, seenNow, type Sight, sightOf, strayNotice } from "../shared/crew-see.ts";
import { pageIds } from "../shared/doer-slots.ts";
import { firstDoer } from "../shared/first-doer.ts";
import type { Config } from "./core/config.ts";
import { worktreeOf } from "./core/ctx.ts";
import { launchStore } from "./core/launch-store.ts";
import { tryFlock } from "./core/lock.ts";
import { pageText } from "./core/pair.ts";
import { leadTokensFile, tokenStore } from "./lead-tokens.ts";
import { doerCredentials } from "./remote-doer.ts";

type Route = { name: string; id?: string; port: PaseoPort } | { name: string; error: string };
export interface KeepCrew {
  /** the config, read at each look */
  cfg: () => Config;
  /** Mission's daemon ("home") and each online host linked to it, for one look (server/lead-mcp.ts). names: the name of each
   *  linked host by its serverId, also of one that is offline */
  ports: () => Promise<{ listed?: boolean; names?: Record<string, string>; ports: Route[]; close: () => Promise<void> }>;
  say?: (line: string) => void;
  now?: () => number;
  /** 0: no clock of its own (the tests) */
  everyMs?: number;
  /** how long one call of a daemon may take before it counts as no answer */
  readMs?: number;
}
export const CREW_MS = 60_000;
const READ_MS = 20_000, CLOSE_MS = 3_000;
interface Work { key: string; p: string; s: string }
/** The daemons that answered, by host ("" for Mission's own), and what they list. mute: those that let a list wait to its end: they
 *  are asked nothing more in this look. slow: those that let a call about one agent wait (a send, say). That says nothing of the daemon,
 *  so they are left alone for the rest of this mission only. So a host holds a mission's lock for one wait, not for one with each call,
 *  and a look takes at most one wait for the lists and one for each mission and host that hangs in it. */
interface Net { at: Map<string, PaseoPort>; rows: Row[]; names: Record<string, string>; mute: Set<string>; slow: Set<string> }
class Late extends Error { constructor() { super("no answer in time"); } }
const words = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 300);
const inTime = async <T>(work: Promise<T>, ms: number): Promise<T> => {
  let late: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([work, new Promise<never>((_, no) => { late = setTimeout(() => no(new Late()), ms); })]); } finally { clearTimeout(late); }
};

/** Starts the keeper. look: one look now. close: no look starts after it; it waits a little for the last. */
export function keepCrew(o: KeepCrew): { look: () => Promise<void>; close: () => Promise<void> } {
  const now = o.now ?? Date.now, iso = (): string => new Date(now()).toISOString(), said = new Map<string, string>();
  // the same line about the same thing is said once
  const say = (of: string, line: string): void => { if (said.get(of) !== line) { said.set(of, line); if (line !== "") o.say?.("crew: " + line); } };
  let busy: Promise<void> | null = null, closed = false;
  const ask = async <T>(net: Net, host: string, call: () => Promise<T>, after = net.slow): Promise<T> => {
    if (net.mute.has(host) || net.slow.has(host)) throw new Late();
    try { return await inTime(call(), o.readMs ?? READ_MS); } catch (e) { if (e instanceof Late) after.add(host); throw e; }
  };
  const read = (net: Net, port: PaseoPort, host: string): Promise<Row[]> => ask(net, host, () => port.agents("all"), net.mute).then((all) => all.map((a) => ({ ...a, host })));

  /** A mission with a ledger here. A label is an agent's own word: it names no other file. */
  const workOf = (c: Config, key: string): Work | undefined => {
    const m = /^([A-Za-z0-9_][\w.-]*)\/([A-Za-z0-9_][\w.-]*)$/.exec(key), p = m?.[1] ?? "", s = m?.[2] ?? "";
    return m && s !== "reporter" && Object.hasOwn(c.projects, p) && existsSync(`${c.ledgerDir}/${p}/${s}.jsonl`) ? { key, p, s } : undefined;
  };
  const files = (c: Config): string[] => Object.keys(c.projects).flatMap((p) => { try { return readdirSync(`${c.ledgerDir}/${p}`).flatMap((f) => { const s = /^\.(.+)\.(?:crew|reviewer|strays)$/.exec(f)?.[1]; return s ? [`${p}/${s}`] : []; }); } catch { return []; } });
  const refuse = (line: string): never => { throw new Error(line); };
  const seenOf = (c: Config, w: Work) => seenBook(launchStore, c.ledgerDir, w);

  /** What the mission's own records say of its places now. It throws when one does not read: that mission is not judged. */
  function heldOf(c: Config, w: Work, rows: readonly Row[]): Held {
    const places = crewBook(launchStore, c.ledgerDir, w, refuse).look(), hd = worktreeOf({ cfg: c }, w).dir || c.projects[w.p]!;
    const making = (firstDoer(launchStore, c.ledgerDir, w, refuse).read()?.attempts ?? []).filter((a) => a.end === null).map((a) => a.agentId);
    const reviewer = reviewerPlace(crewBook(launchStore, c.ledgerDir, w, refuse, "reviewer").look(), rows, w.key);
    return { places: typeof places === "string" ? null : places, reviewer, named: pageIds(pageText({ hd, s: w.s })), also: [...doerCredentials(c.ledgerDir).assignments(w.key).map((b) => b.agentId), ...making], leads: [...new Set([...leadsIn(rows, w.key), ...farLeads(c, w).map((b) => b.agentId)])] };
  }
  function farLeads(c: Config, w: Work): { agentId: string; serverId: string }[] {
    const far: { agentId: string; serverId: string }[] = [];
    tokenStore(leadTokensFile(c.ledgerDir)).has((b) => { if (b.mission === w.key) far.push(b); return false; });
    return far;
  }
  /** The one lead of the mission: the one a token names on its host, else the one here. None while it moves, or when two are listed. */
  function leadOf(c: Config, w: Work, rows: readonly Row[]): Row | undefined {
    const far = farLeads(c, w), many = (ids: readonly string[]): void => say("leads of " + w.key, ids.length < 2 ? "" : `${w.key} has ${ids.length} leads (${ids.map((i) => i.slice(0, 7)).join(", ")}): nobody hears of its agents with no place until one is left`);
    if (far.length > 1) { many(far.map((b) => b.agentId)); return undefined; }
    if (tokenStore(leadTokensFile(c.ledgerDir)).held((b) => b.mission === w.key).length > 0) return undefined;
    if (far[0]) { many([]); return rows.find((a) => a.id === far[0]!.agentId && a.host === far[0]!.serverId); }
    const ids = leadsIn(rows, w.key), all = rows.filter((a) => a.host === "" && ids.includes(a.id)), live = all.filter((a) => a.status !== "closed");
    const some = live.length > 0 ? live : all;
    many(some.map((a) => a.id));
    return some.length === 1 ? some[0] : undefined;
  }

  /** The strays the lead closed while their host did not answer: ended now that it does. */
  async function ends(w: Work, x: Seen, net: Net): Promise<Seen> {
    for (const s of x.strays) {
      const port = s.end ? net.at.get(s.host) : undefined;
      if (!port || !net.rows.some((a) => a.id === s.id)) continue;
      try {
        if (s.state !== "closed" && port.cancelAgent) await ask(net, s.host, () => port.cancelAgent!(s.id)).catch(async (e) => {
          // at rest and not loaded: no turn to end, and the archive takes it
          const row = noAgent(e) ? (await read(net, port, s.host)).find((a) => a.id === s.id) : undefined;
          if (!row || !REST.includes(row.status)) throw e;
        });
        await ask(net, s.host, () => port.archiveAgent(s.id));
        await ask(net, s.host, () => port.updateAgent(s.id, { labels: { role: "retired" } })).catch(() => undefined);
        say(s.id, `${w.key}: ${s.id.slice(0, 7)} is closed, as asked at ${s.end!.at}: ${s.end!.why}`);
        x = { ...x, strays: x.strays.filter((y) => y.id !== s.id) };
      } catch (e) { say(s.id, `${w.key}: ${s.id.slice(0, 7)} was not closed: ${words(e)}`); }
    }
    return x;
  }

  /** Tells the lead of the strays it did not hear of: one message, with an id that is saved before it goes. */
  async function tell(c: Config, w: Work, x: Seen, net: Net): Promise<void> {
    const book = seenOf(c, w), fresh = x.strays.filter((s) => !s.told && !s.end && s.state !== "closed").map((s) => s.id);
    const lead = leadOf(c, w, net.rows), port = lead && net.at.get(lead.host), again = x.note !== null;
    if (!lead || !port || (!again && fresh.length === 0)) return;
    const note = x.note ?? { id: crypto.randomUUID(), at: iso(), ids: fresh };
    if (!again) book.save({ ...x, note });
    if (!(again && port.messageSeen && await ask(net, lead.host, () => port.messageSeen!(lead.id, note.id, note.at)).catch(() => false)) && x.strays.some((s) => note.ids.includes(s.id))) {
      const got = await ask(net, lead.host, () => port.send(lead.id, strayNotice(w.key, x, note.ids), { steer: false, from: "", messageId: note.id }));
      if (got?.deliveryStatus === "rejected" || got?.deliveryStatus === "failed") throw new Error(`the lead's daemon did not take the word on ${note.ids.length} agents with no place (${got.deliveryStatus})`);
      say(note.id, `the lead of ${w.key} (${lead.id.slice(0, 7)}) knows of ${note.ids.map((i) => i.slice(0, 7)).join(", ")}, with no place`);
    }
    book.save({ ...x, note: null, strays: x.strays.map((s) => (note.ids.includes(s.id) ? { ...s, told: true } : s)) });
  }

  /** One mission, under its lock: what its records say is read again there, and so is an agent nobody saw before. */
  async function step(c: Config, w: Work, net: Net, held: ReadonlyMap<string, Held>, before: ReadonlyMap<string, string>): Promise<void> {
    const free = await tryFlock(`${c.ledgerDir}/${w.p}/.${w.s}.lock`, 0);
    // a command works on the mission now: the next look sees what it left
    if (free === "busy") return;
    net.slow.clear();
    try {
      const book = seenOf(c, w), was = book.read(), places = crewBook(launchStore, c.ledgerDir, w, refuse);
      let mine = heldOf(c, w, net.rows);
      const look = (): Sight => sightOf(net.rows, new Map([...held, [w.key, mine]]), before).get(w.key)!;
      let sight = look();
      const hosts = [...new Set(sight.strays.filter(({ row }) => !was?.strays.some((s) => s.id === row.id)).map(({ row }) => row.host))];
      if (hosts.length > 0) {
        // the list is older than the lock: a doer stopped since is no stray
        const fresh = (await Promise.all(hosts.map((h) => read(net, net.at.get(h)!, h)))).flat();
        net.rows = [...net.rows.filter((a) => !hosts.includes(a.host)), ...fresh];
        mine = heldOf(c, w, net.rows);
        sight = look();
      }
      // the doers an older command started have their place from now on, as after a start (shared/crew.ts older)
      const lead = leadOf(c, w, net.rows);
      if (mine.places !== null && lead) {
        const all = older(mine.places, lead.host, holdersOf(net.rows.filter((a) => a.host === lead.host), w.key, mine), w.key, mine.leads);
        if (all !== mine.places) mine = { ...mine, places: places.save(all) };
      }
      const lost = [...new Set([...[...mine.places ?? [], ...mine.reviewer].map((p) => p.serverId), ...[...was?.strays ?? [], ...was?.doers ?? [], ...was?.reviewer ?? [], ...was?.chats ?? []].map((x) => x.host)])].filter((h) => !net.at.has(h));
      let x = await ends(w, seenNow(was, sight, Object.fromEntries(Object.entries(net.names).filter(([h]) => lost.includes(h) || [...sight.doers, ...sight.reviewer, ...sight.strays.map((s) => s.row), ...sight.chats].some((a) => a.host === h))), lost, iso()), net);
      // a word on agents that are all gone since is of no use
      if (!x.strays.some((s) => x.note?.ids.includes(s.id))) x = { ...x, note: null };
      if (nothingSeen(x, mine.places, mine.reviewer)) return book.drop();
      if (!was || !sameSeen(was, x) || !(now() - Date.parse(was.at) < AGAIN_MS)) book.save(x);
      await tell(c, w, x, net);
    } finally { await free(); }
  }

  async function lookOnce(): Promise<void> {
    const c = o.cfg();
    if (!existsSync(c.ledgerDir)) return;
    const { ports, close, listed, names } = await o.ports();
    try {
      // with no list of the hosts, one that is not here now would read as lost
      if (listed === false) return say("net", "the list of linked hosts did not come: no look now");
      const net: Net = { at: new Map(), rows: [], names: { ...names }, mute: new Set(), slow: new Set() };
      await Promise.all(ports.map(async (r) => {
        if (!("port" in r) || !r.id) return;
        const host = r.id === "home" ? "" : r.id;
        try { net.rows.push(...await read(net, r.port, host)); net.at.set(host, r.port); if (host !== "") net.names[host] = r.name; } catch (e) { say("host " + r.name, `${r.name} does not say what runs there: ${words(e)}`); }
      }));
      if (!net.at.has("")) return say("net", "Mission's daemon does not say what runs: no look now");
      say("net", "");
      const works = [...new Set([...net.rows.map(ownKey), ...files(c)])].flatMap((k) => workOf(c, k) ?? []), held = new Map<string, Held>(), before = new Map<string, string>();
      for (const w of works) {
        for (const s of seenOf(c, w).read()?.strays ?? []) before.set(s.id, w.key);
        try { held.set(w.key, heldOf(c, w, net.rows)); say(w.key, ""); } catch (e) { say(w.key, `${w.key} is not judged: ${words(e)}`); }
      }
      const sight = sightOf(net.rows, held, before);
      for (const w of works) {
        const mine = held.get(w.key), at = sight.get(w.key), book = seenOf(c, w);
        // a doer of an older command, beside the file, still has to get its place
        const all = mine?.places ?? null, unplaced = all !== null && at?.doers.some((a) => !placeOf(all, a.id) && !mine?.also.includes(a.id));
        if (!mine || !at || (!unplaced && nothingSeen(seenNow(null, at, {}, [...mine.places ?? [], ...mine.reviewer].map((p) => p.serverId).filter((h) => !net.at.has(h)), iso()), mine.places, mine.reviewer) && launchStore.read(book.file) === null)) continue;
        try { await step(c, w, net, held, before); say("step " + w.key, ""); } catch (e) { say("step " + w.key, `${w.key}: ${words(e)}`); }
      }
    } finally { await close().catch(() => {}); }
  }
  const start = (): Promise<void> => (busy ??= lookOnce().catch((e) => say("look", words(e))).finally(() => { busy = null; }));
  const every = o.everyMs ?? CREW_MS, timer: any = every > 0 ? setInterval(() => { if (!closed) void start(); }, every) : undefined;
  timer?.unref?.();
  return { look: start, close: async () => { closed = true; clearInterval(timer); if (busy) await Promise.race([busy, new Promise<void>((done) => { setTimeout(done, CLOSE_MS); })]); } };
}
