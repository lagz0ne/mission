// The controller's side of a move that a person asked for (docs/research/move-account.md): the command saves the request, this keeper
// carries it out. It looks every 10 s while one is open: it waits for rest, looks at everything once more, sends the one switch, and
// proves from what Paseo shows where the agent is and that it works there. The long look holds no lock; what can change since is asked
// once more in one short step under the mission's lock (gate), directly before the switch. Each step is on disk before it is done, so a controller that
// restarts goes on from the file and never sends a second switch. Needs no word in the config.
import { closeSync, fsyncSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { MoveRead, Review } from "mission-core/move-check.ts";
import type { PaseoPort, PortAgent, PortTimelineItem } from "mission-core/types.ts";
import { age, guardsQueue, hasWords, holds, isFollowed, latestRequest, isOpen, isSpent, readRequest, REQUEST_FILE, requestFile, requestText, type Saved, type State } from "../shared/move-request.ts";
import { bornHand, doerSince, ordered } from "../shared/doer-slots.ts";
import { tryFlock } from "./core/lock.ts";
import { RecoveryRefused } from "./recovery-receipt.ts";

export const LOOK_MS = 10_000;
const MIN = 60_000;
/** A request that could not start for so long is taken back; one that was sent and is not proven for so long is unknown. */
export const WAIT_MS = 60 * MIN, PROOF_MS = 10 * MIN;
/** How long a final file stays, how often an unchanged one says that it was looked at, how long one call may take, and all of the gate. */
const KEEP_MS = 30 * 24 * 60 * MIN, LOOKED_MS = MIN, CALL_MS = MIN, TAIL = 200;
export const GATE_MS = 4_000;

export type MovePort = Pick<PaseoPort, "agents" | "switchProvider" | "switching" | "failedSwitch" | "withdrawQueued" | "letGo" | "messageStands" | "timeline" | "moveModels" | "providerModes" | "serverId"> & Pick<MoveRead, "moveAgents" | "moveQueueClear" | "moveProfiles">;
export interface KeepMoves {
  ledgerDir: string;
  /** the ports for one look, as the other keepers have them; asked for only while a request is open */
  ports: () => Promise<{ ports: ({ name: string; id?: string; port: MovePort } | { name: string; error: string })[]; close: () => Promise<void> }>;
  /** the whole check again (src/mission/move-check.ts moveReview), with the request's own file out of its way */
  review: (s: Saved) => Promise<Review>;
  /** reads whether a keeper's switch, a stopped turn or a doer recovery is under way on this Paseo. What it gives says so for the
   *  moment it is asked, with no wait in it: directly before the switch */
  other?: (place: string, port: MovePort) => Promise<() => boolean>;
  /** hears of the one switch before it goes: the keepers leave the agent where a person put it */
  sent?: (s: Saved) => void;
  /** its failed switch is about to be taken out of the queue: what waits behind it has to be let go */
  takesOut?: (s: Saved) => void;
  /** it is proven that the switch did not go, before the request says so: the keepers may move the agent, and what waited behind it goes on */
  back?: (s: Saved, port: MovePort) => Promise<void>;
  /** when the last mission command that went well began, of an agent with no tools (a doer on its lead's token); 0: never */
  called?: (place: string, agentId: string) => number;
  say?: (line: string) => void;
  now?: () => number;
  everyMs?: number;
}

/** What a step says of a request. queued: whether a switch stands in the agent's queue; none: it does not read. */
type Step = { state: State; code: string; there?: true; queued?: boolean };
type Agreement = NonNullable<Review["at"]>;

const err = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const account = (provider: string | undefined): string => (provider ?? "").split("/")[0] ?? "";
const within = async <T>(p: Promise<T> | undefined, ms = CALL_MS): Promise<T> => {
  if (!p) throw new Error("this daemon does not say");
  let ring: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([p, new Promise<never>((_, no) => { ring = setTimeout(() => no(new Error("no answer in " + ms / 1000 + " s")), ms); })]); } finally { clearTimeout(ring); }
};

/** The one message that the switch brings. */
export const moveWord = (s: Pick<Saved, "from" | "to">): string =>
  "A person moved this chat from account " + s.from + " to " + s.to + ". Your context is a handoff of your last turns. Call the Mission tool road, then say in one line what you go on with.";
