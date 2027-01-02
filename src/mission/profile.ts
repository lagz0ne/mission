// A profile of the login layer on the Mission side (shared/profile.ts). The config row roleStarts.missions["<project>/<slug>"]
// .doer names layer-<profile>. Then a doer of that mission starts there or not at all: one gate, run before a place is
// booked or a worktree made. "mission profile add|remove" is the operator's way to write the Paseo entry and the row.
// Mission never learns the login behind a profile; it asks the kit's launcher ("launch check <profile>").
import { operation, type Operation } from "@tinkered/core";

import { isLayer, kitLauncher, LAYER, providerOf } from "../../shared/profile.ts";
import { roleStart, rowModel } from "../../shared/role-starts.ts";
import { scope, split } from "./ctx.ts";
import { cfg, host, paseo } from "./deps.ts";
import { within } from "./answer.ts";
import { Die } from "./fail.ts";
import { SILENT } from "../../shared/no-answer.ts";
import type { Host, PaseoPort } from "./types.ts";

export type Fresh = () => unknown;

export const PROFILE_USE = "usage: mission profile add <project>/<slug> <profile> <model> --launcher <path> [--effort <effort>] | mission profile remove <profile>";

/** The launcher asks the layer, which has 5 seconds. */
const ASK_MS = 15_000;
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const line = (s: string): string => (s.split("\n").find((x) => x.trim() !== "") ?? "").trim().replace(/\.+$/, "").slice(0, 200);

/** The config file as it stands now, whatever it held when the config was loaded: a profile can be assigned, changed or ended
 *  while a start waits. null: it is gone or does not read. A config with no file is what it was. */
export function rowsNow(c: { rowsFile?: string }, read: (path: string) => string | null): unknown {
  if (!c.rowsFile) return c;
  try {
    const now: unknown = JSON.parse(read(c.rowsFile) ?? "null");
    return now !== null && typeof now === "object" && !Array.isArray(now) ? now : null;
  } catch { return null; }
}
/** The profile that the row of this mission's doer names, as "layer-<profile>"; "" for none. */
export const assignedTo = (rows: unknown, key: string): string => { const m = rowModel(rows, key, "doer"); return isLayer(m) ? providerOf(m) : ""; };

interface Assignment { project: string; mission: string; role: string; models: unknown[]; state: string; until: string }
/** What the kit says of this profile (login-layer/launch.ts check); else why there is no word of it. */
async function checkSays(exec: NonNullable<Host["exec"]>, launcher: string, profile: string): Promise<Assignment | string> {
  const r = await exec([launcher, "check", profile], ASK_MS);
  if (r.code !== 0) return r.code === null ? "the login kit's launcher did not run or did not answer" : line(r.err) || "the login kit's launcher failed";
  let said: Record<string, unknown>;
  try { said = obj(JSON.parse(r.out)); } catch { return "the login kit's launcher gave no state"; }
  const { project, mission, role, models, state, until } = said;
  const known = ["ready", "no-route", "blocked", "unknown"].includes(state as string) || (state === "full" && !Number.isNaN(Date.parse(String(until))));
  if (!known || [project, mission, role].some((s) => typeof s !== "string") || !Array.isArray(models)) return "the login kit's launcher gave no state";
  return { project: project as string, mission: mission as string, role: role as string, models, state: state as string, until: String(until ?? "") };
}
/** Does the profile open for the doer of this mission (server/plugin.ts)? The login layer gives it to that mission's doer
 *  now, which a name that went to another mission since does not, and the mission's doer row, where there is one, names it.
 *  Ready, full or blocked is for the layer to hold against each request. A word that does not read or does not come: no. */
export async function opensFor(x: { id: string; key: string; rows: unknown; entry: unknown; exec: NonNullable<Host["exec"]> }): Promise<boolean> {
  const launcher = kitLauncher(x.id, x.entry), read = roleStart(x.rows, x.key, "doer");
  if (x.rows === null || launcher === "" || (read && providerOf(read.row?.model ?? "") !== x.id)) return false;
  const said = await checkSays(x.exec, launcher, x.id.slice(LAYER.length));
  return typeof said !== "string" && `${said.project}/${said.mission}` === x.key && said.role === "doer";
}
const STATE: Record<string, (a: Assignment) => string> = {
  "no-route": () => "its assignment has no login",
  blocked: () => "its login is blocked",
  unknown: () => "the login layer cannot tell whether its login is blocked or full",
  full: (a) => "its login is full until " + new Date(a.until).toISOString(),
};

