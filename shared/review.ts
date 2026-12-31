// The review states are marks on ordinary leg lines. Older readers still see now/next/ask/done/cut.
type Line = Record<string, unknown>;
type Role = "human" | "lead" | "doer" | "reviewer" | "other";
type Road = readonly { leg: string; state: string; text: unknown; waits: string[] | string | null }[];

/** A local start in the main checkout can otherwise leave no ledger line. */
export const RESTARTED = "restarted: mission start";
/** Ledger order decides, even within one second. A linked start records its host
 *  once the lead exists. Older local starts only recorded the checkout they took.
 *  A checkout marked pending is preparation and still needs a successful start. */
export function isParked(lines: readonly Line[]): boolean {
  for (let i = lines.length - 1; i >= 0; i--) {
    const parked = parks(lines[i]);
    if (parked !== undefined) return parked;
  }
  return false;
}
/** What one line says of it: true, parked; false, at work; undefined, nothing. The last line that says something decides. */
export function parks(l: Line | undefined): boolean | undefined {
  if (!l) return undefined;

  // Before explicit restarts, a retained checkout or adoption left only the
  // lead's road edits. Reporters also record outgoing sends. Incoming mail,
  // notes and their generated rechecks or worker resumes prove no restart.
  if (typeof l.by === "string" && l.by.startsWith("paseo-") && (l.kind === "sent" ||
    (l.kind === "leg" && l.review !== "recheck" && (["done", "next", "ask", "cut"].includes(String(l.state)) ||
      (l.state === "now" && !l.worker))))) return false;
  if (l.kind !== "step" || (l.stream !== "-" && l.stream != null) || typeof l.text !== "string") return undefined;
  if (l.text.startsWith("retired:")) return true;
  if (l.text === RESTARTED || l.text === "host: here" || /^host: \S+ \((?:worktree|main folder) .+ there; gen \d+\)$/.test(l.text)) return false;
  return !l.pending && /^worktree: .+ on \S+$/.test(l.text) ? false : undefined;
}

export const noMail = "a doer sends no mail to another mission. Put it in your report to the lead.";
export const noReviewerMail = "a reviewer sends no mail: its verdict goes to the lead. Put a question in your last message.";
export const noDone = (key: string, id: string) =>
  `a doer does not set a leg done. Say it is ready: mission leg ${key} ${id} now "ready for check <sha>"`;
export const mark = (text: unknown) => /^(shipping|ready for check) ([a-f0-9]{7,64})$/i.exec(String(text));
/** The commit of a leg's last "ready for check", on the leg or in a note on it (a branch that is not shipped); "" for none. */
export const readySha = (lines: readonly Line[], leg: string): string =>
  lines.reduce((had, l) => ((l.kind === "leg" || l.kind === "note") && l.leg === leg ? /^ready for check ([a-f0-9]{7,64})\b/i.exec(String(l.text))?.[1]?.toLowerCase() : undefined) ?? had, "");
/** A reason as one line of plain text: no control signs, and no format signs, which turn or hide the text around them. */
export const oneLine = (s: string): string => s.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").replace(/\p{Cf}/gu, "").trim();
export const dependencies = (w: string[] | string | null) =>
  Array.isArray(w) ? w : (w ?? "").split(",").map(x => x.trim()).filter(Boolean);

export function canShip(state: string, own: boolean, blocked: boolean) {
  return state === "now" && own && !blocked;
}
export function canFinish(ready: boolean, passed: boolean, blocked: boolean) {
  return ready && passed && !blocked;
}
export function canTake(state: string, blocked: boolean) {
  return state === "next" && !blocked;
}
export function needsWatch(state: string, busy: boolean, blocked: boolean) {
  return !busy && !blocked && (state === "next" || state === "now");
}
export const latest = (lines: readonly Line[], id: string) =>
  lines.findLast(x => x.kind === "leg" && x.leg === id);

/** The text a leg keeps when none is given. A mark is a doer's report, not what the leg is: kept on a returned
 *  leg it is read as the next report, and the doer can not take the leg. The last own words of its present life
 *  go back on it, never those of before a cut or a done. A done line on a ready leg keeps the mark, and is refused:
 *  it must name the SHA. */
export function keptText(lines: readonly Line[], id: string, state: string, text: string): string {
  if (!mark(text) || (state === "done" && latest(lines, id)?.review === "ready")) return text;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    if (l.kind !== "leg" || l.leg !== id) continue;
    if (l.state === "cut" || l.state === "done") break;
    if (!MARKED.test(String(l.text))) return String(l.text);
  }
  return "sent back by the lead";
}
/** A line that starts as a mark, with more words or not: readySha reads its SHA. */
const MARKED = /^(shipping|ready for check) [a-f0-9]{7,64}\b/i;

// Count only shipping marks. The cores can omit different unrelated ledger rows.
export const shippingCount = (lines: readonly Line[]) =>
  lines.reduce((n, l) => n + Number(l.kind === "leg" && l.review === "shipping"), 0);

type Git = (dir: string, args: string[]) => string | null | Promise<string | null>;
const full = (s: string) => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s);