/** A call of a Mission tool that ended well: of the mission server, or of Paseo's own server where the plugin gives them (mission_road). */
const missionCall = ({ tool: t }: PortTimelineItem): boolean => t?.status === "completed" && (t.server === "mission" || (t.server === "paseo" && t.tool.startsWith("mission_")));

async function original(s: Saved, port: MovePort): Promise<PortAgent | undefined> {
  if (await within(port.serverId?.()) !== s.server) throw new Error("different server");
  const rows = (await within(port.agents("all"))).filter(x => x.id === s.agentId), a = rows[0];
  if (rows.length > 1 || (a && (a.createdAt !== s.born || a.workspaceId !== s.workspace))) throw new Error("different agent");
  return a;
}

/** Where the agent is after the switch went, and what is proven of it. It only reads. "failed": the switch did not open there, and stands first in the queue. */
async function follow(s: Saved, port: MovePort | null, now: number, called: number, witnessed: Map<string, number>): Promise<Step | "failed"> {
  const late = age(s.sent ?? s.since, now) >= PROOF_MS;
  let a: PortAgent | undefined;
  try {
    if (!port) throw new Error("no port");
    a = await original(s, port);
  } catch { return late && s.state === "moving" ? { state: "unknown", code: s.there ? "no_reply" : "reply_lost" } : { state: s.state, code: s.code }; }
  if (!a || a.status === "closed" || a.status === "archived") return { state: "unknown", code: "gone" };
  const queued = await within(port.switching?.(a.id)).catch(() => undefined), here = account(a.provider), stands = () => within(port.messageStands?.(a.id, s.asked, s.seen)).catch(() => "unread" as const);
  if (here === s.to) {
    const items = queued === false ? await within(port.timeline?.(a.id, TAIL)).catch(() => null) : [];
    if (!items) return { state: "unknown", code: "no_reply", there: true, queued };
    const message = items.findLastIndex((i) => i.type === "user_message" && i.messageId === s.asked);
    const n = items.findLastIndex((i) => i.type === "provider_switch");
    const proved = message >= 0 && n > message && items[n]?.to === s.to && items.findIndex((i, j) => j > message && i.type === "provider_switch") === n;
    const after = proved ? items.slice(n + 1) : [];
    // Both observations use this controller's monotonic clock. Restart loses the witness.
    if (proved && s.part !== "lead" && !witnessed.has(s.requestId)) witnessed.set(s.requestId, performance.now());
    const answered = !a.lastError && after.some((i) => i.type === "assistant_message" && !i.error);
    const tools = after.some(missionCall) || called > (witnessed.get(s.requestId) ?? Infinity);
    const same = (a.model || null) === s.model && (a.mode || null) === s.mode && (a.thinking || null) === s.thinking;
    if (answered && tools && same) return { state: "moved", code: "done", there: true, queued };
    return { ...(!late ? { state: "moving", code: "tools" } : { state: "unknown", code: !answered ? "no_reply" : !tools ? "no_tools" : "settings" }), there: true, queued };
  }
  // seen on the new account before: somebody moved it on, or back
  if (here !== s.from || s.there) return { state: "unknown", code: "other_account", queued };
  const failed = await within(port.failedSwitch?.(a.id)).catch(() => null);
  if (failed?.id === s.asked) {
    if (failed.to !== s.to) return { state: "unknown", code: "reply_lost", queued: true };
    return "failed";
  }
  if (!late) return { state: s.state, code: s.code, queued };
  // given back only on a proof: read whole, not there, and the agent rests
  return queued === false && a.status === "idle" && !a.busy && await stands() === "none" ? { state: "refused", code: "not_taken", queued } : { state: "unknown", code: "reply_lost", queued };
}

