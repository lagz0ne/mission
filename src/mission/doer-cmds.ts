// mission doer start|stop|set (roles-build.4; docs/research/mediator-2/roles.md, level 2; the lead's shape, 12-22 09:0x):
// the lead runs its doer's life inside the grants. start makes a doer in the mission's workspace, tagged by birth
// (metadata mission.role doer), at a mode inside the cap (config doerModes); a second only with --second "<why>"; never a
// third (the doer cap). stop logs each open stream of the doer's legs, ends its turn, revokes it (label role retired, tag
// role retired) and archives it. set changes its model, effort or mode. Each writes one decided: line on the mission.
// A mission whose lead runs on another host is refused: its doer would start on this daemon, not that one. The same as
// server/core/doer-cmds.ts.
import { type Operation, operation } from "@tinkered/core";

import { actor, lfile, type Mission, scope, split } from "./ctx.ts";
import { caller, cfg, host, paseo } from "./deps.ts";
import { Die } from "./fail.ts";
import { meta, ws } from "./lead-cmds.ts";
import { legOf, legs, lstate, readLedger } from "./ledger.ts";
import { append } from "./ledger-cmds.ts";
import { text } from "./text.ts";
import type { PortAgent } from "./types.ts";
import { gate, ownerOf } from "./who.ts";

/** The doer cap when the config file names none (server/core/config.ts DOER_MODES). */
const DOER_MODES: readonly string[] = ["auto", "acceptEdits", "auto-review"];
export const DOER_USE = "usage: mission doer start <project>/<slug> \"<brief>\" [--model <provider/model>] [--effort <effort>] [--mode <mode>] [--second \"<why>\"] [--why \"<why>\"] | mission doer stop <project>/<slug> [\"<why>\"] [--id <id>] | mission doer set <project>/<slug> [--model <model>] [--effort <effort>] [--mode <mode>] [--id <id>] [--why \"<why>\"]";
const FLAGS: Readonly<Record<string, readonly string[]>> = { start: ["--model", "--effort", "--mode", "--second", "--why"], stop: ["--id", "--why"], set: ["--model", "--effort", "--mode", "--id", "--why"] };
interface DoerArgs { sub: string; key: string; text: string; f: Record<string, string> }

/** The words of a doer command: its sub command, the mission, its one text (the brief of start, the why of stop) and its flags. */
export const doerArgs = operation({
  label: "doer.args",
  run: (_, { input: a }: Operation.Ctx<readonly string[]>): DoerArgs => {
    const sub = a[0] ?? "", allowed = FLAGS[sub];
    if (allowed === undefined) throw new Die(DOER_USE);
    const key = a[1];
    if (key === undefined) throw new Die(`give <project>/<slug>: mission doer ${sub} <project>/<slug>`);
    const f: Record<string, string> = {}, pos: string[] = [];
    for (let i = 2; i < a.length; i++) {
      const x = a[i] ?? "", v = a[i + 1];
      if (!x.startsWith("--")) { pos.push(x); continue; }
      if (!allowed.includes(x)) throw new Die(`unknown: ${x}`);
      if (v === undefined) throw new Die(`give a value after ${x}`);
      f[x.slice(2)] = v;
      i++;
    }
    const most = sub === "set" ? 0 : 1;
    if (pos.length > most) throw new Die(`unknown: ${pos[most] ?? ""}`);
    return { sub, key, text: pos[0] ?? "", f };
  },
});

/** The live doers of a mission, in the doer cap's order: the oldest first, then by id. */
export const liveDoers = operation({
  label: "doer.live",
  depends: { text },
  run: (d, { input: { A, m } }: Operation.Ctx<{ A: readonly PortAgent[]; m: { p: string; s: string } }>): PortAgent[] =>
    A.filter((a) => a.status !== "closed" && a.labels?.role === "doer" && a.labels?.project === m.p && a.labels?.mission === m.s && (d.text.get(d.text.get(a.metadata, "mission"), "key") ?? `${m.p}/${m.s}`) === `${m.p}/${m.s}`)
      .sort((x, y) => (Date.parse(x.createdAt) || 0) - (Date.parse(y.createdAt) || 0) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0)),
});