export interface DoerAsk {
  key: string;
  /** rowsNow(), read again at each call; and the config as it was loaded */
  fresh: Fresh; loaded: unknown;
  /** what would run: "<provider>/<model>" */
  provider: string; effort?: string;
  /** the model that the command (or the request of the first doer) named */
  named?: string;
  /** the lead of the mission is on another host */
  far: boolean;
  /** the daemon that holds the workspace: "home", a host's serverId, "" when it does not read */
  host: string;
  on: PaseoPort; workspace: string; dir: string;
  exec: Host["exec"];
}
export interface Refusal { message: string; code: "account_out" | "permission_refused" }

const refusal = (id: string, key: string, why: string): Refusal => ({ code: "account_out", message: `${id} takes no doer of ${key} now: ${why}. No doer was started` });

/** no: why this doer does not start. Else it may, as things stand: still() reads the row and the Paseo entry again and says why
 *  it no longer may. It is asked right before a place is booked and right before the run call. The moment between its last
 *  read and Paseo's run is not covered. */
export type Gate = { no: Refusal } | { still(): Promise<Refusal | null> };

export async function profileGate(x: DoerAsk): Promise<Gate> {
  const rows = x.fresh(), assigned = assignedTo(rows ?? x.loaded, x.key);
  // neither its row nor its provider is a profile: it starts as before, unless one is assigned while it does
  if (assigned === "" && !isLayer(x.provider)) return { still: async () => {
    const now = assignedTo(x.fresh() ?? x.loaded, x.key);
    return now === "" ? null : refusal(now, x.key, "it was assigned while the start was under way");
  } };
  const id = assigned || providerOf(x.provider);
  const entryNow = async (): Promise<{ entries: Record<string, unknown> | null | undefined; entry: unknown }> => {
    const entries = await within(x.on.providerEntries?.(), null);
    return { entries, entry: entries?.[id] };
  };
  const print = (now: unknown, entry: unknown): string => sorted([now === null ? null : [assignedTo(now, x.key), roleStart(now, x.key, "doer")], entry ?? null]);
  // what is judged is what every later read is held against
  const read = await entryNow(), no = await judged(x, rows, assigned, read.entries);
  if (no) return { no };
  const before = print(rows, read.entry);
  return { still: async () => {
    // a later read with no answer is said as that, not as a change
    try { return print(x.fresh(), (await entryNow()).entry) === before ? null : refusal(id, x.key, "its assignment or its Paseo profile changed while the start was under way"); }
    catch (e) { if (e instanceof Die && e.message === SILENT) return { message: SILENT, code: "account_out" }; throw e; }
  } };
}

async function judged(x: DoerAsk, rows: unknown, assigned: string, entries: Record<string, unknown> | null | undefined): Promise<Refusal | null> {
  const runs = providerOf(x.provider);
  // a --model that is not what runs: another account, or another model than an unfinished start keeps
  if (assigned !== "" && x.named !== undefined && (providerOf(x.named) !== assigned || x.named !== x.provider))
    return { code: "permission_refused", message: `the doer of ${x.key} is assigned to ${assigned}: leave --model out, or change the assignment` };
  const id = assigned || runs, profile = id.slice(LAYER.length), model = x.provider.slice(x.provider.indexOf("/") + 1);
  const no = (why: string): Refusal => refusal(id, x.key, why);
  if (rows === null) return no("the role settings do not read");
  if (assigned !== "" && runs !== assigned) return no(`this start would run on ${runs} in place of it`);
  const read = roleStart(rows, x.key, "doer");
  if (read && (!read.row || read.problems.length)) return no("its config row is not valid: " + read.problems.join(", "));
  // a --model on a profile while the row names another: the profile would not open (opensFor)
  if (read?.row && providerOf(read.row.model) !== id) return no(`its config row names ${providerOf(read.row.model)}`);
  if (x.far) return no("the lead of the mission runs on another host, and a profile starts only on this machine for now");
  if (x.host !== "home") return no(x.host === "" ? "where its workspace is does not read" : `its workspace is on host ${x.host}`);
  if (!entries) return no("Paseo's provider settings do not read");
  if (!Object.hasOwn(entries, id)) return no("Paseo has no profile " + id);
  const entry = entries[id], launcher = kitLauncher(id, entry);
  if (obj(entry).enabled === false) return no("the Paseo profile is turned off");
  if (launcher === "") return no("the Paseo profile is not the builder entry of the login kit");
  if (!x.exec) return no("this command line cannot run the login kit's launcher");
  const said = await checkSays(x.exec, launcher, profile);
  if (typeof said === "string") return no(said);
  if (`${said.project}/${said.mission}` !== x.key || said.role !== "doer") return no(`it is assigned to the ${said.role} of ${said.project}/${said.mission}`);
  if (!said.models.includes(model)) return no(`its assignment does not allow the model ${model}`);
  if (said.state !== "ready") return no(STATE[said.state]!(said));
  // the hook opens a doer there by the tag it has from birth, which only a start with an id of its own gives
  if (!await x.on.startsOnce?.(x.workspace || undefined).catch(() => false)) return no("this Paseo cannot give a doer its birth tag at the start: update it");
  if (x.on.moveModels) {
    const models = await x.on.moveModels(id, x.dir).catch(() => null);
    if (!models) return no("its models do not read");
    const m = models.find((y) => y.id === model) ?? models.find((y) => y.names.includes(model));
    if (!m) return no(`Paseo does not offer ${model} there`);
    if (x.effort && m.efforts.length && !m.efforts.includes(x.effort)) return no(`it does not take the effort ${x.effort}`);
  }
  return null;
}

