// The words between home and the sender of a fill (container/send): names only. Home asks for what the project's list has (shared/ready.ts); the
// sender goes by the human's table and says how each name stands. No value comes this way, and a line that is not of this form is no answer.
import { NEEDS_FILE, type Needs, type ReadyRow, tidy } from "./ready.ts";

export type FillDo = "check" | "fill" | "forget";
/** What home asks: for a project, on a host by its name in the config, which is its name in the table too. */
export interface FillAsk { what: FillDo; project: string; host: string; names: string[] }
/** The answer. ours: the sender said that the table gives that machine to this project. all: its exit 0. states: by "value NAME" or "key name"; why: what
 *  it said beside that, or why there is no answer. */
export interface FillSaid { ours: boolean; all: boolean; refused: boolean; states: Map<string, FillState>; why: string[] }
const STATES = ["there", "may be there", "would go", "not allowed", "marked production", "no value at its place", "not Mission's", "pending"] as const;
export type FillState = (typeof STATES)[number];

const VALUE = /^[A-Z][A-Z0-9_]{0,254}$/;
/** That rule in words. */
export const FILL_NAME = "a name there begins with a letter A-Z, then has A-Z, 0-9 and _ only, up to 255 in all";
/** What the project's list asks a fill for, as the sender takes it; odd: names that no fill can bring. */
export function fillNames(n: Needs): { names: string[]; odd: string[] } {
  const values = [...new Set([...n.env, ...n.secrets])];
  return { names: [...values.filter((x) => VALUE.test(x)).map((x) => "value " + x), ...[...new Set(n.keys)].map((x) => "key " + x)], odd: values.filter((x) => !VALUE.test(x)) };
}
export const fillInput = (a: FillAsk): string => [`${a.what} ${a.project} ${a.host} ${a.names.length}`, ...a.names].map((l) => l + "\n").join("");

/** A line of it, fit to show, with the ids of images as they are: the human writes one of them into the table. */
const said = (l: string): string => l.split(/(sha256:[0-9a-f]{64})/).map((x, i) => (i % 2 === 1 ? x : tidy(x))).filter((x) => x !== "").join(" ").replace(/ ,/g, ",");
const state = (s: string): FillState | undefined => STATES.find((x) => x === s);
/** The sender's output to a. Its exit alone does not say whose machine it is: what starts it (sudo) can end with 1 too. So it says that in a line of
 *  its own, and without that line there is no answer. */
export function fillSaid(o: { code: number | null; out: string }, a: Pick<FillAsk, "project" | "host">): FillSaid {
  const given = "table " + a.project + " " + a.host, all = o.out.split("\n"), states = new Map<string, FillState>(), why: string[] = [];
  for (const l of all.filter((x) => x !== given)) {
    const [, name = "", s = ""] = /^((?:value|key) \S+) (.+)$/.exec(l) ?? [], is = state(s);
    if (is) states.set(name, is); else if (l.trim() !== "") why.push(said(l.replace(/^mission-send: (stop: )?/, "")));
  }
  const ended = o.code === 0 || o.code === 1, ours = ended && all.includes(given);
  if (ended && !ours) why.push("the sender did not say that the table gives " + a.host + " to " + a.project);
  if (!ended && why.length === 0) why.push("the sender ended with " + (o.code ?? "no exit"));
  return { ours, all: ours && o.code === 0, refused: o.code === 2, states: ours ? states : new Map(), why };
}
/** No answer of the sender. */
export const noFill = (why: string): FillSaid => ({ ours: false, all: false, refused: false, states: new Map(), why: [why] });

type Fact = Pick<ReadyRow, "kind" | "name" | "state" | "says" | "firm">;
/** The rows of mission ready on a machine that gets its values by a fill. Only the sender's word counts there, for each name of the list and for
 *  whose machine it is: that one also holds against --anyway, as one container is one project's. needs: null when the list does not read. */
export function fillRows(o: { project: string; host: string; needs: Needs | null; said: FillSaid }): Fact[] {
  const { project: p, said, needs: n } = o, run = `mission fill ${p} --host ${o.host}`, why = said.why.map((x) => (/[.!?]$/.test(x) ? x : x + ".")).join(" ");
  if (!said.ours) return [{ kind: "fill", name: "sender", state: said.refused ? "missing" : "unknown", says: `Nothing says that this machine is for ${p}: ${why}`, firm: true }];
  const row = (kind: "env" | "secret" | "key", name: string): Fact => {
    const what = { env: "The env value ", secret: "The secret ", key: "The key for " }[kind] + name;
    if (kind !== "key" && !VALUE.test(name)) return { kind, name, state: "missing", says: `${what} cannot come by a fill: ${FILL_NAME}.` };
    const s = said.states.get((kind === "key" ? "key " : "value ") + name) ?? "pending";
    if (s === "there") return { kind, name, state: "ready", says: what + " is there, by a fill." };
    return { kind, name, state: s === "pending" || s === "may be there" ? "unknown" : "missing", says: `${what}: ${s}.${["pending", "may be there", "would go"].includes(s) ? " Run: " + run : ""}` };
  };
  return [{ kind: "fill", name: "sender", state: "ready", says: `The human's table gives this machine to ${p}.${why === "" ? "" : " " + why}` },
    ...(n === null ? [] : [...n.env.map((x) => row("env", x)), ...n.secrets.map((x) => row("secret", x)), ...n.keys.map((x) => row("key", x))])];
}
/** The list without what a fill brings: that is not looked for in the env, a file or a login shell of such a machine. */
export const besideFill = (n: Needs): Needs => ({ ...n, env: [], secrets: [], keys: [] });

/** Why the project's list gives no fill: a text that is not there is none, not an empty one. */
export const noList = (p: string): string => `${p} has no ${NEEDS_FILE} on origin/main: nothing was sent and nothing was taken away`;
