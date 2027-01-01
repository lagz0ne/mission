import { readsUsed } from "./model-window.ts";

/** What a profile is built on in the end: profiles can extend other profiles. A cycle ends where it closes. */
export function rootOf(provider: string, bases: Record<string, string> = {}): string {
  const seen = new Set<string>();
  let id = provider.split("/")[0] ?? "";
  for (let next: string | undefined = id; next !== undefined; next = bases[id]) {
    id = next;
    if (id === "claude" || id === "codex" || seen.has(id)) break;
    seen.add(id);
  }
  return id;
}
/** The harness of an account, when it is one of the two known ones. */
export function providerFamily(provider: string, bases?: Record<string, string>): "claude" | "codex" | null {
  const id = rootOf(provider, bases);
  return id === "claude" || id === "codex" ? id : null;
}
type Bases = Record<string, string> | undefined;
/** Are two accounts known to be of one harness? Each by what its own daemon says it is built on; undefined: that did not
 *  read, and then only claude and codex say it by their names. */
export function sameKind(a: string, aBases: Bases, b: string, bBases: Bases): boolean {
  const known = (id: string, bases: Bases): string | null => (bases ? rootOf(id, bases) : providerFamily(id)), kind = known(a, aBases);
  return kind !== null && kind === known(b, bBases);
}

/** Is account to of the other kind than from, with nothing that shows that it works? A lead sent there may stand with no
 *  sign-in, so no start and no move takes it. What shows it: a usage reading (readsUsed), or an answer there in the last day
 *  (answered). Of a kind that is not known: no. */
export function unproven(from: string, to: string, o: { usage: Parameters<typeof readsUsed>[0]; now: number; bases?: Record<string, string>; answered?: readonly string[] }): boolean {
  const a = providerFamily(from, o.bases), b = providerFamily(to, o.bases);
  return a !== null && b !== null && a !== b && !readsUsed(o.usage, to, o.now) && !o.answered?.includes(to);
}
/** The words on those that were passed over for it. */
export const unprovenSays = (ids: readonly string[]): string => ids.join(" and ") + (ids.length > 1 ? " give" : " gives") + " no usage reading and no answer";

/** The accounts new leads start on by a config (its JSON): the rotation's and its fallback's, else its lead's own. */
export function startAccounts(config: unknown): string[] {
  const at = (o: unknown, k: string): unknown => (o && typeof o === "object" ? Reflect.get(o, k) : undefined);
  const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string" && s !== "") : []);
  const rotation = at(config, "rotation"), rolling = names(at(rotation, "accounts")), lead = at(config, "lead");
  if (rolling.length > 0) return [...new Set([...rolling, ...names(at(rotation, "fallback"))])];
  return typeof lead === "string" && lead !== "" ? [lead.split("/")[0] ?? ""] : [];
}

interface ProviderPort {
  providerBases?(workspace?: string): Promise<Record<string, string>>;
  workspacePort?(workspace: string): Promise<ProviderPort>;
}

/** The modes of the other kind with the same rights or fewer. Codex gets none it does not find here: with no mode its
 *  home's config decides its sandbox. On Claude a word that is not here is Claude's own. */
const ON_CODEX: Record<string, string> = { auto: "auto-review", "auto-review": "auto-review", "read-only": "read-only", bypassPermissions: "full-access", "full-access": "full-access" };
const ON_CLAUDE: Record<string, string> = { "auto-review": "auto", "read-only": "plan", "full-access": "bypassPermissions" };
const BUILT_IN = ["claude", "codex", "opencode", "omp", "pi", "copilot", "acp"];
export const onCodex = (mode: string): boolean => Object.hasOwn(ON_CODEX, mode);
export const onClaude = (mode: string): string => ON_CLAUDE[mode] ?? mode;
/** Is the account built on a harness that is known by name? Else what it is does not read. */
export const knownHarness = (provider: string, bases?: Record<string, string>): boolean => BUILT_IN.includes(rootOf(provider, bases));
/** The one of two mode words with fewer rights; a word that is not known counts as the fewest. */
const RANK: Record<string, number> = { plan: 0, "read-only": 0, default: 1, acceptEdits: 2, auto: 3, "auto-review": 3, bypassPermissions: 4, "full-access": 4 };
export const narrower = (a: string, b: string): string => ((RANK[b] ?? 0) < (RANK[a] ?? 0) ? b : a);