/** The doer a stop or a set is for: the one named by --id (a start of its id), or the only one. */
export const pickDoer = operation({
  label: "doer.pick",
  run: (_, { input: { live, id, key } }: Operation.Ctx<{ live: readonly PortAgent[]; id: string; key: string }>): PortAgent => {
    const ids = live.map((x) => x.id.slice(0, 7)).join(", "), hit = live.filter((x) => x.id.startsWith(id));
    if (live.length === 0) throw new Die(`${key} has no live doer`);
    if (id !== "" && hit.length !== 1) throw new Die(`${key} has no live doer ${id}. Its doers: ${ids}`);
    if (id === "" && live.length > 1) throw new Die(`${key} has ${live.length} doers (${ids}): name one with --id <id>`);
    const one = id !== "" ? hit[0] : live[0];
    if (one === undefined) throw new Die(`${key} has no live doer`);
    return one;
  },
});

/** One decided: line on the mission (its "-" stream), by the caller. */
export const decided = operation({
  label: "doer.decided",
  depends: { text, lfile, actor, append },
  run: (d, { input: { m, said }, clock }: Operation.Ctx<{ m: Mission; said: string }>): void => {
    d.append.run({ input: { file: d.lfile.run({ input: m }), line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), stream: "-", kind: "step", text: `decided: ${said}` } } });
  },
});

/** The refusals of a start: no brief; two doers live already (the doer cap); one live and no --second; none live and --second. */
export const startSays = operation({
  label: "doer.startSays",
  run: (_, { input: { key, brief, live, second } }: Operation.Ctx<{ key: string; brief: string; live: readonly PortAgent[]; second: string }>): void => {
    const first = live[0];
    if (brief.trim() === "") throw new Die(`give the brief: mission doer start ${key} "<brief>"`);
    if (live.length >= 2) throw new Die(`${key} has ${live.length} doers (${live.map((x) => x.id.slice(0, 7)).join(", ")}): at most 2. Stop one first: mission doer stop ${key} --id <id>`);
    if (first !== undefined && second === "") throw new Die(`${key} has a doer (${first.id.slice(0, 7)}): stop it first: mission doer stop ${key}, or start a second with --second "<why>"`);
    if (first === undefined && second !== "") throw new Die(`${key} has no doer: start the first without --second`);
    if (second !== "" && (second.replaceAll("<why>", "").match(/\p{L}/gu) ?? []).length < 2) throw new Die(`give the reason of the second: mission doer start ${key} "<brief>" --second "<why>"`);
  },
});

