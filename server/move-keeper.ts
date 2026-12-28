// The controller's side of a move that a person asked for (docs/research/move-account.md): the command saves the request, this keeper
// carries it out. It looks every 10 s while one is open: it waits for rest, looks at everything once more, sends the one switch, and
// proves from what Paseo shows where the agent is and that it works there. Each step is on disk before it is done, so a controller that
// restarts goes on from the file and never sends a second switch. Needs no word in the config.
import { closeSync, fsyncSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Review } from "mission-core/move-check.ts";
import type { PaseoPort, PortAgent, PortTimelineItem } from "mission-core/types.ts";
import { holds, isOpen, isSpent, ofAgent, readRequest, REQUEST_FILE, requestFile, requestText, type Saved, type State } from "../shared/move-request.ts";
import { tryFlock } from "./core/lock.ts";
import { RecoveryRefused } from "./recovery-receipt.ts";

export const LOOK_MS = 10_000;
const MIN = 60_000;
/** A request that could not start for so long is taken back; one that was sent and is not proven for so long is unknown. */
export const WAIT_MS = 60 * MIN, PROOF_MS = 10 * MIN;
/** How long a final file stays, how often an unchanged one says that it was looked at, how long one call may take. */
const KEEP_MS = 30 * 24 * 60 * MIN, LOOKED_MS = MIN, CALL_MS = MIN, TAIL = 200;

export type MovePort = Pick<PaseoPort, "agents" | "switchProvider" | "switching" | "failedSwitch" | "withdrawQueued" | "messageStands" | "timeline" | "moveModels" | "providerModes"> & { moveQueueClear?(id: string): Promise<boolean> };
export interface KeepMoves {
  ledgerDir: string;
  /** the ports for one look, as the other keepers have them; asked for only while a request is open */
  ports: () => Promise<{ ports: ({ name: string; id?: string; port: MovePort } | { name: string; error: string })[]; close: () => Promise<void> }>;
  /** the whole check again (src/mission/move-check.ts moveReview), with the request's own file out of its way */
  review: (s: Saved) => Promise<Review>;
  /** whether a keeper's switch, a stopped turn or a doer recovery is under way on this Paseo */
  other?: (place: string, port: MovePort) => Promise<boolean>;
  /** hears of the one switch before it goes: the keepers leave the agent where a person put it */
  sent?: (s: Saved) => void;
  /** and hears when it is proven that it did not go */
  back?: (s: Saved) => void;
  /** when the mission command of an agent with no tools last called home (a doer on its lead's token); 0: never */
  called?: (place: string, agentId: string) => number;
  say?: (line: string) => void;
  now?: () => number;
  everyMs?: number;
}

/** What a step says of a request; null: as it was. */
type Step = { state: State; code: string; message?: string; there?: true } | null;

const err = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const account = (provider: string | undefined): string => (provider ?? "").split("/")[0] ?? "";
const within = async <T>(p: Promise<T>, ms = CALL_MS): Promise<T> => {
  let ring: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([p, new Promise<never>((_, no) => { ring = setTimeout(() => no(new Error("no answer in " + ms / 1000 + " s")), ms); })]); } finally { clearTimeout(ring); }
};

/** The one message that the switch brings. */
export const moveWord = (s: Pick<Saved, "from" | "to">): string =>
  "A person moved this chat from account " + s.from + " to " + s.to + ". Your context is a handoff of your last turns. Call the Mission tool road, then say in one line what you go on with.";
/** A call of a Mission tool that ended well: of the mission server, or of Paseo's own server where the plugin gives them (mission_road). */
const missionCall = (i: PortTimelineItem): boolean => i.tool?.status === "completed" && /(^|[ _.])mission[ _.]/.test([i.tool.server, i.tool.tool, i.tool.name].join(" "));
/** What came after the switch: after Paseo's own item of it, or all of a tail that starts later than the switch went. */
export function afterSwitch(items: readonly PortTimelineItem[], s: Pick<Saved, "to" | "sent">): PortTimelineItem[] {
  const n = items.findLastIndex((i) => i.type === "provider_switch");
  if (n >= 0) return items[n]?.to === s.to ? items.slice(n + 1) : [];
  return items[0] && s.sent && items[0].at > s.sent ? [...items] : [];
}

