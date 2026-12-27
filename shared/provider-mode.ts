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

/** An automatic start requests review. Codex calls its default permissions "auto" and review "auto-review".
 *  Resolve profiles on the daemon that owns the workspace. A fallback otherwise keeps its own defaults. */
export async function startMode(port: ProviderPort, workspace: string, provider: string, mode: string, fallback = false): Promise<string | undefined> {
  if (mode === "auto") {
    let family = providerFamily(provider);
    if (!family) {
      const target = workspace && port.workspacePort ? await port.workspacePort(workspace).catch(() => port) : port;
      family = providerFamily(provider, await target.providerBases?.(workspace).catch(() => ({})));
    }
    if (family === "codex") return "auto-review";
  }
  return fallback ? undefined : mode;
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
