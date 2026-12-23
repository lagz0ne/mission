// A slot on the handoff page follows the live order. A worktree stays with its agent until stop.
type Agent = { id: string; createdAt: string };
type Entry = { id: string; created: string };
export function uniqueDoers<T extends { id: string }>(agents: readonly T[]): T[] {
  return [...new Map(agents.map(a => [a.id, a])).values()];
}

export function slots(page: string) {
  const line = /^Doer:.*$/m.exec(page)?.[0] ?? "";
  const parts = line.split(/;\s*(?=(?:second|third):)/i);
  return ["Doer", "second", "third"].map(label => {
    const items = parts.filter(p => p.toLowerCase().startsWith(label.toLowerCase() + ":"));
    const m = items.length === 1 ? /^[^:]+:\s*`?([0-9A-Za-z][0-9A-Za-z-]{6,79})`?\s*(?:\((?:\d{4}-)?\d\d-\d\d(?:[ T]\d\d:\d\d)?\)|\(<date>\))?\s*(.*)$/i.exec(items[0] ?? "") : null;
    return { id: m?.[1] ?? "", reason: m?.[2]?.trim() ?? "" };
  });
}

function reason(text: string) {
  return !/[\r\n]|;\s*(second|third):/i.test(text) && (text.replaceAll("<why>", "").match(/\p{L}/gu) ?? []).length >= 2;
}

export function ordered(doers: readonly Entry[]) {
  return uniqueDoers(doers).sort((a, b) => (Date.parse(a.created) || 0) - (Date.parse(b.created) || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function assigned(page: string, all: readonly Entry[], i: number): boolean {
  const slot = slots(page)[i];
  return !!slot?.id && !!all[i]?.id.startsWith(slot.id) && all.filter(a => a.id.startsWith(slot.id)).length === 1 && (!i || reason(slot.reason));
}

export function doerCapSays({ key, doers, me, page }: { key: string; doers: readonly Entry[]; me: string; page: string }): string {
  const all = ordered(doers), i = all.findIndex(a => a.id === me), a = all[0]?.id ?? "", b = all[1]?.id ?? "";
  if (i <= 0) return "";
  if (i >= 3) return `${key} has 3 doers: at most 3. A fourth (${me.slice(0, 7)}) writes nothing here. Ask the lead to close one first.`;
  if (assigned(page, all, i)) return "";
  if (i === 2) return `${key} has 2 other doers. A third (${me.slice(0, 7)}) needs a reason on the page's Doer line: Doer: ${a} (<date>); second: ${b} (<date>) <why>; third: ${me} (<date>) <why>. Ask the lead to write it.`;
  return `${key} has a doer (${a.slice(0, 7)}). A second (${me.slice(0, 7)}) needs a reason on the page's Doer line: Doer: ${a.slice(0, 8)} (<date>); second: ${me.slice(0, 8)} (<date>) <why>. Ask the lead to write it.`;
}

export function startRefusal(key: string, live: readonly Agent[], second?: string, third?: string): string {
  const first = live[0];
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
  const current = slots(page);
  const prior = live.map((a, i) => {
    const date = new Date(Date.parse(a.createdAt) || Date.parse(day)).toISOString().slice(0, 10);
    if (!i) return `${a.id} (${date})`;
    const onPage = current.find(x => x.id && a.id.startsWith(x.id) && reason(x.reason));
    const previous = ledger.findLast(l => typeof l.text === "string" && l.text.startsWith(`decided: doer ${a.id} start:`));
    const saved = /; (?:second|third): (.+): /.exec(String(previous?.text ?? ""))?.[1];
    return `second: ${a.id} (${date}) ${onPage?.reason ?? saved ?? "<why>"}`;
  });
  const prefix = live.length === 2 ? "third: " : live.length ? "second: " : "";
  return "Put on the page: Doer: " + [...prior, `${prefix}${id} (${day})${why ? " " + why : ""}`].join("; ");
}