/** doer start: a doer for the mission; a second only with --second "<why>". */
export const doerStart = operation({
  label: "doer.start",
  depends: { caller, cfg, host: host.required, paseo: paseo.required, text, liveDoers, startSays, ws, meta, decided },
  run: async (d, { input: { m, brief, f, why, firstMode }, clock }: Operation.Ctx<{ m: Mission; brief: string; f: Record<string, string>; why: string; firstMode: string }>): Promise<void> => {
    const key = `${m.p}/${m.s}`, h = d.host.get(), day = (ms: number): string => d.text.iso(ms).slice(0, 10), now = clock.currentTimeMillis();
    if (brief.trim() === "") d.startSays.run({ input: { key, brief, live: [], second: "" } });
    const P = await d.paseo.get().open(), live = d.liveDoers.run({ input: { A: await P.agents("all"), m } }), first = live[0], second = f.second ?? "";
    d.startSays.run({ input: { key, brief, live, second } });
    const mode = f.mode ?? firstMode, provider = f.model ?? d.cfg.doer ?? d.cfg.lead, thinking = f.effort ?? d.cfg.thinking, w = await d.ws.run({ input: m });
    let id = "";
    try { id = await P.run({ workspace: w, provider, mode, thinking, title: `d: ${key}`, labels: { project: m.p, mission: m.s, role: "doer" }, prompt: brief }); }
    catch (err) { h.err(`Error: ${err instanceof Error ? err.message : String(err)}\n`); throw new Die(`paseo run failed for the doer of ${key}`); }
    // its birth: who.ts knows it by this tag (roles.md)
    const { ok } = await d.meta.run({ input: { kind: "tagAgent", id, metadata: { mission: { key, project: m.p, slug: m.s, role: "doer", by: d.caller.agentId, workspace: w } } } });
    if (!ok) h.err(`mission: could not tag ${id} as a doer of ${key}\n`);
    d.decided.run({ input: { m, said: `doer ${id} start: model ${provider}, effort ${thinking}, mode ${mode}${second !== "" ? `; second: ${second}` : ""}: ${why}` } });
    h.say(`doer ${id} of ${key}: model ${provider}, effort ${thinking}, mode ${mode}`);
    h.say(first === undefined ? `Put on the page: Doer: ${id} (${day(now)})` : `Put on the page: Doer: ${first.id} (${day(Date.parse(first.createdAt) || now)}); second: ${id} (${day(now)}) ${second}`);
    // Paseo's client makes no subscription for an agent it starts (only its create_agent tool subscribes the caller)
    h.say(`Hear each turn end: subscribe with Paseo's subscribe_agent (agentId ${id}).`);
  },
});

/** doer stop: log each open stream of the doer's legs, end its turn, revoke it, archive it. */
export const doerStop = operation({
  label: "doer.stop",
  depends: { host: host.required, paseo: paseo.required, text, liveDoers, pickDoer, lfile, readLedger, legs, lstate, legOf, ownerOf, append, actor, meta, decided },
  run: async (d, { input: { m, id, why }, clock }: Operation.Ctx<{ m: Mission; id: string; why: string }>): Promise<void> => {
    const key = `${m.p}/${m.s}`, h = d.host.get(), P = await d.paseo.get().open();
    const doer = d.pickDoer.run({ input: { live: d.liveDoers.run({ input: { A: await P.agents("all"), m } }), id, key } });
    if (P.cancelAgent === undefined) throw new Die("this link to Paseo cannot end a doer's turn");
    // the ledger reads before Paseo changes: one it cannot read stops here, with the doer still live
    const f = d.lfile.run({ input: m });
    d.readLedger.run({ input: f });
    // its turn ends, then it is archived (who.ts reads an archived record as none: the page's Doer: line no longer gives it
    // writes), then its label and tag say retired, best effort. Paseo first: a failure there writes nothing, and a stop
    // again finds the doer (stop and revoke before replace: roles.md)
    await P.cancelAgent(doer.id);
    await P.archiveAgent(doer.id);
    await P.updateAgent(doer.id, { labels: { role: "retired" } }).catch(() => undefined);
    await d.meta.run({ input: { kind: "tagAgent", id: doer.id, metadata: { mission: { key, project: m.p, slug: m.s, role: "retired" } } } });
    // no stream of the doer's legs is left without a word (the lead, 12-22 09:0x): a stream of a leg it owns, or one it opened
    const lines = d.readLedger.run({ input: f }), me = `paseo-${doer.id.slice(0, 7)}`;
    const owned = d.legs.run({ input: lines }).filter((g) => d.ownerOf.run({ input: { lines, id: g.leg } }).by === me).map((g) => g.leg);
    const opener = new Map(lines.filter((l) => l.kind === "open" && typeof l.stream === "string").map((l) => [l.stream, l.by]));
    const open = d.lstate.run({ input: lines }).filter((x) => x.open && (owned.some((g) => d.legOf.run({ input: { stream: x.stream, leg: g, by: "mine", streamLeg: x.leg } })) || opener.get(x.stream) === me));
    for (const x of open) d.append.run({ input: { file: f, line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), stream: x.stream, kind: "step", text: `stopped by the lead: ${why}` } } });
    d.decided.run({ input: { m, said: `doer ${doer.id} stop: ${why}` } });
    h.say(`doer ${doer.id} of ${key} stopped: ${open.length} open ${open.length === 1 ? "stream" : "streams"} logged, revoked, archived`);
    h.say(`Take it off the page's Doer: line: ${doer.id}`);
  },
});

