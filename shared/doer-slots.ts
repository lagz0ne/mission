// A slot on the handoff page follows the live order. A worktree stays with its agent until stop.
type Agent = { id: string; createdAt: string };
type Entry = { id: string; created: string };
export function uniqueDoers<T extends { id: string }>(agents: readonly T[]): T[] {
  return [...new Map(agents.map(a => [a.id, a])).values()];
}

export function slots(page: string) {
  const line = /^Doer:.*$/m.exec(page)?.[0] ?? "";
  const parts = line.split(/(?:[;,]\s*|\s+)(?=(?:second|third):)/i);
  return ["Doer", "second", "third"].map(label => {
    const items = parts.filter(p => p.toLowerCase().startsWith(label.toLowerCase() + ":"));
    const m = items.length === 1 ? /^[^:]+:\s*`?([0-9A-Za-z][0-9A-Za-z-]{6,79})`?\s*(?:\((?:\d{4}-)?\d\d-\d\d(?:[ T]\d\d:\d\d)?\)|\(<date>\))?\s*(.*)$/i.exec(items[0] ?? "") : null;
    return { id: m?.[1] ?? "", reason: m?.[2]?.trim() ?? "" };
  });
}

const normalized = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
export function pageIds(page: string) {
  return slots(page).map((s,i,a) => i === 0 || (reason(s.reason) && (i === 1 || (reason(a[1]!.reason) && normalized(s.reason) !== normalized(a[1]!.reason)))) ? s.id : "");
}

function reason(text: string) {
  return !/[\r\n]|(?:^|[;,]|\s)\s*(second|third):/i.test(text) && (text.replaceAll("<why>", "").match(/\p{L}/gu) ?? []).length >= 2;
}

