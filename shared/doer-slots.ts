// A slot on the handoff page follows the live order. A worktree stays with its agent until stop.
/** How many doers a mission may have (the human, 12-24: five), the ones on other hosts too. */
export const MAX_DOERS = 5;
/** The places after the first, in order: the start flags, the tool fields and the labels on the page's Doer line. */
export const ORDINALS = ["second", "third", "fourth", "fifth"] as const;
export type Ordinal = (typeof ORDINALS)[number];
/** The words for a count of live doers. */
const COUNTS = ["no", "one", "two", "three", "four"];
/** What the tools say of each place's field. */
export const PLACES = ORDINALS.map((label, i) => ({ label, says: `start, adopt: a ${label} doer while ${COUNTS[i + 1]} ${i === 0 ? "runs" : "run"}, and why` }));
export const REVIEWER_SAYS = "start, adopt: the mission's one reviewer, not a doer: a worktree of its own, its model from the config, its one write a verdict. stop, set and answer name it by id";
/** The start flag of each place, and how the usage line shows them. */
export const PLACE_FLAGS: readonly string[] = ORDINALS.map((o) => `--${o}`);
export const PLACE_USE = `[${PLACE_FLAGS.map((x) => `${x} "<why>"`).join(" | ")}]`;
/** The branch of a reviewer's own worktree, beside the mission's branch (a second doer's is -d2), and who has a worktree by its branch. */
export const reviewerBranch = (base: string): string => `${base}-r`;
export const treeOf = (branch: string): { hand: "doer" | "reviewer"; who: string; of: string; next: string; base: string } =>
  ({ ...(branch.endsWith("-r") ? { hand: "reviewer" as const, who: "the reviewer", of: "the reviewer", next: "a next reviewer" } : { hand: "doer" as const, who: "a second doer", of: "a doer", next: "a next second doer" }), base: branch.replace(/-(?:d\d|r)$/, "") });
/** The usage of the two commands for an agent that works without a place (shared/crew-see.ts), and of the reviewer's flag, once for both. */
export const ADOPT_USE = `mission doer start|adopt <project>/<slug> … --reviewer | mission doer adopt <project>/<slug> "<why>" --id <id> ${PLACE_USE} | mission doer close <project>/<slug> "<why>" --id <id>`;
/** What the ledger says of the model a doer runs on. */
export const modelSays = (a: { provider?: string; model?: string | null; thinking?: string | null; mode?: string | null }): string =>
  `model ${a.provider ?? "?"}${a.model ? "/" + a.model : ""}, effort ${a.thinking ?? "?"}, mode ${a.mode ?? "?"}`;
const ANY = ORDINALS.join("|");
const MARKS = new RegExp("(?:^Doer|\\b(?:" + ANY + ")):", "gi");
const SAVED = new RegExp("; (?:" + ANY + "): (.+?): ");

/** An agent's birth: when, and the tag it got. */
export interface Born { createdAt: string; metadata?: Record<string, unknown> }
export const bornAs = (a: Pick<Born, "metadata">): Record<string, unknown> => { const t = a.metadata?.mission; return t !== null && typeof t === "object" ? t as Record<string, unknown> : {}; };
/** When an agent became a doer: its birth, or its adoption (the tag's since). The places are in this order. */
export const doerSince = (a: Born): string => { const s = bornAs(a).since; return typeof s === "string" && Number.isFinite(Date.parse(s)) ? s : a.createdAt; };
type Agent = Born & { id: string };
type Entry = { id: string; created: string };
export function uniqueDoers<T extends { id: string }>(agents: readonly T[]): T[] {
  return [...new Map(agents.map(a => [a.id, a])).values()];
}

/** The linked Stop hook carries this same parser, with no imports on that host. */
export function doerLineParser(ORDINALS: readonly string[]) {
  const ANY = ORDINALS.join("|");
  const SPLIT = new RegExp("(?:[;,]\\s*|\\s+)(?=(?:" + ANY + "):)", "i");
  const LABEL = new RegExp("(?:^|[;,]|\\s)\\s*(?:" + ANY + "):", "i");
  function slots(page: string) {
    const line = /^Doer:.*$/m.exec(page)?.[0] ?? "";
    const parts = line.split(SPLIT);
    return ["Doer", ...ORDINALS].map(label => {
      const items = parts.filter(p => p.toLowerCase().startsWith(label.toLowerCase() + ":"));
      const m = items.length === 1 ? /^[^:]+:\s*`?([0-9A-Za-z][0-9A-Za-z-]{6,79})`?\s*(?:\((?:\d{4}-)?\d\d-\d\d(?:[ T]\d\d:\d\d)?\)|\(<date>\))?\s*(.*)$/i.exec(items[0] ?? "") : null;
      return { id: m?.[1] ?? "", reason: m?.[2]?.trim() ?? "" };
    });
  }

  const normalized = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  /** The ids of the line, by place; "" for one with no reason of its own, or after a place that has none. */
  function pageIds(page: string) {
    const whys: string[] = [];
    let ok = true;
    return slots(page).map((s, i) => {
      if (i === 0) return s.id;
      const why = normalized(s.reason);
      ok = ok && reason(s.reason) && !whys.includes(why);
      whys.push(why);
      return ok ? s.id : "";
    });
  }

  function reason(text: string) {
    return !/[\r\n]/.test(text) && !LABEL.test(text) && (text.replaceAll("<why>", "").match(/\p{L}/gu) ?? []).length >= 2;
  }

  return { slots, pageIds, normalized, reason };
}
const { slots, pageIds, normalized, reason } = doerLineParser(ORDINALS);
export { slots, pageIds };

