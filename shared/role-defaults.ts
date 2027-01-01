// What a new project chat and a new doer run on where the config says so: four words beside the lead's. The app shows and
// edits the same ones (app/src/paseo/roles.server.ts), each only when the running controller names it in its state file.
import { DOER_MODES, sameKind } from "./provider-mode.ts";

/** "reporter" and "reporterMode": provider/model and mode of a new project chat (none: the lead's). "doerThinking" and
 *  "doerMode": effort and first mode of a new doer (none: the lead's effort, the first of doerModes). */
export const ROLE_DEFAULTS = ["reporter", "reporterMode", "doerThinking", "doerMode"] as const;
export type RoleWords = { roleStarts?: unknown; roleFile?: string; roleLocks?: { model: boolean; effort: boolean; mode: boolean } } & { [K in (typeof ROLE_DEFAULTS)[number]]?: string };

/** The config's four words; one that is no text, or an empty one, is as if it were not there. */
export function roleWordsOf(raw: unknown): RoleWords {
  const out: RoleWords = {};
  if (raw === null || typeof raw !== "object") return out;
  if (Object.hasOwn(raw, "roleStarts")) out.roleStarts = Reflect.get(raw, "roleStarts");
  for (const k of ROLE_DEFAULTS) { const v: unknown = Reflect.get(raw, k); if (typeof v === "string" && v !== "") out[k] = v; }
  return out;
}

/** Environment settings are fixed for the lead, including when a more specific row is present. */
export function roleLocksOf(env: Record<string, string | undefined>): RoleWords {
  return env.MISSION_LEAD || env.MISSION_MODE || env.MISSION_THINKING
    ? { roleLocks: { model: !!env.MISSION_LEAD, mode: !!env.MISSION_MODE, effort: !!env.MISSION_THINKING } } : {};
}

/** What a config says of the three roles. */
interface Roles extends RoleWords { lead: string; mode: string; thinking: string; reporterThinking: string; doer?: string; doerModes?: string[] }
type Bases = Record<string, string> | undefined;
interface Port { providerBases?(): Promise<Record<string, string>> }
const basesOn = async (port: Port): Promise<Bases> => port.providerBases?.().catch(() => undefined);
const id = (provider: string): string => provider.split("/")[0] ?? "";
const notFor = (words: string[], own: string, got: string, how: string): string =>
  `the config's ${words.join(" and ")} ${words.length > 1 ? "are" : "is"} for accounts of the same kind as ${id(own)}; ${id(got)}, ${how}, is not known to be one: `;

/** What a lead starts on, or with the slug reporter the project chat. own: the words that are the chat's alone. */
export const leadStart = (c: Roles, slug: string): { provider: string; mode: string; thinking: string; own: string[] } => (slug !== "reporter"
  ? { provider: c.lead, mode: c.mode, thinking: c.thinking, own: [] }
  : { provider: c.reporter ?? c.lead, mode: c.reporterMode ?? c.mode, thinking: c.reporterThinking, own: ROLE_DEFAULTS.slice(0, 2).filter((k) => c[k] !== undefined) });

/** What a start says of its effort against the account profile's default on that daemon (server/daemon-port.ts). A checked
 *  role choice (role) holds. A project chat's "reporterThinking" that the config or the environment names holds where the
 *  model offers it. A fallback or another account starts on its own defaults, and a lead's "thinking" yields to the
 *  profile's. */
export const effortHolds = (c: { reporterThinking: string; reporterThinkingNamed?: true }, slug: string, start: { thinking?: string; fallback?: true; other?: true }, role: boolean): { selectedRole?: true; namedEffort?: true } => {
  if (role) return { selectedRole: true };
  return slug === "reporter" && c.reporterThinkingNamed && !start.fallback && !start.other && start.thinking === c.reporterThinking ? { namedEffort: true } : {};
};

/** What a lead or the project chat was asked for, before any pick: what the environment locks, else its row of roleStarts,
 *  else the config's words (shared/start-gate.ts). */
export function leadWants(c: Roles & { leadNamed?: true; leadModeNamed?: true }, slug: string, row?: { model: string; mode?: string }): { provider: string; mode: string; named?: true; modeNamed?: true; ways?: { model?: string; mode?: string } } {
  const chat = slug === "reporter", usual = leadStart(c, slug), locks = chat ? undefined : c.roleLocks;
  // MISSION_MODE said the mode that is asked for: no row and no setting of the chat's own stands before it
  const modeNamed = c.leadModeNamed && (locks?.mode || (row?.mode === undefined && (!chat || c.reporterMode === undefined)));
  // where the chat has a setting of its own, MISSION_LEAD and MISSION_MODE change nothing for it
  const ways = { ...(chat && c.reporter !== undefined ? { model: 'name a login and model that daemon lists in the config\'s "reporter" setting' } : {}),
    ...(chat && c.reporterMode !== undefined ? { mode: 'give the mode in the config\'s "reporterMode" setting' } : {}) };
  return { provider: locks?.model ? c.lead : row?.model ?? usual.provider, mode: locks?.mode ? c.mode : row?.mode ?? usual.mode, ...(c.leadNamed && usual.provider === c.lead ? { named: true as const } : {}),
    ...(modeNamed ? { modeNamed: true as const } : {}), ...(Object.keys(ways).length > 0 ? { ways } : {}) };
}

/** The chat's words are for its own kind of account: with another one picked for them they are not used. "" when they hold.
 *  Where it starts instead, a second pick says. */
export const chatElsewhere = (start: ReturnType<typeof leadStart>, got: string, bases: Bases): string =>
  (start.own.length === 0 || id(start.provider) === id(got) || sameKind(start.provider, bases, got, bases) ? "" : notFor(start.own, start.provider, got, "picked for this chat") + "it starts by the lead's words, on ");

/** Effort and first mode of a new doer on got; a value given with the command goes before both. port: the daemon it
 *  starts on; home: Mission's own, when that is another one. Each is asked what its account is built on, only when a word is
 *  there; on one daemon an account is of its own kind. said: the words of the config that are not used, and why. The cap
 *  holds: a mode above it is never the first one. */
export async function doerWords(c: Roles, got: string, given: { effort?: string | null; mode?: string | null }, port: Port, home?: Port): Promise<{ thinking: string; firstMode: string; said: string[] }> {
  const cap = c.doerModes ?? DOER_MODES, said: string[] = [], old = { thinking: c.thinking, firstMode: cap[0] ?? "auto" }, own = c.doer ?? c.lead;
  const effort = given.effort ? undefined : c.doerThinking;
  let mode = given.mode ? undefined : c.doerMode;
  if (mode !== undefined && !cap.includes(mode)) { said.push("the config's doerMode " + mode + " is above the doer cap (" + cap.join(", ") + "): not used"); mode = undefined; }
  const words = [...(effort !== undefined ? ["doerThinking"] : []), ...(mode !== undefined ? ["doerMode"] : [])];
  if (words.length === 0) return { ...old, said };
  if ((home || id(own) !== id(got)) && !sameKind(own, await basesOn(home ?? port), got, await basesOn(port))) return { ...old, said: [...said, notFor(words, own, got, "where the doer starts") + "not used"] };
  return { thinking: effort ?? old.thinking, firstMode: mode ?? old.firstMode, said };
}
