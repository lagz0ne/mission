// The manager plan's review, delivery and recovery decisions, using the same predicates and ledger transitions as both cores.
// Bounds: two legs, b depends on a. All five road states for a, both outcomes for proof, ownership and blocking, one incoming event.
// Leaves out: actual Git, chat provenance, storage faults and scheduling. The design model separately explores event sequences.
import { canFinish, canShip, canTake, needsWatch, transition } from "../shared/review.ts";

type State = "next" | "now" | "ask" | "done" | "cut";
let state: State = "next";
let owned = true;
let passed = true;
let blocked = false;

export const change = (s: State, own: boolean, proof: boolean, waiting: boolean): void => {
  state = s;
  owned = own;
  passed = proof;
  blocked = waiting;
};

const changes = (message: string) => {
  const road = [{ leg: "a", state, text: "build", waits: [] }, { leg: "b", state: "done", text: "dependent", waits: ["a"] }];
  const lines = road.map(l => ({ ...l, kind: "leg", worker: "worker", owner: "worker" }));
  return transition(lines, road, { kind: "note", leg: "a", text: message }, "lead", "", () => passed, () => { throw Error("unexpected refusal"); });
};

/** Rule: a quiet manager can see unblocked open work even if a report was lost. */
export const neverSilent = (): boolean => blocked || (state !== "next" && state !== "now") || needsWatch(state, false, blocked);
/** Rule: the done gate requires proof and rejects unmet prerequisites. */
export const doneIsGood = (): boolean => canFinish(true, passed, blocked) === (passed && !blocked);
/** Rule: a cut or reassigned leg fails the pre-push check. */
export const cutNotPushed = (): boolean => canShip(state, owned, blocked) === (state === "now" && owned && !blocked);
/** Rule: late assignments may take only next work. */
export const fresh = (): boolean => canTake(state, blocked) === (state === "next" && !blocked);
/** Rule: a changed mission reopens every completion for review. */
export const doneFits = (): boolean => changes("decided: mission changed: new goal").filter(l => l.review === "recheck").length === (state === "done" ? 2 : 1);
/** Rule: the saved correction returns ready or done work to building and answers its question. */
export const wordSeen = (): boolean => state === "cut" || changes("human: correction").some(l => l.leg === "a" && l.review === "building" && l.state === "now");
/** Rule: reopening the base sends its completed dependent to recheck. */
export const baseFirst = (): boolean => state !== "done" || changes("human: correction").some(l => l.leg === "b" && l.review === "recheck");