export function ordered(doers: readonly Entry[]) {
  return uniqueDoers(doers).sort((a, b) => (Date.parse(a.created) || 0) - (Date.parse(b.created) || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function assigned(page: string, all: readonly Entry[], i: number): boolean {
  const slot = slots(page)[i];
  return !!slot?.id && !!all[i]?.id.startsWith(slot.id) && all.filter(a => a.id.startsWith(slot.id)).length === 1 && pageIds(page)[i] === slot.id;
}

/** The Doer line for these ids, oldest first, with its words to fill in. */
export function lineFor(ids: readonly string[]): string {
  return ids.map((id, i) => (i === 0 ? `Doer: ${id} (<date>)` : `${ORDINALS[i - 1]}: ${id} (<date>) <why>`)).join("; ");
}

/** While the lead fills in the page, each extra doer through this one needs its own reason. */
function covered(page: string, all: readonly Entry[], i: number, starts: Record<string, string>): boolean {
  const line = slots(page), used = new Set<string>();
  return all.slice(1, i + 1).every(({ id }, index) => {
    const slot = line[index + 1];
    const written = slot?.id && id.startsWith(slot.id) && all.filter(a => a.id.startsWith(slot.id)).length === 1 ? slot.reason : "";
    const why = reason(written) ? written : starts[id] ?? "";
    if (!reason(why) || used.has(normalized(why))) return false;
    used.add(normalized(why));
    return true;
  });
}

export function doerCapSays({ key, doers, me, page, startReasons }: { key: string; doers: readonly Entry[]; me: string; page: string; startReasons?: Record<string, string> }): string {
  const all = ordered(doers), i = all.findIndex(a => a.id === me);
  if (i <= 0) return "";
  if (i >= MAX_DOERS) return `${key} has ${MAX_DOERS} doers: at most ${MAX_DOERS}. One more (${me.slice(0, 7)}) writes nothing here. Ask the lead to close one first.`;
  if (assigned(page, all, i)) return "";
  if (startReasons && covered(page, all, i, startReasons)) return "";
  const ids = all.slice(0, i + 1).map(a => (i === 1 ? a.id.slice(0, 8) : a.id));
  const has = i === 1 ? `a doer (${ids[0]!.slice(0, 7)})` : `${i} other doers`;
  return `${key} has ${has}. A ${ORDINALS[i - 1]} (${me.slice(0, 7)}) needs a reason on the page's Doer line: ${lineFor(ids)}. Ask the lead to write it.`;
}

/** The place a start asks for, and its reason; none for the first doer. */
export function asked(f: Readonly<Record<string, string | undefined>>): { label: Ordinal; why: string } | undefined {
  const label = ORDINALS.find(o => f[o] !== undefined);
  return label === undefined ? undefined : { label, why: f[label] ?? "" };
}

/** "" when a start may go, else the line that refuses it. f: the reasons given, by place; prior: the reasons of the live extra
 *  doers. adopt: the agent to adopt, for the words of that command. */
export function startRefusal(key: string, live: readonly Agent[], f: Readonly<Record<string, string | undefined>> = {}, prior: readonly string[] = [], adopt = ""): string {
  const n = live.length, given = ORDINALS.filter(o => f[o] !== undefined), one = given[0], next = ORDINALS[n - 1], go = adopt === "" ? "start" : "adopt", cmd = `mission doer ${go} ${key} ${adopt === "" ? '"<brief>"' : `"<why>" --id ${adopt}`}`;
  if (n >= MAX_DOERS) return `${key} has ${n} doers (${live.map(a => a.id.slice(0, 7)).join(", ")}): at most ${MAX_DOERS}. ${adopt === "" ? "" : `${adopt} is not adopted. `}Stop one first: mission doer stop ${key} --id <id>`;
  if (given.length > 1) return `give only one of ${given.map(o => "--" + o).join(" and ")}`;
  if (one === "second" && n === 0) return `${key} has no doer: ${go} the first without --second`;
  const wants = one === undefined ? n : ORDINALS.indexOf(one) + 1;
  if (wants > n) return `${key} needs ${COUNTS[wants]} active doers before --${one}`;
  if (next === undefined) return "";
  if (one !== next) return n === 1
    ? `${key} has a doer (${live[0]!.id.slice(0, 7)}): stop it first: mission doer stop ${key}, or ${go} a second with --second "<why>"`
    : `${key} has ${COUNTS[n]} doers: ${go} a ${next} with --${next} "<why>"`;
  const why = f[next] ?? "";
  if (!reason(why)) return `give the reason of the ${next}: ${cmd} --${next} "<why>"`;
  return prior.some(p => p !== "" && normalized(p) === normalized(why)) ? `give a distinct reason for the ${next} doer` : "";
}

/** After a stop, fill the free tree: the one of the new doer's place when it is free, else the lowest. Never move a remaining doer to another branch. */
export function siblingSlot(live: readonly Agent[], trees: Map<string, { br: string; id: string }>, base: string): number {
  const occupied = new Set([...trees.values()].filter(t => live.some(a => a.id === t.id)).map(t => t.br));
  const order = [live.length + 1, ...ORDINALS.map((_, i) => i + 2)];
  return order.find(n => n <= MAX_DOERS && !occupied.has(`${base}-d${n}`)) ?? 1;
}

const labelAt = (i: number) => (i === 0 ? "" : `${ORDINALS[i - 1]}: `);

export function doerLine(live: readonly Agent[], id: string, day: string, why: string, page: string, ledger: readonly Record<string, unknown>[]) {
  return survivorLine(live, day, page, ledger) + (live.length ? "; " : " ") + `${labelAt(live.length)}${id} (${day})${why ? " " + why : ""}`;
}

export function priorReason(a: Agent | undefined, page: string, ledger: readonly Record<string, unknown>[]) {
  if (!a) return "";
  const onPage = slots(page).find(x => x.id && a.id.startsWith(x.id) && reason(x.reason));
  const previous = ledger.findLast(l => l.kind === "step" && l.stream === "-" && typeof l.text === "string" && ["start", "adopt"].some((v) => String(l.text).startsWith(`decided: doer ${a.id} ${v}:`)));
  const saved = typeof previous?.slotReason === "string" ? previous.slotReason : SAVED.exec(String(previous?.text ?? ""))?.[1];
  return onPage?.reason ?? saved ?? "";
}

/** The reasons of the live doers after the first: a start gives another. */
export function priorReasons(live: readonly Agent[], page: string, ledger: readonly Record<string, unknown>[]) {
  return live.slice(1).map(a => priorReason(a, page, ledger));
}

export function survivorLine(live: readonly Agent[], day: string, page: string, ledger: readonly Record<string, unknown>[]) {
  // a doer past the limit has no place on the line
  const prior = live.slice(0, MAX_DOERS).map((a, i) => {
    const date = new Date(Date.parse(doerSince(a)) || Date.parse(day)).toISOString().slice(0, 10);
    const why = priorReason(a, page, ledger);
    return `${labelAt(i)}${a.id} (${date})${why ? " " + why : i ? " <why>" : ""}`;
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
  if (page.match(line)?.length !== 1 || !all.length || all.length > MAX_DOERS || uniqueDoers(all).length !== all.length) return false;
  const marks = page.match(line)![0]!.match(MARKS);
  return marks?.length === all.length && all.every((_,i) => assigned(page, all, i));
}

export function mixedCap(local: readonly Entry[], remote: Entry[], page: string, me: string) {
  if (!remote.length) return null;
  const all = ordered([...local,...remote]);
  const valid = all.every(a => !!a.id && Number.isFinite(Date.parse(a.created))) && all.length === local.length + remote.length && local.some(a => a.id === me) && exactRoster(all, page);
  return valid ? "" : `check the complete Doer line and remote assignments: at most ${MAX_DOERS} doers`;
}

// A page-only grant cannot take a position already occupied by a labelled doer.
export function pageOnlyCap(local: readonly Entry[], page: string, me: string) {
  const i = pageIds(page).findIndex(id => id && me.startsWith(id));
  return i >= local.length ? "" : `the Doer line conflicts with the active doers: at most ${MAX_DOERS} doers`;
}

/** The line for a mission whose lead runs on another host. */
export const farSays = (key: string): string =>
  `the lead of ${key} runs on another host: from here mission doer runs a doer at home only. Its lead starts the doer there with its doer tool. Tell it: mission send ${key} "<the work>"`;
export function managementRefusal(remote: Entry[], sub: string, id = "") {
  if (sub === "start" || !remote.length) return "";
  if (!id) return "give --id for a local doer when a remote doer is assigned";
  return remote.some(x => x.id.startsWith(id)) ? "manage a remote doer on its own host" : "";
}


export function stopLine(live: readonly Agent[], remote: Entry[], day: string, page: string, ledger: readonly Record<string, unknown>[]) {
  if (remote.some(r => !live.some(a => a.id === r.id && Date.parse(doerSince(a)) === Date.parse(r.created)))) {
    return "Remote roster unavailable. Verify all remaining doers before replacing the Doer line.";
  }
  return survivorLine(live, day, page, ledger);
}

// Mutable labels must not route a tagged doer into a less restricted account switch.
export function bornDoer(tag: unknown) {
  return typeof tag === "object" && tag !== null && "role" in tag && tag.role === "doer";
}
/** Tagged at birth as a hand of a mission, its doer or its reviewer: never its lead, whatever its labels say. */
export function bornHand(tag: unknown) {
  return bornDoer(tag) || (typeof tag === "object" && tag !== null && "role" in tag && tag.role === "reviewer");
}