/** Only a local behavior check that starts and ends on the same clean commit
 *  can attest to that revision. A failed Git read cannot bless the result. */
export async function checkedRun<T extends { rc: number }>(git: Git, tree: () => string, run: () => Promise<T>): Promise<T & { checkedSha?: string }> {
  // The check owns any cd inside its command. Mission can attest only to its starting directory.
  const dir = tree();
  const clean = async () => {
    if (!dir || await git(dir, ["status", "--porcelain", "-z", "--untracked-files=all"]) !== "") return "";
    return (await git(dir, ["rev-parse", "--verify", "HEAD^{commit}"]))?.trim() ?? "";
  };
  const sha = await clean(), result = await run();
  return full(sha) && dir === tree() && sha === await clean() ? { ...result, checkedSha: sha } : result;
}

/** A linked lead's checks prove behavior only. Decide by the mission's active
 *  lead record before consulting Git. At home even a main checkout must resolve
 *  the requested commit, and a commit outside main needs its own checked SHA. */
export async function reviewTarget(git: Git, dir: string, role: Role, text: string, linkedLead: () => boolean, farDoer = false) {
  const request = mark(text);
  if (role !== "doer" || request?.[1]?.toLowerCase() !== "ready for check") return { target: "", notice: "" };
  if (linkedLead()) return { target: "", notice: "Home cannot see this commit. The lead must check it on the linked host." };
  // A doer with its own remote grant cannot run even the Git lookup at home.
  if (farDoer) return { target: "remote-doer", notice: "" };
  const id = String(request[2]).toLowerCase();
  const sha = (await git(dir, ["rev-parse", "--verify", id + "^{commit}"]))?.trim() ?? "";
  if (!full(sha) || !sha.startsWith(id)) return { target: "unknown", notice: "" };
  const target = await git(dir, ["merge-base", "--is-ancestor", sha, "origin/main"]) === null ? sha : "";
  return { target, notice: "" };
}

// A remote doer can name only a commit recorded at home. Even a failed check
// can make a prefix ambiguous. The leg's current evidence decides whether it passed.
function checkedCommits(lines: readonly Line[], prefix: string): Set<string> {
  const matches = new Set<string>();
  for (const l of lines) {
    const sha = l.checkedSha;
    if (l.kind !== "result" || l.proof !== "behavior" || typeof sha !== "string" || !full(sha) || !sha.startsWith(prefix)) continue;
    matches.add(sha);
    if (matches.size > 1) break;
  }
  return matches;
}

// Check the result in append order. Ledger times have second precision, and two takes can be in the same second.
export function evidence(lines: readonly Line[], id: string, target = "") {
  let start = 0;
  for (let i = lines.length - 1; i >= 0; --i) {
    const l = lines[i]!;
    if (l.kind === "leg" && l.leg === id && (l.state !== "now" || l.review === "building")) {
      start = i + 1;
      break;
    }
  }
  // Keep the check and explicit leg from a stream opened before a rebase.
  // A changed SHA requires a new close and result, even if an old check finishes late.
  let revision = "", reset = start;
  for (let i = start; i < lines.length; i++) {
    const l = lines[i]!;
    if (l.kind !== "leg" || l.leg !== id || l.review !== "shipping") continue;
    const sha = mark(l.text)?.[2]?.toLowerCase() ?? "";
    if (revision && revision !== sha) reset = i + 1;
    revision = sha;
  }
  // A branch handover may use only its own check, even if a previous
  // revision landed. The ordinary ledger, road and done checks stay strict.
  const work = lines.slice(start).map(l => target && l.kind === "result" && l.proof === "behavior" && l.res === "ok"
    ? { ...l, landed: !full(target) || l.checkedSha !== target ? false : undefined } : l);
  if (reset === start) return work;
  const minimum = shippingCount(lines.slice(0, reset));
  const closed = new Set<unknown>();
  return work.filter((l, i) => {
    if (l.kind === "open") closed.delete(l.stream);
    if (l.kind === "close" && start + i >= reset) closed.add(l.stream);
    return l.kind !== "result" || (closed.has(l.stream) &&
      typeof l.shippingCount === "number" && l.shippingCount >= minimum);
  });
}

/** A question or a longer phrase about a change is just a note. */
export const missionChanged = (text: string): boolean => /^decided: mission changed:\s*\S/iu.test(text);