/** As text, with the keys of each object in one order. */
const sorted = (value: unknown): string => {
  const order = (v: unknown): unknown => (Array.isArray(v) ? v.map(order) : v !== null && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, order((v as Record<string, unknown>)[k])])) : v);
  return JSON.stringify(order(value)) ?? "";
};
const same = (a: unknown, b: unknown): boolean => sorted(a) === sorted(b);

/** The doer rows that name this profile, by where they stand. */
function rowsNaming(raw: Record<string, unknown>, id: string): { says: string; at: Record<string, unknown>; name: string; holder: Record<string, unknown> }[] {
  const starts = obj(raw.roleStarts), found: { says: string; at: Record<string, unknown>; name: string; holder: Record<string, unknown> }[] = [];
  const see = (holder: Record<string, unknown>, name: string, says: string): void => {
    const at = obj(holder[name]), model = obj(at.doer).model;
    if (typeof model === "string" && isLayer(model) && providerOf(model) === id) found.push({ says, at, name, holder });
  };
  for (const key of Object.keys(obj(starts.missions))) see(obj(starts.missions), key, key);
  for (const p of Object.keys(obj(starts.projects))) see(obj(starts.projects), p, "each mission of " + p);
  see(starts, "machine", "each mission");
  return found;
}

export const cmdProfile = operation({
  label: "profile.cmd",
  depends: { cfg, host: host.required, paseo: paseo.required, split, scope },
  run: async (d, { input: a }: Operation.Ctx<string[]>): Promise<void> => {
    const h = d.host.get(), [sub = "", ...rest] = a, flags: Record<string, string> = {}, words: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      const x = rest[i]!;
      if (x !== "--launcher" && x !== "--effort") { words.push(x); continue; }
      const v = rest[++i];
      if (v === undefined || v === "" || x.slice(2) in flags) throw new Die(PROFILE_USE);
      flags[x.slice(2)] = v;
    }
    const adds = sub === "add";
    if (!(adds ? words.length === 3 && flags.launcher !== undefined : sub === "remove" && words.length === 1 && Object.keys(flags).length === 0)) throw new Die(PROFILE_USE);
    const [key, profile, model] = adds ? (words as [string, string, string]) : (["", words[0]!, ""] as const);
    if (!NAME.test(profile)) throw new Die(`${profile} is no profile name`);
    const id = LAYER + profile, file = d.cfg.rowsFile, { exec, editConfig } = h;
    if (!file || !exec || !editConfig) throw new Die("this command line cannot change the config file");
    /** the config file: what it says, and it as a value */
    const config = (): { was: string; raw: Record<string, unknown> } => {
      const was = h.read(file, true);
      let raw: unknown;
      try { raw = JSON.parse(was ?? ""); } catch { raw = null; }
      if (was === null || raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Die(`config file ${file} does not read`);
      return { was, raw: raw as Record<string, unknown> };
    };
    /** one change of the file, made from what it says at that moment */
    const edit = async (change: (raw: Record<string, unknown>) => void, left: string): Promise<void> => {
      for (let i = 0; i < 3; i++) {
        const { was, raw } = config();
        change(raw);
        try { await editConfig(file, was, JSON.stringify(raw, null, 2) + "\n"); return; } catch (e) { if (i === 2) throw new Die(`${e instanceof Error ? e.message : String(e)}. ${left}`); }
      }
    };
    const open = async (): Promise<{ port: PaseoPort; entries: () => Promise<Record<string, unknown>> }> => {
      const port = await d.paseo.get().open();
      const entries = async (): Promise<Record<string, unknown>> => {
        const got = await port.providerEntries?.().catch(() => null);
        if (!got) throw new Die("Paseo's provider settings do not read");
        return got;
      };
      return { port, entries };
    };
    if (adds) {
      const m = d.split.run({ input: key });
      d.scope.run({ input: m });
      const launcher = flags.launcher!, effort = flags.effort;
      if (!launcher.startsWith("/")) throw new Die("give --launcher as a full path");
      if (!/^[^/\s]+$/.test(model) || (effort !== undefined && !/^\S+$/.test(effort))) throw new Die(PROFILE_USE);
      config();
      const said = await checkSays(exec, launcher, profile);
      if (typeof said === "string") throw new Die(`${id} is not added: ${said}`);
      if (`${said.project}/${said.mission}` !== key || said.role !== "doer") throw new Die(`${id} is not added: it is assigned to the ${said.role} of ${said.project}/${said.mission}, not to the doer of ${key}`);
      if (!said.models.includes(model)) throw new Die(`${id} is not added: its assignment does not allow the model ${model}`);
      // the kit's own words for the entry
      const printed = await exec([launcher, "entry", profile], ASK_MS);
      let entry: unknown;
      try { entry = obj(JSON.parse(printed.out))[id]; } catch { entry = undefined; }
      if (printed.code !== 0 || kitLauncher(id, entry) === "") throw new Die(`${id} is not added: the login kit's launcher printed no entry for it`);
      // Paseo has no change that holds only while an entry is as it was read (a patch merges key by key, and a removal takes
      // the id). So it is read right before the patch: one written in the moment between the two is not seen
      const P = await open(), had = await P.entries();
      if (Object.hasOwn(had, id) && !same(had[id], entry)) throw new Die(`Paseo has another profile ${id}: it stays. Take it out first`);
      if (!Object.hasOwn(had, id)) {
        if (!P.port.patchProviders) throw new Die("this command line cannot change Paseo's settings");
        await P.port.patchProviders({ providers: { [id]: entry } });
        if (!same((await P.entries())[id], entry)) throw new Die(`Paseo's settings do not show ${id} as written. No row was written: look at them, then run the same command again`);
      }
      const word = { model: `${id}/${model}`, ...(effort !== undefined ? { effort } : {}) };
      let was = "";
      await edit((raw) => {
        const starts = (raw.roleStarts = obj(raw.roleStarts)), missions = ((starts as Record<string, unknown>).missions = obj(obj(starts).missions)) as Record<string, unknown>;
        const row = obj(missions[key]), old = obj(row.doer).model;
        was = typeof old === "string" && old !== word.model ? old : "";
        missions[key] = { ...row, doer: word };
      }, `${id} is in Paseo, and nothing uses it yet: run the same command again`);
      if (rowModel(config().raw, key, "doer") !== word.model) throw new Die(`the config file does not show the row of ${key} as written: run the same command again`);
      h.say(`${id}: ${Object.hasOwn(had, id) ? "already there" : "added"}. The doer of ${key} is assigned to it: model ${model}${effort !== undefined ? ", effort " + effort : ""}${was ? `, in place of ${was}` : ""}. The kit says now: ${said.state}`);
      return;
    }
    const P = await open();
    const on = (await P.port.agents("all")).filter((x) => x.provider === id);
    if (on.length > 0) throw new Die(`${id} is not removed: agent ${on.map((x) => x.id.slice(0, 7)).join(", ")} is on it. Stop it or move it off first`);
    const rows = rowsNaming(config().raw, id).map((r) => r.says);
    // read last, right before the removal: a change in the moment between the two is not seen (as at add)
    const had = await P.entries(), there = Object.hasOwn(had, id);
    if (there && kitLauncher(id, had[id]) === "") throw new Die(`Paseo's profile ${id} is not the builder entry of the login kit: it stays`);
    if (!there && rows.length === 0) throw new Die(`there is no profile ${id}: nothing to remove`);
    if (there) {
      if (!P.port.patchProviders) throw new Die("this command line cannot change Paseo's settings");
      await P.port.patchProviders({ removeProviders: [id] });
      if (Object.hasOwn(await P.entries(), id)) throw new Die(`${id} is still in Paseo's settings. The config row stays: look at them, then run the same command again`);
    }
    if (rows.length > 0) await edit((raw) => {
      for (const r of rowsNaming(raw, id)) {
        delete r.at.doer;
        if (Object.keys(r.at).length === 0) delete r.holder[r.name];
      }
    }, `${id} is out of Paseo, and the row stays, so starts refuse: run the same command again`);
    if (rowsNaming(config().raw, id).length > 0) throw new Die(`the config file still names ${id}: run the same command again`);
    h.say(`${id}: removed${rows.map((x) => `. The next doer of ${x} starts on the usual settings`).join("")}`);
  },
});