/** Where the agent is after the switch went, and what is proven of it. It only reads, but for a switch that failed inside Paseo: that one is taken out of the queue. */
async function follow(s: Saved, port: MovePort | null, now: number, called: number): Promise<Step> {
  const late = now - Date.parse(s.sent ?? s.since) >= PROOF_MS;
  let a: PortAgent | undefined;
  try {
    if (!port) throw new Error("no port");
    a = (await within(port.agents("all"))).find((x) => x.id === s.agentId);
  } catch { return late && s.state === "moving" ? { state: "unknown", code: s.there ? "no_reply" : "reply_lost" } : null; }
  if (!a || a.status === "closed" || a.status === "archived") return { state: "unknown", code: "gone" };
  const here = account(a.provider);
  if (here === s.to) {
    const items = afterSwitch(await within(port.timeline?.(a.id, TAIL) ?? Promise.resolve([])).catch(() => []), s);
    const answered = !a.lastError && items.some((i) => i.type === "assistant_message" && !i.error), tools = items.some(missionCall) || called > Date.parse(s.sent ?? s.since);
    const same = a.createdAt === s.born && a.workspaceId === s.workspace && (a.model || null) === s.model && (a.mode || null) === s.mode && (a.thinking || null) === s.thinking;
    if (answered && tools && same) return { state: "moved", code: "done", there: true };
    if (!late) return { state: "moving", code: "tools", there: true };
    return !answered ? { state: "unknown", code: "no_reply", there: true } : !tools ? { state: "unknown", code: "no_tools", there: true }
      : { state: "unknown", code: "other_account", message: "The chat is on " + s.to + ", but not with the model, effort and permission that it had.", there: true };
  }
  // seen on the new account before: somebody moved it on, or back
  if (here !== s.from || s.there) return { state: "unknown", code: "other_account" };
  const failed = await within(port.failedSwitch?.(a.id) ?? Promise.resolve(null)).catch(() => null);
  // it did not open there. Left in the queue, the next message would try it again first, however old it is
  if (failed?.id === s.asked) return await within(port.withdrawQueued?.(a.id, s.asked) ?? Promise.resolve(false)).catch(() => false) ? { state: "refused", code: "declined" } : { state: "unknown", code: "reply_lost" };
  if (!late) return null;
  // given back only on a proof: read whole, not there, and the agent rests
  const stands = await within(port.messageStands?.(a.id, s.asked, s.sent) ?? Promise.resolve("unread" as const)).catch(() => "unread" as const);
  const waits = await within(port.switching?.(a.id) ?? Promise.resolve(true)).catch(() => true);
  return stands === "none" && !waits && a.status === "idle" && !a.busy ? { state: "refused", code: "not_taken" } : { state: "unknown", code: "reply_lost" };
}

const HOST = ["host", "daemon", "read", "unreadable"];
/** Why a request does not start now. */
async function waitsFor(s: Saved, r: Review, port: MovePort): Promise<Step> {
  const why = r.checks.at(-1), code = why?.code ?? "read";
  if (HOST.includes(code)) return { state: "pending", code: "host" };
  if (code === "pending") return { state: "pending", code: "guard" };
  if (code === "other") return { state: "pending", code: "other_move" };
  if (code === "changed") return null;
  if (code !== "running" && code !== "busy") return { state: "refused", code, ...(why ? { message: why.message } : {}) };
  const a = (await within(port.agents("all"))).find((x) => x.id === s.agentId);
  if (a?.asks?.length) return { state: "pending", code: "permission" };
  return { state: "pending", code: await within(port.moveQueueClear?.(s.agentId) ?? Promise.resolve(true)) ? "turn" : "messages" };
}
/** Why the new account cannot take the agent as it is; "" when it can. */
async function misfit(s: Saved, port: MovePort): Promise<string> {
  const a = (await within(port.agents("all"))).find((x) => x.id === s.agentId);
  if (s.model !== null) {
    const list = await within(port.moveModels?.(s.to, a?.cwd ?? "") ?? Promise.reject(new Error("no list"))).catch(() => null);
    if (!list) return "The models of the new account could not be read.";
    const m = list.find((x) => x.id === s.model || (s.model !== null && x.names.includes(s.model)));
    if (!m) return "The new account does not have this model.";
    if (s.thinking !== null && !m.efforts.includes(s.thinking)) return "The new account does not have this effort for this model.";
  }
  const modes = s.mode === null ? [] : (await within(port.providerModes?.([s.to]) ?? Promise.resolve<Record<string, string[]>>({})).catch(() => ({} as Record<string, string[]>)))[s.to] ?? [];
  return s.mode === null || modes.includes(s.mode) ? "" : "The new account does not have this permission mode.";
}