const AWAY: Step = { state: "pending", code: "host" };
/** Why a request does not start now, by the check's last word. */
async function waitsFor(s: Saved, r: Review, port: MovePort): Promise<Step> {
  const code = r.checks.at(-1)?.code ?? "read";
  if (code === "pending") return { state: "pending", code: "guard" };
  if (code === "other" || code === "switch_pending") return { state: "pending", code: "other_move" };
  if (code === "changed") return { state: s.state, code: s.code };
  // what did not answer, and what has no words, is no refusal
  if (code !== "running" && code !== "busy") return hasWords("refused", code) ? { state: "refused", code } : AWAY;
  const a = await original(s, port);
  return { state: "pending", code: a?.asks?.length ? "permission" : await within(port.moveQueueClear?.(s.agentId)) ? "turn" : "messages" };
}
/** Why the new account cannot take the agent as it is, by its code; "" when it can. */
async function misfit(at: Agreement, port: MovePort): Promise<string> {
  const cwd = (await within(port.agents("all"))).find((x) => x.id === at.agentId)?.cwd ?? "", list = await within(port.moveModels?.(at.to, cwd)).catch(() => null);
  if (!list) return "models";
  const m = list.find((x) => x.id === at.model || x.names.some((n) => n === at.model));
  if (!m) return "model";
  if (at.thinking !== null && !m.efforts.includes(at.thinking)) return "effort";
  return at.mode === null || (await within(port.providerModes?.([at.to])).catch(() => null))?.[at.to]?.includes(at.mode) ? "" : "mode";
}
/** Reads the one last time what can change after the look: it is this machine, the agent stands as agreed and rests, nothing waits in its
 *  queue. Fails when one of these is not so, or does not read. Gives when the agent changed last, and whether another move is under way. */
async function gate(at: Agreement, port: MovePort, other: KeepMoves["other"], proof: NonNullable<Review["proof"]>, ports: Map<string, MovePort>): Promise<{ seen: string; others: () => boolean }> {
  if (!port.serverId || !port.moveAgents || !port.moveQueueClear || !port.switchProvider) throw new Error("this daemon cannot say it");
  const others = await other?.(at.place, port) ?? (() => false);
  const team: PortAgent[] = [];
  const add = (place: string, rows: PortAgent[]) => {
    for (const a of rows) if (a.labels.project + "/" + a.labels.mission === at.mission &&
      (a.status !== "closed" || (place === "home" && a.labels.role === "doer"))) team.push(a);
  };
  const target = await port.moveProfiles?.(at.from, at.to);
  if (!target?.enabled || !target.separate || target.family !== proof.family) throw new Error("profile changed");
  for (const place of proof.places) if (place !== at.place) {
    const peer = ports.get(place);
    if (!peer?.moveAgents || await peer.serverId?.() !== (place === "home" ? proof.home : place)) throw new Error("missing peer");
    add(place, await peer.moveAgents());
  }
  const [server, rows, clear] = await Promise.all([port.serverId(), port.moveAgents(), port.moveQueueClear(at.agentId)]);
  add(at.place, rows);
  const leads = team.filter(x => x.labels.role === "lead" && !bornHand(x.metadata?.mission));
  const hands = team.filter(x => x.labels.role === "doer");
  const slot = at.part === "doer" ? 0 : Number(at.part.slice(5)) - 1;
  if (at.part === "lead" ? leads.length !== 1 || leads[0]?.id !== at.agentId :
    ordered(hands.map(x => ({ id: x.id, created: doerSince(x) })))[slot]?.id !== at.agentId)
    throw new Error("assignment changed");
  const a = rows.find((x) => x.id === at.agentId), is = a && [a.labels.project + "/" + a.labels.mission, a.labels.role, a.labels.gen ?? "", a.createdAt, a.workspaceId, a.provider, a.model ?? null, a.mode ?? null, a.thinking ?? null];
  if (!isDeepStrictEqual(proof.birth, a?.metadata?.mission) || server !== at.server || !clear || a?.status !== "idle" || a.busy !== false || a.asks?.length
    || !isDeepStrictEqual(is, [at.mission, at.part === "lead" ? "lead" : "doer", at.gen, at.born, at.workspace, at.from, at.model, at.mode, at.thinking])) throw new Error("it is not as it was looked at");
  return { seen: new Date(a.updatedAt ?? "").toISOString(), others };
}

