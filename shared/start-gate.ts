// The one gate every start of an agent goes through. The picks before it (role, rotation, fallback, inherited login) may
// choose; this looks at what was wanted and at what is about to run, and at what the daemon that runs it says.
import { isLayer, onlyAssigned, providerOf } from "./profile.ts";
import { knownHarness, providerFamily, rootOf } from "./provider-mode.ts";

type Bases = Record<string, string> | undefined;

export interface GatePort {
  providers?(workspace?: string): Promise<string[]>;
  /** workspace: a port that holds several daemons (the plugin's socket) reads the one that has it */
  providerBases?(workspace?: string): Promise<Record<string, string>>;
  moveModels?(provider: string, cwd: string): Promise<{ id: string; names: string[] }[]>;
  /** what a port that has no moveModels gives (the plugin's and its socket's): names are its other names for a model */
  providerModels?(provider: string, cwd: string, workspace?: string): Promise<{ id: string; names?: string[] }[]>;
  workspaces?(mode: "all"): Promise<{ id: string; dir: string }[]>;
}

/** What the flags, the environment or the config say, before any automatic pick. */
export interface Wanted {
  /** "<login>" or "<login>/<model>" */
  provider: string;
  /** none: no mode word anywhere, and none is judged */
  mode?: string;
  /** the caller named login and model on the command, in the environment, or as the reviewer's word */
  named?: boolean;
  /** the mode word was said on the command */
  modeNamed?: boolean;
  /** set when the login is a name of another daemon than the one that runs the start: that daemon */
  from?: GatePort;
  /** the login the mission's lead runs on, on the daemon that runs the start: that name works there */
  leads?: string;
  /** the next step in place of the usual one, where the usual word would change nothing (a project chat's own setting) */
  ways?: { model?: string; mode?: string };
}

export interface Start {
  role: "lead" | "project chat" | "doer" | "reviewer";
  wanted: Wanted;
  run: { provider: string; mode?: string | null };
  on: GatePort;
  workspace: string;
  dir: string;
}

/** One table of rights. A word that is not here is as narrow as can be when wanted, and as wide when it runs. */
const RANK: Record<string, number> = { plan: 0, "read-only": 0, default: 1, acceptEdits: 2, auto: 3, "auto-review": 3, bypassPermissions: 4, "full-access": 4 };

const split = (provider: string): [string, string] => {
  const at = provider.indexOf("/");
  return at === -1 ? [provider, ""] : [provider.slice(0, at), provider.slice(at + 1)];
};
const kindOf = (login: string, bases: Bases): string | null => (knownHarness(login, bases) ? rootOf(login, bases) : null);
/** A read of a daemon that stands does not hold a start: after ms it counts as one that did not read. */
export const soon = async <T>(read: Promise<T> | undefined, ms = 15_000): Promise<T | undefined> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([read?.catch(() => undefined), new Promise<undefined>((done) => { timer = setTimeout(done, ms, undefined); })]).finally(() => clearTimeout(timer));
};
/** claude and codex say their kind by name: the daemon's config is asked only for another login. The limit is as long
 *  as the others: a config that is only slow must still say what a login is built on */
const basesOf = async (port: GatePort, logins: string[], workspace?: string): Promise<Bases> =>
  logins.every((l) => providerFamily(l) !== null) ? undefined : soon(port.providerBases?.(workspace));

