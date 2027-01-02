// Both launchers hold the same per-mission flock. A process can lose that lock
// after dispatch but before even the first agent listing shows the new lead.
/** Only the port at the dispatch boundary can certify that createAgent was never called. */
export class BeforeCreate extends Error {}
/** A host whose Paseo cannot make an agent under an id and a key Mission chose, so a lost reply there could not be told
 *  from a second doer. Nothing was sent. */
export class OldHost extends BeforeCreate {}

/** What a daemon says of a creation by its key. */
export interface Creation { phase: string; agentId: string | null; error: string | null; failedStage: string | null; outcomeUnknown: boolean }
/** The daemon's final word that no agent was made. A failure after the agent was there, or with its outcome unknown, is
 *  not one, and neither is an empty answer: the request may still come. */
export const noneMade = (c: Creation | null | undefined): boolean => c?.phase === "failed" && !c.outcomeUnknown && c.failedStage === "agent";

/** The words Paseo ends a start with when the program did not come up in the time of its one try (Codex: "Timed out
 *  initializing Codex app-server", 30 s). On a cold host that try warms the cache, and a second one comes up (codex-vibea). */
const COLD = "Timed out initializing ";
const neverSent = (e: unknown): boolean => e instanceof BeforeCreate || (e instanceof Error && e.cause instanceof BeforeCreate);
/** The daemon's words when it answered this very try that it made no agent; else "". e: what the run threw; c: its record of
 *  the key, read after. A lost answer carries other words, and then the record may be of an earlier try. */
const answeredNone = (e: unknown, c: Creation | null | undefined): string => (noneMade(c) && c?.error && e instanceof Error && e.message.includes(c.error) ? c.error : "");
export const coldSays = (who: string, why: string): string => `${who} did not start in time (${why}), and Paseo made no agent: one more try`;
/** The second try had no answer of its own: nothing is known of it, and the record may still be the first one's. */
export class Unheard extends Error {}

/** run, and once more by itself when the daemon answers that it made no agent because the program did not come up in time.
 *  The second try sends the same request, so it has the same key and id: Paseo runs a failed creation with no agent again.
 *  creation: what the daemon says of that key. again: says so, before the second try. */
export async function coldRetry<T>(run: () => Promise<T>, creation: () => Promise<Creation | null | undefined>, again: (why: string) => void): Promise<T> {
  const read = (): Promise<Creation | null | undefined> => creation().catch(() => undefined);
  try { return await run(); }
  catch (first) {
    const why = answeredNone(first, await read());
    if (!why.startsWith(COLD)) throw first;
    again(why);
    try { return await run(); }
    catch (e) {
      if (neverSent(e) || answeredNone(e, await read())) throw e;
      throw new Unheard(e instanceof Error ? e.message : String(e), { cause: e });
    }
  }
}

/** What a human gives to free a launch that nobody can speak for, and how old it must be. */
export const RISK = "--accept-late-risk", RELEASE_MS = 90_000;
export const LEAD_RISK = "The original lead could still appear. Releasing may make a second lead if you start again.";
const RELEASE_USE = `usage: mission lead release <project>/<slug> ${RISK}`;
/** The words of mission lead release: its mission. no: the line that refuses them. */
export function releaseArgs(a: readonly string[]): { key: string; no: string } {
  const [sub, key = "", flag] = a, no = (line: string) => ({ key, no: line });
  if (sub !== "release" || key === "" || key.startsWith("-") || a.length > 3 || (flag !== undefined && flag !== RISK)) return no(RELEASE_USE);
  return no(flag === undefined ? `${LEAD_RISK} To go on, add ${RISK}` : "");
}

export interface LaunchStore {
  read(path: string): string | null;
  create(path: string, text: string): void;
  /** the whole file at once: a reader, or a start after a crash, sees the old text or the new. by: the file it is written to first,
   *  which a crash can leave there; none: the path and .tmp */
  replace(path: string, text: string, by?: string): void;
  remove(path: string): void;
  /** when the file was written, in ms; null: no file */
  time(path: string): number | null;
}

interface Registration {
  id: string;
  workspaceId: string | null;
  labels: Record<string, string>;
}

type View = "ls" | "all";
/** What became of a launch (settle says what each word means). */
type Settled = "free" | "runs" | "unknown" | { unread: string } | { there: string };
/** What settling a launch asks of Paseo. creation: what the daemon that holds the workspace says of a creation by its key. */
interface Daemon {
  agents(view: View): Promise<Registration[]>;
  creation?(key: string, workspace?: string): Promise<Creation | null>;
}
interface Sent { launch: string; workspace: string; gen: string }