export function transition(lines: readonly Line[], road: Road, change: Line, role: Role, worker: string,
  passed: (work: Line[]) => boolean, fail: (why: string) => never, watch = false, target = ""): Line[] {
  const id = String(change.leg), prior = latest(lines, id), old = road.find(l => l.leg === id);
  const lead = role === "lead" || role === "human";
  const result: Line[] = [change];
  const pending = new Set<string>();
  const next = (leg: string, text: unknown, state: string, review: string) =>
    ({ t: change.t, by: change.by, kind: "leg", leg, text, state, review });
  if (change.kind === "note") {
    if (isParked(lines)) return result;
    const message = String(change.text);
    if (lead && missionChanged(message)) {
      for (const l of road) {
        if (l.state === "done") pending.add(l.leg);
        if (l.state === "now" && latest(lines, l.leg)?.worker) {
          const prev = latest(lines, l.leg)!;
          result.push({ ...next(l.leg, prev.task ?? l.text, "now", "building"), worker: prev.worker, task: prev.task, owner: prev.owner });
        }
      }
    } else if (/^human:\s*\S/i.test(message) && old?.state !== "cut" && prior?.worker && (lead || (role === "doer" && prior.worker === worker))) {
      // A correction invalidates the result. It grants no extra authority to the author.
      result.push({ ...next(id, prior.task ?? old?.text, "now", "building"), worker: prior.worker, task: prior.task,
        by: prior.owner ?? prior.by, owner: prior.owner ?? prior.by });
      pending.add(id);
    } else return result;
  } else {
    const waits = dependencies(typeof change.waits === "string" ? change.waits : old?.waits ?? null);
    const blocked = waits.find(w => !["done", "cut"].includes(road.find(l => l.leg === w)?.state ?? ""));
    if (role === "doer") {
      const request = mark(change.text);
      if (prior?.review === "recheck") return fail(`${id} is waiting for its lead to recheck it.`);
      if (request) {
        const shipping = request[1]!.toLowerCase() === "shipping";
        const matching = prior?.review === "shipping" &&
          (shipping || mark(prior.text)?.[2]?.toLowerCase() === request[2]?.toLowerCase());
        if (!canShip(old?.state ?? "", prior?.worker === worker && (prior.review === "building" || matching), !!blocked))
          return fail(`${id} is no longer yours to ship. Read the road and corrections.`);
        if (!shipping && target === "remote-doer") {
          const [sha, other] = checkedCommits(lines, request[2]!.toLowerCase());
          if (other) return fail(`${request[2]} matches multiple checked commits at home. Use the full SHA.`);
          if (!sha || !passed(evidence(lines, id, sha)))
            return fail(`${id} needs a passing behavior check. Ask your lead to check ${request[2]} at home, then send this line again.`);
        } else if (!shipping && !passed(evidence(lines, id, target))) {
          if (target && evidence(lines, id).some(l => l.kind === "result" && l.proof === "behavior" && l.res === "ok"))
            return fail(`${id} needs a passing check on this clean commit. Run the check again on ${request[2]}.`);
          return fail(`${id} has no passing behavior check since work began. Close a stream that runs tests or the app first.`);
        }
      } else if (!canTake(old?.state ?? "", !!blocked)) return fail(`${id} is not ready to take. Read the road.`);
      // a take's text is what the leg is; a report's text is its mark
      Object.assign(change, { worker, owner: change.by, task: prior?.task ?? (request ? old?.text : change.text),
        review: request ? request[1]!.toLowerCase() === "shipping" ? "shipping" : "ready" : "building" });
    } else if (lead) {
      if (change.state === "done" && blocked) return fail(`${id} waits on ${blocked}. Finish or cut it first.`);
      if (change.state === "done" && prior?.review === "ready") {
        const sha = mark(prior.text)?.[2]?.toLowerCase();
        if (!sha || mark(change.text) || !String(change.text).toLowerCase().split(/[^a-f0-9]+/).includes(sha))
          return fail(`${id}: review the current diff and proof. Include its ready SHA in the done text.`);
      }
      if (change.state === "done" && prior?.review === "recheck" && change.text === prior.text)
        return fail(`${id}: record the result of rechecking this leg against the current mission.`);
      if (prior?.worker && change.state === "done" && old?.state !== "done" &&
          !canFinish(prior.review === "ready" || prior.review === "recheck", prior.review === "recheck" || passed(evidence(lines, id)), !!blocked)) {
        if (prior.review === "ready")
          return fail(`${id} is ready for review. Before marking it done, make sure ${mark(prior.text)?.[2]} is on origin/main and rerun the behavior check.`);
        return fail(`${id} needs a checked ready for check <sha> from its doer before review.`);
      }
      if (prior?.review === "back" && change.state === "done")
        return fail(`${id} was returned. Have the doer take it and return checked work first.`);
      if (change.state === "next" && (watch || prior?.worker || prior?.review === "back")) change.review = prior?.worker || prior?.review === "back" ? "back" : "next";
      if (old?.state !== "cut" && prior?.worker && ["now", "ask", "done", "cut"].includes(String(change.state))) {
        Object.assign(change, { worker: prior.worker, owner: prior.owner, task: prior.task,
          review: change.state === "now" ? "building" : change.state });
      }
      if ((old?.state === "done" || old?.state === "cut") && change.state !== "done" && change.state !== "cut") pending.add(id);
    }
  }
  // Reopening a prerequisite also invalidates every transitive completion above it.
  for (const base of pending) {
    for (const l of road) if (l.state === "done" && dependencies(l.waits).includes(base)) pending.add(l.leg);
  }
  for (const leg of pending) {
    if (result.some(l => l.kind === "leg" && l.leg === leg)) continue;
    const prev = latest(lines, leg);
    result.push({ ...next(leg, "recheck: " + String(prev?.text), "next", "recheck"), worker: prev?.worker, owner: prev?.owner, task: prev?.task });
  }
  return result;
}
