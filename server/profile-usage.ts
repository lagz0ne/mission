// Whose usage is it? Paseo's list names a report by its harness ("claude") and not by the profile: it finds the accounts by its own login and
// by each profile's folder (CLAUDE_CONFIG_DIR, CODEX_HOME), then joins them by account. So two profiles of Claude give two reports with the
// same id, in an order that changes when one is signed out. But asked for one agent (listUsageReports with agentId), Paseo goes by that
// agent's own environment: its answer is the reading of the profile that the agent runs on. The account's name in it is not looked at.
import type { PortUsage } from "mission-core/types.ts";
import { rootOf } from "../shared/provider-mode.ts";

/** how long the reading of one profile may take, all of its steps */
export const QUESTION_MS = 5_000;

type Row = { id: string; provider: string; status: string; updatedAt?: string; archivedAt?: string | null; usageScopeKey?: string };
type Answer = PortUsage | string;

/** The words of the old list for a login that does not work (Paseo's legacyProblem). */
const problemSays = (p: any): string => {
  const then = p?.refreshedBy ? `Run ${p.refreshedBy} to refresh it.` : "Sign in again.";
  return p?.kind === "no_quota" ? String(p.detail ?? "") : p?.kind === "rejected" ? `Login rejected (HTTP ${p.status}). ${then}` : p?.kind === "expired" ? "Login expired. " + then : "";
};
export const windowsOf = (list: any): PortUsage["windows"] => (list ?? []).map((w: any) => ({ id: w.id, usedPct: typeof w.usedPct === "number" ? w.usedPct : null, resetsAt: w.resetsAt ?? "" }));

/** The reading of profile id by one agent that runs on it now, with no move to another profile in its queue; or why there is none. */
async function ask(c: any, id: string, harness: string, agents: readonly Row[], over: () => boolean): Promise<Answer> {
  const rank = ["running", "idle", "error"], mine = agents.filter((a) => a.provider === id && !a.archivedAt && rank.includes(a.status))
    .toSorted((a, b) => rank.indexOf(a.status) - rank.indexOf(b.status) || String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")));
  if (mine.length === 0) return "no open agent";
  for (const a of mine) {
    const queue = await c.listAgentQueue(a.id).catch(() => null);
    if (over()) return "";
    if (!Array.isArray(queue?.items) || queue.items.some((m: any) => m?.providerSwitch)) continue;
    // one question for a profile: what comes back counts, or nothing does
    const said = (await c.listUsageReports({ agentId: a.id }))?.reports, now: Row | undefined = (await c.fetchAgent(a.id))?.agent;
    if (now?.provider !== id || now.usageScopeKey !== a.usageScopeKey) return "its agent moved";
    const own = Array.isArray(said) ? said.filter((r: any) => r?.sourceId === harness) : [], r = own[0]?.report;
    if (own.length !== 1 || !r || r.status === "not_fetched") return "no single report";
    return { id, status: String(r.status), error: r.status === "error" ? String(r.error ?? "") : r.status === "unavailable" ? problemSays(r.problem) : "", windows: r.status === "available" ? windowsOf(r.windows) : [] };
  }
  return "no agent that stays on it";
}

/** The usage list, each reading under the name of its profile. As Paseo gives it for a harness that has the one profile of its own name and
 *  one report. Else each profile, that one too, has the reading of an agent of its own, or none: a wrong one would be worse. unread: one line on those
 *  with none, by their names only. */
export async function profileUsage(c: any, list: PortUsage[], o: { agents: () => Promise<Row[]>; ms?: number; unread?: (line: string) => void }): Promise<PortUsage[]> {
  if (list.length === 0 || !c.getDaemonConfig) return list;
  const providers: Record<string, any> = (await c.getDaemonConfig()).config?.providers ?? {};
  const bases = Object.fromEntries(Object.entries(providers).flatMap(([id, p]) => (typeof p?.extends === "string" ? [[id, p.extends]] : [])));
  const profiles = (h: string): string[] => [h, ...Object.keys(providers).filter((id) => id !== h && rootOf(id, bases) === h)].filter((id) => providers[id]?.enabled !== false);
  const mixed = [...new Set(list.map((u) => u.id))].filter((h) => list.filter((u) => u.id === h).length > 1 || profiles(h).some((id) => id !== h));
  if (mixed.length === 0) return list;

  const agents = o.agents().catch(() => null);
  const asked = await Promise.all(mixed.flatMap((h) => profiles(h).map(async (id): Promise<{ id: string; said: Answer }> => {
    let timer: ReturnType<typeof setTimeout> | undefined, late = false;
    const said = await Promise.race([
      agents.then((all) => (all ? ask(c, id, h, all, () => late) : "its agents do not read")).catch(() => "Paseo does not say"),
      new Promise<string>((done) => { timer = setTimeout(() => { late = true; done("no answer in time"); }, o.ms ?? QUESTION_MS); }),
    ]).finally(() => clearTimeout(timer));
    return { id, said };
  })));
  const none = asked.flatMap(({ id, said }) => (typeof said === "string" ? [id + " (" + said + ")"] : []));
  if (none.length > 0) o.unread?.("no usage reading for " + none.join(", "));
  return [...list.filter((u) => !mixed.includes(u.id)), ...asked.flatMap(({ said }) => (typeof said === "string" ? [] : [said]))];
}

/** Says a line of a place when it is another one than the last there, or an hour old. */
export function sayChanged(say: (line: string) => void, now: () => number = Date.now): (place: string, line: string) => void {
  const last = new Map<string, { line: string; at: number }>();
  return (place, line) => {
    const was = last.get(place);
    if (was?.line === line && now() - was.at < 3_600_000) return;
    last.set(place, { line, at: now() });
    say(line);
  };
}