export interface MoveKeeper { look: () => Promise<void>; close: (waitMs?: number) => Promise<void> }
export function keepMoves(o: KeepMoves): MoveKeeper {
  const now = o.now ?? Date.now, iso = (): string => new Date(now()).toISOString(), odd = new Set<string>();
  const path = (id: string): string => join(o.ledgerDir, requestFile(id));
  const read = (id: string): Saved | null => { let text: string; try { text = readFileSync(path(id), "utf8"); } catch (e) { if (e instanceof Error && "code" in e && e.code === "ENOENT") return null; throw e; } return readRequest(text, requestFile(id)); };
  const flush = (): void => { const d = openSync(o.ledgerDir, "r"); try { fsyncSync(d); } finally { closeSync(d); } };
  const noted = (s: Saved, f: () => unknown): void => { try { f(); } catch (e) { o.say?.("move: " + s.mission + ": the accounts' memory was not written: " + err(e)); } };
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
  /** The request as this step leaves it, on disk before anything follows from it. A command writes one that is pending too: that one is saved under the lock only. */
  const save = (s: Saved, x: Step, more: { sent?: string; seen?: string } = {}): Saved => {
    const same = x.state === s.state && x.code === s.code, there = s.there ?? x.there, queued = (x.queued ?? s.queued) || undefined;
    if (same && there === s.there && queued === s.queued && age(s.looked, now()) < LOOKED_MS) return s;
    const { queued: _, ...rest } = s, at = iso();
    const next: Saved = { ...rest, ...more, looked: at, ...(same ? {} : { state: x.state, code: x.code, revision: s.revision + 1, since: at }), ...(there ? { there } : {}), ...(queued ? { queued } : {}) };
    const file = path(s.requestId), fd = openSync(file + ".tmp", "w", 0o600);
    try { writeFileSync(fd, requestText(next)); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(file + ".tmp", file);
    flush();
    if (!same) o.say?.("move: " + s.mission + " " + s.part + " from " + s.from + " to " + s.to + ": " + next.state + ", " + next.code);
    return next;
  };
  /** Under the mission's lock, and only while the request is still the very one that was looked at. A lock that is held: at the next look. */
  const locked = async (s: Saved, act: () => Saved | Promise<Saved>): Promise<Saved> => {
    const [project = "", slug = ""] = s.mission.split("/"), free = await tryFlock(join(o.ledgerDir, project, "." + slug + ".lock"), 0);
    if (free === "busy") return s;
    try { const is = read(s.requestId); return is && requestText(is) === requestText(s) ? await act() : is ?? s; } finally { await free(); }
  };
  /** What is known after the switch went. That it did not go is told first: a controller that stops between the two finds the same again. */
  const settle = async (s: Saved, x: Step, port: MovePort | null): Promise<Saved> => {
    if (x.state === "refused" && port) await within(o.back?.(s, port) ?? Promise.resolve()).catch((e: unknown) => { noted(s, () => { throw e; }); });
    return save(s, x);
  };
  /** The one switch, of one that is on disk as moving. Nothing here, and nothing after a restart, sends it again. No lock is needed: only this keeper writes it now. */
  const send = async (s: Saved, at: Agreement, port: MovePort): Promise<Saved> => {
    noted(s, () => o.sent?.(s));
    try {
      await within(port.switchProvider?.(at.agentId, { provider: at.to, model: at.model, mode: at.mode, thinking: at.thinking }, moveWord(at), s.asked));
      return s;
    } catch (e) {
      // Paseo said no. It says so too when this message is in its queue already
      const stands = e instanceof RecoveryRefused ? await within(port.messageStands?.(at.agentId, s.asked, s.seen)).catch(() => "unread" as const) : "unread";
      return stands === "seen" ? s : settle(s, stands === "none" ? { state: "refused", code: "declined", queued: false } : { state: "unknown", code: "reply_lost" }, port);
    }
  };
  const start = async (s: Saved, port: MovePort | null, before: boolean, ports: Map<string, MovePort>): Promise<Saved> => {
    const over = (): boolean => age(s.at, now()) >= WAIT_MS, says = (x: Step): Promise<Saved> => locked(s, () => save(s, x));
    if (over()) return says({ state: "refused", code: "waited" });
    if (before) return says({ state: "pending", code: "other_move" });
    if (!port) return says(AWAY);
    let at: Review["at"], proof: Review["proof"];
    try {
      const r = await within(o.review(s));
      if (!r.canMove && !r.canWait) return await says(await waitsFor(s, r, port));
      at = r.at; proof = r.proof;
      // the request itself, each field of it, is what the person agreed to
      if (!at || r.checkId !== s.checkId || !isDeepStrictEqual({ ...s, ...at }, s)) return await says({ state: "refused", code: "check" });
      if (!r.canMove) return await says(await waitsFor(s, r, port));
      const no = await misfit(at, port);
      if (no !== "") return await says({ state: "refused", code: no });
    } catch { return says(AWAY); }
    if (!proof) return says(AWAY);
    const agreed = at;
    let mine = false;
    const went = await locked(s, async () => {
      const last = await within(gate(agreed, port, o.other, proof, ports), GATE_MS).catch(() => null);
      // from here to the file no wait: what a keeper starts in this program is before it, or sees it
      if (over()) return save(s, { state: "refused", code: "waited" });
      if (!last || !(now() >= proof.since && now() < proof.until)) return save(s, AWAY);
      try {
        for (const name of readdirSync(o.ledgerDir)) {
          const id = REQUEST_FILE.exec(name)?.[1];
          if (!id) continue;
          const other = read(id);
          if (!other) return save(s, AWAY);
          if (other.place === s.place && guardsQueue(other, now())) return save(s, { state: "pending", code: "other_move" });
        }
      } catch { return save(s, AWAY); }
      if (last.others()) return save(s, { state: "pending", code: "other_move" });
      const next = save(s, { state: "moving", code: "switch", queued: true }, { sent: iso(), seen: last.seen });
      mine = true;
      return next;
    });
    // one that another controller wrote so is that one's to send
    return mine ? send(went, agreed, port) : went;
  };
  const witnessed = new Map<string, number>();
  const lookOnce = async (): Promise<void> => {
    const all = list();
    // the last request of an agent stays: the next one's check id holds its id, so that an old confirmation is never good again
    const ids = new Set(all.map(s => s.requestId));
    const latest = (s: Saved) => latestRequest(all.filter(x => s.place === x.place && s.agentId === x.agentId));
    for (const s of all) {
      // Remove only a prefix. A crash after any deletion still leaves exactly the same end.
      if (!odd.size && !isOpen(s) && latest(s) !== null && !ids.has(s.last) && isFollowed(all, s) && !all.some(x => x.last === s.requestId && x.state === "pending") && age(s.since, now()) >= KEEP_MS)
        rmSync(path(s.requestId), { force: true });
      if (s.state === "moving" && latest(s) !== s.requestId && age(s.sent ?? s.since, now()) >= PROOF_MS)
        await locked(s, () => save(s, { state: "unknown", code: "reply_lost" }));
      if (s.state === "pending" && latest(s) !== s.requestId && age(s.at, now()) >= WAIT_MS)
        await locked(s, () => save(s, { state: "refused", code: "waited" }));
    }
    // one that a later request followed is not looked at again. First those that went, then the others in the order asked
    const turn = (s: Saved): number => s.state === "pending" ? s.sequence ?? 0 : -1;
    const mine = all.filter((s) => isOpen(s) && !isSpent(s, now()) && latest(s) === s.requestId).sort((a, b) => turn(a) - turn(b));
    for (const id of witnessed.keys()) if (!mine.some((s) => s.requestId === id)) witnessed.delete(id);
    if (!mine.length || closed) return;
    const got = await o.ports().catch((e: unknown) => { o.say?.("move: " + err(e)); return { ports: [], close: async () => {} }; });
    try {
      const ports = new Map<string, MovePort>();
      for (const x of got.ports) if ("port" in x) ports.set(x.id ?? x.name, x.port);
      // each Paseo on its own; on one of them one at a time
      await Promise.all([...new Set(mine.map((s) => s.place))].map(async (place) => {
        const one = got.ports.find((x) => "port" in x && (x.id ?? x.name) === place), port = one && "port" in one ? one.port : null;
        let before = false;
        for (const x of mine.filter((s) => s.place === place)) {
          if (closed) return;
          try {
            const s = read(x.requestId);
            if (!s || !isOpen(s)) continue;
            if (s.state === "pending") {
              const tie = mine.some(y => y !== x && y.place === place && turn(y) === turn(x));
              const next = await start(s, port, before || tie, ports);
              before ||= holds(next, now()) || guardsQueue(next, now());
              continue;
            }
            let step = await follow(s, port, now(), o.called?.(place, s.agentId) ?? 0, witnessed);
            if (step === "failed") {
              // left in the queue, the next message would try it again first, however old it is
              const current = port && await original(s, port);
              const item = current && account(current.provider) === s.from && current.status !== "closed" && current.status !== "archived"
                ? await within(port?.failedSwitch?.(s.agentId)) : null;
              if (item?.id !== s.asked || item.to !== s.to) {
                await settle(s, { state: "unknown", code: "reply_lost", queued: true }, port);
                before = true;
                continue;
              }
              noted(s, () => o.takesOut?.(s));
              step = await within(port?.withdrawQueued?.(s.agentId, s.asked)).catch(() => false) ? { state: "refused", code: "declined", queued: false } : { state: "unknown", code: "reply_lost" };
            }
            before = guardsQueue(await settle(s, step, port), now()) || before;
          } catch (e) { before = true; o.say?.("move: " + x.mission + ": " + err(e)); }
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
