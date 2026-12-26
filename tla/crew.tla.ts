// The places of a mission's doers (shared/crew.ts): a start writes its place before the daemon is asked, and a next start goes
// on with it. A start may be cut at any step, its request may come late or never, and the daemon may refuse it.
// An agent that works without a place (the stray) can be adopted, and that may be cut between its place and its tag.
// The controller may see it before that (crew-door): from then on it writes nothing without a place, also when the file is lost.
// Bounds: 2 places, 3 creations and 1 stray in all; the file is lost once.
// The reviewer's place is the same life with one place in a file of its own: run by hand with MOST 1, all rules hold (20,486 states, 12-25). One thing is not in that run: a lost reviewer's file is written anew for one, never two (test/tinker/crew-review.test.ts).
// Leaves out: the count of places after the file was lost (every doer there is goes on), worktrees, the move of a lead to another host, a doer of an older command (it only adds a place, while there is room), and a daemon that forgets a key it was given.
import { type CrewBook, type Listed, looked, mend, openPlace, type Place, placeOf, type Places, placeSays, take, type Word } from "../shared/crew.ts";

const MOST = 2, KEYS = 3, KEY = "p/m";
type Key = "k1" | "k2" | "k3";

/** The file; null: lost. */
let file: Places | null = [];
/** The start that runs now, under the mission's lock, by the key of its place. */
let runs = "";
/** The keys given out, the requests on their way, and what the daemon keeps: made or refused. */
let given = 0;
let sent: string[] = [];
let made: string[] = [];
let refused: string[] = [];
/** The agents that live, and the ones whose place a stop gave back while its start was not finished. */
let live: string[] = [];
let back: string[] = [];
let lost = false;
/** The agent that works without a place. works: no place was given to it; tagged: it has the tag of a doer; gone: it was stopped or closed. */
let stray: "works" | "tagged" | "gone" = "works";
/** The controller's last look saw it work without a place (.<slug>.strays). */
let known = false;
const STRAY = "agent-stray";

const idOf = (key: string): string => "agent-" + key;
const row = (id: string): Listed => ({ id, workspaceId: null, createdAt: "", metadata: { mission: { place: true } } });
/** The doers the daemon lists, by their tags. */
const has = (): Listed[] => [...live.map((k) => row(idOf(k))), ...(stray === "tagged" ? [row(STRAY)] : [])];
const word = (p: Place): Word => (made.includes(p.request) ? "over" : refused.includes(p.request) ? "none" : "unknown");
const fresh = (): string => { given += 1; return "k" + given; };
const place = (key: string): Place => ({ request: key, agentId: idOf(key), state: "taken", serverId: "", workspaceId: "", dir: "", branch: "", reason: "", how: "start", by: "", at: "" });

const book = { look: () => file ?? "gone", save: (all: Places) => { file = all; return all; }, aside: () => {}, key: KEY, file: "" } as unknown as CrewBook;