/** An automatic start requests review. Codex calls its default permissions "auto" and review "auto-review".
 *  Resolve profiles on the daemon that owns the workspace. A fallback otherwise keeps its own defaults; other: the account
 *  is of the other kind than the lead's word. Throws when there is no mode to start with. */
export async function startMode(port: ProviderPort, workspace: string, provider: string, mode: string, fallback = false, other = false): Promise<string | undefined> {
  const moved = fallback || other, login = provider.split("/")[0] ?? "";
  let family = providerFamily(provider), root = rootOf(provider);
  if (!family && (moved || mode === "auto")) {
    const target = workspace && port.workspacePort ? await port.workspacePort(workspace).catch(() => port) : port;
    const bases = await target.providerBases?.(workspace).catch(() => undefined);
    family = providerFamily(provider, bases);
    root = rootOf(provider, bases);
  }
  const way = "Name another model or login with the start (MISSION_LEAD=<login>/<model>), or another mode (MISSION_MODE)";
  if (family === "codex" && (moved || mode === "auto")) {
    const to = ON_CODEX[mode];
    if (!to) throw new Error(`mode ${mode} has no equal or narrower mode on Codex (${login}): not started. ${way}`);
    return to;
  }
  if (!moved) return mode;
  if (!family && !BUILT_IN.includes(root)) throw new Error(`what ${login} is built on does not read, so no mode is known for it: not started. ${way}`);
  if (other) return family === "claude" ? ON_CLAUDE[mode] ?? mode : mode;
  return family === "claude" && (mode === "plan" || mode === "read-only") ? "plan" : undefined;
}

/** What a new reviewer runs on: "reviewer" in the config, { "model": "<provider>/<model>", "effort": "<effort>", "mode": "<mode>" }. Mission has no default
 *  for it: which model reviews is the human's rule. */
export interface ReviewerWord { model: string; effort?: string; mode?: string }
export const REVIEWER_WORD = '"reviewer": { "model": "<provider>/<model>", "effort": "<effort>", "mode": "<mode>" }';
/** The config's word, or none when it names no model that way: a start of a reviewer says so then. */
export function reviewerOf(raw: unknown): { reviewer?: ReviewerWord } {
  const at = (k: string): string => { const v: unknown = raw !== null && typeof raw === "object" ? Reflect.get(raw, k) : undefined; return typeof v === "string" ? v : ""; };
  const [model, effort, mode] = ["model", "effort", "mode"].map(at) as [string, string, string];
  return /^[^/\s]+\/\S+$/.test(model) ? { reviewer: { model, ...(effort === "" ? {} : { effort }), ...(mode === "" ? {} : { mode }) } } : {};
}

/** "doerOnly" in the config: a provider that only a doer runs on, and only when --model names it. models: the ones that may start there;
 *  effort: the one level it starts at. It has no modes, so none is sent. read, path: what its box may read besides the worktree, and its
 *  PATH (server/doer-box.ts). */
