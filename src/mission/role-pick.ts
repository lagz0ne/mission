// One choice at creation. Nothing here moves an existing chat or edits the machine's rotation.
import { operation, type Operation } from "@tinkered/core";

import { DOER_MODES, doerMode, providerFamily, rootOf, startMode, unproven } from "../../shared/provider-mode.ts";
import { doerWords } from "../../shared/role-defaults.ts";
import { isLayer } from "../../shared/profile.ts";
import { roleStart, rowModel, type StartRole } from "../../shared/role-starts.ts";
import { fullOuts, heartbeatAnswers, heartbeatOuts, modelOuts, refusalOuts, roomsAt, turnLimits, type Limit } from "./accounts.ts";
import { noAnswer } from "../../shared/no-answer.ts";
import { configAnswer, orElse, unlessSilent } from "./answer.ts";
import { TAKES_SYSTEM } from "./place.ts";
import { cfg, host } from "./deps.ts";
import { assignedTo } from "./profile.ts";
import type { PaseoPort, PortUsage } from "./types.ts";

export interface RoleRequest {
  key: string; role: StartRole; port: PaseoPort; workspace?: string; dir: string; now: number;
  server?: string; home?: PaseoPort; given?: { model?: string | null; mode?: string | null; effort?: string | null };
  extra?: (usage: PortUsage[]) => Limit[];
  /** a usage read with no answer no longer stops this pick: a first doer has waited for it long enough */
  late?: boolean;
  /** what a usage read, or the token names it goes with, did: answered (true) or no answer (false) */
  usageHeard?: (answered: boolean) => void;
}
export interface Selected { provider: string; thinking: string; mode: string }
/** row: what the config's roleStarts asks for, picked or not (shared/start-gate.ts judges the start against it) */
export interface Selection { start?: Selected; why: string; row?: { model: string; mode?: string } }