/** The file is gone. A request on its way is then known to nobody. */
export const lose = (): void => {
  if (lost || file === null || runs !== "" || has().length === 0) return;
  lost = true;
  file = null;
  back = [...back, ...sent.filter((k) => !made.includes(k) && !refused.includes(k))];
};
/** A start takes the lock, looks at the places and goes on with the unfinished one, or takes a new one. */
export const start = (): void => {
  if (runs !== "") return;
  if (file === null) { mend(book, "", has(), new Map()); return; }
  let one = "";
  let all = looked(file, "", has(), word, () => { if (one === "") one = given < KEYS ? fresh() : "none"; return one; }).all;
  // the model gives the id its agent will have by its key
  all = all.map((p) => (p.agentId === one ? { ...p, agentId: idOf(p.request) } : p));
  if (one === "none") return;
  let open = openPlace(all);
  if (open === undefined && given < KEYS) {
    const next = take(all, place("k" + (given + 1)), MOST);
    if (next !== all) { given += 1; all = next; open = openPlace(all); }
  }
  file = all;
  runs = open?.request ?? "";
};
/** An adopt takes the lock, looks at the places as a start does, and writes the stray's place. An unfinished start goes first. */
export const adopt = (): void => {
  if (runs !== "" || stray !== "works" || file === null) return;
  const all = looked(file, "", has(), word, () => "").all, next = take(all, { ...place(""), agentId: STRAY, state: "live", how: "adopt" }, MOST);
  if (openPlace(all) !== undefined || next === all) return;
  file = next;
  runs = STRAY;
};
/** Then the stray gets its tag, and the adopt ends. */
export const tag = (): void => { if (runs === STRAY) { stray = "tagged"; known = false; runs = ""; } };
/** The controller looks, when no command has the lock. */
export const looks = (): void => { if (runs === "" && stray !== "gone") known = file === null ? stray === "works" : placeOf(file, STRAY) === undefined; };
/** The adopted one is stopped, or the stray is closed. */
export const strayEnds = (): void => {
  if (runs !== "" || file === null || stray === "gone") return;
  stray = "gone";
  known = false;
  file = file.filter((p) => p.agentId !== STRAY);
};
/** It writes that it asks, then asks. */
export const ask = (): void => {
  if (runs === STRAY || runs === "" || file === null) return;
  file = file.map((p) => (p.request === runs ? { ...p, state: "starting" as const } : p));
  if (!sent.includes(runs)) sent = [...sent, runs];
};
/** The request comes to the daemon, which makes one agent for a key. */
export const comes = (key: Key): void => {
  if (!sent.includes(key) || made.includes(key) || refused.includes(key)) return;
  made = [...made, key];
  live = [...live, key];
};
export const refuses = (key: Key): void => {
  if (sent.includes(key) && !made.includes(key) && !refused.includes(key)) refused = [...refused, key];
};
/** The start hears the answer. */
export const answer = (): void => {
  if (runs === "" || file === null || !made.includes(runs)) return;
  file = file.map((p) => (p.request === runs ? { ...p, state: "live" as const } : p));
  runs = "";
};
/** The start dies, or its link breaks. */
export const cut = (): void => { runs = ""; };
/** A doer is stopped: archived, then its place comes free. */
export const stop = (key: Key): void => {
  if (runs !== "" || file === null || !live.includes(key)) return;
  live = live.filter((k) => k !== key);
  file = file.filter((p) => p.agentId !== idOf(key));
};
/** An unfinished place is given back by the lead. */
export const giveBack = (): void => {
  const p = file === null || runs !== "" ? undefined : openPlace(file);
  if (p === undefined || live.includes(p.request)) return;
  back = [...back, p.request];
  file = (file ?? []).filter((x) => x.request !== p.request);
};

const strayWrites = (): boolean => placeSays(file ?? "gone", STRAY, KEY, { strays: known ? [{ id: STRAY }] : [], doers: [] }) === "";
const writes = (key: string): boolean => placeSays(file ?? "gone", idOf(key), KEY) === "";

/** Rule: no more agents than places may write, while the file was never lost. */
export const neverMoreThanPlaces = (): boolean => lost || (file ?? []).length <= MOST && live.filter(writes).length + (stray === "tagged" && strayWrites() ? 1 : 0) <= MOST;
/** Rule: an agent that lives has its place, unless the lead gave that place back: none was started beside another start's. An adopted one too. */
export const eachHasItsPlace = (): boolean => file === null || live.every((k) => back.includes(k) || placeOf(file ?? [], idOf(k)) !== undefined) && (stray !== "tagged" || placeOf(file, STRAY) !== undefined);
/** Rule: a request on its way has its place, so no other start takes it, unless the lead gave it back. */
export const noneOnItsWayForgotten = (): boolean => file === null || sent.every((k) => made.includes(k) || refused.includes(k) || back.includes(k) || placeOf(file ?? [], idOf(k)) !== undefined);
/** Rule: an agent with no place writes nothing, but while the file is lost: then the doers go on. */
export const noPlaceNoWrite = (): boolean => file === null || live.every((k) => placeOf(file ?? [], idOf(k)) !== undefined || !writes(k)) && (placeOf(file, STRAY) !== undefined || !strayWrites());
/** Rule: one that the controller saw work without a place writes nothing until it has one, also while the file is lost. */
export const seenNeedsPlace = (): boolean => !known || placeOf(file ?? [], STRAY) !== undefined || !strayWrites();
