// Whose usage is it? Paseo's list names a report by its harness ("claude") and not by the profile: it finds the accounts by its own login and
// by each profile's folder (CLAUDE_CONFIG_DIR, CODEX_HOME), then joins them by account. So two profiles of Claude give two reports with the
// same id, in an order that changes when one is signed out. But asked for one agent (listUsageReports with agentId), Paseo goes by that
// agent's own environment: its answer is the reading of the profile that the agent runs on. The account's name in it is not looked at.
import { createHash } from "node:crypto";
import type { PortUsage } from "mission-core/types.ts";
import { noAnswer, silence } from "../shared/no-answer.ts";
import { rootOf } from "../shared/provider-mode.ts";

/** how long the reading of one profile may take, all of its steps */
export const QUESTION_MS = 5_000;

type Row = { id: string; provider: string; status: string; updatedAt?: string; archivedAt?: string | null; usageScopeKey?: string };
type Answer = PortUsage | string;
/** One report of Paseo's, as it comes: id is "<harness>:<account>", or a hash of the place where the login is kept when Paseo cannot name the account. */
interface Report { id?: unknown; fetchedAt?: unknown; successfulAt?: unknown; refreshDeferred?: unknown; report: any }

/** The words of the old list for a login that does not work (Paseo's legacyProblem). */
const problemSays = (p: any): string => {
  const then = p?.refreshedBy ? `Run ${p.refreshedBy} to refresh it.` : "Sign in again.";
  return p?.kind === "no_quota" ? String(p.detail ?? "") : p?.kind === "rejected" ? `Login rejected (HTTP ${p.status}). ${then}` : p?.kind === "expired" ? "Login expired. " + then : "";
};
export const windowsOf = (list: any): PortUsage["windows"] => (list ?? []).map((w: any) => ({ id: w.id, usedPct: typeof w.usedPct === "number" ? w.usedPct : null, resetsAt: w.resetsAt ?? "" }));

/** What Paseo reads for profile id, by one agent that runs on it now with no move to another profile in its queue; or why there is none. */
async function ask(c: any, id: string, harness: string, agents: readonly Row[], over: () => boolean): Promise<Report | string> {
  const rank = ["running", "idle", "error"], mine = agents.filter((a) => a.provider === id && !a.archivedAt && rank.includes(a.status))
    .toSorted((a, b) => rank.indexOf(a.status) - rank.indexOf(b.status) || String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")));
  if (mine.length === 0) return "no open agent";
  for (const a of mine) {
    const queue = await c.listAgentQueue(a.id).catch(() => null);
    if (over()) return "";
    if (!Array.isArray(queue?.items) || queue.items.some((m: any) => m?.providerSwitch)) continue;
    // one question for a profile: what comes back counts, or nothing does
    const said = (await c.listUsageReports({ agentId: a.id }))?.reports, now: Row | undefined = (await c.fetchAgent(a.id))?.agent, then = await c.listAgentQueue(a.id).catch(() => null);
    if (now?.id !== a.id || now.provider !== id || now.usageScopeKey !== a.usageScopeKey || now.archivedAt || !rank.includes(now.status) || !Array.isArray(then?.items) || then.items.some((m: any) => m?.providerSwitch)) return "its agent moved";
    const own = Array.isArray(said) ? said.filter((r: any) => r?.sourceId === harness) : [], r = own[0]?.report;
    return own.length !== 1 || !r || r.status === "not_fetched" ? "no single report" : own[0];
  }
  return "no agent that stays on it";
}
const usageOf = (id: string, { report: r }: Report): PortUsage =>
  ({ id, status: String(r.status), error: r.status === "error" ? String(r.error ?? "") : r.status === "unavailable" ? problemSays(r.problem) : "", windows: r.status === "available" ? windowsOf(r.windows) : [] });
/** One question about a profile, or why it has no answer: one that does not come in ms is given up. */
async function timed(ms: number, question: (over: () => boolean) => Promise<Report | string>): Promise<Report | string> {
  let timer: ReturnType<typeof setTimeout> | undefined, late = false;
  return Promise.race([
    question(() => late).catch(() => "Paseo does not say"),
    new Promise<string>((done) => { timer = setTimeout(() => { late = true; done("no answer in time"); }, ms); }),
  ]).finally(() => clearTimeout(timer));
}

/** Which login profile id signs in with now, and its room. key: the name that the app's list has for it (account-book.server.ts printOf), so the
 *  two can be compared and nobody opens a login file. windows: none when the reading failed. at: when it was read, "" when Paseo does not say. */
export interface LoginReading { key: string; at: string; windows: PortUsage["windows"] }
/** null: no agent is open on it, Paseo does not answer in time, or cannot name the account. Paseo keeps a reading for 5 minutes, and who the login is for one. */
export async function loginReading(c: any, id: string, harness: string, agents: () => Promise<Row[]>, ms: number = QUESTION_MS): Promise<LoginReading | null> {
  const said = await timed(ms, async (over) => ask(c, id, harness, await agents(), over));
  if (typeof said === "string" || typeof said.id !== "string" || !said.id.startsWith(harness + ":") || /^[0-9a-f]{64}$/.test(said.id.slice(harness.length + 1))) return null;
  // as the app dates it (app/src/paseo/profile-usage.server.ts usageTime): fetchedAt is the time of a try, and after one that was put off
  // Paseo shows an earlier reading
  const at = said.report?.observedAt ?? said.successfulAt ?? (said.refreshDeferred ? undefined : said.fetchedAt);
  return { key: "sub:" + createHash("sha256").update(said.id).digest("hex").slice(0, 12), at: typeof at === "string" ? at : "", windows: usageOf(id, said).windows };
}

/** The usage list, each reading under the name of its profile. As Paseo gives it for a harness that has the one profile of its own name and
 *  one report. Else each profile, that one too, has the reading of an agent of its own, or none: a wrong one would be worse. unread: one line on those
 *  with none, by their names only. */
export async function profileUsage(c: any, list: PortUsage[], o: { agents: () => Promise<Row[]>; ms?: number; unread?: (line: string) => void; pick?: boolean }): Promise<PortUsage[]> {
  if (list.length === 0 || !c.getDaemonConfig) return list;
  const providers: Record<string, any> = (await c.getDaemonConfig()).config?.providers ?? {};
  const bases = Object.fromEntries(Object.entries(providers).flatMap(([id, p]) => (typeof p?.extends === "string" ? [[id, p.extends]] : [])));
  const profiles = (h: string): string[] => [h, ...Object.keys(providers).filter((id) => id !== h && rootOf(id, bases) === h)].filter((id) => providers[id]?.enabled !== false);
  const mixed = [...new Set(list.map((u) => u.id))].filter((h) => list.filter((u) => u.id === h).length > 1 || profiles(h).some((id) => id !== h));
  if (mixed.length === 0) return list;

  let heard = false;
  const agents = o.agents().then((rows) => { heard = true; return rows; }, (e: unknown) => { heard = !noAnswer(e); return null; });
  const asked = await Promise.all(mixed.flatMap((h) => profiles(h).map(async (id): Promise<{ id: string; said: Answer }> => {
    const said = await timed(o.ms ?? QUESTION_MS, async (over) => { const all = await agents; return all ? ask(c, id, h, all, over) : "its agents do not read"; });
    return { id, said: typeof said === "string" ? said : usageOf(id, said) };
  })));
  // for a pick of an account: no answer to the lookup they all share is no answer, not "no profile has a reading"
  if (o.pick && !heard) throw silence();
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