/** doer set: the doer's model, effort or mode. */
export const doerSet = operation({
  label: "doer.set",
  depends: { host: host.required, paseo: paseo.required, liveDoers, pickDoer, decided },
  run: async (d, { input: { m, f, why } }: Operation.Ctx<{ m: Mission; f: Record<string, string>; why: string }>): Promise<void> => {
    const key = `${m.p}/${m.s}`;
    if (f.model === undefined && f.effort === undefined && f.mode === undefined) throw new Die(`give --model, --effort or --mode: mission doer set ${key} --mode <mode>`);
    // Paseo sets a model of the doer's own provider: a provider/ part would go to it as part of the model's name
    if (f.model?.includes("/") === true) throw new Die(`give the model without its provider: mission doer set ${key} --model <model>`);
    const P = await d.paseo.get().open();
    const doer = d.pickDoer.run({ input: { live: d.liveDoers.run({ input: { A: await P.agents("all"), m } }), id: f.id ?? "", key } });
    if (P.setAgent === undefined) throw new Die("this link to Paseo cannot set a doer's model, effort or mode");
    await P.setAgent(doer.id, { ...(f.model !== undefined ? { model: f.model } : {}), ...(f.effort !== undefined ? { thinking: f.effort } : {}), ...(f.mode !== undefined ? { mode: f.mode } : {}) });
    const now = `model ${f.model ?? doer.model ?? "?"}, effort ${f.effort ?? doer.thinking ?? "?"}, mode ${f.mode ?? doer.mode ?? "?"}`;
    d.decided.run({ input: { m, said: `doer ${doer.id} set: ${now}: ${why}` } });
    d.host.get().say(`doer ${doer.id} of ${key}: ${now}`);
  },
});

/** doer start|stop|set <project>/<slug> ... */
export const cmdDoer = operation({
  label: "cmd.doer",
  depends: { caller, cfg, host: host.required, doerArgs, split, scope, gate, doerStart, doerStop, doerSet },
  run: async (d, { input: a }: Operation.Ctx<string[]>): Promise<void> => {
    const { sub, key, text: said, f } = d.doerArgs.run({ input: a }), m = d.split.run({ input: key }), cap = d.cfg.doerModes ?? DOER_MODES;
    d.scope.run({ input: m });
    d.gate.run({ input: { m, a: { cmd: "doer", state: sub } } });
    // a far mission: its lead's token, or its lead on another host here (server/host-start.ts)
    if (d.caller.remote || (d.host.get().farLeadOf?.(key) ?? null) !== null) throw new Die(`the lead of ${key} runs on another host: mission doer runs a doer at home only for now. Start the doer there with Paseo, and name it on the page's Doer: line.`);
    if (f.mode !== undefined && !cap.includes(f.mode)) throw new Die(`mode ${f.mode} is above the doer cap (${cap.join(", ")}): it is the human's. Add an ask leg: mission leg ${key} ask-mode ask "doer mode ${f.mode}: <why>"`);
    const why = f.why ?? (sub === "stop" && said !== "" ? said : "by the lead");
    if (sub === "start") await d.doerStart.run({ input: { m, brief: said, f, why, firstMode: cap[0] ?? "auto" } });
    else if (sub === "stop") await d.doerStop.run({ input: { m, id: f.id ?? "", why } });
    else await d.doerSet.run({ input: { m, f, why } });
  },
});