/** "" when the start may go; else what was wanted, what would have run, why not, and the one next step. */
export async function startGate({ role, wanted, run, on, workspace, dir }: Start): Promise<string> {
  // a profile of the login layer takes its assigned doer only (src/mission/profile.ts judges that one)
  if (role !== "doer" && isLayer(run.provider)) return onlyAssigned(providerOf(run.provider), role === "reviewer" ? "reviewer" : "lead");
  const [login, model] = split(run.provider), [asked, askedModel] = split(wanted.provider), mode = run.mode ?? "";
  const [have, bases, there] = await Promise.all([soon(on.providers?.(workspace)), basesOf(on, wanted.from ? [login] : [login, asked], workspace), wanted.from ? basesOf(wanted.from, [asked]) : undefined]);
  const kind = kindOf(login, bases), askedKind = kindOf(asked, wanted.from ? there : bases);
  // a name alone does not make a login of another daemon the wanted one: not one whose kind reads as another there than
  // where the name is meant, nor one whose kind does not read there unless the lead runs on it. The caller's own word does
  const moved = login !== asked || (!!wanted.from && !wanted.named && (kind === null ? login !== wanted.leads : askedKind !== null && kind !== askedKind));

  const lead = role === "lead" || role === "project chat";
  /** unread: the cause is a read that failed, so the same start may go a little later */
  const no = (why: string, next: "model" | "mode", unread = false): string => {
    const way = wanted.ways?.[next] ?? (next === "mode" ? (lead ? "give the mode with the start (MISSION_MODE=<mode>)" : "give the mode with --mode <mode>")
      : "name a login and model that daemon lists, " + (lead ? "with MISSION_LEAD=<login>/<model>" : "with --model <login>/<model>"));
    return `not started: the ${role} was asked for on ${wanted.provider}${wanted.mode ? " in mode " + wanted.mode : ""}, and would have run on ${run.provider}${mode ? " in mode " + mode : " in its own mode"}: ${why}. Next: ${unread ? "try again in a minute; if it still does not read, " : ""}${way}`;
  };

  if (have && !have.includes(login)) return no(`the daemon that runs it does not list the login ${login}`, "model");
  // an automatic change needs proof; what the caller asked for starts as before when a list does not read
  // limit (lead, 01-01): so does what the config says unchanged, and a rotation pick whose own model list reads is proved by it
  const proof = moved || (model !== "" && model !== askedModel);
  if (model !== "" || moved) {
    const cwd = (await soon(on.workspaces?.("all")))?.find((w) => w.id === workspace)?.dir ?? dir;
    const models: { id: string; names?: string[] }[] | undefined = await soon<{ id: string; names?: string[] }[]>(on.moveModels ? on.moveModels(login, cwd) : on.providerModels?.(login, cwd, workspace));
    if (models && model !== "" && !models.some((m) => m.id === model || m.names?.includes(model))) return no(`${login} does not list the model ${model}`, "model");
    if (!models && proof) return no(`the models of ${login} do not read there`, "model", true);
  }
  // What does not read is not proved: only the caller's own word starts without it
  if (moved && kind === null) return no(`what ${login} is built on does not read there`, "model", true);
  // A reviewer keeps its kind. Where its word is meant on another daemon and the caller did not name it, both kinds must
  // read and be one, also for the same name; on one daemon the same name is the same login
  const elsewhere = !!wanted.from && !wanted.named, unread = kind === null || askedKind === null;
  if (role === "reviewer" && (unread ? moved || elsewhere : kind !== askedKind)) return no(`a reviewer does not change kind, and ${login} is not known to be of the kind of ${asked}`, "model", unread);

  if (wanted.mode === undefined) return "";
  // Codex with "auto" or no mode runs on the sandbox of its own config, which may be the widest. A login whose kind does
  // not read may be Codex
  // limit (lead, 01-01): the daemon reads its config again at the create; a kind edited between the two reads is not seen
  const sandbox = (kind === "codex" || kind === null) && (mode === "" || mode === "auto");
  if (mode === wanted.mode && !moved && (!sandbox || wanted.modeNamed)) return "";
  const rights = sandbox ? 4 : mode === "" ? 1 : RANK[mode] ?? 4;
  if (rights <= (RANK[wanted.mode] ?? 0)) return "";
  if (!sandbox) return no(`that mode gives more rights than ${wanted.mode}`, "mode");
  return kind === null ? no(`what ${login} is built on does not read there, so it may be Codex, on the sandbox of its own config`, "mode", true)
    : no("Codex would run on the sandbox of its own config, which may give more rights", "mode");
}
