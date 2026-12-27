// One host list (docs/research/controller.md part 2): the hosts are the ones Paseo links to Mission's daemon, each named
// by its Paseo label (or serverId). The config keeps only what Paseo cannot know: each project's clone on that host,
// and, if the default is taken there, the lead port. An old ssh word in an entry is left out: every host goes through
// Paseo's link (b-drop-ssh). Machine facts: in the config file and Paseo, never in the repo.
import { readFileSync } from "node:fs";

/** The port the broker on a host takes for its leads when the config names none (the leads' URL holds it). */
export const LEAD_PORT = 47100;

/** A host as Paseo lists it (listHosts on Mission's daemon). */
export interface PaseoHost { label: string; serverId: string; online: boolean }
/** A host entry of the config: hosts.<label or serverId> = { projects, port?, serverId?, fill? }. fill: the host with the sender (container/send)
 *  that brings this one its values and keys. */
export interface HostWords { key: string; serverId: string; port: number; projects: Record<string, string>; fill?: string }
/** A host as the commands see it: the Paseo row and the config's words joined. */
export interface HostEntry { name: string; serverId: string; online: boolean; listed: boolean; port: number; projects: Record<string, string>; fill?: string }

const goodPort = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0 && n < 65536;

// a word that is there and is no name still makes it such a host: its look then says that this sender is not known
const fillWord = (x: unknown): { fill?: string } => (x === undefined ? {} : { fill: typeof x === "string" && x !== "" ? x : "?" });

export function hostWordsOf(configFile: string): HostWords[] {
  let raw: any = null;
  try { raw = JSON.parse(readFileSync(configFile, "utf8")); } catch { return []; }
  const hosts = raw !== null && typeof raw === "object" ? raw.hosts : null;
  if (hosts === null || typeof hosts !== "object") return [];
  const out: HostWords[] = [];
  for (const [key, v] of Object.entries(hosts as Record<string, any>)) {
    if (v === null || typeof v !== "object") continue;
    const projects: Record<string, string> = {};
    if (v.projects !== null && typeof v.projects === "object") for (const [p, dir] of Object.entries(v.projects)) if (typeof dir === "string" && dir.startsWith("/")) projects[p] = dir;
    out.push({ key, serverId: typeof v.serverId === "string" ? v.serverId : "", port: goodPort(v.port) ? v.port : 0, projects, ...fillWord(v.fill) });
  }
  return out;
}

/** The rows of Paseo's connected hosts; a row with no serverId is left out. */
export async function paseoHosts(origin: any): Promise<PaseoHost[]> {
  const r = await origin.listHosts();
  return ((r?.hosts ?? []) as any[]).filter((h) => typeof h?.serverId === "string" && h.serverId !== "")
    .map((h) => ({ label: typeof h.label === "string" ? h.label : "", serverId: h.serverId, online: h.status === "online" }));
}

/** Paseo's rows joined with the config's words. A row matches the entry whose key is its label or serverId, or whose
 *  serverId is its serverId; the name is that key, else the label, else the serverId. An entry that matches no row stays
 *  when it names a serverId (listed: false: Paseo does not link it now). Two entries can name one server: it takes a fill when one of them says so. */
export function joinHosts(words: HostWords[], rows: PaseoHost[]): HostEntry[] {
  const used = new Set<string>(), names = new Set<string>(), out: HostEntry[] = [];
  // first by serverId (an entry that names one is that host's only), then by key, for the entries that name none
  const by = new Map<string, HostWords>();
  for (const r of rows) { const w = words.find((x) => x.serverId === r.serverId && !used.has(x.key)); if (w) { used.add(w.key); by.set(r.serverId, w); } }
  for (const r of rows) {
    if (by.has(r.serverId)) continue;
    const w = words.find((x) => x.serverId === "" && !used.has(x.key) && (x.key === r.serverId || (r.label !== "" && x.key === r.label)));
    if (w) { used.add(w.key); by.set(r.serverId, w); }
  }
  const label = (id: string): string => rows.find((r) => r.serverId === id)?.label ?? "";
  const isFor = (w: HostWords, id: string): boolean => w.serverId === id || (w.serverId === "" && (w.key === id || (w.key === label(id) && (!used.has(w.key) || by.get(id) === w))));
  const fillOf = (id: string, own?: HostWords): { fill?: string } => fillWord([own, ...words.filter((w) => isFor(w, id))].find((w) => w?.fill !== undefined)?.fill);
  // the config's names first; a label another host has (by the config, or an earlier row) goes by its serverId
  for (const w of by.values()) names.add(w.key);
  for (const r of rows) {
    const w = by.get(r.serverId);
    let name = w?.key ?? (r.label || r.serverId);
    if (!w) { if (names.has(name)) name = r.serverId; names.add(name); }
    out.push({ name, serverId: r.serverId, online: r.online, listed: true, port: w?.port || LEAD_PORT, projects: w?.projects ?? {}, ...fillOf(r.serverId, w) });
  }
  for (const w of words) if (!used.has(w.key) && w.serverId !== "" && !names.has(w.key)) out.push({ name: w.key, serverId: w.serverId, online: false, listed: false, port: w.port || LEAD_PORT, projects: w.projects, ...fillOf(w.serverId, w) });
  return out;
}

/** The hosts home keeps a broker on: linked by Paseo now, with one project's clone there (the broker's workspace
 *  folder). */
export interface BrokerHost { name: string; serverId: string; port: number; cwd: string }
export function brokerHosts(hosts: HostEntry[]): BrokerHost[] {
  const out: BrokerHost[] = [];
  for (const h of hosts) {
    const cwd = Object.values(h.projects)[0];
    if (h.listed && cwd !== undefined) out.push({ name: h.name, serverId: h.serverId, port: h.port, cwd });
  }
  return out;
}

/** The host a command names: by its name, label or serverId; an Error that lists the ones there are. */
export function findHost(hosts: HostEntry[], name: string, looked = true): HostEntry {
  const h = hosts.find((x) => x.name === name) ?? hosts.find((x) => x.serverId === name);
  if (h) return h;
  const names = hosts.map((x) => x.name).sort();
  const why = !looked ? "the controller has not listed Paseo's hosts yet (mission daemon status; try again in a minute)"
    : names.length === 0 ? "Paseo links no host to Mission's daemon" : "the hosts are " + names.join(", ");
  throw new Error(`no host ${name}: ${why}`);
}