export interface MoveKeeper { look: () => Promise<void>; close: (waitMs?: number) => Promise<void> }
export function keepMoves(o: KeepMoves): MoveKeeper {
  const now = o.now ?? Date.now, iso = (): string => new Date(now()).toISOString(), odd = new Set<string>();
  const path = (id: string): string => join(o.ledgerDir, requestFile(id));
  const read = (id: string): Saved | null => { let text: string; try { text = readFileSync(path(id), "utf8"); } catch (e) { if (e instanceof Error && "code" in e && e.code === "ENOENT") return null; throw e; } return readRequest(text); };
  const flush = (): void => { const d = openSync(o.ledgerDir, "r"); try { fsyncSync(d); } finally { closeSync(d); } };
  const list = (): Saved[] => {
    let names: string[] = [];
    try { names = readdirSync(o.ledgerDir); } catch { return []; }
    return names.flatMap((n) => {
      const id = REQUEST_FILE.exec(n)?.[1];
      if (!id) return [];
      try { const s = read(id); odd.delete(n); return s ? [s] : []; }
      catch { if (!odd.has(n)) { odd.add(n); o.say?.("move: " + join(o.ledgerDir, n) + " does not read: that move is not carried out"); } return []; }
    });
  };
  /** The request as this step leaves it, on disk before anything follows from it. */
  const save = (s: Saved, x: Step, more: { sent?: string } = {}): Saved => {
    const same = !x || (x.state === s.state && x.code === s.code && x.message === s.message), there = s.there ?? x?.there;
    if (same && there === s.there && !more.sent && now() - Date.parse(s.looked) < LOOKED_MS) return s;
    const { message: _, ...rest } = s, at = iso();
    const next: Saved = same ? { ...s, looked: at, ...(there ? { there } : {}) } : { ...rest, state: x.state, code: x.code, ...(x.message ? { message: x.message } : {}), revision: s.revision + 1, since: at, looked: at, ...more, ...(there ? { there } : {}) };
    const file = path(s.requestId), fd = openSync(file + ".tmp", "w", 0o600);
    try { writeFileSync(fd, requestText(next)); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(file + ".tmp", file);
    flush();
    if (!same && next.state === "refused" && next.sent) { try { o.back?.(next); } catch (e) { o.say?.("move: " + s.mission + ": the accounts' memory was not written: " + err(e)); } }
    if (!same) o.say?.("move: " + s.mission + " " + s.part + " from " + s.from + " to " + s.to + ": " + next.state + ", " + next.code);
    return next;
  };
  /** The one switch. Nothing here, and nothing after a restart, sends it again. */
  const send = async (s0: Saved, port: MovePort): Promise<Saved> => {
    const s = save(s0, { state: "moving", code: "switch" }, { sent: iso() });
    try { o.sent?.(s); } catch (e) { o.say?.("move: " + s.mission + ": the accounts' memory was not written: " + err(e)); }
    try {
      if (!port.switchProvider) return save(s, { state: "refused", code: "declined" });
      await within(port.switchProvider(s.agentId, { provider: s.to, model: s.model, mode: s.mode, thinking: s.thinking }, moveWord(s), s.asked));
      return s;
    } catch (e) {
      // Paseo said no. It says so too when this message is in its queue already
      const stands = e instanceof RecoveryRefused ? await within(port.messageStands?.(s.agentId, s.asked, s.sent) ?? Promise.resolve("unread" as const)).catch(() => "unread" as const) : "unread";
      return stands === "seen" ? s : save(s, stands === "none" ? { state: "refused", code: "declined" } : { state: "unknown", code: "reply_lost" });
    }
  };
  const start = async (s: Saved, port: MovePort | null, before: boolean): Promise<Saved> => {
    if (now() - Date.parse(s.at) >= WAIT_MS) return save(s, { state: "refused", code: "waited" });
    if (before) return save(s, { state: "pending", code: "other_move" });
    if (!port) return save(s, { state: "pending", code: "host" });
    let r: Review;
    try {
      r = await within(o.review(s));
      if (!r.canMove && !r.canWait) return save(s, await waitsFor(s, r, port));
      if (r.checkId !== s.checkId) return save(s, { state: "refused", code: "check" });
      if (!r.canMove) return save(s, await waitsFor(s, r, port));
      if (await o.other?.(s.place, port)) return save(s, { state: "pending", code: "other_move" });
      const no = await misfit(s, port);
      if (no !== "") return save(s, { state: "refused", code: "model", message: no });
    } catch { return save(s, { state: "pending", code: "host" }); }
    return send(s, port);
  };
  const lookOnce = async (): Promise<void> => {
    const all = list();
    for (const s of all) if (!isOpen(s) && now() - Date.parse(s.since) >= KEEP_MS) rmSync(path(s.requestId), { force: true });
    // one that a later request followed is not looked at again
    const mine = all.filter((s) => isOpen(s) && !isSpent(s, now()) && ofAgent(all, s.place, s.agentId).at(-1) === s).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.requestId < b.requestId ? -1 : 1));
    if (!mine.length || closed) return;
    const got = await o.ports().catch((e: unknown) => { o.say?.("move: " + err(e)); return { ports: [], close: async () => {} }; });
    try {
      const at = new Map(mine.map((s) => [s.requestId, s]));
      // each Paseo on its own; on one of them in the order asked
      await Promise.all([...new Set(mine.map((s) => s.place))].map(async (place) => {
        const one = got.ports.find((x) => "port" in x && (x.id ?? x.name) === place), port = one && "port" in one ? one.port : null, here = mine.filter((s) => s.place === place);
        for (const [n, x] of here.entries()) {
          if (closed) return;
          const [project = "", slug = ""] = x.mission.split("/");
          const free = await tryFlock(join(o.ledgerDir, project, "." + slug + ".lock"), 0);
          if (free === "busy") continue;
          try {
            const s = read(x.requestId);
            if (!s || !isOpen(s)) { at.delete(x.requestId); continue; }
            const before = here.slice(0, n).some((y) => { const z = at.get(y.requestId); return z !== undefined && holds(z, now()); });
            at.set(s.requestId, s.state === "pending" ? await start(s, port, before) : save(s, await follow(s, port, now(), o.called?.(s.place, s.agentId) ?? 0)));
          } catch (e) { o.say?.("move: " + x.mission + ": " + err(e)); } finally { await free(); }
        }
      }));
    } finally { await got.close().catch(() => {}); }
  };
  let closed = false, busy: Promise<void> | null = null;
  const look = (): Promise<void> => (busy ??= lookOnce().catch((e: unknown) => { o.say?.("move: " + err(e)); }).finally(() => { busy = null; }));
  const timer = (o.everyMs ?? LOOK_MS) > 0 ? setInterval(() => { void look(); }, o.everyMs ?? LOOK_MS) : undefined;
  // the timer does not keep the process up (a Node timer has unref; the DOM types say a number)
  const unref: unknown = timer === undefined ? undefined : Reflect.get(Object(timer), "unref");
  if (typeof unref === "function") unref.call(timer);
  return {
    look,
    close: async (waitMs = 10_000) => {
      closed = true;
      clearInterval(timer);
      if (busy) await within(busy, waitMs).catch(() => {});
    },
  };
}