export interface DoerOnly { models: string[]; effort: string; read?: string[]; path?: string }
export function doerOnlyOf(raw: unknown): { doerOnly?: Record<string, DoerOnly> } {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, DoerOnly> = {}, names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : []);
  for (const [id, v] of Object.entries(raw)) {
    const at = (k: string): unknown => (v !== null && typeof v === "object" ? Reflect.get(v, k) : undefined), effort = at("effort"), path = at("path"), read = names(at("read"));
    // a word that does not read still closes the provider for every other role: no model of it starts
    out[id] = { models: names(at("models")), effort: typeof effort === "string" ? effort : "", ...(read.length > 0 ? { read } : {}), ...(typeof path === "string" && path !== "" ? { path } : {}) };
  }
  return { doerOnly: out };
}
/** The first word of a config that puts another role on a provider for doers only, or a doer without its name given; "" for none. */
export function doerOnlyFault(raw: unknown): string {
  const at = (o: unknown, k: string): unknown => (o !== null && typeof o === "object" ? Reflect.get(o, k) : undefined), only = doerOnlyOf(at(raw, "doerOnly")).doerOnly ?? {}, rotation = at(raw, "rotation");
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const words: [string, unknown][] = [...["lead", "doer", "reporter"].map((k): [string, unknown] => [k, at(raw, k)]), ["reviewer", at(at(raw, "reviewer"), "model")],
    ...["accounts", "fallback"].flatMap((k) => list(at(rotation, k)).map((x): [string, unknown] => [`rotation.${k}`, x]))];
  for (const [k, v] of words) { const id = typeof v === "string" ? v.split("/")[0] ?? "" : ""; if (Object.hasOwn(only, id)) return `"${k}" names ${id}, and ${id} is for doers only, named at each start (doerOnly)`; }
  return "";
}
/** The words in the name of each model that the guard of such a provider offers (server/pi-guard.ts): a model without them comes from a harness with no guard. */
export const GUARDED = "in Mission's box";
/** "" when Paseo lists this model with its guard, else the line that refuses the start. have: undefined when Paseo gave no list. */
export function guardSays(provider: string, have: readonly { id: string; label: string }[] | undefined): string {
  const it = have?.find((m) => m.id === provider.split("/").slice(1).join("/"));
  return it?.label.includes(GUARDED) ? "" : `${provider} does not start here: its guard or its key is missing (Paseo lists ${have === undefined ? "nothing for it" : have.map((m) => m.id).join(", ") || "no model"}). No doer was started`;
}
/** Why this start does not go to a provider that is for doers only; "" when it may. */
export function doerOnlyRefusal(rule: DoerOnly, x: { provider: string; hand: string; named: boolean; effort?: string; mode?: string }): string {
  const [id = "", ...rest] = x.provider.split("/"), model = rest.join("/");
  if (x.hand !== "doer") return `${id} is for doers only (config doerOnly): no ${x.hand} runs there`;
  if (!x.named) return `${id} is for doers only, and only when it is named: give --model ${id}/<model>`;
  if (!rule.models.includes(model)) return `${id} runs only ${rule.models.join(" or ") || "(no model: the config doerOnly names none)"}, not ${model || "a model of its own choice"}`;
  if (x.effort !== undefined && x.effort !== rule.effort) return `a doer on ${id} runs at effort ${rule.effort} only, not ${x.effort}`;
  if (x.mode !== undefined) return `${id} has no modes: leave --mode out`;
  return "";
}

/** The modes a lead may give its doer when the config names none (doerModes). */
export const DOER_MODES: readonly string[] = ["auto", "acceptEdits", "auto-review"];

export interface DoerMode { provider: string; firstMode: string; explicit?: string; cap: readonly string[]; key: string }

/** Resolve once on the owner of a retained workspace, or at home before making a new sibling tree. */
export async function doerMode(port: ProviderPort, workspace: string, request: DoerMode, refuse: (message: string) => never): Promise<string> {
  const { provider, firstMode, explicit, cap, key } = request;
  let mode = explicit ?? firstMode;
  if (explicit === undefined && firstMode === "auto") {
    let family = providerFamily(provider);
    if (!family) {
      try {
        const target = workspace && port.workspacePort ? await port.workspacePort(workspace) : port;
        if (!target.providerBases && !cap.includes("auto-review")) return refuse(`cannot check the doer mode for ${provider}`);
        family = providerFamily(provider, await target.providerBases?.(workspace));
      } catch { return refuse(`cannot check the doer mode for ${provider}`); }
    }
    if (family === "codex") mode = "auto-review";
  }
  if (!cap.includes(mode)) return refuse(`mode ${mode} is above the doer cap (${cap.join(", ")}): it is the human's. Add an ask leg: mission leg ${key} ask-mode ask "doer mode ${mode}: <why>"`);
  return mode;
}

interface ReviewPort extends ProviderPort {
  agentProviderBases?(id: string): Promise<Record<string, string>>;
}

/** Use the daemon answering this prompt. A workspace lookup must never fall back to home on failure. */
export async function leadReviewsTool(port: ReviewPort, doer: {
  id: string; workspaceId: string | null; mode?: string | null; provider?: string;
}, ask: { kind: string; provider?: string }): Promise<boolean> {
  if (ask.kind !== "tool") return false;
  if (doer.mode === "auto-review") return true;
  if (doer.mode !== "auto" || !doer.provider) return false;
  // Permission requests can outlive a provider switch. Both identities must agree.
  const ids = ask.provider === undefined ? [doer.provider] : [doer.provider, ask.provider];
  if (ids.some(id => !id || id.includes("/") || id === "codex")) return false;
  if (ids.every(id => id === "claude")) return true;
  try {
    const bases = port.agentProviderBases ? await port.agentProviderBases(doer.id)
      : doer.workspaceId && port.workspacePort ? await (await port.workspacePort(doer.workspaceId)).providerBases?.()
      : await port.providerBases?.(doer.workspaceId ?? undefined);
    return !!bases && ids.every(id => providerFamily(id, bases) === "claude");
  } catch { return false; }
}