export const rolePick = operation({
  label: "account.role",
  depends: { cfg, host: host.required, turnLimits, heartbeatOuts, heartbeatAnswers, modelOuts, refusalOuts, fullOuts, roomsAt },
  run: async (d, { input }: Operation.Ctx<RoleRequest>): Promise<Selection | null> => {
    const c = d.cfg, { key, role, port, workspace, now, given } = input;
    if (role === "lead" && key.endsWith("/reporter")) return null;
    const fallback = ". Using the usual settings.";
    // The command may have waited for the mission lock while a save replaced the file.
    let config: unknown = c;
    if (c.roleFile) {
      try { config = JSON.parse(d.host.get().read(c.roleFile, true) ?? "{}"); }
      // with a profile assigned nothing else starts: the gate's refusal is all that is said (src/mission/profile.ts)
      catch { return { why: role === "doer" && assignedTo(c, key) !== "" ? "" : "Cannot read role settings" + fallback }; }
    }
    const read = roleStart(config, key, role);
    if (!read) return null;
    if (given?.model || (role === "lead" && c.roleLocks?.model)) return { why: "" };
    const { row, problems } = read;
    // A profile of the login layer: this one and no other, with no look at room or rotation. The gate judges a doer's
    // before a place is booked (src/mission/profile.ts), and refuses a lead or a reviewer there (shared/start-gate.ts)
    const assigned = rowModel(config, key, role);
    if (isLayer(assigned)) {
      const cap = c.doerModes ?? DOER_MODES;
      // a doer's mode is resolved only after the daemon's config answered, in the time any start gives it. A lead or a reviewer
      // is refused there (shared/start-gate.ts), so nothing is asked for it
      const here = workspace && port.workspacePort ? await port.workspacePort(workspace).catch(unlessSilent(port)) : port;
      const bases = role === "doer" ? await configAnswer(here) : undefined, known = bases ? { providerBases: async () => bases } : port;
      const own = role === "doer" ? await doerWords(c, assigned, { effort: given?.effort ?? row?.effort, mode: given?.mode ?? row?.mode }, known, input.home).catch(() => undefined) : undefined;
      const thinking = given?.effort ?? row?.effort ?? own?.thinking ?? c.thinking;
      const first = row?.mode ?? own?.firstMode ?? (role === "doer" ? cap[0] ?? "auto" : c.mode);
      const mode = role !== "doer" ? first : await doerMode(known, "", { provider: assigned, firstMode: first, explicit: given?.mode ?? undefined, cap, key }, (line) => { throw new Error(line); }).catch(() => first);
      return { start: { provider: assigned, thinking, mode }, why: "", row: { model: assigned, ...(row?.mode ? { mode: row.mode } : {}) } };
    }
    if (!row || problems.length) return { why: problems.join(", ") + fallback };
    const asked = { model: row.model, ...(row.mode ? { mode: row.mode } : {}) };
    const slash = row.model.indexOf("/"), login = row.model.slice(0, slash), model = row.model.slice(slash + 1);
    const target = input.server && input.server !== "home" && port.host ? await port.host(input.server).catch(() => null)
      : workspace && port.workspacePort ? await port.workspacePort(workspace).catch(unlessSilent(null)) : port;
    if (!target) return { why: "Cannot read the workspace's logins" + fallback, row: asked };
    const on = input.server ?? (workspace && port.workspaceHost ? await port.workspaceHost(workspace).catch(unlessSilent("")) : "home");
    // with rotation a read with no answer stops the start, as this pick changes account (src/mission/answer.ts)
    const or = c.rotation ? unlessSilent : orElse, usageOr = input.late ? orElse : or;
    const unread = (e: unknown) => { if (noAnswer(e)) input.usageHeard?.(false); return usageOr(null)(e); };
    const asks = target.usage?.(!!c.rotation && !input.late);
    asks?.then(() => input.usageHeard?.(true), () => {});
    const [have, reported, agents, bases] = await Promise.all([
      target.providers?.().catch(or(null)), asks?.catch(unread),
      // the config within the time a start gives it, with rotation or not
      target.agents("all").catch(or([])), configAnswer(target),
    ]);
    // that one answer serves the reads below: a later silence there would pass the row's login over for the usual one
    const known = bases ? { providerBases: async () => bases } : target;
    if (!have) return { why: "Cannot read the login list" + fallback, row: asked };
    // The login kit names its assigned builders layer-<agent>. Discovery alone cannot select one.
    const accounts = c.rotation?.accounts ?? have.filter(id => !id.startsWith("layer-"));
    const others = [...new Set([...accounts, ...(c.rotation?.fallback ?? [])])].filter(id => id !== login);
    const family = providerFamily(login, bases);
    if (family && c.rotationStrategy?.fallback === "same-family-first")
      others.sort((a, b) => Number(providerFamily(b, bases) === family) - Number(providerFamily(a, bases) === family));
    const ids = [login, ...others];
    // Only rotation and fallback logins may substitute when a rotation is configured.
    const rotation = { accounts: ids, switchAt: c.rotation?.switchAt ?? 95 };
    const usage = await d.host.get().tokenRoom?.(target, rotation, reported ?? null, now).catch(unread) ?? reported ?? null;
    const at = { host: on, now }, answered = d.heartbeatAnswers.run({ input: at });
    const limits = [...d.turnLimits.run({ input: { agents, now } }), ...d.heartbeatOuts.run({ input: at }), ...d.modelOuts.run({ input: at }),
      ...d.refusalOuts.run({ input: at }), ...d.fullOuts.run({ input: { ...at, usage } }), ...(input.extra?.(usage ?? []) ?? [])];
    const cap = c.doerModes ?? DOER_MODES;
    let why = login + " is unavailable";
    // A workspace on a linked daemon has a path on that daemon.
    const cwd = workspace ? (await target.workspaces("all").catch(unlessSilent([]))).find(w => w.id === workspace)?.dir ?? input.dir : input.dir;
    for (const id of ids) {
      if (!have.includes(id) || Object.hasOwn(c.doerOnly ?? {}, id)) continue;
      if (id !== login && c.rotationStrategy?.fallback === "same-family-only" && (!family || providerFamily(id, bases) !== family)) continue;
      if (id !== login && unproven(login, id, { usage, now, bases, answered })) continue;
      if (role === "lead" && on !== "home" && on !== "" && !TAKES_SYSTEM.includes(rootOf(id, bases))) continue;
      const models = await target.moveModels?.(id, cwd).catch(or(null));
      const m = models?.find((x) => x.id === model) ?? models?.find((x) => x.names.includes(model));
      if (!m) { if (id === login) why = models ? id + " does not offer " + model : "Cannot read models for " + id; continue; }
      const room = d.roomsAt.run({ input: { usage, now, ids: [id], switchAt: rotation.switchAt, model: m.id, limits } })[0];
      if (room?.out) { if (id === login) why = id + " has no room"; continue; }
      const provider = id + "/" + m.id;
      const locks = role === "lead" ? c.roleLocks : undefined;
      const own = role === "doer" ? await doerWords(c, provider, { effort: given?.effort ?? row.effort, mode: given?.mode ?? row.mode }, known, input.home) : undefined;
      const thinking = given?.effort ?? (locks?.effort ? c.thinking : row.effort) ?? own?.thinking ?? (role === "reviewer" ? c.reviewer?.effort : undefined) ?? c.thinking;
      const defaultMode = role === "lead" ? c.mode : role === "reviewer" ? c.reviewer?.mode : own?.firstMode;
      const firstMode = (locks?.mode ? c.mode : row.mode) ?? defaultMode ?? cap[0] ?? "auto";
      const mode = role === "lead" ? await startMode(known, "", provider, firstMode)
        : await doerMode(known, "", { provider, firstMode, explicit: given?.mode ?? undefined, cap, key }, (line) => { throw new Error(line); }).catch(() => undefined);
      const modes = await target.providerModes?.([id], !!c.rotation).catch(or(null));
      if (!mode || !modes?.[id]?.includes(mode) || (m.efforts.length > 0 && !m.efforts.includes(thinking))) {
        if (id === login) why = id + " cannot use this effort or mode";
        continue;
      }
      return { start: { provider, thinking, mode }, why: id === login ? "" : why + ".", row: asked };
    }
    return { why: why + fallback, row: asked };
  },
});