export function ordered(doers: readonly Entry[]) {
  return uniqueDoers(doers).sort((a, b) => (Date.parse(a.created) || 0) - (Date.parse(b.created) || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function assigned(page: string, all: readonly Entry[], i: number): boolean {
  const slot = slots(page)[i];
  return !!slot?.id && !!all[i]?.id.startsWith(slot.id) && all.filter(a => a.id.startsWith(slot.id)).length === 1 && pageIds(page)[i] === slot.id;
}

export function doerCapSays({ key, doers, me, page }: { key: string; doers: readonly Entry[]; me: string; page: string }): string {
  const all = ordered(doers), i = all.findIndex(a => a.id === me), a = all[0]?.id ?? "", b = all[1]?.id ?? "";
  if (i <= 0) return "";
  if (i >= 3) return `${key} has 3 doers: at most 3. A fourth (${me.slice(0, 7)}) writes nothing here. Ask the lead to close one first.`;
  if (assigned(page, all, i)) return "";
  if (i === 2) return `${key} has 2 other doers. A third (${me.slice(0, 7)}) needs a reason on the page's Doer line: Doer: ${a} (<date>); second: ${b} (<date>) <why>; third: ${me} (<date>) <why>. Ask the lead to write it.`;
  return `${key} has a doer (${a.slice(0, 7)}). A second (${me.slice(0, 7)}) needs a reason on the page's Doer line: Doer: ${a.slice(0, 8)} (<date>); second: ${me.slice(0, 8)} (<date>) <why>. Ask the lead to write it.`;
}

export function startRefusal(key: string, live: readonly Agent[], second?: string, third?: string, prior = ""): string {
  const first = live[0];
  if (third && prior && normalized(third) === normalized(prior)) return "give a distinct reason for the third doer";
  if (live.length >= 3) return `${key} has ${live.length} doers (${live.map(a => a.id.slice(0, 7)).join(", ")}): at most 3. Stop one first: mission doer stop ${key} --id <id>`;
  if (second !== undefined && third !== undefined) return "give only one of --second and --third";
  if (third !== undefined && live.length !== 2) return `${key} needs two active doers before --third`;
  if (live.length === 2 && third === undefined) return `${key} has two doers: start a third with --third "<why>"`;
  if (first && live.length === 1 && second === undefined) return `${key} has a doer (${first.id.slice(0, 7)}): stop it first: mission doer stop ${key}, or start a second with --second "<why>"`;
  if (!first && second !== undefined) return `${key} has no doer: start the first without --second`;
  const label = third === undefined ? "second" : "third";
  if (first && !reason(third ?? second ?? "")) return `give the reason of the ${label}: mission doer start ${key} "<brief>" --${label} "<why>"`;
  return "";
}

/** After a stop, fill the free tree. Never move a remaining doer to another branch. */
export function siblingSlot(live: readonly Agent[], trees: Map<string, { br: string; id: string }>, base: string): number {
  const occupied = new Set([...trees.values()].filter(t => live.some(a => a.id === t.id)).map(t => t.br));
  const order = live.length === 2 ? [3, 2] : [2, 3];
  return order.find(n => !occupied.has(`${base}-d${n}`)) ?? 1;
}

export function doerLine(live: readonly Agent[], id: string, day: string, why: string, page: string, ledger: readonly Record<string, unknown>[]) {
  const prefix = live.length === 2 ? "third: " : live.length ? "second: " : "";
  return survivorLine(live, day, page, ledger) + (live.length ? "; " : " ") + `${prefix}${id} (${day})${why ? " " + why : ""}`;
}

export function priorReason(a: Agent | undefined, page: string, ledger: readonly Record<string, unknown>[]) {
  if (!a) return "";
  const onPage = slots(page).find(x => x.id && a.id.startsWith(x.id) && reason(x.reason));
  const previous = ledger.findLast(l => l.kind === "step" && l.stream === "-" && typeof l.text === "string" && l.text.startsWith(`decided: doer ${a.id} start:`));
  const saved = typeof previous?.slotReason === "string" ? previous.slotReason : /; (?:second|third): (.+?): /.exec(String(previous?.text ?? ""))?.[1];
  return onPage?.reason ?? saved ?? "";
}

export function survivorLine(live: readonly Agent[], day: string, page: string, ledger: readonly Record<string, unknown>[]) {
  const prior = live.map((a, i) => {
    const date = new Date(Date.parse(a.createdAt) || Date.parse(day)).toISOString().slice(0, 10);
    const why = priorReason(a, page, ledger);
    return `${i ? "second: " : ""}${a.id} (${date})${why ? " " + why : i ? " <why>" : ""}`;
  });
  return "Put on the page: Doer:" + (prior.length ? " " + prior.join("; ") : "");
}

// Each grant reserves one place until withdrawal. Its timestamp is the verified birth time.
export function validBinding(b: { mission:string; agentId:string; serverId:string }) {
  return /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/.test(b.mission)
    && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(b.agentId)
    && typeof b.serverId === "string" && /^[A-Za-z0-9_-]+$/.test(b.serverId) && !["home","beside"].includes(b.serverId);
}

export function remoteSlots(raw: string | null, key: string): Entry[] {
  if (raw === null) return [];
  const entries = JSON.parse(raw).leads;
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) throw new Error("invalid remote doer store");
  const ids = new Map<string, {at:string; serverId:string}>();
  for (const b of Object.values(entries) as { mission: string; agentId: string; serverId:string; at: string }[]) {
    if (!validBinding(b) || !Number.isFinite(Date.parse(b.at))) throw new Error("invalid remote assignment");
    if (b.mission !== key) continue;
    const prior = ids.get(b.agentId);
    if (prior && (prior.at !== b.at || prior.serverId !== b.serverId)) throw new Error("conflicting remote assignment");
    ids.set(b.agentId, b);
  }
  return [...ids].map(([id, b]) => ({ id, created:b.at }));
}

export function exactRoster(all: readonly Entry[], page: string) {
  const line = /^Doer:.*$/gm;
  if (page.match(line)?.length !== 1 || !all.length || all.length > 3 || uniqueDoers(all).length !== all.length) return false;
  const marks = page.match(line)![0]!.match(/(?:^Doer|\bsecond|\bthird):/gi);
  return marks?.length === all.length && all.every((_,i) => assigned(page, all, i));
}

export function mixedCap(local: readonly Entry[], remote: Entry[], page: string, me: string) {
  if (!remote.length) return null;
  const all = ordered([...local,...remote]);
  const valid = all.every(a => !!a.id && Number.isFinite(Date.parse(a.created))) && all.length === local.length + remote.length && local.some(a => a.id === me) && exactRoster(all, page);
  return valid ? "" : "check the complete Doer line and remote assignments: at most 3 doers";
}

// A page-only grant cannot take a position already occupied by a labelled doer.
export function pageOnlyCap(local: readonly Entry[], page: string, me: string) {
  const i = pageIds(page).findIndex(id => id && me.startsWith(id));
  return i >= local.length ? "" : "the Doer line conflicts with the active doers: at most 3 doers";
}

export function managementRefusal(remote: Entry[], sub: string, id = "") {
  if (sub === "start" || !remote.length) return "";
  if (!id) return "give --id for a local doer when a remote doer is assigned";
  return remote.some(x => x.id.startsWith(id)) ? "manage a remote doer on its own host" : "";
}


export function stopLine(live: readonly Agent[], remote: Entry[], day: string, page: string, ledger: readonly Record<string, unknown>[]) {
  if (remote.some(r => !live.some(a => a.id === r.id && Date.parse(a.createdAt) === Date.parse(r.created)))) {
    return "Remote roster unavailable. Verify all remaining doers before replacing the Doer line.";
  }
  return survivorLine(live, day, page, ledger);
}

// Mutable labels must not route a tagged doer into a less restricted account switch.
export function bornDoer(tag: unknown) {
  return typeof tag === "object" && tag !== null && "role" in tag && tag.role === "doer";
}