export function homeLaunch(store: LaunchStore, dir: string, m: { p: string; s: string }) {
  const key = `${m.p}/${m.s}`, file = `${dir}/${m.p}/.${m.s}.home-launch`;
  const record = (launch: string, workspace: string, gen: string) => JSON.stringify({ key, launch, workspace, gen }) + "\n";
  const pending = (): boolean => store.read(file) !== null;
  /** what was sent; null: nothing, or a record that does not read (cut off by a crash before its dispatch) */
  const sent = (): Sent | null => {
    try {
      const r: (Sent & { key: string }) | null = JSON.parse(store.read(file) ?? "null");
      return r?.key === key && typeof r.launch === "string" && typeof r.workspace === "string" && typeof r.gen === "string" ? r : null;
    } catch { return null; }
  };
  // A matching generation alone could be an older closed lead. The random
  // launch label survives a lost reply, including on daemons choosing the id.
  const mine = (agents: Registration[]): Registration[] => {
    const text = store.read(file);
    return agents.filter(a => {
      const l = a.labels;
      return a.id && l.project === m.p && l.mission === m.s && l.role === "lead" &&
        l.launch && l.gen && a.workspaceId && record(l.launch, a.workspaceId, l.gen) === text;
    });
  };
  const confirm = (agents: Registration[], id?: string): boolean => {
    if (!pending()) return id === undefined;
    const matches = mine(agents);
    if (matches.length !== 1 || (id !== undefined && matches[0]?.id !== id)) return false;
    store.remove(file);
    return true;
  };
  /** The daemon's own record of the creation (its key is the launch label). none: surely no agent was made; over: it is
   *  done, so an agent of it is listed, or archived; runs: it still works on it; unknown: it has no such record, or surely
   *  keeps none (an older Paseo); unread: it could not be asked, so it may still make the lead. */
  const asked = async (P: Daemon): Promise<"none" | "over" | "runs" | "unknown" | { unread: string }> => {
    const x = sent();
    let said: Creation | null | undefined;
    try { said = x && await P.creation?.(x.launch, x.workspace); }
    catch (e) { return { unread: e instanceof Error ? e.message : String(e) }; }
    if (!said) return "unknown";
    if (noneMade(said)) return "none";
    if (said.phase !== "completed" && said.phase !== "failed") return "runs";
    return said.outcomeUnknown ? "unknown" : "over";
  };
  /** Finds out what became of a launch, under the mission lock. free: nothing of it is unknown now. Read the leads after it,
   *  in the same view. there: its lead is not in that view, only among the background agents. */
  const settle = async (P: Daemon, view: View = "ls"): Promise<Settled> => {
    if (!pending() || confirm(await P.agents(view))) return "free";
    const said = await asked(P);
    // listed after the daemon's word: an agent it made is in this list, or it is archived
    const lead = mine(await P.agents("all"))[0];
    if (lead) return confirm(await P.agents(view)) ? "free" : { there: lead.id };
    if (said !== "none" && said !== "over") return said;
    store.remove(file);
    return "free";
  };
  const inBack = (id: string): string => `its lead is there: ${id.slice(0, 7)}, among Paseo's background agents. Archive it in Paseo, then try again`;
  return {
    pending, confirm, settle,
    /** why a start, or a retire (retire), may not go on */
    refusal(at: Settled, retire = false): string {
      if (typeof at === "object" && "there" in at) return `Home launch of ${key}: ${inBack(at.there)}. Do not start another lead.`;
      return retire ? `${this.message}. Or retire it with that risk: mission retire ${key} ${RISK}` : this.message;
    },
    message: `Home launch of ${key} is unconfirmed: its lead may still appear. Check mission status ${key}. Do not start another lead. If registration appears, retry to reconcile. If it stays so, the human frees it: mission lead release ${key} ${RISK} (${LEAD_RISK})`,
    /** The launch about to be sent, on disk before the call: its label, and the key the daemon keeps the creation by. */
    begin(workspace: string, gen: string): string {
      const launch = crypto.randomUUID();
      store.create(file, record(launch, workspace, gen));
      return launch;
    },
    /** the run failed: did it surely make no agent? Then a new start may go. */
    async refused(error: unknown, launch: string, P: Daemon): Promise<boolean> {
      const before = error instanceof BeforeCreate || (error instanceof Error && error.cause instanceof BeforeCreate);
      if (sent()?.launch !== launch || !(before || (await asked(P)) === "none")) return false;
      store.remove(file);
      return true;
    },
    /** The human's release, under the mission lock. no: the line that refuses it; said: what it did; note: its ledger
     *  line, when nobody could say what became of the launch, so that its lead may still come. */
    async release(P: Daemon, now: number): Promise<{ no: string; note: string; said: string }> {
      const label = sent()?.launch ?? "with no label", no = (why: string) => ({ no: `release of the lead launch of ${key} is refused: ${why}`, note: "", said: "" });
      if (!pending()) return no("no launch of it is unknown");
      const at = await settle(P);
      if (at === "free") return { no: "", note: "", said: `the lead launch of ${key} is not unknown any more: nothing was risked. See: mission status ${key}` };
      if (at === "runs") return no("its daemon is still making the lead");
      if (typeof at === "object") return no("there" in at ? inBack(at.there) : `its daemon could not be asked what became of it (${at.unread}). Try again when it answers`);
      if (!(now - (store.time(file) ?? now) >= RELEASE_MS)) return no(`it is less than ${RELEASE_MS / 1000} s old`);
      store.remove(file);
      return { no: "", note: `decided: lead launch release: launch ${label}, with the risk that its lead still appears: by the human`, said: `released the lead launch of ${key}. ${LEAD_RISK}` };
    },
  };
}
