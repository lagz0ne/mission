// Recovery is a continuation of an existing assignment. Nothing here creates agents,
// changes a grant, chooses a workspace or issues a lead instruction.
import { createHash } from "node:crypto";
import { closeSync, fsyncSync, openSync, readFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { launchStore } from "./core/launch-store.ts";
import { RecoveryRefused } from "./recovery-receipt.ts";
import type { Config, Line, PaseoPort, PortAgent, PortUsage } from "mission-core/types.ts";
import { LIMIT, MODEL_LIMIT, REFUSED, type Move, type Resume } from "mission-core/accounts.ts";
import { doerSince, exactRoster, MAX_DOERS, ordered } from "../shared/doer-slots.ts";
import { dependencies, latest } from "../shared/review.ts";
import { providerFamily } from "../shared/provider-mode.ts";
import { DOER_MODES } from "./core/config.ts";
import { flock } from "./core/lock.ts";
import { pageText } from "./core/pair.ts";
import { MISSION, leadTokensFile, tokenStore, type Lead } from "./lead-tokens.ts";
import { doerCredentials } from "./remote-doer.ts";

type Route = { name: string; id?: string; port: PaseoPort } | { name: string; error: string };
type Seen = PortAgent & { host: string };
type Plan = Move | Resume;
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const keyOf = (a: PortAgent) => a.labels.project + "/" + a.labels.mission;
const tagOf = (a?: PortAgent) => a?.metadata?.mission as Record<string, unknown> | undefined;
const blocked = (): never => { throw Error("assignment unavailable"); };

export function candidate(a: PortAgent) {
  const tag = tagOf(a);
  return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(a.id) && a.labels.role === "doer" && MISSION.test(keyOf(a)) && !keyOf(a).endsWith("/reporter")
    && !!a.labels.project && !!a.labels.mission && !!a.workspaceId && tag?.workspace === a.workspaceId
    && tag.key === keyOf(a) && tag.role === "doer" && !a.asks?.length && !!a.mode && !!a.provider
    && (a.status === "running" || ((a.status === "error" || a.status === "idle") && a.busy === false
      && !/\b(?:cancelled|canceled|interrupted|stopped by|aborted)\b/i.test(a.lastError ?? "")
      && [LIMIT, MODEL_LIMIT, REFUSED].some((re) => re.test(a.lastError ?? "")) && Number.isFinite(Date.parse(a.updatedAt ?? ""))));
}

function assignment(c: Config, a: Seen, rows: Seen[], lines: Line[]) {
  const key = keyOf(a), p = a.labels.project!, s = a.labels.mission!;
  const project = c.projects[p];
  if (!project || rows.filter(r => r.id.slice(0,7) === a.id.slice(0,7)).length !== 1) return;
  const ours = rows.filter(r => keyOf(r) === key);
  const leads = ours.filter(r => r.labels.role === "lead" && r.status !== "closed");
  const lead = leads[0], birth = tagOf(lead);
  if (leads.length !== 1 || !lead || rows.filter(r => r.id === lead.id).length !== 1 || !["idle","running"].includes(lead.status) || birth?.key !== key ||
    (birth.role ?? "lead") !== "lead" || !lead.workspaceId || birth.workspace !== lead.workspaceId) return;
  const tokens = tokenStore(leadTokensFile(c.ledgerDir)), far: Lead[] = [];
  tokens.has(b => { if (b.mission === key) far.push(b); return false; });
  const remote = far[0];
  if (tokens.held(b => b.mission === key).length || far.length > 1 ||
    (remote ? (remote.agentId !== lead.id || remote.serverId !== lead.host || lead.host === "home") : lead.host !== "home")) return;
  const grants = doerCredentials(c.ledgerDir).assignments(key);
  const team = ours.filter(r => r.labels.role === "doer" && (r.host === "home" || r.status !== "closed"));
  const slots = ordered(team.map(r => ({ id: r.id, created: doerSince(r) })));
  if (!team.includes(a) || slots.length !== team.length || team.length > MAX_DOERS ||
    new Set(team.map(r => r.host + "/" + r.workspaceId)).size !== team.length) return;
  const matches = (r: Seen, b: typeof grants[number]) => b.agentId === r.id && b.serverId === r.host
    && Date.parse(b.at) === Date.parse(doerSince(r));
  if (grants.some(b => !team.some(r => matches(r,b)))) return;
  for (const r of team) {
    const m = tagOf(r);
    if (!["running","idle","closed","error"].includes(r.status) || !r.workspaceId || m?.workspace !== r.workspaceId || m.key !== key || m.role !== "doer" ||
      !Number.isFinite(Date.parse(r.createdAt)) || (m.project && m.project !== p) || (m.slug && m.slug !== s) ||
      (r.host !== lead.host && !grants.some(b => matches(r,b)))) return;
  }
  // A local checkout, a sibling tree and a lead placed on a linked host each have
  // different ledger evidence. Never open a linked checkout on this machine.
  let hd = project, host = "", tree = "", retired = -1;
  const siblings = new Map<string,string>();
  for (const [i,l] of lines.entries()) {
    if (l.kind !== "step" || l.stream !== "-" || typeof l.text !== "string") continue;
    const t = l.text;
    if (t.startsWith("host: ")) host = t;
    if (t.startsWith("retired: ")) retired = i;
    if (t.startsWith("decided: doer " + a.id + " stop:")) return;
    if (t.startsWith("worktree: ")) hd = /^worktree: (.+) on \S+$/.exec(t)?.[1] ?? "";
    if (t.startsWith("worktree gone: ")) hd = project;
    const sibling = /^doer worktree: (.+) on \S+ for (\S+)$/.exec(t);
    if (sibling) siblings.set(sibling[1]!, sibling[2]!);
    if (t.startsWith("doer worktree gone: ")) siblings.delete(t.slice("doer worktree gone: ".length));
  }
  if (remote) {
    const m = /^host: (\S+) \((?:worktree|main folder) (.+) there; gen (\d+)\)$/.exec(host);
    if (!m || m[1] !== (remote.name || remote.serverId.slice(0,8)) || (birth.gen && Number(m[3]) !== Number(birth.gen))
      || (remote.checkout && remote.checkout.dir !== m[2])) return;
    tree = m[2]!;
  } else {
    if (host && host !== "host: here") return;
    tree = hd;
  }
  if (remote && (a.workspaceId !== lead.workspaceId || a.labels["paseo.parent-agent-id"] !== lead.id)) return;
  if (!hd || !exactRoster(slots, pageText({ hd, s }))) return;
  if (a.host === lead.host && (a.workspaceId === lead.workspaceId ? a.cwd !== tree : siblings.get(a.cwd) !== a.id)) return;
  const by = "paseo-" + a.id.slice(0,7) + (a.host === "home" ? "" : "@" + (remote?.name || (remote ? a.host.slice(0,8) : a.host)));
  const work = lines.slice(retired + 1);
  const pending = new Map<string, string[]>();
  for (const l of work) {
    if (l.kind !== "leg" || typeof l.leg !== "string") continue;
    if (l.waits != null && typeof l.waits !== "string" && !Array.isArray(l.waits)) return;
    if (l.waits != null) pending.set(l.leg, dependencies(l.waits as string | string[]));
    else if (!pending.has(l.leg)) pending.set(l.leg, []);
  }
  const tasks = [];
  for (const [leg, waits] of pending) {
    const l = latest(work, leg);
    if (l?.worker !== a.id || l.state !== "now" || !["building","shipping"].includes(String(l.review))) continue;
    if (l.owner !== by || waits.some(w => !["done","cut"].includes(String(latest(work,w)?.state)))) return;
    tasks.push([leg, work.lastIndexOf(l)]);
  }
  return tasks.length ? { stamp: hash([slots, tasks, lead.id, host, a.cwd, a.workspaceId, remote?.at, grants]), placed: !!remote } : undefined;
}

export function safePlan(a: PortAgent, plan: Plan, c: Config, bases: Record<string,string>, modes: Record<string,string[]>, usage: PortUsage[]) {
  const cap = c.doerModes ?? DOER_MODES;
  if (!a.mode || !cap.includes(a.mode) || !a.provider) return false;
  const next = "to" in plan ? plan.to : plan.account;
  if (usage.filter(u => u.id === a.provider).length > 1) return false;
  const reports = usage.filter(u => u.id === next);
  if (reports.length !== 1 || reports[0]?.status !== "available" || !reports[0].windows.some(w =>
    w.usedPct !== null && Number.isFinite(w.usedPct) && w.usedPct >= 0 && w.usedPct <= 100)) return false;
  const from = providerFamily(a.provider, bases), to = providerFamily(next, bases);
  if (!from || !to) return false;
  if (!("to" in plan)) return true;
  const wanted = from === to ? a.mode : from === "claude" && a.mode === "auto" ? "auto-review"
    : from === "codex" && a.mode === "auto-review" ? "auto" : null;
  return !!wanted && plan.mode === wanted && cap.includes(wanted) && modes[next]?.includes(wanted) === true;
}

// A .tmp left by the previous keeper also represents a possible dispatch.
// It has no target information, so only an operator can resolve it.
const receiptPath = (c: Config, a: PortAgent) => c.ledgerDir + "/" + keyOf(a) + ".heal-" + hash(a.id);
const binding = (a: PortAgent, host: string) => hash([host, keyOf(a), a.id, a.createdAt, a.workspaceId, a.cwd]);
const turn = (a: PortAgent) => a.activeTurnId || a.lastUserMessageAt || null;
const finish = (marker: string, accepted: boolean) => {
  if (accepted) renameSync(marker + ".tmp", marker);
  else launchStore.remove(marker + ".tmp");
  const dir = openSync(dirname(marker), "r");
  try { fsyncSync(dir); } finally { closeSync(dir); }
};

/** A move this controller gave up knowing that the daemon does not have it (server/interrupt.ts): its intent goes, so the
 *  doer is planned again. */
export async function releaseRecovery(c: Config, a: PortAgent, event: string) {
  const marker = receiptPath(c, a), text = launchStore.read(marker + ".tmp");
  if (text !== null && JSON.parse(text).event === event) finish(marker, false);
}

// Observe even when the new provider has plenty of room and the planner is idle.
// An unrelated queue item or a later turn cannot prove that a switch failed.
// Confirmation reads the agent again from its owning daemon under the mission lock;
// the caller's listing may be stale. A resume is confirmed only by its message id.
export async function observeRecovery(c: Config, host: string, port: PaseoPort, a: PortAgent, say: (s: string) => void) {
  if (!MISSION.test(keyOf(a)) || !born(a)) return false;
  const marker = receiptPath(c,a), pending = marker + ".tmp";
  const info = "accounts: doer " + a.id.slice(0,7) + " of " + keyOf(a) + " on " + host;
  let why = "recovery unconfirmed. Check the original daemon's provider and queue against " + pending + " before any retry.";
  try {
    const text = launchStore.read(pending);
    if (text === null) return false;
    const record = JSON.parse(text);
    if (record.version === 1 && record.binding === binding(a, host) && typeof record.event === "string" && record.event) {
      const resume = record.target === null;
      if (resume) why = "resume unconfirmed: message " + record.event.slice(0,12) + " is not in the daemon's queue or timeline"
        + (port.messageSeen ? "" : " (this daemon cannot show it)") + "; holding without a resend. Intent: " + pending;
      const release = await flock(c.ledgerDir + "/" + a.labels.project + "/." + a.labels.mission + ".lock", 0, blocked);
      try {
        if (launchStore.read(pending) !== text) return true;
        const rows = (await port.agents("all")).filter(r => r.id === a.id), fresh = rows.length === 1 ? rows[0]! : undefined;
        const ok = !!fresh && born(fresh) && fresh.status !== "archived" && binding(fresh, host) === record.binding && (resume
          ? !!port.messageSeen && await port.messageSeen(a.id, record.event, typeof record.at === "string" ? record.at : undefined) === true
          : !!record.target && fresh.provider === record.target && fresh.mode === record.mode);
        if (ok) {
          finish(marker, true);
          say(info + (resume ? " resume confirmed by message id" : " switch confirmed by provider and mode"));
          return true;
        }
      } finally { await release(); }
    }
  } catch { /* malformed or legacy intent, an unreadable daemon, or a concurrent keeper still dispatching */ }
  say(info + " " + why);
  return true;
}

function born(a: PortAgent) {
  const tag = tagOf(a);
  return a.labels.role === "doer" && tag?.role === "doer" && tag.key === keyOf(a) &&
    !!a.workspaceId && tag.workspace === a.workspaceId;
}

export async function recover(c: Config, routes: Route[], host: string, port: PaseoPort, original: PortAgent,
  proposal: Plan, refresh: (rows: Seen[]) => Promise<Plan | undefined>, current: () => boolean,
  now: () => number, againMs: number, waits?: (why: string) => void, stop?: (a: PortAgent, plan: Move, event: string) => Promise<string>) {
  if (!candidate(original) || !host || !routes.some(r => "port" in r && r.id === "home") ||
    routes.some(r => !("port" in r) || !r.id) || new Set(routes.map(r => "id" in r && r.id)).size !== routes.length) return;
  const key = keyOf(original), base = c.ledgerDir + "/" + key, id = original.id;
  const file = base + ".jsonl", marker = receiptPath(c, original);
  const snapshot = async () => (await Promise.all(routes.map(async r => {
    if (!("port" in r) || !r.id) return blocked();
    return (await r.port.agents("all")).map(a => ({ ...a, host: r.id! }));
  }))).flat();
  const read = () => readFileSync(file, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l) as Line);
  // Token counts and update times can change on every running turn.
  const identity = (r: PortAgent) => hash([r.id, r.createdAt, r.workspaceId, r.cwd, r.status, r.labels, tagOf(r),
    r.provider, r.mode, r.model, r.thinking, turn(r), r.status === "running" ? null : [r.lastError, r.updatedAt]]);
  const find = (all: Seen[]) => {
    const a = all.find(r => r.id === id && r.host === host);
    if (!a || !candidate(a) || identity(a) !== identity(original)) return blocked();
    return a;
  };
  const all = await snapshot(), a = find(all), task = assignment(c, a, all, read());
  if (!task) return;
  const event = hash([key, host, id, a.createdAt, a.provider, a.workspaceId,
    // An out episode ends when a turn takes a message; a refreshed update time alone is the same episode.
    a.status === "running" ? turn(a) : [a.lastError, a.lastUserMessageAt ?? null]]);
  const sent = () => {
    if (launchStore.read(marker + ".tmp") !== null) return true;
    const receipt = launchStore.read(marker);
    if (receipt === null) return false;
    if (/^[0-9a-f]{64}$/.test(receipt)) return receipt === event;
    const prior = JSON.parse(receipt);
    if (prior.version !== 1 || !prior.event) return blocked();
    // Each resume is itself a message, so a turn that fails at once looks like a new episode. The receipt's time
    // holds the next resume back, over a restart too. A move waits as long after another move: when both accounts fail
    // at once, with no reset time, the doer went to and fro at each look. It does not wait after a resume.
    const early = Math.abs(now() - Date.parse(prior.at)) < againMs;
    if (!("to" in proposal) && early) return true;
    if ("to" in proposal && early && prior.target && prior.event !== event) {
      waits?.(`it moved to ${prior.target} at ${prior.at.slice(0, 16)}Z: no second move before ${new Date(Date.parse(prior.at) + againMs).toISOString().slice(0, 16)}Z`);
      return true;
    }
    return prior.event === event;
  };
  if (sent() || !current()) return;
  const plan = await refresh(all.filter(r => r.host === host));
  if (!plan || ("to" in plan ? !("to" in proposal) || plan.to !== proposal.to : "to" in proposal)) return;
  const ws = (await port.workspaces("all")).filter(w => w.id === a.workspaceId);
  if (ws.length !== 1 || !a.cwd || ws[0]!.dir !== a.cwd || !port.queued || await port.queued(id)) return;
  if (task.placed && (ws[0]!.metadata["mission.onHost"] !== key || ws[0]!.metadata["mission.host"] !== host)) return;
  const free = await flock(c.ledgerDir + "/" + a.labels.project + "/." + a.labels.mission + ".lock", 0, blocked);
  try {
    const fresh = await snapshot(), me = find(fresh);
    const unlock = await flock(file + ".road.lock", 0, blocked);
    try {
      if (!current() || sent() || task.stamp !== assignment(c, me, fresh, read())?.stamp) return;
      const text = "Mission doer account recovery for " + key + ". Recheck your road, ledger, current instructions and worktree. "
        + "Continue only unfinished, unblocked work still assigned to your id. Stop if ownership changed. Report blockers and proof to your lead.";
      if ("to" in plan && !port.switchProvider) return;
      // Exclusive create and fsync of both file and directory before the RPC.
      // If the process dies anywhere up to receipt commit, the intent remains.
      const intent = { version: 1, event, binding: binding(a, host), at: new Date(now()).toISOString(),
        target: "to" in plan ? plan.to : null, mode: "to" in plan ? plan.mode : null };
      launchStore.create(marker + ".tmp", JSON.stringify(intent));
      try {
        // a strategy that does not wait for the turn: its stop moves the doer too, under this same intent (server/interrupt.ts)
        if ("to" in plan && me.status === "running" && stop && await stop(me, plan, event) === "") { /* moved */ }
        else if ("to" in plan) {
          await port.switchProvider!(id, { provider: plan.to, model: plan.model, thinking: plan.thinking, mode: plan.mode }, text, event);
        } else {
          const receipt = await port.send(id, text, { steer: false, from: "", messageId: event });
          if (receipt?.deliveryStatus === "rejected") throw new RecoveryRefused("resume declined");
          if (receipt?.deliveryStatus === "failed") throw Error("resume outcome unknown");
        }
      } catch (e) {
        if (e instanceof RecoveryRefused) finish(marker, false);
        throw e;
      }
      finish(marker, true);
      return { ...plan, text };
    } finally { await unlock(); }
  } finally { await free(); }
}
