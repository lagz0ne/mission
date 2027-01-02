import { rolePick } from "./role-pick.ts";
import { roleStart, rowModel, startSays } from "../../shared/role-starts.ts";
import { isLayer, onlyAssigned, providerOf } from "../../shared/profile.ts";
import { rowsNow } from "./profile.ts";
import { ownHome, toolSession } from "../../shared/tool-session.ts";
import { BRANCH_SYNC, branchNow, type BranchNow, branchSays, notOurs, ONLY_THERE, onlyThere, ownerOf, unseen } from "../../shared/branch.ts";
import { cameHome, farLines, farSpace, farTrees, HERE } from "../../shared/far-lead.ts";
import { scheduleOf } from "../../shared/names.ts";
import { homeLaunch, RELEASE_MS, releaseArgs, RISK } from "../../shared/home-launch.ts";
import { firstDoerAsk, noController, type Placed } from "../../shared/first-doer.ts";
import { crewBook, retireFacts } from "../../shared/crew.ts";
import { isParked, noMail, RESTARTED } from "../../shared/review.ts";
import { coordination, leadSource, verifiedManager } from "../../shared/manager-send.ts";
import { REPORTER_README, existingReporter, projectOwner, projectChatPrompt, reporterMessage, validId, verifyReporter } from "../../shared/project-chat.ts";
// The commands that start, talk to and end leads: start, new, send, retire, adopt, reporter.
// Each does what the bash CLI does, in the same order, and prints the same text.
import { DOER_MODES, startMode } from "../../shared/provider-mode.ts";
import { effortHolds, leadStart, leadWants } from "../../shared/role-defaults.ts";
import { startGate } from "../../shared/start-gate.ts";
import { type Operation, operation, resource } from "@tinkered/core";

import { keyOf, lsRows, spaceAt, spacesHere, wsFind } from "./agents.ts";
import { activeClaims, holdClaims } from "./claims.ts";
import { heartbeatAnswers, heartbeatOuts, LIMIT, MODEL_LIMIT, fullOuts, modelOuts, refusalOuts, startAccount, turnLimits } from "./accounts.ts";
import { endOwned } from "./terms.ts";
import { callerMission, actor, agentIndex, agentRecords, checkoutOf, hostNote, lfile, type Mission, split, worktreeMade, worktreeSetup } from "./ctx.ts";
import { caller, cfg, host, ids, paseo } from "./deps.ts";
import { Die, PaseoFail } from "./fail.ts";
import { hasData, lstate, readLedger, readLines } from "./ledger.ts";
import { append, holdLedger, missionPage } from "./ledger-cmds.ts";
import { first } from "./first-doer.ts";
import { mailWay } from "./inbox.ts";
import { ackOnly, mailBlock, mailOf, type Note, SEND_MAX } from "./mail.ts";
import { type RuleMission, rules, takeover } from "./rules.ts";
import { TABLES, text } from "./text.ts";
import { pageText } from "./doer-cap.ts";
import { endOpenMoves, idleSays, leadOnHost, savedMoves } from "./move-check.ts";
import { canHost, placeHost, TAKES_SYSTEM } from "./place.ts";
import { readyGate, readyRows } from "./ready.ts";
import { holds } from "../../shared/move-request.ts";
import { notReady, readyLine } from "../../shared/ready.ts";
import { doersToRetire } from "./pair.ts";
import { gate, whoCalls } from "./who.ts";
import { configAnswer, mustRead, unlessSilent } from "./answer.ts";
import type { FarLeadInfo, Host, HostLeadPlan, LeadSession, PaseoPort, PortAgent, PortPlan, PortWorkspace } from "./types.ts";

/** A start that has no mode to go with says why and stops. */
const noStart = (e: unknown): never => { throw new Die(e instanceof Error ? e.message : String(e)); };

/** The leads of a mission, as "paseo ls" lists them. */
export const leadsOf = operation({
  label: "lead.leadsOf",
  depends: { paseo: paseo.required, lsRows },
  run: async (d, { input: m }: Operation.Ctx<{ p: string; s: string }>): Promise<PortAgent[]> => {
    const P = await d.paseo.get().open();
    return d.lsRows.run({ input: { A: await P.agents("ls"), want: { project: m.p, mission: m.s, role: "lead" } } });
  },
});

/** The leads of a mission where the bash CLI goes on when Paseo gives none: the line of the paseo CLI, and no lead. */
export const leadsOrNone = operation({
  label: "lead.leadsOrNone",
  depends: { host: host.required, leadsOf },
  run: async (d, { input: m }: Operation.Ctx<{ p: string; s: string }>): Promise<PortAgent[]> => {
    try { return await d.leadsOf.run({ input: m }); } catch (err) { if (!(err instanceof PaseoFail)) throw err; d.host.get().err(`Error: ${err.message}\n`); return []; }
  },
});

/** The one lead of a mission; none or two stop the tool. */
export const leadOf = operation({
  label: "lead.one",
  depends: { leadsOrNone },
  run: async (d, { input: m }: Operation.Ctx<Mission>): Promise<string> => {
    const l = (await d.leadsOrNone.run({ input: m })).map((a) => a.id);
    if (l.length === 0) throw new Die(`no lead for ${m.p}/${m.s}`);
    if (l.length !== 1) throw new Die(`more than one lead for ${m.p}/${m.s}: ${l.join("\n")}`);
    return l[0] ?? "";
  },
});

/** A workspace from before metadata: named for this mission, or the lead's own when no other open agent shares it. Never
 *  one on another host. */
export const wsOld = operation({
  label: "lead.wsOld",
  depends: { cfg, paseo: paseo.required, leadsOf, spaceAt, spacesHere },
  run: async (d, { input: m }: Operation.Ctx<Mission>): Promise<string> => {
    const P = await d.paseo.get().open(), title = `m: ${m.p}/${m.s}`;
    const W = await P.workspaces("ls"), named = (await d.spacesHere.run({ input: { P, W } })).find((w) => !farSpace(w) && w.dir === m.dir
      && (w.name === title || (m.s !== "reporter" && w.name === `m: ${m.s}`) || (m.s === "reporter" && w.name === `m: ${m.p} reporter`)));
    if (named) return named.id;
    const own = (await d.leadsOf.run({ input: m })).find((a) => a.status !== "closed" && a.cwd.replace(/^~/, d.cfg.home) === m.dir)?.workspaceId ?? "";
    if (own === "" || W.some((w) => w.id === own && farSpace(w)) || (await d.spaceAt.run({ input: { P, id: own } })) !== "here") return "";
    const others = (await P.agents("ls")).filter((a) => a.workspaceId === own && a.status !== "closed" && (a.labels.project !== m.p || a.labels.mission !== m.s));
    return others.length === 0 ? own : "";
  },
});

type MetaChange =
  | { kind: "tagWorkspace"; m: Mission; w: string }
  | { kind: "makeWorkspace"; m: Mission }
  | { kind: "tagAgent"; id: string; metadata: Record<string, unknown>; port?: PaseoPort };

/** A change that the bash CLI makes through its helper mission-meta: a failure is one line of that helper.
 *  ok: it went through; id: the workspace it made. */
export const meta = operation({
  label: "lead.meta",
  depends: { host: host.required, paseo: paseo.required },
  run: async (d, { input: c }: Operation.Ctx<MetaChange>): Promise<{ ok: boolean; id: string }> => {
    try {
      // an agent on another host: its tag goes to that host's daemon (port), not by the merged list
      if (c.kind === "tagAgent") { await (c.port ?? await d.paseo.get().open()).setAgentMetadata(c.id, c.metadata); return { ok: true, id: "" }; }
      const P = await d.paseo.get().open();
      const title = `m: ${c.m.p}/${c.m.s}`, tag = { mission: { key: `${c.m.p}/${c.m.s}`, project: c.m.p, slug: c.m.s } };
      if (c.kind === "makeWorkspace") return { ok: true, id: await P.createWorkspace(c.m.dir, title, tag) };
      await P.setWorkspaceMetadata(c.w, tag); await P.setWorkspaceTitle(c.w, title);
      return { ok: true, id: c.w };
    } catch (err) { d.host.get().err(`mission-meta: ${err instanceof Error ? err.message : String(err)}\n`); return { ok: false, id: "" }; }
  },
});

/** The workspace of the mission: the one with its metadata, an old one that gets the metadata now, or a new one. */
export const ws = operation({
  label: "lead.ws",
  depends: { paseo: paseo.required, spacesHere, wsFind, wsOld, meta },
  run: async (d, { input: m }: Operation.Ctx<Mission>): Promise<string> => {
    const P = await d.paseo.get().open(), title = `m: ${m.p}/${m.s}`;
    let id = d.wsFind.run({ input: { W: await d.spacesHere.run({ input: { P, W: await P.workspaces("all") } }), m } });
    if (id === "") {
      id = await d.wsOld.run({ input: m });
      if (id !== "") await d.meta.run({ input: { kind: "tagWorkspace", m, w: id } });
    }
    if (id === "") id = (await d.meta.run({ input: { kind: "makeWorkspace", m } })).id;
    if (!id || id === "null") throw new Die(`could not make workspace ${title}`);
    return id;
  },
});

/** Only one start of a mission runs at a time. The lock is the one the bash CLI takes (flock on the same file). */
export const lock = operation({
  label: "lead.lock",
  depends: { cfg, host: host.required },
  run: async (d, { input: m }: Operation.Ctx<Mission>): Promise<() => Promise<void>> => {
    const h = d.host.get(), dir = `${d.cfg.ledgerDir}/${m.p}`;
    h.mkdir(dir);
    // 5 s: a send holds it (shared) while its message goes
    const free = await h.flock(`${dir}/.${m.s}.lock`, 5);
    if (free === "busy") throw new Die(`another start of ${m.p}/${m.s} runs now. Wait a minute, then: mission status ${m.p}/${m.s}`);
    return free;
  },
});

/** The lock for a retire. A start on a host makes the token before its lead runs, so a retire beside it would take the
 *  token of a lead that is being made, and call that lead gone. It says that it waits, and 5 s later that it did nothing. */
export const retireLock = operation({
  label: "lead.retireLock",
  depends: { cfg, host: host.required },
  run: async (d, { input: m }: Operation.Ctx<Mission>): Promise<() => Promise<void>> => {
    const h = d.host.get(), dir = `${d.cfg.ledgerDir}/${m.p}`, file = `${dir}/.${m.s}.lock`, key = `${m.p}/${m.s}`;
    h.mkdir(dir);

    let free = await h.flock(file, 0);
    if (free === "busy") {
      h.err(`mission: another command starts, moves, messages or retires ${key} now: retire waits for it, 5 s at most\n`);
      free = await h.flock(file, 5);
    }
    if (free === "busy") throw new Die(`${key} is still being started, moved, messaged or retired by another command. Nothing was retired. Run it again in a minute: mission retire ${key}`);

    return free;
  },
});

/** The lead id is on this machine: a ledger whose last host note names another host says so now, or no doer could start.
 *  Gives that host; "" when there was nothing to write. listed: only a list of every daemon showed it, which may name a
 *  lead of another host: it counts as here by its record on this disk, or as an agent of this machine's daemons alone. */
export const noteHome = operation({
  label: "lead.noteHome",
  depends: { paseo: paseo.required, text, hostNote, lfile, append, actor, agentIndex },
  run: async (d, { input: { m, id, listed }, clock }: Operation.Ctx<{ m: Mission; id: string; listed?: boolean }>): Promise<string> => {
    const { name } = d.hostNote.run({ input: m });
    if (name === "") return "";
    if (listed && !d.agentIndex.run().some((x) => x.live && x.id7 !== "" && id.startsWith(x.id7))) {
      const P = await d.paseo.get().open();
      // which daemon an agent is on is known after a list of all of them
      if (P.localAgent) { await P.agents("all"); if (!(await P.localAgent(id))) return ""; }
    }
    d.append.run({ input: { file: d.lfile.run({ input: m }), line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), stream: "-", kind: "step", text: HERE } } });
    return name;
  },
});

/** Says where the lead of this mission is, when another open lead holds it. */
export const taken = operation({
  label: "lead.taken",
  depends: { cfg, host: host.required, paseo: paseo.required, text, leadsOf, noteHome },
  run: async (d, { input }: Operation.Ctx<{ m: Mission; me: string }>): Promise<boolean> => {
    const { m, me } = input, t = d.text, h = d.host.get();
    // a lead on another host holds a token until it retires: its host may be offline now, and a miss of a read there is
    // no proof that it is gone, so no second lead starts
    // A killed migrate can leave the token held before the old lead is parked.
    const key = `${m.p}/${m.s}`;
    const away = farLines(key, h.farLeadOf?.(key) ?? h.heldOf?.(key)[0] ?? null, h.parkedOf?.(key) ?? [], me);
    for (const line of away) h.say(line);
    if (away.length > 0) return true;
    const P = await d.paseo.get().open();
    // before the leads are read: a launch that is known now may have its lead in that list
    const launch = homeLaunch(h.launchStore, d.cfg.ledgerDir, m);
    const at = await launch.settle(P);
    if (at !== "free") throw new Die(launch.refusal(at));
    const j = (await d.leadsOf.run({ input: m })).filter((a) => a.status !== "closed" && a.id !== me);
    if (j.length === 0) return false;
    const names = new Map((await P.workspaces("ls")).map((w) => [w.id, w.name]));
    for (const a of j) {
      h.say(`${m.p}/${m.s} has a lead: ${a.id.slice(0, 7)} (${a.status}) in workspace "${t.S((a.workspaceId != null ? names.get(a.workspaceId) : undefined) ?? a.workspaceId)}".`);
      h.say(`Talk to it: mission send ${m.p}/${m.s} "...". Do not start a second lead.`);
      const name = await d.noteHome.run({ input: { m, id: a.id, listed: true } });
      if (name !== "") h.say(cameHome(key, name));
    }
    return true;
  },
});

/** The key of the mission in the metadata of its lead. */
export const mtag = operation({
  label: "lead.mtag",
  depends: { host: host.required, meta },
  run: async (d, { input }: Operation.Ctx<{ m: Mission; id: string; gen: string; prev: string; w: string }>): Promise<void> => {
    const { m, id, gen, prev, w } = input;
    const { ok } = await d.meta.run({ input: { kind: "tagAgent", id, metadata: { mission: { key: `${m.p}/${m.s}`, project: m.p, slug: m.s, gen, prev: prev.slice(0, 7), workspace: w } } } });
    if (!ok) d.host.get().err(`mission: could not tag ${id} with ${m.p}/${m.s}\n`);
  },
});

/** The gen and prev of the next lead of a mission: one more than the highest gen any of its leads had, archived ones
 *  too (the agent records, as "paseo ls" hides them), and the id of the newest of them. 1 and "" for a first lead.
 *  The bash CLI wrote gen 1 at each start (road-loop lifecycle, the human's yes 12-08). */
export const nextGen = operation({
  label: "lead.nextGen",
  depends: { agentIndex, paseo: paseo.required, lsRows },
  run: async (d, { input: m }: Operation.Ctx<{ p: string; s: string }>): Promise<{ gen: string; prev: string }> => {
    let g = 0, prev = "", at = -1;
    for (const f of d.agentIndex.run()) {
      if (f.bad || f.project !== m.p || f.mission !== m.s || (f.role !== "lead" && f.role !== "retired")) continue;
      g = Math.max(g, /^\d+$/.test(f.gen ?? "") ? Number(f.gen) : 0);  // "1e3", "0x10", "2.5" are no gen
      // by time, not by text ("…:00Z" and "…:00.000Z"); a record with no createdAt cannot be called the newest: no prev
      const ts = Date.parse(f.created);
      if (!Number.isNaN(ts) && ts >= at) { at = ts; prev = f.id7; }
    }
    const P = await d.paseo.get().open();
    for (const x of d.lsRows.run({ input: { A: await P.agents("ls"), want: { project: m.p, mission: m.s } } })) { const n = x.labels.gen ?? ""; g = Math.max(g, /^\d+$/.test(n) ? Number(n) : 0); }
    return { gen: String(g + 1), prev };
  },
});

/** The session of a lead on a daemon Mission owns (its home has the mark of mission daemon, cmds/daemon.ts): the lead
 *  rules as its system prompt, so every harness keeps them past a compaction, and the mission tools as an MCP server
 *  told the lead's id, which Mission chooses (the human's pick, docs/research/embed.md). On another daemon, none: the
 *  old plugin gives the rules there, and the bash CLI's run stays as it was. While two daemons run (the config's
 *  otherHome), a lead may go to either, by its workspace: a session is made when either home is Mission's, and the run on
 *  a daemon that is not drops it again (server/daemon-port.ts bothDaemons). */
export const leadSession = operation({
  label: "lead.session",
  depends: { cfg, host: host.required, rules },
  run: (d, { input: m }: { input: Mission }): LeadSession | undefined => {
    const c = d.cfg, h = d.host.get(), ours = ownHome(c, x => h.exists(x));
    if (!ours) return;
    const session = toolSession(c, ours, crypto.randomUUID());
    if (!session) {
      if (c.selfWhy !== "remote") h.err(`mission: this program cannot be named for the lead's MCP server (${c.selfWhy || "set the config word self"}): no session\n`);
      return;
    }
    return { ...session, systemPrompt: d.rules.run({ input: m }) };
  },
});

/** A start's first word with the daemon that is to run it: its config, asked once and with a limit, before anything is made.
 *  at: the mission's workspace there, "" when it has none yet (it is made at home). */
export const firstAsk = operation({
  label: "lead.firstAsk",
  depends: { cfg, host: host.required, paseo: paseo.required, spacesHere, wsFind },
  run: async (d, { input: m }: Operation.Ctx<Mission>): Promise<{ at: string; bases: Record<string, string> | undefined }> => {
    // a row that puts the lead on a profile is refused before the daemon is asked and before a workspace is made, with that
    // line only (shared/start-gate.ts refuses whatever else would put one there)
    const c = d.cfg, named = m.s === "reporter" || c.roleLocks?.model ? "" : rowModel(rowsNow(c, (path) => d.host.get().read(path, true)) ?? c, `${m.p}/${m.s}`, "lead");
    if (isLayer(named)) throw new Die(onlyAssigned(providerOf(named), "lead"));
    const P = await d.paseo.get().open();
    const at = d.wsFind.run({ input: { W: await d.spacesHere.run({ input: { P, W: await P.workspaces("all").catch(mustRead) } }), m } });
    const D = at !== "" && P.workspacePort ? await P.workspacePort(at).catch(() => P) : P;
    return { at, bases: await configAnswer(D) };
  },
});

/** Starts a lead as the human and prints its id. */
export const spawnLead = operation({
  label: "lead.spawn",
  depends: { cfg, host: host.required, paseo: paseo.required, ws, firstAsk, mtag, leadSession, rules, rolePick, startAccount, turnLimits, heartbeatOuts, heartbeatAnswers, modelOuts, refusalOuts, fullOuts, first, noteHome },
  run: async (d, { input, clock }: Operation.Ctx<{ m: Mission; gen: string; prev: string; prompt: string; chat?: boolean; asked?: { at: string; bases: Record<string, string> | undefined }; placed?: (at: Placed) => void }>): Promise<void> => {
    const { m, gen, prev, prompt } = input, h = d.host.get(), c = d.cfg;
    const asked = input.asked ?? await d.firstAsk.run({ input: m });
    const w = await d.ws.run({ input: m });
    const P = await d.paseo.get().open();
    const labels: Record<string, string> = { project: m.p, mission: m.s, role: "lead", gen };
    if (prev !== "") labels.prev = prev.slice(0, 7);
    h.err(`Using workspace ${w}\n`);
    let id = "";
    const session = d.leadSession.run({ input: m });
    // with a session the rules are in the system prompt: the first prompt points there instead of carrying them twice.
    // Only for a harness that takes one: the ACP ones (Copilot, Cursor, Kimi, Kiro, Trae ...) do not (docs/research/embed.md).
    // The pointer is server/both-port.ts LEAD_POINTER: a run on a daemon that takes no session puts the rules back there
    const rulesText = session ? d.rules.run({ input: m }) : "";
    // the account with the most room, when the config has a rotation (src/mission/accounts.ts); else the config's lead
    // with the daemon's accounts and the usage limits its agents' turns stopped on, as the keeper and Engines judge them
    const now = clock.currentTimeMillis();
    // of the daemon that runs the lead: the one that holds its workspace (a port of several daemons holds them all)
    const choice = c.roleStarts ? await d.rolePick.run({ input: { role: "lead", key: m.p + "/" + m.s, port: P, workspace: w, dir: m.dir, now } }).catch(noStart) : null;
    const rotate = !choice?.start && c.rotation;
    const T = rotate && P.workspacePort ? await P.workspacePort(w).catch(() => P) : P;
    // a read that gets no answer stops the start: the account it would pick may be the full one (src/mission/answer.ts)
    const [reported, agents, have] = rotate ? await Promise.all([
      T.usage ? T.usage(true).catch(unlessSilent(null)) : null,
      T.agents("all").catch(unlessSilent<PortAgent[]>([])),
      // an empty list is a daemon with no account on: none is picked; a read that fails or none to read: not known
      T.providers ? T.providers().catch(unlessSilent(null)) : null,
    ]) : [null, [], null];
    // and the accounts the controller's heartbeats found out on that daemon: "home", a host by its serverId; another
    // daemon of this machine is not checked ("" gives none), nor one whose owner cannot be read
    const probed = rotate && P.workspaceHost ? await P.workspaceHost(w).catch(() => "") : "home";
    const usage = rotate && h.tokenRoom ? await h.tokenRoom(T, rotate, reported, now).catch(noStart) : reported;
    const limits = rotate ? [...d.turnLimits.run({ input: { agents, now } }), ...d.heartbeatOuts.run({ input: { host: probed, now } }), ...d.modelOuts.run({ input: { host: probed, now } }), ...d.refusalOuts.run({ input: { host: probed, now } }), ...d.fullOuts.run({ input: { host: probed, now, usage } })] : [];
    // what each profile is built on: a model goes only to an account of its own kind
    // the first answer serves when it was this workspace's daemon that gave it
    const bases = rotate ? (asked.at === w ? asked.bases : undefined) ?? await T.providerBases?.().catch(unlessSilent(undefined)) : undefined;
    const account = choice?.start ? { ...choice.start, lead: choice.start.provider, said: "", why: "", fallback: undefined, other: undefined } : d.startAccount.run({ input: { slug: m.s, usage, now, limits, have, bases, answered: d.heartbeatAnswers.run({ input: { host: probed, now } }) } });
    // the harness the lead runs on: a fallback's own (an account named for a profile is not known to take one: the rules stay)
    const takesSystem = ["claude", "codex", "opencode", "omp", "pi"].includes((account.fallback || account.other ? account.provider : account.lead).split("/")[0] ?? "");
    const first = session && takesSystem && prompt.endsWith(rulesText) ? `${prompt.slice(0, prompt.length - rulesText.length)}Your lead rules are in your system prompt; the mission tools are on the MCP server "mission".` : prompt;
    for (const line of [account.said, account.why]) if (line !== "") h.err(`mission: ${line}\n`);
    // a fallback is another account, maybe another harness: it starts on its own defaults
    if (account.fallback) h.err(`mission: ${account.why === "" ? "every account is out; " : ""}the lead starts on the fallback ${account.provider}\n`);
    if (choice) {
      labels.startLogin = account.provider.split("/")[0] ?? "";
      // a profile takes no lead: the refusal below is all that is said
      if (!isLayer(account.provider)) h.err("mission: " + startSays("lead", choice.why, account.provider) + "\n");
    }
    const mode = choice?.start?.mode ?? await startMode(T, w, account.provider, account.mode, account.fallback, account.other).catch(noStart);
    const refused = await startGate({ role: m.s === "reporter" ? "project chat" : "lead", wanted: leadWants(c, m.s, choice?.row), run: { provider: account.provider, mode },
      on: rotate ? T : await P.workspacePort?.(w).catch(() => P) ?? P, workspace: w, dir: m.dir });
    if (refused !== "") throw new Die(refused);
    const launch = homeLaunch(h.launchStore, c.ledgerDir, m);
    if (!input.chat) { labels.launch = launch.begin(w, gen); d.first.run({ input: m }).launched(labels.launch); }
    try { id = await P.run({ ...effortHolds(c, m.s, account, !!choice?.start), workspace: w, provider: account.provider, mode, thinking: account.thinking, title: `m: ${m.p}/${m.s}`, labels, prompt: first, ...(session ? { session } : {}), ...(labels.launch ? { once: labels.launch } : {}) }); }
    catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      h.err(`Error: ${msg}\n`);
      // a daemon older than the client takes no id from the caller
      if (session && !session.dropped && /caller-selected creation IDs/.test(msg)) h.err("mission: the daemon is older than this command line: mission daemon stop, then mission daemon start\n");
      const uncertain = labels.launch && !(await launch.refused(err, labels.launch, P));
      throw new Die(`paseo run failed for ${m.p}/${m.s}${uncertain ? ". " + launch.message : ""}`);
    }
    // a session the port dropped (the lead went to a daemon Mission does not own) has no MCP server to tell
    if (session && !session.dropped && id !== session.agentId) h.err(`mission: the daemon gave the lead id ${id}, not ${session.agentId}: its MCP server cannot tell who it is\n`);
    if (m.s === "reporter" && !validId(id)) throw new Die(`paseo run failed for ${m.p}/reporter`);
    if (labels.launch && (!validId(id) || !launch.confirm(await P.agents("ls").catch(() => []), id))) throw new Die(launch.message);
    if (input.placed) {
      const at = P.workspacePort ? await P.workspacePort(w).catch(() => null) : P;
      input.placed({ leadId: id, workspaceId: w, serverId: (await at?.serverId?.().catch(() => null)) ?? null });
    }
    await d.mtag.run({ input: { m, id, gen, prev, w } });
    h.say(id);
    if (!input.chat) await d.noteHome.run({ input: { m, id } });
  },
});

/** git in the worktree of a mission: its status line, a fresh origin/main, what retire does with it. Each git call:
 *  its stdout, or null when git fails or takes longer than seconds (stderr apart, so a warning is no output; no prompt
 *  for a password). */
export const worktreeGit = resource({
  label: "lead.git",
  depends: { host: host.required },
  factory: ({ host }) => {
    const g = {
      run: async (dir: string, args: string[], seconds = "60"): Promise<string | null> => {
        const r = await host.get().check(dir, "GIT_TERMINAL_PROMPT=0 " + ["git", ...args].map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(" ") + " 2>/dev/null", seconds);
        return r.rc === 0 ? r.out : null;
      },
      /** origin's branch, fetched now; "" when origin has none, or does not answer. */
      atOrigin: async (dir: string, branch: string): Promise<string> =>
        (await g.run(dir, ["fetch", "-q", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`], "20")) === null ? "" : `origin/${branch}`,
      /** Puts the worktree dir where origin's branch is, or says why not (shared/branch.ts). */
      sync: async (dir: string, branch: string, made: boolean): Promise<BranchNow> => {
        const r = await host.get().check(dir, ["sh", "-c", BRANCH_SYNC, "sh", branch, made ? "made" : "there"].map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(" "), "90");
        return branchNow(r.out);
      },
      /** The line under a mission with a worktree in status: where, on which branch, how far from origin/main (the copy
       *  from the last fetch), what is not committed (create's spec T1502, MT6; the human's yes 12-11). "" without a
       *  worktree. */
      status: async (home: string, m: Mission): Promise<string> => {
        if (!m.wt) return "";
        const lr = ((await g.run(m.wt, ["rev-list", "--left-right", "--count", "origin/main...HEAD"], "10")) ?? "").trim().split(/\s+/);
        const st = await g.run(m.wt, ["status", "--porcelain"], "10");
        const [behind, ahead] = lr.length === 2 ? lr : ["?", "?"], at = home !== "" && m.wt.startsWith(home + "/") ? "~" + m.wt.slice(home.length) : m.wt;
        return `        worktree ${at} on ${m.br || "?"} · ${ahead} ahead, ${behind} behind origin/main · ${st === null ? "?" : st.split("\n").filter((l) => l !== "").length} uncommitted`;
      },
      /** origin/main as the remote has it now (a fetch of at most 20 s; offline: the copy from before, said once); ""
       *  when it resolves, else why not. */
      /** A git repo of its own at dir, not a folder inside a larger one, with origin/main: a mission there may get a
       *  worktree (new-new). */
      ownRepo: async (dir: string): Promise<boolean> => {
        const top = ((await g.run(dir, ["rev-parse", "--show-toplevel"])) ?? "").trim(), h = host.get();
        return top !== "" && (h.realpath(top) ?? top) === (h.realpath(dir) ?? dir) && (await g.run(dir, ["rev-parse", "--verify", "--quiet", "origin/main"])) !== null;
      },
      freshMain: async (dir: string): Promise<string> => {
        if ((await g.run(dir, ["fetch", "-q", "origin", "main"], "20")) === null) host.get().err("could not fetch origin/main; using the copy from before\n");
        return (await g.run(dir, ["rev-parse", "--verify", "--quiet", "origin/main"])) === null ? `origin/main does not resolve in ${dir}` : "";
      },
      /** What retire says of a worktree. It is gone only when its folder is (Fable 12-11): Paseo's archive removes the
       *  folder of a worktree it made; one that it did not (taken "there already") git removes here, as nothing in it is
       *  left. Then the ledger says so, and its branch goes too when it is the one the ledger named for it (never main). */
      retire: async (m: Mission, ledger: string, repo: string, keep: string, archived: boolean, branch: string, note: (text: string) => void): Promise<string> => {
        const h = host.get(), wt = m.wt ?? "";
        let why = keep;
        if (keep === "" && h.exists(wt) && repo !== "") {
          const rm = await h.check(repo, ["git", "worktree", "remove", wt].map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(" "), "60");
          if (rm.rc !== 0) why = `git cannot remove it: ${rm.out.trim().split("\n")[0] ?? ""}`;
        }
        if (keep === "" && !h.exists(wt)) {
          note(`worktree gone: ${wt}`);
          const own = branch !== "" && branch !== "HEAD" && (h.read(ledger) ?? "").includes(JSON.stringify(`worktree: ${wt} on ${branch}`));
          const del = own && repo !== "" && (await g.run(repo, ["branch", "-D", branch])) !== null;
          return `worktree removed: ${wt}${del ? ` and its branch ${branch}` : ""}`;
        }
        if (keep === "") return `worktree kept: ${wt} (${why || (archived ? "its workspace is archived, the folder is still there" : "no workspace of the mission holds it")})`;
        return `worktree kept: ${wt} (${why}). Ship it, then retire again; or a new lead goes on there: mission start ${m.p}/${m.s}`;
      },
    };
    return g;
  },
});
/** What a worktree holds that origin/main lacks; "" for nothing. Uncommitted files; commits whose change is not on
 *  origin/main (git cherry: a commit the train rebased counts as landed; a tree that merges into origin/main as no change
 *  counts as landed too, as after a squash); .env files, which git ignores and so keeps no copy of. Other ignored files
 *  (builds, caches, node_modules) are made again. */
export const unlanded = operation({
  label: "lead.unlanded",
  depends: { host: host.required, git: worktreeGit },
  run: async (d, { input: dir }: Operation.Ctx<string>): Promise<string> => {
    const h = d.host.get(), no = await d.git.freshMain(dir);
    if (no !== "") return no;
    const st = await d.git.run(dir, ["status", "--porcelain"]), ch = await d.git.run(dir, ["cherry", "origin/main", "HEAD"]);
    const ig = await d.git.run(dir, ["ls-files", "--others", "--ignored", "--exclude-standard", "--", ":(glob)**/.env*"]);
    if (st === null || ch === null || ig === null) return "git cannot tell what it holds";
    // git cherry skips a merge commit: a change made only there shows in the merge with origin/main (Fable 12-11)
    let k = ch.split("\n").filter((l) => l.startsWith("+")).length;
    const ahead = Number(((await d.git.run(dir, ["rev-list", "--count", "origin/main..HEAD"])) ?? "0").trim());
    if (ahead > 0) {
      const merged = ((await d.git.run(dir, ["merge-tree", "--write-tree", "origin/main", "HEAD"])) ?? "").split("\n")[0] ?? "", main = ((await d.git.run(dir, ["rev-parse", "origin/main^{tree}"])) ?? "").trim();
      if (merged !== "" && merged === main) k = 0; else if (k === 0) k = ahead;
    }
    const n = st.split("\n").filter((l) => l !== "").length, e = ig.split("\n").filter((f) => f !== "" && !/(^|\/)node_modules\//.test(f)).length;
    return [n > 0 ? `${n} uncommitted files` : "", k > 0 ? `${k} commits not on origin/main` : "", e > 0 ? `${e} .env files` : ""].filter((x) => x !== "").join(", ");
  },
});

/** What a start does with the branch of a worktree (shared/branch.ts): the line for the human is printed; a reason to stop is thrown.
 *  look: the look at it, here or on a host. gone: how to take a worktree away again that Paseo made on another name; true: ask Paseo
 *  once more, as the name is free now. */
const onBranch = operation({
  label: "lead.onBranch",
  depends: { host: host.required },
  run: async (d, { input: x }: Operation.Ctx<{ look: () => Promise<BranchNow>; at: { branch: string; dir: string; repo: string; key: string; made: boolean; host?: string }; gone?: () => Promise<unknown>; again?: boolean }>): Promise<boolean> => {
    let now: BranchNow;
    try { now = await x.look(); }
    catch (err) { throw new Die(`could not look at ${x.at.branch} in ${x.at.dir}${x.at.host ? ` on host ${x.at.host}` : ""}: ${err instanceof Error ? err.message : String(err)}`); }
    let stays = "";
    if (now.did === "other" && x.at.made) {
      try { await x.gone?.(); } catch (err) { stays = err instanceof Error ? err.message : String(err); }
      if (x.again && now.at === "" && stays === "") return true;
    }
    const r = branchSays(now, { ...x.at, stays });
    if (r.stop !== "") throw new Die(r.stop);
    if (r.say !== "") d.host.get().err(`${r.say}\n`);
    return false;
  },
});

/** Whose the worktree dir is when another Paseo made it on this same clone (shared/branch.ts); null: ours. */
const farOwner = operation({
  label: "lead.farOwner",
  depends: { cfg, readLedger, lfile },
  run: (d, { input: x }: Operation.Ctx<{ m: Mission; dir: string; every: readonly PortWorkspace[] }>): string | null => ownerOf({ dir: x.dir, home: d.cfg.paseoHome, beside: d.cfg.otherHome || d.cfg.pastHome || "",
    mine: x.every.some((y) => !farSpace(y) && y.dir === x.dir),
    names: [...x.every.filter((y) => farSpace(y) && y.dir === x.dir).map(() => ""), ...farTrees(d.readLedger.run({ input: d.lfile.run({ input: x.m }) })).filter((t) => t.dir === x.dir).map((t) => t.name)] }),
});

/** The worktree of a mission on another host, on its branch m-<slug>: that branch when the clone there or origin has it, asked first,
 *  because Paseo gives a new branch that is taken another name; else a new one from origin/main. */
const farTree = operation({
  label: "lead.farTree",
  depends: { onBranch },
  run: async (d, { input: x }: Operation.Ctx<{ P: PaseoPort; key: string; branch: string; repo: string; serverId: string; name: string; look: (dir: string, w: string) => Promise<BranchNow> }>): Promise<{ id: string; dir: string }> => {
    const ask = { repo: x.repo, branch: x.branch, base: "origin/main", host: x.serverId };
    for (let left = 1; ; left--) {
      let no = "";
      const r = await x.P.createWorktree({ ...ask, fresh: false }).catch((err: unknown) => { no = err instanceof Error ? err.message : String(err); return x.P.createWorktree({ ...ask, fresh: true }); })
        .catch((err: unknown) => { const why = err instanceof Error ? err.message : String(err); throw new Error(no === why ? why : `${why} (and ${x.branch}: ${no})`); });
      // the mission's name on it first, so that the next start finds it when this one stops; one on another name goes again
      const name = async (): Promise<void> => {
        await x.P.setWorkspaceMetadata(r.id, { [HOST_KEY]: x.serverId, [ON_HOST]: x.key });
        await x.P.setWorkspaceTitle(r.id, `m: ${x.key}`);
      };
      const look = async (): Promise<BranchNow> => {
        let now: BranchNow;
        try { now = await x.look(r.dir, r.id); } catch (err) { await name(); throw err; }
        if (now.did !== "other") await name();
        return now;
      };
      const again = await d.onBranch.run({ input: { look, at: { branch: x.branch, dir: r.dir, repo: x.repo, key: x.key, made: true, host: x.name }, gone: () => x.P.archiveWorkspace(r.id), again: left > 0 } });
      if (!again) return r;
    }
  },
});

/** The worktree of a mission here, made by Paseo on m-<slug>: that branch when the clone or origin has it, else a new one from origin/main.
 *  Paseo gives a branch that is taken another name: then the worktree goes again, and this says who has the branch. */
const makeTree = operation({
  label: "lead.makeTree",
  depends: { host: host.required, onBranch, git: worktreeGit },
  run: async (d, { input: { P, m, key } }: Operation.Ctx<{ P: PaseoPort; m: Mission; key: string }>): Promise<{ id: string; dir: string; how: string }> => {
    const branch = `m-${m.s}`;
    for (let left = 1; ; left--) {
      const mine = ((await d.git.run(m.dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])) ?? "").trim() !== "";
      const from = mine ? "" : (await d.git.atOrigin(m.dir, branch)) || "origin/main";
      let r = { id: "", dir: "" };
      try { r = await P.createWorktree({ repo: m.dir, branch, base: "origin/main", fresh: from === "origin/main" }); }
      catch (err) { if (err instanceof Die) throw err; d.host.get().err(`Error: ${err instanceof Error ? err.message : String(err)}\n`); throw new Die(`could not make the worktree of ${key}`); }
      const again = await d.onBranch.run({ input: { look: () => d.git.sync(r.dir, branch, true), at: { branch, dir: r.dir, repo: m.dir, key, made: true }, gone: () => P.archiveWorkspace(r.id), again: left > 0 } });
      if (!again) return { ...r, how: from === "" ? "" : ` from ${from}` };
    }
  },
});

/** A mission of a project with worktrees works in its own (create's spec T1502, MT1): Paseo makes it from origin/main on
 *  branch m-<slug>, or checks out m-<slug> again when that branch is there. Each start puts it where origin's m-<slug> is, also
 *  one that is there (the rehearsal of a move, 12-26). A worktree on m-<slug> that git knows and the
 *  ledger does not (a start that stopped half way) is taken as it is, with the workspace there. Its workspace gets the
 *  mission's tag, the ledger names it, the setup of the config readies it. A mission that has one keeps it. given: the
 *  setup mission new picked; else as the ledger and the config say (worktreeSetup). */
export const worktree = operation({
  label: "lead.worktree",
  depends: { cfg, host: host.required, paseo: paseo.required, text, lfile, append, actor, meta, spacesHere, wsFind, keyOf, worktreeMade, worktreeSetup, farOwner, onBranch, makeTree, git: worktreeGit },
  run: async (d, { input, clock }: Operation.Ctx<Mission & { given?: { setup: string }; restarting?: boolean }>): Promise<Mission> => {
    const { given, restarting, ...m } = input, w = given ?? d.worktreeSetup.run({ input: m }), h = d.host.get(), t = d.text;
    const key = `${m.p}/${m.s}`, branch0 = `m-${m.s}`;
    // one from before is on the name that Paseo gave it then, m-<slug>-<n>
    const there = async (dir: string, on: string): Promise<void> => {
      const branch = on.startsWith(branch0 + "-") && /^\d+$/.test(on.slice(branch0.length + 1)) ? on : branch0;
      await d.onBranch.run({ input: { look: () => d.git.sync(dir, branch, false), at: { branch, dir, repo: d.cfg.projects[m.p] ?? m.dir, key, made: false } } });
    };
    // a workspace of another mission there, also beside this one's: that one has the worktree, also when this ledger names it
    const owned = (dir: string, on: string, W: readonly PortWorkspace[]): PortWorkspace | undefined => {
      const here = W.filter((y) => y.dir === dir).map((at) => ({ at, tag: d.keyOf.run({ input: at.metadata.mission }) })), tag = here.find((x) => x.tag !== "" && x.tag !== key)?.tag;
      if (tag !== undefined) throw new Die(`the worktree ${dir} on ${on || branch0} has the workspace of ${tag}. Retire that, or move the worktree, then start again.`);
      return (here.find((x) => x.tag === key) ?? here[0])?.at;
    };
    if (!m.wt && (!w || m.s === "reporter")) return m;
    const P = await d.paseo.get().open();
    if (m.wt) {
      owned(m.wt, m.br ?? "", (await P.workspaces("all")).filter((y) => !farSpace(y)));
      await there(m.wt, m.br ?? "");
    }
    if (!w || m.s === "reporter" || m.wt) return m;
    await d.git.run(m.dir, ["worktree", "prune"]);
    const every = await P.workspaces("all"), W = (await d.spacesHere.run({ input: { P, W: every } })).filter((w) => !farSpace(w));
    // the worktrees git knows; not the repo's own folder (git lists it first)
    const all = ((await d.git.run(m.dir, ["worktree", "list", "--porcelain"])) ?? "").split("\n\n")
      .map((b) => ({ dir: /^worktree (.+)$/m.exec(b)?.[1] ?? "", branch: /^branch refs\/heads\/(.+)$/m.exec(b)?.[1] ?? "" })).filter((x) => x.dir !== "").slice(1);
    // a workspace with the mission's tag: its own worktree (on m-<slug>, or m-<slug>-<n> that Paseo made), taken again;
    // anything else would make a second one, and every later lookup fail (Fable 12-11)
    const held = d.wsFind.run({ input: { W, m } }), heldDir = W.find((y) => y.id === held)?.dir;
    // or the one mission worktree made for the next lead, on whatever branch Paseo gave it (MT7)
    const made = d.worktreeMade.run({ input: m });
    const known = all.find((x) => x.branch === branch0 && h.exists(x.dir)) ?? (made !== "" ? all.find((x) => x.dir === made && h.exists(x.dir)) : undefined)
      ?? (held !== "" ? all.find((x) => x.dir === heldDir && h.exists(x.dir)) : undefined);
    if (held !== "" && heldDir !== known?.dir) {
      const x = W.find((y) => y.id === held);
      throw new Die(`${key} has a workspace already: "${t.S(x?.name)}" (${held}) in ${t.S(x?.dir)}. A worktree needs a workspace of its own. Archive that one when nothing in it is needed (paseo workspace archive ${held}; for a worktree this deletes its folder), then start again.`);
    }
    const far = known ? d.farOwner.run({ input: { m, dir: known.dir, every } }) : null;
    if (known && far !== null) throw new Die(notOurs({ branch: known.branch, dir: known.dir, repo: m.dir, host: far, key }));
    let r = { id: "", dir: "" }, how = "";
    if (!known) { const made1 = await d.makeTree.run({ input: { P, m, key } }); r = made1; how = made1.how; }
    try {
      if (known) {
        r = { id: owned(known.dir, known.branch, W)?.id ?? "", dir: known.dir };
        if (r.id === "") r.id = await P.createWorkspace(known.dir, `m: ${key}`, { mission: { key, project: m.p, slug: m.s } });
        how = " (there already)";
      }
    } catch (err) { if (err instanceof Die) throw err; h.err(`Error: ${err instanceof Error ? err.message : String(err)}\n`); throw new Die(`could not make the worktree of ${key}`); }
    if (!(await d.meta.run({ input: { kind: "tagWorkspace", m, w: r.id } })).ok) throw new Die(`could not tag workspace ${r.id} of ${r.dir} with ${key}. Start again: it takes that worktree.`);
    // with the mission's tag on it, and not before: to where origin's branch is
    if (known) await there(known.dir, known.branch);
    const branch = ((await d.git.run(r.dir, ["rev-parse", "--abbrev-ref", "HEAD"])) ?? "").trim() || branch0;
    d.append.run({ input: { file: d.lfile.run({ input: m }), line: { t: t.iso(clock.currentTimeMillis()), by: d.actor.run(), stream: "-", kind: "step", text: `worktree: ${r.dir} on ${branch}`, ...(restarting ? { pending: true } : {}) } } });
    h.err(`Made worktree ${r.dir} on ${branch}${how}\n`);
    if (w.setup !== "") {
      const s = await h.check(r.dir, w.setup, d.cfg.checkTimeoutRun);
      h.err(`Setup (${w.setup}): ${s.rc === 0 ? "ok" : `failed, rc ${s.rc}: ${s.out.trim().split("\n").pop() ?? ""}`}\n`);
    }
    return { ...m, dir: r.dir, hd: r.dir, wt: r.dir, br: branch };
  },
});

/** The handoff a new lead reads: in its worktree, or, before the worktree is made, on the ref it is made from. "" when it is there. */
export const noHandoff = operation({
  label: "lead.noHandoff",
  depends: { host: host.required, worktreeSetup, git: worktreeGit },
  run: async (d, { input: m }: Operation.Ctx<Mission>): Promise<string> => {
    const h = d.host.get();
    if (d.worktreeSetup.run({ input: m }) && !m.wt) {
      const branch = `m-${m.s}`, mine = ((await d.git.run(m.dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])) ?? "").trim() !== "";
      const no = mine ? "" : await d.git.freshMain(m.dir);
      if (no !== "") return no;
      const ref = mine ? branch : "origin/main";
      const has = async (at: string): Promise<boolean> => at !== "" && ((await d.git.run(m.dir, ["rev-parse", "--verify", "--quiet", `${at}:docs/handoff/${m.s}.md`])) ?? "").trim() !== "";
      return (await has(ref)) || (await has(await d.git.atOrigin(m.dir, branch))) ? ""
        : `docs/handoff/${m.s}.md is not on ${ref}, where the worktree of ${m.p}/${m.s} starts. Ship it first.`;
    }
    return h.exists(`${m.hd}/docs/handoff/${m.s}.md`) ? "" : `no ${m.hd}/docs/handoff/${m.s}.md`;
  },
});

/** The metadata of a mission's workspace on another host: the host (the many port's HOST_KEY, server/many-port.ts, here
 *  again as the core does not read server/) and the mission. Not the mission tag of a workspace here, so retire and the
 *  lookups of this machine leave it alone (its worktree there holds the lead's work); the next start there takes it. */
export const ON_HOST = "mission.onHost", HOST_KEY = "mission.host";
/** the harnesses that take a system prompt, and so the rules there and the MCP servers of a session (docs/research/embed.md) */

/** Use the checkout chosen for the new lead in its first message and system rules. */
const newPrompt = operation({
  label: "lead.newPrompt",
  depends: { rules },
  run: ({ rules }, { input: { m, goal, long } }: Operation.Ctx<{ m: RuleMission; goal: string; long: boolean }>): string => {
    return `${m.s}: ${goal}.
${long ? LONG_WORDS : ""}Write the mission page at the top of docs/handoff/${m.s}.md. Use docs/handoff/README.md for the rest.
Get the human's yes before anyone builds.
${rules.run({ input: m })}`;
  },
});

type HostLaunch = { m: Mission; name: string; placed?: (at: Placed) => void; fresh?: { goal: string; long: boolean; main: boolean } };

/** start on another host (docs/research/hosts.md): the worktree of the project's clone there, made by that host's
 *  daemon through the host link, and the lead there with the mission tools over HTTP through the tunnel (its token in
 *  its session, never printed). A start that fails after the token is minted takes it back, and the lead too when the
 *  daemon there made one. */
export const hostStart = operation({
  label: "lead.hostStart",
  depends: { canHost, cfg, host: host.required, paseo: paseo.required, text, lfile, append, actor, agentIndex, nextGen, hostNote, rules, newPrompt, takeover, mtag, git: worktreeGit, farTree, onBranch, rolePick, startAccount, turnLimits, heartbeatOuts, heartbeatAnswers, modelOuts, refusalOuts, fullOuts },
  run: async (d, { input, clock }: Operation.Ctx<HostLaunch & { attempt?: () => void; moved?: { from: string; branch: string; sha: string } }>): Promise<number> => {
    const { m, name } = input, h = d.host.get(), c = d.cfg, key = `${m.p}/${m.s}`, own = leadStart(c, m.s);
    if (!h.hostLead) throw new Die("this command line cannot start a lead on another host");
    const legacy = await d.canHost.run({ input: { name, lead: own.provider } });
    const preferred = m.s === "reporter" || c.roleLocks?.model ? undefined : roleStart(c, key, "lead");
    const unsupported = `a lead on another host needs a harness that takes a system prompt and an HTTP MCP server (${TAKES_SYSTEM.join(", ")}); the config's lead is ${own.provider}`;
    if (!legacy && (!preferred?.row || preferred.problems.length || !await d.canHost.run({ input: { name, lead: preferred.row.model } }))) throw new Die(unsupported);
    // the handoff the new lead reads is on origin/main, where its worktree there starts; a home with no clone of the
    // project (or one with no origin/main) looks on the host's clone instead, once the worktree is there (the human's
    // yes 12-16: the source of truth at home, the agents and their repos on their machines)
    const atHome = h.exists(`${m.dir}/.git`) && (await d.git.ownRepo(m.dir));
    // a migrate's lead goes on from the branch the lead before it pushed, in the worktree the migrate made there
    if (atHome && !input.fresh && !input.moved) {
      const stale = await d.git.freshMain(m.dir);
      if (stale !== "") throw new Die(stale);
      const has = async (at: string): Promise<boolean> => at !== "" && ((await d.git.run(m.dir, ["rev-parse", "--verify", "--quiet", `${at}:docs/handoff/${m.s}.md`])) ?? "").trim() !== "";
      if (!(await has("origin/main")) && !(await has(await d.git.atOrigin(m.dir, `m-${m.s}`)))) throw new Die(`docs/handoff/${m.s}.md is not on origin/main, where the worktree of ${key} on host ${name} starts. Ship it first.`);
    }
    let plan: HostLeadPlan;
    try { plan = await h.hostLead({ mission: key, project: m.p, host: name, taken: d.agentIndex.run().filter((x) => !x.bad && x.id7 !== "").map((x) => x.id7) }); }
    catch (err) { throw new Die(err instanceof Error ? err.message : String(err)); }
    let made = "", workspace = "";
    const P = await d.paseo.get().open().catch(async (err: unknown) => { await plan.revoke(); throw err; });
    try {
      // its daemon's config first: no answer, and no worktree is made there
      const D = await P.host?.(plan.serverId).catch(() => null);
      const asked = D ? await configAnswer(D) : undefined;
      const branch = `m-${m.s}`;
      const had = (await P.workspaces("all")).find((w) => w.metadata[ON_HOST] === key && w.metadata[HOST_KEY] === plan.serverId);
      let w = had?.id ?? "", dir = had?.dir ?? "", inMain = had !== undefined && had.dir === plan.repo;
      // Without a usable default, decide on the host's existing checkout before creating anything there.
      const pick = () => c.roleStarts ? d.rolePick.run({ input: { role: "lead", key, port: P, workspace: w, dir: dir || plan.repo, server: plan.serverId, now: clock.currentTimeMillis() } }).catch(noStart) : null;
      const required = legacy ? null : await pick();
      if (!legacy && !required?.start) throw new Die(unsupported);
      const look = async (): Promise<Awaited<ReturnType<NonNullable<HostLeadPlan["handoff"]>>>> => {
        if (!plan.handoff) throw new Die(`${m.dir} here is not a clone of ${m.p} with origin/main, and this command line cannot look for the handoff on host ${name}`);
        try { return await plan.handoff(dir, w, m.s); }
        catch (err) { throw new Die(`could not look for docs/handoff/${m.s}.md on host ${name}: ${err instanceof Error ? err.message : String(err)}`); }
      };
      // the branch there: where origin's is. A command line with no way to that host's terminals cannot look
      const sync = async (at: string, space: string, made: boolean): Promise<BranchNow> => plan.branch ? await plan.branch(at, space, branch, made ? "made" : "there") : unseen(branch);
      let found: Awaited<ReturnType<typeof look>> | null = null;
      if (input.fresh?.main && had && !inMain) throw new Die(`${key} already has a worktree on host ${name}`);
      if (!had && input.fresh?.main) {
        w = await P.createWorkspace(plan.repo, `m: ${key}`, { [HOST_KEY]: plan.serverId, [ON_HOST]: key });
        dir = plan.repo; inMain = true;
      } else if (!had) {
        // a branch of its own from origin/main; when the clone there has it already, that branch
        const made1 = await d.farTree.run({ input: { P, key, branch, repo: plan.repo, serverId: plan.serverId, name, look: (at, space) => sync(at, space, true) } })
          .catch((err: unknown): Error => { if (atHome || err instanceof Die) throw err; return err instanceof Error ? err : new Error(String(err)); });
        if (made1 instanceof Error) {
          // no clone at home, and no worktree there: a clone with no origin/main works in its main folder, as a project
          // with no origin/main does here (the human's yes 12-16; mission/migrate-to-smith: work on master, no remote)
          w = await P.createWorkspace(plan.repo, `m: ${key}`, { [HOST_KEY]: plan.serverId, [ON_HOST]: key });
          dir = plan.repo; inMain = true;
          found = await look();
          if (found.remote) throw new Die(`could not make the worktree of ${key} on host ${name}: ${made1.message}`);
          await P.setWorkspaceMetadata(w, { [HOST_KEY]: plan.serverId, [ON_HOST]: key });
          await P.setWorkspaceTitle(w, `m: ${key}`);
        } else { w = made1.id; dir = made1.dir; }
      } else if (!inMain && !input.moved) await d.onBranch.run({ input: { look: () => sync(dir, w, false), at: { branch, dir, repo: plan.repo, key, made: false, host: name } } });
      const where = inMain ? "main folder" : "worktree";
      h.err(`${had ? "Using" : inMain ? "Works in the" : "Made"} ${where} ${dir} on host ${name}\n`);
      let remote = true;
      if (!atHome && !input.fresh?.main) {
        found ??= await look();
        if (!input.fresh && found.at === "") throw new Die(`docs/handoff/${m.s}.md is not in the ${where} ${dir} on host ${name}, nor on origin/main of its clone there. Commit it there, then start again.`);
        remote = found.remote;
      }
      // A first turn may ask for rules before the host note is written. Bind the checkout before exposing the token.
      plan.setCheckout?.({ dir, branch: inMain ? "" : branch });
      // the mission command there, for checks, scripts and the shell; the token goes with it (server/lead-shim.ts)
      let shim = "";
      if (plan.install) {
        try { shim = await plan.install(dir, w); }
        catch (err) { throw new Die(`could not put the mission command on host ${name}: ${err instanceof Error ? err.message : String(err)}`); }
      }
      // the gen goes on from the leads before, here and on that host (its archived leads are not in this machine's records)
      const g0 = await d.nextGen.run({ input: m }), gen = String(Math.max(Number(g0.gen), d.hostNote.run({ input: m }).gen + 1)), prev = g0.prev;
      const labels: Record<string, string> = { project: m.p, mission: m.s, role: "lead", gen };
      if (prev !== "") labels.prev = prev.slice(0, 7);
      const checkout: RuleMission = { away: true, p: m.p, s: m.s, dir, hd: dir, ...(inMain ? {} : { wt: dir, br: branch }) };
      const rulesText = d.rules.run({ input: checkout });
      const prompt = input.fresh
        ? d.newPrompt.run({ input: { m: checkout, goal: input.fresh.goal, long: input.fresh.long } })
        : d.takeover.run({ input: checkout });
      // the clone there may be behind: the lead brings its worktree up to origin/main before it reads the handoff
      const catchUp = (input.moved ? `This mission moved here from host ${input.moved.from} (a planned migrate). Your worktree is on ${input.moved.branch} at ${input.moved.sha}, as the lead on host ${input.moved.from} pushed it: go on from there.\n`
        : (inMain && remote ? `Work in the main checkout on this host (${dir}).\n` : remote ? "First, in your worktree: git fetch origin main, then git merge --ff-only origin/main when you have no work of your own (the clone on this host may be behind).\n"
        : `You work in the main folder of the clone on this host (${dir}): it has no remote, so no worktree, as for such a project at home.\n`))
        + (plan.linked ? "Run mission from PATH. The lead commands go home through the plugin.\n" : shim !== "" ? `The mission command on this host is ${shim}: the lead commands (road, leg, open, log, close, note, claim, free, who, rules, send) go home through it; the others run at home. Your checks find it on their PATH.\n` : "");
      if (plan.linked) labels.missionLink = "home";
      const source = plan.linked ? ". Use the mission_ tools from Paseo." : '; the mission tools are on the MCP server "mission".';
      const first = catchUp + (prompt.endsWith(rulesText) ? `${prompt.slice(0, prompt.length - rulesText.length)}Your lead rules are in your system prompt${source}` : prompt);
      // the MCP servers granted to the mission go beside the mission tools, at the controller's door (/s/<name>)
      const session: LeadSession = { agentId: plan.agentId, systemPrompt: rulesText, mcpServers: { ...plan.servers, ...(plan.linked ? {} : { mission: plan.mcp }) } };
      // the account with the most room there, when the config has a rotation: that host's accounts, its usage, and the
      // usage limits its agents' last turns stopped on (the home's usage says nothing of a host: bugee review M9)
      let start: { provider: string; mode: string; thinking?: string; fallback?: true; other?: true } = own;
      const choice = required ?? await pick();
      const T = c.rotation || own.mode === "auto" ? await P.host?.(plan.serverId).catch(() => null) : null;
      if (choice?.start) start = choice.start;
      else if (c.rotation) {
        // a read that fails is said; with no list of the host's accounts the pick could name one it does not have: the
        // config's lead then, as before
        const miss: string[] = [], now = clock.currentTimeMillis();
        if (!T) miss.push("its daemon");
        const [reported, agents, have] = T ? await Promise.all([
          T.usage ? T.usage(true).catch((e: unknown) => { miss.push("its usage"); return unlessSilent(null)(e); }) : null,
          T.agents("all").catch((e: unknown): PortAgent[] => { miss.push("its agents (the usage limits they stopped on)"); return unlessSilent<PortAgent[]>([])(e); }),
          T.providers?.().catch(unlessSilent(null)) ?? null,
        ]) : [null, [], null];
        if (T && !have?.length) miss.push("its accounts");
        if (miss.length > 0) h.err(`mission: could not read ${miss.join(", ")} on host ${name}${!T || miss.includes("its accounts") ? `: the lead starts on ${own.provider}` : ": the account is picked without it"}\n`);
        if (T && have?.length) {
          // and the accounts the controller's heartbeats found out there (by its serverId)
          const usage = h.tokenRoom ? await h.tokenRoom(T, c.rotation, reported, now).catch(noStart) : reported;
          const limits = [...d.turnLimits.run({ input: { agents, now } }), ...d.heartbeatOuts.run({ input: { host: plan.serverId, now } }), ...d.modelOuts.run({ input: { host: plan.serverId, now } }), ...d.refusalOuts.run({ input: { host: plan.serverId, now } }), ...d.fullOuts.run({ input: { host: plan.serverId, now, usage } })];
          const bases = asked ?? await T.providerBases?.().catch(unlessSilent(undefined));
          const account = d.startAccount.run({ input: { slug: m.s, usage, now, limits, have, bases, answered: d.heartbeatAnswers.run({ input: { host: plan.serverId, now } }) } });
          for (const line of [account.said, account.why]) if (line !== "") h.err(`mission: ${line}\n`);
          if (account.fallback) h.err(`mission: ${account.why === "" ? `every account is out on host ${name}; ` : ""}the lead starts on the fallback ${account.provider}\n`);
          start = account;
        }
      }
      if (choice) {
        labels.startLogin = start.provider.split("/")[0] ?? "";
        if (!isLayer(start.provider)) h.err("mission: " + startSays("lead", choice.why, start.provider) + "\n");
      }
      const { provider, thinking, fallback, other } = start, mode = choice?.start?.mode ?? await startMode(T ?? P, w, provider, start.mode, fallback, other).catch(noStart);
      const refused = await startGate({ role: m.s === "reporter" ? "project chat" : "lead", wanted: { ...leadWants(c, m.s, choice?.row), from: P }, run: { provider, mode },
        on: T ?? await P.host?.(plan.serverId).catch(() => null) ?? {}, workspace: w, dir });
      if (refused !== "") throw new Die(refused);
      let id = "";
      workspace = w;
      made = plan.agentId;
      input.attempt?.();
      try { id = await P.run({ ...effortHolds(c, m.s, start, !!choice?.start), workspace: w, provider, mode, thinking, title: `m: ${key}`, labels, prompt: fallback ? catchUp + prompt : first, session }); }
      catch (err) { h.err(`Error: ${err instanceof Error ? err.message : String(err)}\n`); throw new Die(`paseo run failed for ${key} on host ${name}`); }
      if (id !== plan.agentId) {
        // its token names the id Mission chose: a lead with another id could not use it
        if (validId(id)) made = id;
        throw new Die(`the daemon of host ${name} gave the lead id ${id}, not ${plan.agentId}: its token would not fit`);
      }
      await d.mtag.run({ input: { m, id, gen, prev, w } });
      if (input.fresh?.long) d.append.run({ input: { file: d.lfile.run({ input: m }), line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), stream: "-", kind: "step", text: "run: long" } } });
      d.append.run({ input: { file: d.lfile.run({ input: m }), line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), stream: "-", kind: "step", text: `host: ${name} (${where} ${dir} there; gen ${gen})` } } });
      input.placed?.({ leadId: id, workspaceId: w, serverId: plan.serverId });
      h.say(id);
      return 0;
    } catch (err) {
      if (!made) { await plan.revoke(); throw err; }
      // A lost reply leaves no agent-to-host mapping in the merged port. Never let
      // its default route archive an agent on the home daemon instead.
      let target: PaseoPort | undefined;
      try { target = P.host ? await P.host(plan.serverId) : P; } catch { /* keep the remote reservation */ }
      if (made !== plan.agentId) {
        // Do not archive an unrelated ID from a malformed reply.
        const returned = made;
        made = plan.agentId;
        try {
          const rows = await target?.agents("all");
          if (rows?.some(a => a.id === returned && a.workspaceId === workspace && a.labels?.role === "lead" &&
              a.labels.project === m.p && a.labels.mission === m.s)) made = returned;
        } catch { /* only the requested ID is safe to archive */ }
      }
      const issues: string[] = [];
      // Preserve a retry guard before revoking the token. Migration has its own
      // parked source and rollback protocol. New and start both use placedLaunch.
      let parked = false;
      if (input.attempt && h.park) {
        try { h.park(key, { agentId: made, serverId: plan.serverId, name, launched: d.text.iso(clock.currentTimeMillis()) }); parked = true; }
        catch {
          issues.push("could not record the uncertain lead");
          // A held token is disabled and blocks another start even if parking failed.
          try { h.holdLeads?.(key); } catch { issues.push("could not hold the token"); }
        }
      }
      try { await plan.revoke(); } catch { issues.push("could not revoke the token"); }
      let gone = false;
      try { if (target) gone = !!(await target.archiveAgent(made)); } catch { /* still uncertain */ }
      if (gone && parked) {
        try { h.unpark?.(made); } catch { issues.push("could not clear the parked lead"); }
      }
      if (!gone) issues.push("could not confirm archive");
      h.err(`mission: the start of ${key} on host ${name} did not finish. Lead ${made.slice(0, 7)}: ${issues.length ? issues.join(", ") + ". Check that host before retrying" : "archived"}.\n`);
      throw err;
    }
  },
});

/** Only an automatic pick can fall back, and only before dispatch. Cleanup can throw
 *  a different error, so neither the exception type nor the returned ID is the boundary. */
export const placedLaunch = operation({
  label: "lead.placedLaunch",
  depends: { hostStart, host: host.required },
  run: async (d, { input: { picked, ...launch } }: Operation.Ctx<HostLaunch & { picked: boolean }>): Promise<number | null> => {
    let attempted = false;
    try {
      return await d.hostStart.run({ input: { ...launch, attempt: () => { attempted = true; } } });
    } catch (err) {
      if (!picked || attempted) throw err;
      d.host.get().err(`host: the start on ${launch.name} did not go (${(err instanceof Error ? err.message : String(err)).split("\n")[0]}): the lead starts here\n`);
      return null;
    }
  },
});

/** Whether a start may place a mission (f-place): no lead before and no ledger line (start) or no ledger (new), no worktree or checkout
 *  word in its ledger, not the reporter, and, when home has a clone, no branch m-<slug> there; a start's handoff is on
 *  origin/main too, where a worktree on a host starts. Work at home stays at home. */
export const startFresh = operation({
  label: "lead.startFresh",
  depends: { host: host.required, nextGen, checkoutOf, worktreeMade, lfile, git: worktreeGit },
  run: async (d, { input: { m, isNew } }: Operation.Ctx<{ m: Mission; isNew: boolean }>): Promise<boolean> => {
    const h = d.host.get();
    if (m.wt || m.s === "reporter") return false;

    // a ledger with any line has had a lead (or new's words) here: it stays
    const file = d.lfile.run({ input: m }), lines = h.exists(file) && (h.read(file) ?? "").trim() !== "";
    const before = isNew ? h.exists(file) : lines || (await d.nextGen.run({ input: m })).gen !== "1";
    if (before || d.checkoutOf.run({ input: m }) !== "" || d.worktreeMade.run({ input: m }) !== "") return false;

    if (!(h.exists(m.dir + "/.git") && (await d.git.ownRepo(m.dir)))) return true;

    if (((await d.git.run(m.dir, ["rev-parse", "--verify", "--quiet", "refs/heads/m-" + m.s])) ?? "").trim() !== "") return false;

    return isNew || ((await d.git.run(m.dir, ["rev-parse", "--verify", "--quiet", "origin/main:docs/handoff/" + m.s + ".md"])) ?? "").trim() !== "";
  },
});

/** What start and new say where no lead starts on the host the ledger names. */
const notFromHere = ({ p, s }: Mission, host: string): string => `not started: ${p}/${s} is for host ${host}, and no lead there starts from here. Next: in a terminal on this machine, with the installed mission command: mission start ${p}/${s}. If the human wants it on this machine instead: mission start ${p}/${s} --host here`;

/** What new says over a ledger that names another host, where the command can start there. */
const sayWhere = ({ p, s }: Mission, host: string): string => `not started: ${p}/${s} is for host ${host}, its ledger says. Run the same new with --host ${host} to start it there, or with --host here to start it on this machine`;

/** start <project/slug> [--host <name>|here] [--anyway]: a new lead from the handoff file; on the host its mission note names, or
 *  the one given (here: this machine again, and the note says so). */
export const cmdStart = operation({
  label: "cmd.start",
  depends: { host: host.required, text, split, lock, taken, firstAsk, spawnLead, takeover, nextGen, worktree, noHandoff, hostNote, placedLaunch, lfile, readLedger, append, actor, placeHost, readyGate, startFresh, first, gate, endOpenMoves },
  run: async (d, { input: a, clock }: Operation.Ctx<string[]>): Promise<number> => {
    let m = d.split.run({ input: a[0] });
    const anyway = a.includes("--anyway"), rest = a.slice(1).filter((x) => x !== "--anyway"), at = rest.indexOf("--host"), given = at < 0 ? null : rest[at + 1] ?? "";
    if (given === "" || (at < 0 ? rest.length > 0 : rest.length !== 2)) throw new Die("start takes <project/slug> [--host <name>|here] [--anyway]");
    if (anyway) d.gate.run({ input: { m, a: { cmd: "start", flags: ["--anyway"] } } });
    const handoff = async (): Promise<void> => { const no = await d.noHandoff.run({ input: m }); if (no !== "") throw new Die(no); };
    // no links to other hosts: this start can only be here, so a missing handoff is said before the lock's file is made
    const here = !d.host.get().hostLead;
    if (here) await handoff();
    // startFresh reads the memoized lead list. Its first read must follow the lock.
    const free = await d.lock.run({ input: m });
    try {
      // a pin (--host, else the ledger's host note) wins; else a mission with no lead before goes to the least-loaded host
      const note = d.hostNote.run({ input: m });
      const pin = given !== null ? (given === "here" ? "" : given) : note.noted ? note.name : null;
      const fresh = pin === null && (await d.startFresh.run({ input: { m, isNew: false } }));
      const place = await d.placeHost.run({ input: { m, pin, fresh } });
      const onHost = place.name;
      // with no links to other hosts (a manager's tool) the ledger's host stands: no lead is started at home against it
      if (onHost !== "" && here) {
        if (await d.taken.run({ input: { m, me: "" } })) return 1;
        throw new Die(notFromHere(m, onHost));
      }
      if (onHost !== "") {
        // a host that is named is looked at first, also while the lead before still runs: the human hears that it cannot
        // take the mission before that lead is retired for it (host-ready). The pick has looked at the one it chose
        if (given === null && (await d.taken.run({ input: { m, me: "" } }))) return 1;
        if (!place.picked) await d.readyGate.run({ input: { m, name: onHost, anyway } });
        if (given !== null && (await d.taken.run({ input: { m, me: "" } }))) return 1;
        // no lead holds the mission: a move of the one before that a person asked for is over
        d.endOpenMoves.run({ input: { m, word: "start" } });
        const far = await d.placedLaunch.run({ input: { m, name: onHost, picked: place.picked } });
        if (far !== null) return far;
      }
      if (!here) await handoff();
      if (await d.taken.run({ input: { m, me: "" } })) return 1;
      const asked = await d.firstAsk.run({ input: m });
      d.endOpenMoves.run({ input: { m, word: "start" } });
      const file = d.lfile.run({ input: m }), restarting = isParked(d.readLedger.run({ input: file }));
      m = await d.worktree.run({ input: { ...m, restarting } });
      const { gen, prev } = await d.nextGen.run({ input: m });
      await d.spawnLead.run({ input: { m, gen, prev, asked, prompt: d.takeover.run({ input: m }), placed: (x) => {
        // A host choice already records the start. Otherwise a parked mission needs its own restart step.
        const step = given === "here" || place.picked ? HERE : restarting ? RESTARTED : "";
        if (step) d.append.run({ input: { file: d.lfile.run({ input: m }), line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), stream: "-", kind: "step", text: step } } });
        d.first.run({ input: m }).placed(x);
      } } });
      return 0;
    } finally { await free(); }
  },
});

/** The last line a host's script printed, for a one-line refusal. */
const lastLine = operation({
  label: "migrate.lastLine",
  run: (_d, { input }: Operation.Ctx<string>): string => input.trim().split("\n").pop() || "no output",
});

/** an MCP server entry with a secret in it (a header, an env word, a URL query): a schedule copy leaves it out */
const MCP_SECRET = /bearer|authorization|api[-_]?key|x-[a-z-]*token|[_-]token|token=|secret/i;

/** migrate <project/slug> --host <name>: a planned move of a running mission's lead from the host it is on to another,
 *  both up (the human's yes 12-22; docs/missions/plugin-paseo.md "Planned migrate"). All under the mission lock:
 *  1. Preflight the new host; a failed row leaves the lead as it was. 2. The lead must be idle; its branch m-<slug> is
 *  pushed and the new host must fetch that exact sha, with the handoff file in it. 3. Just before the cutover, the old
 *  lead is checked again: still idle, still at that sha, clean (a send and the mediator wait for the lock; the old lead's
 *  schedules are paused from step 2). Its token is held (its calls get "moving"), it is parked, and a lead starts on the
 *  new host from that sha. A start that fails gives the old lead its token back, unparks it and resumes its schedules;
 *  one that goes drops the old token and makes the schedules again for the new lead. 4. After the new lead's first good
 *  turn (idle, no error) the old one is archived; its worktree stays.
 *  migrate <project/slug> --finish: step 4 again, when the command could not wait for that turn. */
export const cmdMigrate = operation({
  label: "cmd.migrate",
  depends: { canHost, readyRows, cfg, host: host.required, paseo: paseo.required, text, split, gate, lock, hostStart, farTree, hostNote, lfile, append, actor, lastLine, idleSays, leadOnHost, endOpenMoves },
  run: async (d, { input: a, clock }: Operation.Ctx<string[]>): Promise<number> => {
    const m = d.split.run({ input: a[0] }), key = `${m.p}/${m.s}`, rest = a.slice(1), h = d.host.get(), c = d.cfg;
    // the human's word, as retire (src/mission/who.ts NEED)
    d.gate.run({ input: { m, a: { cmd: "migrate" } } });
    const anyway = rest.includes("--anyway");
    if (anyway) rest.splice(rest.indexOf("--anyway"), 1);
    const finishing = rest.length === 1 && rest[0] === "--finish";
    const to = rest.length === 2 && rest[0] === "--host" ? rest[1] ?? "" : "";
    if (!finishing && (to === "" || to.startsWith("-"))) throw new Die("migrate takes <project/slug> --host <name> [--anyway], or <project/slug> --finish");
    if (!h.farLeadOf || !h.hostTarget || !h.termOn || !h.checkOn || !h.holdLeads || !h.heldOf || !h.releaseLeads || !h.dropHeld || !h.park || !h.parkedOf || !h.unpark) throw new Die("this command line cannot move a lead between hosts");
    const { termOn, checkOn, holdLeads, releaseLeads, dropHeld, unpark } = h;
    // the branch goes into the scripts on the hosts: split gives a slug of these letters only, so this never fails
    const branch = `m-${m.s}`;
    if (!/^m-[A-Za-z0-9._-]+$/.test(branch)) throw new Die(`a migrate cannot move the branch ${branch}`);
    const line = (text: string): void => d.append.run({ input: { file: d.lfile.run({ input: m }), line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), stream: "-", kind: "step", text } } });
    const last = (out: string): string => d.lastLine.run({ input: out });
    const P = await d.paseo.get().open();
    // the lead on its host: null when the host does not answer; undefined when it answers and does not list the lead
    const agentOn = async (far: FarLeadInfo): Promise<PortAgent | null | undefined> => {
      const found = await d.leadOnHost.run({ input: { port: P, far } });
      return found && found.agent;
    };
    // the new lead's first turn has ended: idle, and changed after its prompt came (a turn only queued has not). ok: no
    // error. keep: a bad turn that is not a reason to move back (a usage limit, or a turn after its first prompt: the
    // lead worked there). Waits ms at most; null: not ended yet
    const firstTurn = async (far: FarLeadInfo, ms: number): Promise<{ ok: boolean; why: string; keep: boolean } | null> => {
      const end = clock.currentTimeMillis() + ms;
      for (;;) {
        let x = await agentOn(far);
        // one answer right after a start can miss it: ask again before the move goes back
        if (x === undefined) { await new Promise((r) => setTimeout(r, 5000)); x = await agentOn(far); }
        if (x === undefined) return { ok: false, why: "its host does not list it", keep: false };
        // still starting or in a turn: not ended (as server/heartbeat.ts pending)
        const pending = x !== null && (x.status === "running" || x.status === "initializing" || x.busy === true);
        if (x && !pending && x.lastUserMessageAt && x.updatedAt && Date.parse(x.updatedAt) > Date.parse(x.lastUserMessageAt)) {
          // a user message 10 min or more after the agent was made: not its first prompt (a send, a schedule)
          const keep = LIMIT.test(x.lastError ?? "") || MODEL_LIMIT.test(x.lastError ?? "") || Date.parse(x.lastUserMessageAt) - (Date.parse(x.createdAt) || 0) > 600_000;
          if (x.status !== "idle") return { ok: false, why: `its status is ${x.status}${x.lastError ? `: ${x.lastError}` : ""}`, keep };
          return x.lastError ? { ok: false, why: x.lastError, keep } : { ok: true, why: "", keep: false };
        }
        if (clock.currentTimeMillis() >= end) return null;
        await new Promise((r) => setTimeout(r, 5000));
      }
    };
    const archiveOld = async (old: FarLeadInfo[], now: FarLeadInfo): Promise<number> => {
      for (const o of old) {
        const done = await P.archiveAgent(o.agentId).then(() => true, () => false);
        // the host answers and no longer lists it: archived already (by hand there), as retire reads it
        if (!done && (await agentOn(o)) !== undefined) { h.err(`mission: could not archive the lead ${o.agentId.slice(0, 7)} on host ${o.name}; it stays parked: mission migrate ${key} --finish\n`); return 1; }
        // its held token goes for good only now: until the new lead's first good turn, the move can go back. Before the
        // unpark: a kill between them leaves a parked lead, which --finish sees
        await dropHeld(key, o).catch((e: unknown) => h.err(`mission: the old token of ${o.agentId.slice(0, 7)} was not all removed (${e instanceof Error ? e.message : String(e)}); it no longer works\n`));
        h.unpark?.(o.agentId);
        line(`migrate: lead ${o.agentId} on host ${o.name} ${done ? "archived" : "was gone already"} after the first good turn of ${now.agentId.slice(0, 7)} on host ${now.name}; its worktree there stays`);
        h.say(`${done ? "archived" : "gone already:"} the lead ${o.agentId.slice(0, 7)} on host ${o.name}`);
      }
      return 0;
    };
    // the new lead failed its first turn (head, why), or its host does not list it: the move goes back. The new lead is
    // archived; the schedules made for it pause; its token goes, and only then the old lead's held token works again and
    // the old schedules this move paused run again. By id, from this move's ledger lines (its cutover line and after)
    const undoMove = async (old: FarLeadInfo[], now: FarLeadInfo, head: string, why: string): Promise<number> => {
      const gone = await P.archiveAgent(now.agentId).then(() => "archived", async () => (await agentOn(now)) === undefined ? "not on its host" : "not archived (archive it there by hand)");
      const said = `${head}${why ? ` (${why})` : ""}`, olds = old.map((o) => `${o.agentId.slice(0, 7)} on host ${o.name}`).join(", "), names = old.map((o) => o.name).join(", ");
      const texts = (h.read(d.lfile.run({ input: m })) ?? "").split("\n").map((l) => { try { const v: unknown = JSON.parse(l); return v !== null && typeof v === "object" && "text" in v && typeof v.text === "string" ? v.text : ""; } catch { return ""; } });
      let cutAt = -1;
      texts.forEach((x, i) => { if (x.startsWith(`migrate: host ${names} -> host `)) cutAt = i; });
      const pausedIds = cutAt < 0 ? [] : [...(/; schedules paused: (.*)$/.exec(texts[cutAt] ?? "")?.[1] ?? "").matchAll(/\[([^\]\s]+)\]/g)].map((x) => x[1] ?? "");
      const madeLine = (cutAt < 0 ? [] : texts.slice(cutAt + 1)).filter((x) => x.startsWith("migrate: schedules made again") || x.startsWith("migrate: schedules none made again")).at(-1) ?? "";
      const madeIds = (/\[made: ([^\]]+)\]$/.exec(madeLine)?.[1] ?? "").split(" ").filter((x) => x !== "");
      const notes: string[] = [];
      // the copies on the new host pause first: whatever comes next, none runs with no lead
      const TN = madeIds.length > 0 ? await P.host?.(now.serverId).catch(() => undefined) : undefined;
      for (const s of (await TN?.plans?.().catch(() => null)) ?? []) {
        if (s.status === "active" && madeIds.includes(s.id)) await TN?.setPlan?.(s.id, "pause").then(() => notes.push(`paused on host ${now.name}: ${s.name ?? s.id}`), () => notes.push(`not paused on host ${now.name}: ${s.name ?? s.id}`));
      }
      const sched = notes.length > 0 ? `; schedules ${notes.join("; ")}` : "";
      // the new token goes before the old one works again: never two
      let revoked = false;
      for (let i = 0; i < 2 && !revoked; i++) { try { await h.revokeLeads?.(key); revoked = true; } catch { revoked = false; } }
      let back = 0;
      for (let i = 0; revoked && i < 2 && back === 0; i++) { try { back = releaseLeads(key); } catch { back = 0; } }
      if (back === 0) {
        const lost = revoked ? `the token of lead ${olds} could not be given back: it is parked, with no token` : `the token of the new lead could not be taken away, so lead ${olds} stays parked, its token held`;
        line(`migrate: the new lead ${now.agentId} on host ${now.name} ${head}${why ? `: ${why}` : ""}, and is ${gone}; ${lost}${sched}`);
        h.err(`mission: the new lead on host ${now.name} ${said} and is ${gone}, and ${lost}${sched}. The mission's claims do not hold until a lead runs again. To go on: mission retire ${key}, then mission start ${key} --host <host>\n`);
        return 1;
      }
      for (const o of old) unpark(o.agentId);
      for (const o of old) {
        const TO = pausedIds.length > 0 ? await P.host?.(o.serverId).catch(() => undefined) : undefined;
        for (const s of (await TO?.plans?.().catch(() => null)) ?? []) {
          if (s.status === "paused" && pausedIds.includes(s.id)) await TO?.setPlan?.(s.id, "resume").then(() => notes.push(`resumed on host ${o.name}: ${s.name ?? s.id}`), () => notes.push(`not resumed on host ${o.name}: ${s.name ?? s.id}`));
        }
      }
      const sched2 = notes.length > 0 ? `; schedules ${notes.join("; ")}` : "";
      // stopped before its cutover line: what it paused is not known
      const hint = cutAt < 0 ? `. Its schedules may still be paused on host ${names}: resume them there` : "";
      line(`migrate failed; lead on host ${names} resumed (the new lead ${now.agentId} on host ${now.name} ${head}${why ? `: ${why}` : ""}; it is ${gone})${sched2}`);
      h.err(`mission: the new lead on host ${now.name} ${said}; it is ${gone}. The lead ${olds} goes on as before: its token works again${sched2}${hint}. What the new lead pushed to m-${m.s}, if anything, is on origin\n`);
      return 1;
    };

    const free = await d.lock.run({ input: m });
    let from: FarLeadInfo | null = null, started = false;
    // the schedules paused on the old host, and its port; cut: the cutover began (from then on, the rollback resumes them)
    let paused: PortPlan[] = [], TB: PaseoPort | undefined, cut = false;
    const resumeB = async (): Promise<void> => {
      for (const s of paused) await TB?.setPlan?.(s.id, "resume").catch((e: unknown) => h.err(`mission: could not resume the schedule ${s.name ?? s.id} on host ${from?.name ?? ""} (${e instanceof Error ? e.message : String(e)}): resume it there by hand\n`));
      paused = [];
    };
    try {
      // a migrate that was stopped in its cutover (a kill, a crash) left the old token held: with no new lead, the old one
      // gets it back; with one, the held token goes
      const held0 = h.heldOf(key);
      if (held0.length > 0) {
        const live = h.farLeadOf(key);
        if (!live) {
          const back = releaseLeads(key);
          for (const x of held0) h.unpark(x.agentId);
          line(`migrate: a move stopped in its cutover is undone: lead ${held0.map((x) => `${x.agentId} on host ${x.name}`).join(", ")} resumed (${back} token(s) back)`);
          h.err(`mission: a migrate of ${key} was stopped in its cutover. The lead ${held0.map((x) => `${x.agentId.slice(0, 7)} on host ${x.name}`).join(", ")} has its token again and goes on. Its schedules may still be paused there: resume them on that host, then migrate again\n`);
          return 1;
        }
        // a token is minted before its agent runs: only an agent its host lists holds the mission
        const there = await agentOn(live);
        if (there === null) throw new Die(`a migrate of ${key} was stopped in its cutover, and host ${live.name} of the new lead does not answer: try again when it does`);
        // not listed: stopped in its cutover before a lead ran, or the new lead was archived there by hand. Either way the
        // move goes back (its run may still be in flight there: it is archived, best effort, so it never starts)
        if (there === undefined) return await undoMove(held0, live, "is not listed on its host (a migrate stopped in its cutover, or the lead was archived there by hand)", "");
        // the new lead runs: the old token stays held until --finish sees its first turn (good: the old lead goes; bad: back)
      }
      if (finishing) {
        const now = h.farLeadOf(key), old = h.parkedOf(key).filter((x) => x.serverId !== now?.serverId);
        if (!now || old.length === 0) throw new Die(`${key} has no migrate to finish`);
        const turn = await firstTurn(now, 0);
        if (!turn) throw new Die(`the lead ${now.agentId.slice(0, 7)} on host ${now.name} has not ended a turn yet: try again later`);
        if (!turn.ok && turn.keep) throw new Die(`the lead ${now.agentId.slice(0, 7)} on host ${now.name} failed its last turn (${turn.why}), after it worked there (or on a usage limit), so the move does not go back by itself. Fix it, then: mission migrate ${key} --finish. To move back by hand: mission retire ${key}, then mission start ${key} --host ${old[0]?.name ?? "<host>"}`);
        if (!turn.ok) return await undoMove(old, now, "failed its first turn", turn.why);
        return await archiveOld(old, now);
      }
      from = h.farLeadOf(key);
      if (!from) throw new Die(`the lead of ${key} is not on another host: migrate moves a lead from one host to another`);
      if (h.parkedOf(key).length > 0) throw new Die(`${key} has a parked lead: finish that first (mission migrate ${key} --finish, or mission retire ${key})`);
      d.endOpenMoves.run({ input: { m, word: "migrate", look: true } });
      const old0 = from;
      // ---- 1. preflight: one row each; a failed row leaves the lead as it was ----
      const rows: string[] = [];
      let bad = false;
      const row = (what: string, fail: string): void => { rows.push(`${fail ? "FAIL" : "pass"} ${what}${fail ? ": " + fail : ""}`); if (fail) bad = true; };
      // a fact the human acts on, neither pass nor fail
      const note = (what: string): void => { rows.push(`note ${what}`); };
      let target: { name: string; serverId: string; repo: string } | null = null;
      try { target = await h.hostTarget({ project: m.p, host: to }); row(`host ${to}: linked, with a clone of ${m.p}`, ""); }
      catch (err) { row(`host ${to}`, err instanceof Error ? err.message : String(err)); }
      if (target && target.serverId === from.serverId) throw new Die(`the lead of ${key} is on host ${to} already`);
      const lead = leadStart(c, m.s).provider;
      row(`harness ${lead.split("/")[0]}: takes a system prompt and an HTTP MCP server`, await d.canHost.run({ input: { name: to, lead } }) ? "" : `it is ${lead}; a lead on another host needs one of ${TAKES_SYSTEM.join(", ")}`);
      // the new host, as a start asks it (host-ready): its remote, a push, an account for the lead, the project's list
      if (target && h.ready) {
        const all = await d.readyRows.run({ input: { p: m.p, dir: m.dir, name: target.name, s: m.s } }), no = notReady(all);
        for (const r of no) if (r.firm) row(`host ${to}: ready for ${m.p}`, `${readyLine(r)} (also with --anyway)`); else if (anyway) note(`host ${to} is not ready, and it goes on all the same (--anyway): ${readyLine(r)}`); else row(`host ${to}: ready for ${m.p}`, `${readyLine(r)} (to go on all the same: --anyway)`);
        if (no.length === 0) row(`host ${to}: ready for ${m.p} (${all.length} lines: mission ready ${m.p} --host ${to})`, "");
      }
      const idle = (x: PortAgent | null | undefined): string => d.idleSays.run({ input: x });
      const old = await agentOn(from);
      row(`lead ${from.agentId.slice(0, 7)} on host ${from.name}: idle`, idle(old));
      const bDir = old?.cwd ?? d.hostNote.run({ input: m }).checkout?.dir ?? "";
      // the new host's worktree, as a start makes it (the start finds its workspace again)
      let w = "", dir = "";
      if (target && !bad) {
        const tg = target;
        try {
          const had = (await P.workspaces("all")).find((x) => x.metadata[ON_HOST] === key && x.metadata[HOST_KEY] === tg.serverId);
          if (had && had.dir === tg.repo) throw new Error(`${key} has a workspace in the main folder of host ${to}: a migrate needs a worktree`);
          if (had) { w = had.id; dir = had.dir; }
          else {
            // only its name is looked at: the move brings it to the exact sha that the old lead pushes (step 2)
            const look = async (at: string, space: string): Promise<BranchNow> => {
              const t = await termOn(tg.serverId, at, space);
              try { return branchNow((await t.run(BRANCH_SYNC, [branch, "name"], "")).out); } finally { await t.close().catch(() => {}); }
            };
            const made = await d.farTree.run({ input: { P, key, branch, repo: tg.repo, serverId: tg.serverId, name: to, look } });
            w = made.id; dir = made.dir;
          }
          row(`worktree on host ${to}: ${dir}`, "");
        } catch (err) { row(`worktree on host ${to}`, err instanceof Error ? err.message : String(err)); }
      }
      const cId = target?.serverId ?? "";
      const onC = async (script: string, args: string[]): Promise<{ code: number | null; out: string }> => {
        try {
          const t = await termOn(cId, dir, w);
          try { return await t.run(script, args, ""); } finally { await t.close().catch(() => {}); }
        } catch (e) { return { code: null, out: e instanceof Error ? e.message : String(e) }; }
      };
      if (target && !bad) {
        const r = await onC('s=$(git status --porcelain) || { echo "git status failed"; exit 1; }; [ -z "$s" ] || { echo "the worktree has changes"; exit 1; }; git ls-remote --exit-code origin HEAD >/dev/null || { echo "git ls-remote origin failed"; exit 1; }', []);
        row(`git on host ${to}: clean worktree, origin answers`, r.code === 0 ? "" : last(r.out));
        // the project's work tools on the new host, each by its own check with TOOL_ACCOUNT set. Its output is never
        // shown (it can hold a token): only the exit code comes back
        for (const t of c.workTools?.[m.p] ?? []) {
          // the check goes first, so an empty account can never move into its place; sh runs it, in termRunOn's 30 s
          const tr = await onC('[ -n "$1" ] || { echo "rc=127"; exit 0; }; TOOL_ACCOUNT="$2" sh -c "$1" </dev/null >/dev/null 2>&1; echo "rc=$?"', [t.check, t.account ?? ""]);
          const rc = tr.code === 0 ? /^rc=(\d+)$/m.exec(tr.out)?.[1] : undefined;
          row(`tool ${t.name}${t.account ? `, account ${t.account}` : ""} on host ${to}: there`, rc === "0" ? "" : rc === undefined ? "missing (the check did not run or gave no answer in 30 s)" : `missing (exit ${rc})`);
        }
      }
      // the logins the lead may run on: Mission never copies one itself (the app does, on the human's click)
      // the config's hosts list names hosts by name, and --host may give a serverId
      const toName = target?.name ?? to;
      for (const p of [...new Set([lead.split("/")[0] ?? "", ...(c.rotation?.accounts ?? []), ...(c.rotation?.fallback ?? []).map((x) => x.split("/")[0] ?? "")])].filter((x) => x !== "")) {
        const l = c.logins?.[p];
        if (!l) note(`login ${p}: not chosen: own`);
        else if (l.use === "share" && (l.hosts ?? []).includes(toName)) note(`login ${p}: share: carry over needs the human's click for ${p} on ${toName}`);
        else note(`login ${p}: own: host ${toName} signs in itself`);
      }
      for (const r of rows) h.say(`preflight ${r}`);
      if (bad || !target) { h.err(`mission: the preflight failed; the lead on host ${from.name} is unchanged and goes on\n`); return 1; }
      d.endOpenMoves.run({ input: { m, word: "migrate" } });
      // ---- the schedules of the old lead (target: its agent) and of the mission (named "m: <slug> ·", as retire pauses
      // them): paused now, so none starts a turn while the move runs; moved to the new lead after its start, else resumed ----
      TB = await P.host?.(old0.serverId).catch(() => undefined);
      if (TB?.plans && TB.setPlan) {
        const all = await TB.plans().catch(() => null);
        if (all === null) { h.err(`mission: the schedules on host ${from.name} cannot be read; the lead there is unchanged and goes on\n`); return 1; }
        const own = scheduleOf(h, c, m);
        for (const s of all.filter((x) => x.status === "active" && (x.target.type === "agent"
          ? x.target.agentId === old0.agentId : x.target.type === "new-agent" && own(x.name, x.target.config.cwd, bDir)))) {
          try { await TB.setPlan(s.id, "pause"); paused.push(s); }
          catch (e) { h.err(`mission: could not pause the schedule ${s.name ?? s.id} on host ${from.name} (${e instanceof Error ? e.message : String(e)}); the lead there is unchanged and goes on\n`); return 1; }
        }
        if (paused.length > 0) h.say(`schedules: paused on host ${from.name}: ${paused.map((s) => s.name ?? s.id).join(", ")}`);
      } else h.say(`schedules: host ${from.name} does not list its schedules here; none is moved`);
      // ---- 2. checkpoint: push m-<slug> on the old host (no other branch), then the new host fetches that exact sha ----
      const pushScript = `b=$(git rev-parse --abbrev-ref HEAD) || { echo "git failed"; exit 1; }; [ "$b" = '${branch}' ] || { echo "the lead works on $b, not ${branch}: a migrate moves a worktree lead"; exit 1; }; s=$(git status --porcelain) || { echo "git status failed"; exit 1; }; [ -z "$s" ] || { echo "uncommitted files: the lead commits them first"; exit 1; }; h=$(git rev-parse HEAD) || exit 1; git push -q origin "HEAD:refs/heads/$b" || { echo "push failed"; exit 1; }; [ "$(git ls-remote origin "refs/heads/$b" | cut -f1)" = "$h" ] || { echo "origin does not have $h"; exit 1; }; echo "pushed $b $h"`;
      const push = await checkOn(from, pushScript, "120");
      const pushed = /^pushed (\S+) ([0-9a-f]{40})$/m.exec(push.out);
      if (push.rc !== 0 || !pushed || pushed[1] !== branch) { h.err(`mission: the push on host ${from.name} did not finish (${last(push.notRun ?? push.out)}); the lead there is unchanged and goes on\n`); return 1; }
      const sha = pushed[2] ?? "";
      // C: that sha, with no commits of its own lost (its branch must be behind or at the sha), and the handoff in it
      const fetched = await onC('git fetch -q origin "+refs/heads/$1:refs/remotes/origin/$1" || { echo "fetch failed"; exit 1; }; [ "$(git rev-parse "origin/$1")" = "$2" ] || { echo "origin/$1 is not $2"; exit 1; }; [ -z "$(git rev-list -1 HEAD --not "$2" --remotes=origin)" ] || { echo "the worktree has commits that $2 and origin have not"; exit 1; }; git cat-file -e "$2:docs/handoff/$3.md" 2>/dev/null || { echo "docs/handoff/$3.md is not in $2: the lead writes it, then migrate again"; exit 1; }; git checkout -q -B "$1" "$2" && git branch -q --set-upstream-to="origin/$1" && echo "at $2"', [branch, sha, m.s]);
      if (fetched.code !== 0) { h.err(`mission: host ${to} cannot go on from ${sha} (${last(fetched.out)}); the lead on host ${from.name} is unchanged and goes on\n`); return 1; }
      h.say(`checkpoint: ${branch} at ${sha} pushed on host ${from.name}, fetched on host ${to}`);
      // ---- 3. cutover. First the old lead again: a message or a schedule can start a turn without the lock ----
      const again = idle(await agentOn(old0));
      const still = again === "" ? await checkOn(old0, `[ "$(git rev-parse HEAD)" = '${sha}' ] || { echo "it has commits after ${sha}"; exit 1; }; s=$(git status --porcelain) || exit 1; [ -z "$s" ] || { echo "it has uncommitted files"; exit 1; }; echo same`, "60") : null;
      if (again !== "" || !still || still.rc !== 0) { h.err(`mission: the lead on host ${from.name} moved on since the push (${again || last(still?.notRun ?? still?.out ?? "")}); it is unchanged and goes on. Migrate again when it is idle\n`); return 1; }
      // one writer: the old token is held (its calls get "moving"), then the new lead starts. A start that fails gives it back
      let n = 0;
      try { n = holdLeads(key); }
      catch (e) { h.err(`mission: the token of the lead on host ${from.name} could not be held (${e instanceof Error ? e.message : String(e)}); it is unchanged and goes on\n`); return 1; }
      cut = true;
      // a ledger line in the rollback must not stop it
      const note2 = (text: string): void => { try { line(text); } catch (e) { h.err(`mission: the ledger line was not written (${e instanceof Error ? e.message : String(e)}): ${text}\n`); } };
      try {
        h.park(key, old0);
        // the paused schedules by id, so a later undo (--finish, another process) resumes only these, never one the human
        // had paused
        line(`migrate: host ${old0.name} -> host ${to} (planned); lead ${old0.agentId} parked, its worktree ${bDir || "(not known)"} on host ${old0.name}; ${branch} at ${sha}${paused.length > 0 ? `; schedules paused: ${paused.map((s) => `${s.name ?? s.id} [${s.id}]`).join(", ")}` : ""}`);
        h.say(`cutover: ${n} token(s) of host ${old0.name} held; the lead ${old0.agentId.slice(0, 7)} is parked`);
        await d.hostStart.run({ input: { m, name: to, moved: { from: old0.name, branch, sha } } });
        started = true;
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        // the rollback. First no other token of the mission (a start that failed after its mint may have left one), then
        // the same old token works again (the lead's MCP header has it, so a new one could not reach it), the lead is
        // not parked, its schedules run again
        await Promise.resolve(h.revokeLeads?.(key)).catch((e: unknown) => h.err(`mission: a token of the failed start may still be there (${e instanceof Error ? e.message : String(e)}): mission retire ${key} ends every token of it\n`));
        let back = 0;
        for (let i = 0; i < 2 && back === 0; i++) { try { back = releaseLeads(key); } catch { back = 0; } }
        if (back > 0) {
          h.unpark(old0.agentId);
          await resumeB();
          note2(`migrate failed; lead on host ${old0.name} resumed (the start on host ${to} failed: ${why}); ${branch} at ${sha} is on origin`);
          h.err(`mission: the start on host ${to} failed (${why}). The lead on host ${old0.name} goes on as before: its token works again, and its schedules run again. Migrate again when host ${to} is fixed\n`);
          return 1;
        }
        // no way back: the held token goes for good (the old host's command removes its file at home's 401), the lead
        // stays parked for retire, and its schedules stay paused, by name
        await dropHeld(key, old0).catch(() => 0);
        const still0 = paused.map((s) => s.name ?? s.id).join(", ");
        paused = [];
        note2(`migrate: the start on host ${to} failed (${why}); lead ${old0.agentId} on host ${old0.name} is parked, with no token${still0 ? `; its schedules stay paused there: ${still0}` : ""}`);
        h.err(`mission: the start on host ${to} failed, and the token of the lead on host ${old0.name} could not be given back. That lead is parked with no token (its tools are gone); the work is on origin ${branch} at ${sha}.${still0 ? ` Its schedules stay paused on host ${old0.name}: ${still0}.` : ""} The mission's claims do not hold until a lead runs again. To go on: mission retire ${key} (it archives that lead and frees the claims), then mission start ${key} --host ${to} or --host ${old0.name}\n`);
        throw err;
      }
      // the paused schedules, made again for the new lead on the new host; one that cannot be stays paused on the old host
      const nw = h.farLeadOf(key);
      if (paused.length > 0) {
        const TC = await P.host?.(target.serverId).catch(() => undefined);
        const moved: string[] = [], left: string[] = [], made: string[] = [];
        for (const s of paused) {
          const tgt = s.target.type === "agent" ? (nw ? { type: "agent" as const, agentId: nw.agentId } : null)
            : bDir !== "" && (s.target.config.cwd === bDir || s.target.config.cwd.startsWith(`${bDir}/`)) ? { type: "new-agent" as const, config: { ...s.target.config, cwd: dir + s.target.config.cwd.slice(bDir.length),
              // an MCP server with a secret in it (the old lead's token, a key) is not copied
              ...(s.target.config.mcpServers && typeof s.target.config.mcpServers === "object" ? { mcpServers: Object.fromEntries(Object.entries(s.target.config.mcpServers).filter(([, v]) => !MCP_SECRET.test(JSON.stringify(v)))) } : {}) } } : null;
          const nm = s.name ?? s.id;
          if (!tgt || !TC?.makePlan) { left.push(nm); continue; }
          // a cap whose runs could not be read: the runs left are not known, so it is not copied
          if (s.maxRuns !== null && s.ran === undefined) { left.push(`${nm} (its runs left are not known)`); continue; }
          // the runs left, not all again
          const maxRuns = s.maxRuns === null ? null : Math.max(1, s.maxRuns - (s.ran ?? 0));
          // the MCP servers left out, by name
          const cut0 = s.target.type === "new-agent" && s.target.config.mcpServers && typeof s.target.config.mcpServers === "object"
            ? Object.entries(s.target.config.mcpServers).filter(([, v]) => MCP_SECRET.test(JSON.stringify(v))).map(([k]) => k) : [];
          try { made.push(await TC.makePlan({ name: s.name, prompt: s.prompt, cadence: s.cadence, target: tgt, maxRuns, expiresAt: s.expiresAt })); moved.push(cut0.length > 0 ? `${nm} (without its MCP servers with a secret: ${cut0.join(", ")})` : nm); }
          catch { left.push(nm); }
        }
        line(`migrate: schedules ${moved.length > 0 ? `made again on host ${to}: ${moved.join(", ")}` : "none made again"}${left.length > 0 ? `; left paused on host ${old0.name}: ${left.join(", ")}` : ""}${made.length > 0 ? ` [made: ${made.join(" ")}]` : ""}`);
        h.say(`schedules: ${moved.length > 0 ? `made again on host ${to} for the new lead: ${moved.join(", ")} (the old ones stay paused on host ${old0.name}: do not resume them)` : "none made again"}${left.length > 0 ? `; left paused on host ${old0.name} (move them by hand): ${left.join(", ")}` : ""}`);
        paused = [];
      }
    } finally {
      // a move that stopped before its cutover: the old lead's schedules run again
      if (!cut) await resumeB();
      await free();
    }
    if (!started || !from) return 1;
    // ---- 4. the old lead goes after the new one's first good turn ----
    const now = h.farLeadOf(key);
    if (!now) throw new Die(`the start on host ${to} left no lead token`);
    const secs = Number(process.env.MISSION_MIGRATE_WAIT_S ?? "1800");
    const wait = Number.isFinite(secs) && secs >= 0 ? secs : 1800;
    if (wait > 0) h.say(`waiting up to ${Math.round(wait / 60)} min for the first turn of ${now.agentId.slice(0, 7)} on host ${to}`);
    const turn = await firstTurn(now, wait * 1000);
    if (!turn) {
      h.err(`mission: the new lead has not ended its first turn yet; the lead on host ${from.name} stays parked, its token held. After that turn: mission migrate ${key} --finish (a good turn lets the old lead go; a bad one moves the mission back)\n`);
      return 0;
    }
    if (!turn.ok && turn.keep) {
      h.err(`mission: the new lead on host ${to} failed a turn (${turn.why}), after it worked there (or on a usage limit); the lead on host ${from.name} stays parked, its token held. Fix it, then: mission migrate ${key} --finish\n`);
      return 1;
    }
    // the old lead goes, or the move goes back, under the mission lock again: no send lands in the middle, and a
    // --finish in another shell did not do it already
    const free2 = await d.lock.run({ input: m });
    try {
      if (h.farLeadOf(key)?.agentId !== now.agentId || !h.heldOf(key).some((x) => x.agentId === from?.agentId)) {
        h.say(`the move of ${key} was finished or undone meanwhile (by mission migrate ${key} --finish?): nothing more to do`);
        return 0;
      }
      return turn.ok ? await archiveOld([from], now) : await undoMove([from], now, "failed its first turn", turn.why);
    } finally {
      await free2();
    }
  },
});

/** worktree <project/slug>: the worktree of a mission whose lead works in the main folder (create's spec T1502, MT7; the
 *  human's yes 12-11). The lead goes on there, its checks, files and workspace too, until it retires (a Paseo agent
 *  cannot change its folder); the ledger notes the worktree as made, not as the mission's, so nothing moves under it.
 *  The next start takes the worktree on m-<slug> with the workspace Paseo made for it, as after a start that stopped. */
export const cmdWorktree = operation({
  label: "cmd.worktree",
  depends: { spacesHere, cfg, host: host.required, paseo: paseo.required, text, split, lock, lfile, append, actor, worktreeMade, keyOf, farOwner, makeTree, git: worktreeGit },
  run: async (d, { input: a, clock }: Operation.Ctx<string[]>): Promise<number> => {
    const h = d.host.get(), m = d.split.run({ input: a[0] }), key = `${m.p}/${m.s}`, branch0 = `m-${m.s}`;
    // any git project of its own may have one now (new-new); the config gives its setup
    const w = d.cfg.worktrees?.[m.p] ?? (m.s !== "reporter" && (await d.git.ownRepo(m.dir)) ? { setup: "" } : undefined);
    if (!w || m.s === "reporter") throw new Die(`${m.p} has no worktrees in the config`);
    if (m.wt) throw new Die(`${key} works in its worktree already: ${m.wt}`);
    if (!h.exists(d.lfile.run({ input: m })) && !h.exists(`${m.dir}/docs/handoff/${m.s}.md`)) throw new Die(`no mission ${key}: it has no ledger and no handoff`);
    const no = await d.git.freshMain(m.dir);
    if (no !== "") throw new Die(no);
    const free = await d.lock.run({ input: m });
    try {
      await d.git.run(m.dir, ["worktree", "prune"]);
      const all = ((await d.git.run(m.dir, ["worktree", "list", "--porcelain"])) ?? "").split("\n\n")
        .map((b) => ({ dir: /^worktree (.+)$/m.exec(b)?.[1] ?? "", branch: /^branch refs\/heads\/(.+)$/m.exec(b)?.[1] ?? "" })).slice(1).filter((x) => x.dir !== "");
      const made = d.worktreeMade.run({ input: m }), P = await d.paseo.get().open();
      const known = all.find((x) => x.branch === branch0 && h.exists(x.dir)) ?? (made !== "" ? all.find((x) => x.dir === made && h.exists(x.dir)) : undefined);
      const every = await P.workspaces("all");
      const tags = known ? (await d.spacesHere.run({ input: { P, W: every } })).filter((y) => !farSpace(y) && y.dir === known.dir).map((y) => d.keyOf.run({ input: y.metadata.mission })) : [], tag = tags.find((x) => x !== "" && x !== key);
      if (known && tag !== undefined) throw new Die(`the worktree ${known.dir} on ${known.branch} has the workspace of ${tag}. Retire that, or move the worktree, then start again.`);
      const far = known ? d.farOwner.run({ input: { m, dir: known.dir, every } }) : null;
      if (known && far !== null) throw new Die(notOurs({ branch: known.branch, dir: known.dir, repo: m.dir, host: far, key }));
      let dir = known?.dir ?? "", how = " (there already)";
      if (!known) ({ dir, how } = await d.makeTree.run({ input: { P, m, key } }));
      const branch = ((await d.git.run(dir, ["rev-parse", "--abbrev-ref", "HEAD"])) ?? "").trim() || branch0;
      if (!known) d.append.run({ input: { file: d.lfile.run({ input: m }), line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), stream: "-", kind: "step", text: `worktree made: ${dir} on ${branch}; the next lead starts there` } } });
      h.err(`Made worktree ${dir} on ${branch}${how}\n`);
      if (w.setup !== "") {
        const s = await h.check(dir, w.setup, d.cfg.checkTimeoutRun);
        h.err(`Setup (${w.setup}): ${s.rc === 0 ? "ok" : `failed, rc ${s.rc}: ${s.out.trim().split("\n").pop() ?? ""}`}\n`);
      }
      h.say(`Next for the lead of ${key}: commit your own files there, write the handoff, ship what is ready. Then: mission retire ${key}, and mission start ${key} starts a new lead in the worktree.`);
      return 0;
    } finally { await free(); }
  },
});

/** What a long run's lead reads first, before the page. */
const LONG_WORDS = "Long run. Repeat until stopped.\n";

/** new <project/slug> "<goal>" [--main] [--long] [--host <name>] [--first-doer v1 [--doer-model <provider/model>]
 *  [--doer-effort <effort>] [--doer-mode <mode>]]: a mission with no handoff file yet. It works in a worktree of its own in
 *  any git project with origin/main (the setup from the config, or none), unless --main or the config sets the project
 *  to false: then in the project folder, and the ledger says so, so a later start keeps it there. --long: a long run, it
 *  goes on round after round; the ledger says so, and its lead's first words ask for its rounds, not Done when. A
 *  mission that has a ledger (a lead before) stays where it is: as its ledger says, or as the config says for one from
 *  before new-new (new-new). */
export const cmdNew = operation({
  label: "cmd.new",
  depends: { cfg, host: host.required, text, split, lock, taken, firstAsk, spawnLead, placedLaunch, newPrompt, nextGen, worktree, lfile, append, actor, checkoutOf, git: worktreeGit, placeHost, readyGate, startFresh, first, gate, hostNote },
  run: async (d, { input: a, clock }: Operation.Ctx<string[]>): Promise<number> => {
    let m = d.split.run({ input: a[0] });
    const { rest: args, ask, no } = firstDoerAsk(a.slice(1), m.s, d.cfg.doerModes ?? DOER_MODES);
    if (no !== "") throw new Die(no);
    if (ask !== null) {
      d.gate.run({ input: { m, a: { cmd: "new", flags: ["--first-doer"] } } });
      if ((await d.host.get().controllerVersion?.()) !== 1) throw new Die(noController);
    }
    const idx = args.indexOf("--host");
    const given = idx < 0 ? null : args.splice(idx, 2)[1];
    let target = given ?? "here";
    if (given !== null && (!given || given.startsWith("-"))) throw new Die("give the host after --host");
    const flags: string[] = args.filter((x) => x === "--main" || x === "--long" || x === "--anyway"), rest = args.filter((x) => !flags.includes(x));
    const main = flags.includes("--main"), long = flags.includes("--long"), odd = rest.find((x) => x.startsWith("--"));
    if (flags.includes("--anyway")) d.gate.run({ input: { m, a: { cmd: "new", flags: ["--anyway"] } } });
    const free = await d.lock.run({ input: m });
    try {
      if (await d.taken.run({ input: { m, me: "" } })) return 1;
      if (odd !== undefined) throw new Die(`unknown flag: ${odd} (new takes --main, --long, --host and --anyway)`);
      if (!rest[0]) throw new Die("give the goal");
      // a ledger that names another host: new starts nowhere by itself, and nothing is written for the mission. With no links to
      // other hosts its host stands; with them the human says where. --main, a main-folder project and the reporter stay here
      // whatever it names: their folder is the clone here
      const noted = given === null ? d.hostNote.run({ input: m }) : null, pin = noted?.noted ? noted.name : "";
      if (pin !== "" && !d.host.get().hostLead) throw new Die(notFromHere(m, pin));
      if (pin !== "" && !main && !(d.cfg.mainOnly ?? []).includes(m.p) && m.s !== "reporter") throw new Die(sayWhere(m, pin));
      // f-place: a new mission with no --host goes to the least-loaded host; one with a ledger stays where it is
      // --main, a project that works in its main folder, and the reporter stay home: their folder is the clone here
      if (given !== null && target !== "here") await d.readyGate.run({ input: { m, name: target, anyway: flags.includes("--anyway") } });
      const fresh = given === null && !main && !(d.cfg.mainOnly ?? []).includes(m.p) && (await d.startFresh.run({ input: { m, isNew: true } }));
      const place = fresh ? await d.placeHost.run({ input: { m, pin: null, fresh } }) : null;
      if (place?.picked && place.name !== "") target = place.name;
      // the daemon's first word, before a thing is written
      const asked = target === "here" ? await d.firstAsk.run({ input: m }) : undefined;
      // one owner of the first doer's launch, on disk before the lead: the controller when the human asked for it here,
      // else whoever starts one by hand, so an older request whose lead is gone is taken back
      const doer = d.first.run({ input: m }), at0 = d.text.iso(clock.currentTimeMillis());
      if (ask !== null) doer.ask(rest[0], ask, at0); else doer.cancel(at0);
      let led = false;
      const placed = (x: Placed): void => {
        led = true;
        // the controller finds the lead by itself too: a write that fails here costs the new lead nothing
        try { if (ask !== null) doer.placed(x); } catch (e) { d.host.get().err(`mission: where the lead is was not written for the first doer: ${e instanceof Error ? e.message : String(e)}\n`); }
      };
      try {
      if (target !== "here") {
        const useMain = main || (d.cfg.mainOnly ?? []).includes(m.p);
        const far = await d.placedLaunch.run({ input: { m, name: target, fresh: { goal: rest[0], long, main: useMain }, picked: !!place?.picked, placed } });
        if (far !== null) return far;
        target = "here";
      }
      const h = d.host.get(), file = d.lfile.run({ input: m }), w = d.cfg.worktrees?.[m.p] ?? null, at = h.exists(file) ? d.checkoutOf.run({ input: m }) : null;
      if (at === "worktree" && main) throw new Die(`${m.p}/${m.s} works in a worktree, its ledger says; --main does not move it`);
      // folder: the project folder with no line, as before; main: the project folder, and the ledger says so
      const can = w !== null || (at === null && (await d.git.ownRepo(m.dir)));
      const where = m.s === "reporter" || m.wt || at === "main" ? "folder" : at === "worktree" ? "worktree"
        : !can ? "folder" : main || (d.cfg.mainOnly ?? []).includes(m.p) ? "main" : "worktree";
      if (where === "main") {
        d.append.run({ input: { file, line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), stream: "-", kind: "step", text: "checkout: main" } } });
        h.err(`Works in the main checkout: ${m.dir}\n`);
      }
      if (where === "worktree") m = await d.worktree.run({ input: at === "worktree" ? m : { ...m, given: w ?? { setup: "" } } });
      if (long && !(h.read(file) ?? "").includes('"text":"run: long"')) d.append.run({ input: { file, line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), stream: "-", kind: "step", text: "run: long" } } });
      const { gen, prev } = await d.nextGen.run({ input: m });
      const prompt = d.newPrompt.run({ input: { m, goal: rest[0], long } });
      await d.spawnLead.run({ input: { m, gen, prev, prompt, placed, asked } });
      // home as the least loaded, once its lead is there: the note keeps the next start here too
      if (place?.picked) d.append.run({ input: { file, line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), stream: "-", kind: "step", text: "host: here" } } });
      return 0;
      } catch (err) {
        // a lead that surely is not there takes its request along; one that may be there keeps it, with its one owner
        const h = d.host.get(), key = `${m.p}/${m.s}`, maybe = led || homeLaunch(h.launchStore, d.cfg.ledgerDir, m).pending()
          || !!h.farLeadOf?.(key) || !!h.parkedOf?.(key).length || !!h.heldOf?.(key).length;
        if (ask !== null && !maybe) doer.cancel(at0);
        throw err;
      }
    } finally { await free(); }
  },
});

/** send <project/slug> "<text>" [--ask] [--fyi|--now]. --now: a note worth its receiver's turn now (it unblocks a leg, or
 *  stops harm); --fyi: the same as a plain note, kept for old callers. With mediator on, a plain note waits for its lead's
 *  next turn (quiet-mail, the human 12-23); off, every send goes at once. Text that is only an ack is refused. */
export const cmdSend = operation({
  label: "cmd.send",
  depends: { cfg, caller, host: host.required, paseo: paseo.required, text, split, leadOf, agentRecords, callerMission, whoCalls, append, actor, lfile, readLines, mailOf, mailBlock, ackOnly, mailWay, ids, savedMoves },
  run: async (d, { input: a, clock }: Operation.Ctx<string[]>): Promise<void> => {
    const t = d.text, h = d.host.get(), agentId = d.caller.agentId, target = d.split.run({ input: a[0] });
    let own = false, fyi = false, now = false; const rest: string[] = [];
    for (const x of a.slice(1)) { if (x === "--ask") own = true; else if (x === "--fyi") fyi = true; else if (x === "--now") now = true; else rest.push(x); }
    const txt = rest[0];
    if (!txt) throw new Die("give the text");
    const size = new TextEncoder().encode(txt).length;
    if (size > SEND_MAX) throw new Die(`the text is ${Math.ceil(size / 1024)} KB; a send takes ${SEND_MAX / 1024} KB at most. Put the rest in a commit (pushed) or a file the receiver can read, and send its sha or path`);
    if (fyi && now) throw new Die("give --fyi or --now, not both");
    const remote = d.caller.remote;
    const records = agentId && !remote ? d.agentRecords.run({ input: { id: agentId, exact: true } }) : [];
    const refuse = (message: string): never => { throw new Die(message); };
    if (d.caller.farDoer) throw new Die(noMail);
    // A helper on a Doer line is also a doer. Resolve its own checkout, even for a send to a different project.
    if (records.length === 1 && t.get(records[0]?.labels, "role") !== "lead") {
      const key = d.callerMission.run();
      if (/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/.test(key)) {
        const source = d.split.run({ input: key });
        if (d.whoCalls.run({ input: source }).role === "doer") throw new Die(noMail);
      }
    }
    const me = await leadSource(records, remote?.mission, agentId, async () => (await d.paseo.get().open()).agents("all"), refuse);
    const note = coordination(me, target, txt, { own, fyi, now, remote: !!remote });
    const m = note ? d.split.run({ input: `${target.p}/reporter` }) : target;
    // a start or a migrate of the receiver holds its mission lock: a message then could start a turn of a lead that is
    // moving. It waits for the lock a little; past that, nothing is sent (the human's 12-22 ask: no send in a migrate)
    const ldir = `${d.cfg.ledgerDir}/${m.p}`;
    h.mkdir(ldir);
    // 20 s; MISSION_SEND_LOCK_S for a test
    const waitS = Number(process.env.MISSION_SEND_LOCK_S ?? "20");
    const unlock = await h.flock(`${ldir}/.${m.s}.lock`, Number.isFinite(waitS) && waitS > 0 ? waitS : 20, true);
    if (unlock === "busy") throw new Die(`${m.p}/${m.s} is being started or moved now: nothing was sent. Send it again in a minute`);
    try {
      let msg = note ?? txt;
      // this daemon does not know an agent of another host, so the message says whose it is
      if (!note && remote) {
        msg = `(from the lead of ${me}, on another host) ${txt}`;
      }
      // Paseo's timeline keeps no sender: a lead here says whose it is too, as a far lead does (mission-mediator, design 7)
      else if (!note && me !== "" && !me.endsWith("/reporter")) msg = `(from the lead of ${me}) ${txt}`;
      // only the human at a shell joins the running turn (steer); an agent's, a far lead's and a sender's message waits
      // for its end (queue: server/daemon-port.ts)
      const human = !remote && !agentId && !d.caller.sender;
      // no acks between missions (the human, 12-23: "strictly prohibit no ack"); the human's word and the reporter's notes
      // always go
      if (!human && !me.endsWith("/reporter") && d.ackOnly.run({ input: txt })) throw new Die("that text is only an ack, and missions send no acks: send a fact, a sha, a path or a question, or nothing");
      // the receiver after the refusal: an ack costs no read of Paseo
      const P = await d.paseo.get().open();
      const roster = !note && (me.endsWith("/reporter") || m.s === "reporter") ? await P.agents("all") : null;
      if (roster && me.endsWith("/reporter")) verifyReporter(records, roster, agentId, me.slice(0, -"/reporter".length), refuse);
      const to = note
        ? await verifiedManager(m.p, () => P.agents("all"), id => d.agentRecords.run({ input: { id, exact: true } }), refuse)
        : roster ? projectOwner(roster, m, refuse) : await d.leadOf.run({ input: m });
      if (!to) throw new Die(`no lead for ${m.p}/${m.s}`);
      if (me.endsWith("/reporter")) {
        const mp = me.slice(0, -"/reporter".length);
        if (mp !== m.p && m.s !== "reporter") throw new Die(`you are the reporter of ${mp}. For ${m.p}, send to its reporter: mission send ${m.p}/reporter "..."`);
        msg = reporterMessage(mp, txt, own, d.cfg.mediator === "on");
      }
      // the config word mediator (docs/missions/mission-mediator.md): shadow and on keep each message in the receiver's
      // ledger before it goes, and its delivery after. cls: the human's word, --now and the reporter's notes go at once; the
      // rest (fold, and fyi, kept for old callers) waits for its lead's next turn (quiet-mail). on holds them;
      // shadow sends them at once too, and its lines are never sent again
      const mode = d.cfg.mediator ?? "off", shadow = mode === "shadow", keep = shadow || mode === "on", file = d.lfile.run({ input: m }), id = keep ? d.ids.next() : "";
      const word = human || (me.endsWith("/reporter") && !own), cls = word ? "human" : now || (note && !fyi) || me.endsWith("/reporter") ? "now" : fyi ? "fyi" : "fold";
      const from = me !== "" ? me : d.caller.sender ? d.caller.sender : agentId ? d.actor.run() : "human";
      // a word from a shell with no terminal (a script, a pipe) goes as the human's (roles.md: the human is a real terminal)
      const at = clock.currentTimeMillis(), line = { t: t.iso(at), by: d.actor.run(), kind: "msg", id, from, cls, text: note ?? txt, ...(shadow ? { shadow: true } : {}), ...(human && d.caller.tty !== true ? { notty: true } : {}) };
      if (mode === "on" && (cls === "fold" || cls === "fyi")) {
        // how it reaches the lead, asked before the note is written. Only an account with a name of its own needs the daemon for it, and a
        // daemon that stands does not hold the lock for these words
        const key = `${m.p}/${m.s}`;
        let way = d.mailWay.run({ input: { key, id: to } }), timer: ReturnType<typeof setTimeout> | undefined;
        if (way === "profile" && P.providerBases) {
          const bases = await Promise.race([P.providerBases().catch(() => undefined), new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), 2000); })]).finally(() => clearTimeout(timer));
          if (bases) way = d.mailWay.run({ input: { key, id: to, bases } });
        }
        // held: the note is only in the ledger, so a line that cannot be written fails the send (nothing is lost unsaid)
        try { d.append.run({ input: { file, line } }); }
        catch (e) { throw new Die(`the note to ${m.p}/${m.s} is not held (${e instanceof Error ? e.message : String(e)}): nothing was sent. Send it again, or with --now`); }
        // it never starts a turn and never breaks into one. A lead with the prompt hook gets it with its next turn (server/mediator.ts
        // mailForTurn); any other with a message that goes at once, below
        h.say(t.table(TABLES.SEND, { agentId: to, status: "held", message: way === "far" ? "waits until a --now message or the reporter's word takes it along"
          : way === "none" ? `waits until a --now message takes it along or the lead runs mission inbox ${key}` : `waits for the lead's next turn: mission inbox ${key}` }));
        return;
      }
      if (keep) {
        // a line that cannot be written stops no message that goes at once (codex 12-17)
        try { d.append.run({ input: { file, line } }); }
        catch (e) { h.err(`mission: ${mode}: the msg line of ${m.p}/${m.s} is not written (${e instanceof Error ? e.message : String(e)}); the message goes on\n`); }
      }
      // with mediator on, the held notes go with this one, which starts its lead's next turn or waits for it (quiet-mail).
      // Not with the human's steer: it joins a running turn, and they wait for the next (codex round 1). They are taken
      // under the mail lock of the ledger, as the prompt hook and the kill switch's flush take them, so one of the three
      // takes a note, once (server/mediator.ts mailLock). A lock another holds, or a ledger that does not read, holds back
      // only the held notes, never this message (codex round 1)
      let along: Note[] = [], free: (() => Promise<void>) | null = null;
      if (mode === "on" && !human) {
        try {
          const got = await h.flock(`${file}.mail.lock`, 5);
          if (got !== "busy") free = got;
          // nor while a person moves this lead (server/move-holds.ts): they wait until that is over
          if (free && !d.savedMoves.run().some((s) => s.part === "lead" && s.mission === `${m.p}/${m.s}` && holds(s, at))) { along = d.mailOf.run({ input: d.readLines.run({ input: file }) }).pending.filter((x) => x.cls === "fold" || x.cls === "fyi"); }
        }
        catch (e) { h.err(`mission: on: the held notes of ${m.p}/${m.s} do not go with it (${e instanceof Error ? e.message : String(e)}); they wait\n`); }
      }
      let r: Awaited<ReturnType<typeof P.send>>;
      try {
        const body = along.length > 0 ? `${msg}\n\n${d.mailBlock.run({ input: { members: along, now: at, to: `${m.p}/${m.s}` } })}` : msg;
        r = await P.send(to, body, { steer: human, from: agentId, ...(remote ? { fromHost: remote.host } : {}) });
        if (me.endsWith("/reporter")) {
          try {
            d.append.run({ input: { file: `${d.cfg.ledgerDir}/${me}.jsonl`, line: { t: t.iso(clock.currentTimeMillis()), by: d.actor.run(), kind: "sent", to: `${m.p}/${m.s}`, text: txt, ...(own ? { ask: true } : {}) } } });
          } catch { h.err("mission: message sent but the reporter ledger could not record it\n"); }
        }
        // Paseo took it (a failed send threw: no delivered line, and the msg line waits in mission inbox)
        if (keep) {
          try {
            const done = t.iso(clock.currentTimeMillis()), paseoId = r.messageId ? { paseo: r.messageId } : {};
            d.append.run({ input: { file, line: { t: done, by: d.actor.run(), kind: "delivered", id, ...(along.length > 0 ? { carried: along.map((x) => x.id) } : {}), ...paseoId } } });
            for (const x of along) d.append.run({ input: { file, line: { t: done, by: d.actor.run(), kind: "delivered", id: x.id, with: id, ...paseoId } } });
          }
          catch (e) { h.err(`mission: ${mode}: the delivered line of ${m.p}/${m.s} is not written (${e instanceof Error ? e.message : String(e)}); the message went\n`); }
        }
      } finally { await free?.(); }
      // Paseo 0.21 says "queued" for every queued message, to an idle agent too (its guidance says "is idle": it starts a
      // turn now): that one is sent, as the bash CLI said
      const waits = r.deliveryStatus === "queued" && !/\bis idle\b/.test(r.guidance ?? "");
      h.say(t.table(TABLES.SEND, { agentId: to, status: waits ? "queued" : "sent",
        message: note ? `Coordination queued for ${m.p}/reporter about ${target.p}/${target.s}` : !waits ? "Message sent, not waiting for completion" : r.guidance ?? "Message queued for delivery after the current turn ends" }));
    } finally { await unlock(); }
  },
});

/** The files the leads of a mission edited (Edit/Write only; Bash and REPL edits are not seen) and that are still
 *  uncommitted, in the order of git status. */
export const dirtyOf = operation({
  label: "lead.dirtyOf",
  depends: { cfg, host: host.required, text, lfile, hasData, readLedger, agentRecords },
  run: (d, { input }: Operation.Ctx<{ m: Mission; ids: string[] }>): string[] => {
    const { m, ids } = input, t = d.text, h = d.host.get(), f = d.lfile.run({ input: m });
    if (m.dir === "" || !h.exists(`${m.dir}/.git`) || !d.hasData.run({ input: f })) return [];
    // a lead on another host (paseo-<id7>@<host>) has no agent file here, and its edits are in its own checkout
    const bys = [...new Set(d.readLedger.run({ input: f }).map((l) => (typeof l.by === "string" && l.by.startsWith("paseo-") && !l.by.includes("@") ? l.by.slice(6) : "")).filter((x) => x !== ""))].sort();
    const ed: string[] = [], root = `${d.cfg.claudeHome}/projects`, told = new Set<string>();
    for (const id of [...ids, ...bys]) {
      const recs = d.agentRecords.run({ input: { id, exact: false } });
      // a lead with no agent record here (it ran on the home before a move, or its record is gone): its edits cannot be
      // read here, so retire names it and runs on (the bash CLI ended with exit 1 and no word; the human's yes 12-16)
      if (recs.length === 0) {
        if (!told.has(id.slice(0, 7))) h.err(`mission: lead ${id.slice(0, 7)} has no agent record here (a lead of another home?): the files it edited are not listed\n`);
        told.add(id.slice(0, 7));
        continue;
      }
      const st = t.get(t.get(recs[0], "persistence"), "sessionId");
      if (st == null || st === false || st === "") continue;
      for (const dn of [...(h.list(root) ?? [])].sort(t.collate)) {
        const w = `${root}/${dn}/${t.S(st)}.jsonl`;
        if (!h.exists(w)) continue;
        for (const hit of (h.read(w) ?? "").matchAll(/"(file_path|notebook_path)":"[^"]+"/g)) ed.push(hit[0].split('"')[3] ?? "");
      }
    }
    const want = new Set(ed.filter((x) => x.startsWith(m.dir + "/")).map((x) => x.slice(m.dir.length + 1)));
    if (want.size === 0) return [];
    return h.git(m.dir, ["status", "--porcelain"]).split("\n").filter((l) => l !== "").map((l) => l.slice(3).replace(/.* -> /, "")).filter((x) => want.has(x));
  },
});

/** Frees a lead launch that nobody can speak for, on the human's word (shared/home-launch.ts release). Under the lock. */
export const releaseLaunch = operation({
  label: "lead.releaseLaunch",
  depends: { cfg, host: host.required, paseo: paseo.required, text, lfile, append, actor },
  run: async (d, { input: m, clock }: Operation.Ctx<Mission>): Promise<void> => {
    const h = d.host.get(), now = clock.currentTimeMillis(), r = await homeLaunch(h.launchStore, d.cfg.ledgerDir, m).release(await d.paseo.get().open(), now);
    if (r.no !== "") throw new Die(r.no);
    if (r.note !== "") d.append.run({ input: { file: d.lfile.run({ input: m }), line: { t: d.text.iso(now), by: d.actor.run(), stream: "-", kind: "step", text: r.note } } });
    h.say(r.said);
  },
});

/** lead release <project/slug> --accept-late-risk: the human gives up a lead launch at home that stays unknown. */
export const cmdLead = operation({
  label: "cmd.lead",
  depends: { split, gate, lock, releaseLaunch },
  run: async (d, { input: a }: Operation.Ctx<string[]>): Promise<void> => {
    const { key, no } = releaseArgs(a);
    if (no !== "") throw new Die(no);
    const m = d.split.run({ input: key });
    d.gate.run({ input: { m, a: { cmd: "lead", state: "release" } } });
    const free = await d.lock.run({ input: m });
    try { await d.releaseLaunch.run({ input: m }); } finally { await free(); }
  },
});

/** What a retire writes: its claims freed, each open stream parked, the retired line. Both locks, and the ledger read
 *  under them: a claim, an open or a log that ran beside the retire is in it. No other command takes both. */
const endLedger = operation({
  label: "lead.endLedger",
  depends: { text, holdClaims, holdLedger, lfile, hasData, readLedger, activeClaims, lstate, append, actor },
  run: async (d, { input: { m, now, dirty } }: Operation.Ctx<{ m: Mission; now: string; dirty: string[] }>): Promise<{ n: number; held: string }> => {
    const t = d.text, f = d.lfile.run({ input: m }), by = d.actor.run(), freeClaims = await d.holdClaims.run({ input: m.p });
    try {
      const free = await d.holdLedger.run({ input: m });
      try {
        const paths = d.hasData.run({ input: f }) ? d.activeClaims.run({ input: d.readLedger.run({ input: f }) }) ?? [] : [], held = paths.join(" ");
        if (held !== "") d.append.run({ input: { file: f, line: { t: now, by, kind: "free", files: paths } } });
        let n = 0;
        for (const x of d.lstate.run({ input: d.readLedger.run({ input: f }) }).filter((x) => x.open)) {
          const [st = "", last = ""] = t.tsvRead([x.stream, t.cps(t.S(x.last).replace(/[\t\n]/g, " ")).slice(0, 160).join("")], 2);
          if (st === "") continue;
          n++;
          d.append.run({ input: { file: f, line: { t: now, by, stream: st, kind: "step", text: `parked at retire. Last: ${last}` } } });
        }
        const files = dirty.length > 0 ? `${dirty.length} (${dirty.slice(0, 15).map((x) => x + " ").join("")})` : "none";
        d.append.run({ input: { file: f, line: { t: now, by, stream: "-", kind: "step", text: `retired: ${n} open streams parked; claims freed: ${held || "none"}; uncommitted files its leads edited: ${files}. Start again: mission start ${m.p}/${m.s}` } } });
        return { n, held };
      } finally { await free(); }
    } finally { await freeClaims(); }
  },
});

/** retire <project/slug> [--accept-late-risk]: the mission is done or parked. The flag gives up a lead launch that stays unknown. Its claims end; its open streams stay open, marked parked, for its next lead. */
export const cmdRetire = operation({
  label: "cmd.retire",
  depends: { cfg, retireLock, releaseLaunch, host: host.required, paseo: paseo.required, text, split, gate, leadsOf, dirtyOf, lfile, hasData, readLedger, endLedger, append, actor, spacesHere, wsFind, missionPage, agentIndex, unlanded, git: worktreeGit, endOwned, pageText, agentRecords, doersToRetire, first, endOpenMoves },
  run: async (d, { input: a, clock }: Operation.Ctx<string[]>): Promise<void> => {
    const t = d.text, h = d.host.get(), k = a[0] ?? "", p0 = k.split("/")[0] ?? "";
    // a ledger with no checkout (all/reporter)
    let m: Mission;
    if (k.includes("/") && !d.cfg.projects[p0] && h.exists(`${d.cfg.ledgerDir}/${p0}`)) m = { p: p0, s: k.slice(p0.length + 1), dir: "", hd: "" };
    else { if (a[0] === undefined) throw new Die("give <project>/<slug>"); m = d.split.run({ input: a[0] }); }
    // the human's (roles-build.3): a lead leaves it to the human
    d.gate.run({ input: { m, a: { cmd: "retire" } } });
    // always under the lock, taken before Paseo is read: no start, move or launch of the mission runs beside this. A first
    // doer that is still asked for ends with its lead, and its record is written only under the lock; a lead launch that
    // nobody can speak for is settled there too
    const asked = d.first.run({ input: m }), launch = homeLaunch(h.launchStore, d.cfg.ledgerDir, m);
    const book = (hand: "doer" | "reviewer") => crewBook(h.launchStore, d.cfg.ledgerDir, m, (line) => { throw new Die(line); }, hand);
    const doers = book("doer"), crews = [doers, book("reviewer")], free = await d.retireLock.run({ input: m });
    try {
    const now = t.iso(clock.currentTimeMillis()), P = await d.paseo.get().open();
    const key = `${m.p}/${m.s}`, far = h.farLeadOf?.(key) ?? null, helds = h.heldOf?.(key) ?? [], held1 = helds[0];
    const current = [...(far ? [far] : []), ...helds];
    const crewAt = (sid: string): string[] => crews.flatMap((book) => {
      const places = book.look();
      return typeof places === "string" ? [] : places.filter((one) => one.serverId === sid).map((one) => one.agentId);
    });
    // A home mirror can hide a running lead on the second socket. Check the daemon's identity
    // before even settling a pending launch, regardless of the flag.
    const missing = new Set<string>();
    for (const x of [...current, ...h.parkedOf?.(key) ?? []]) {
      if (!h.missedHost?.(x.serverId)) continue;
      if (P.connected ? await P.connected(x.serverId) : await P.serverId?.() === x.serverId)
        throw new Die(`a connected daemon identifies itself as host ${x.name}. Nothing was retired.`);
      if (a.includes(RISK)) for (const id of [x.agentId, ...x.crew ?? [], ...crewAt(x.serverId)]) missing.add(id);
    }
    // before the leads are read, and before an archive makes one invisible: a late registration may be in that list
    const at = await launch.settle(P);
    if (at !== "free") {
      if (!a.includes(RISK)) throw new Die(launch.refusal(at, true));
      await d.releaseLaunch.run({ input: m });
    }
    const listed = await d.leadsOf.run({ input: m });
    for (const l of listed) if (l.status === "running") throw new Die(`lead ${l.id.slice(0, 7)} is running. Let it end its turn, or stop it: paseo stop ${l.id.slice(0, 7)}. Then retire.`);
    d.endOpenMoves.run({ input: { m, word: "retire" } });
    const ids = listed.filter((l) => !missing.has(l.id)).map((l) => l.id);
    // a lead on another host is parked first, then its token goes, before anything that can fail. So a half retire leaves
    // no lead that counts as live here and holds its claims for good, and none that a start does not know: start refuses
    // while one is parked, and only its archive, or a list of its host without it, lets it go. The same for a lead whose
    // token a migrate held and never gave back (stopped in its cutover): that token ends too, with its file on that host
    for (const x of current) h.park?.(key, x);
    if (far !== null) await h.revokeLeads?.(`${m.p}/${m.s}`);
    if (held1) await h.dropHeld?.(`${m.p}/${m.s}`, held1);
    // these, and the ones a retire before could not archive (their host did not answer): this one tries again
    const aways = h.parkedOf?.(`${m.p}/${m.s}`) ?? [];
    const f = d.lfile.run({ input: m }), by = d.actor.run();
    // a retire run again after an archive failed half way: paseo ls no longer lists the leads it archived, but their
    // edits are this generation's too. Add every lead record of the mission made after the last retired line (one
    // with no createdAt too: better a file listed once more than a file lost) (Fable 12-08).
    const lastRet = d.hasData.run({ input: f }) ? Date.parse(t.S(t.last(d.readLedger.run({ input: f }).filter((l) => l.kind === "step" && l.stream === "-" && t.S(l.text).startsWith("retired: ")))?.t ?? "")) : Number.NaN;
    const gone = d.agentIndex.run().filter((x) => !x.bad && x.project === m.p && x.mission === m.s && (x.role === "lead" || x.role === "retired") && x.id7 !== ""
      && !ids.some((i) => i.startsWith(x.id7)) && (Number.isNaN(lastRet) || Number.isNaN(Date.parse(x.created)) || Date.parse(x.created) > lastRet)).map((x) => x.id7);
    // a lead on another host has no agent record here, and its edits are in its own checkout there
    const dirty = d.dirtyOf.run({ input: { m, ids: [...ids.filter((i) => !aways.some((x) => x.agentId === i)), ...new Set(gone)] } });
    const own = scheduleOf(h, d.cfg, m);
    for (const s of await P.schedules()) {
      if (s.status === "completed") continue;
      const dir = s.serverId ? listed.find(l => aways.some(x => x.serverId === s.serverId && x.agentId === l.id))?.cwd : m.dir;
      if (s.agentId ? ids.includes(s.agentId) : own(s.name, s.cwd, dir ?? "")) h.say(t.table(TABLES.SCHEDULE, { ...await P.pauseSchedule(s.id, s.agentId) }));
    }
    for (const id of ids) {
      let at = "";
      try { at = await P.archiveAgent(id); } catch (err) {
        h.err(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
        // the lead on another host: its token is taken back already; Mission keeps it, so a retire run again sees it
        const away = aways.find((x) => x.agentId === id);
        if (away) throw new Die(`could not archive the lead on host ${away.name} (${id.slice(0, 7)}). Its token is taken back, so it reaches no ledger here. Mission keeps it: run retire again to archive it (start refuses until then).`);
        throw new Die(`could not archive lead ${id.slice(0, 7)}`);
      }
      h.say(t.table(TABLES.ARCHIVE, { agentId: id, status: "archived", archivedAt: at }));
      // from here on, whatever stops this retire, only its doers may still run on that host: start, who and retire say so
      const away = aways.find((x) => x.agentId === id);
      if (away) h.park?.(`${m.p}/${m.s}`, { ...away, archived: t.iso(clock.currentTimeMillis()) });
      try { await P.updateAgent(id, { labels: { role: "retired" } }); } catch (err) { if (!(err instanceof PaseoFail)) throw err; h.err(`Error: ${err.message}\n`); }
    }
    // the doer goes with its lead (the pair, mission/mediator-2): Paseo's archive ends its turn, as a lead's
    // background doers too (view all), and the one the page names (pair.ts doersToRetire)
    const ofMission = (pid: string): boolean => { const l = t.get(d.agentRecords.run({ input: { id: pid, exact: true } })[0] ?? null, "labels"); return t.S(t.get(l, "project")) === m.p && t.S(t.get(l, "mission")) === m.s; };
    // the crew of a lead on a host runs on that host. The joined list leaves out a host whose read failed, and does not say
    // so: each such host is asked by itself too, beside that list. Only its own list says that its doers were looked for
    const answered = new Set<string>();
    const looks = new Map<string, { B: PaseoPort; list: PortAgent[]; at: number }>();
    const [joined] = await Promise.all([P.agents("all"), ...[...new Set(aways.map((x) => x.serverId))].map(async (sid) => {
      const B = await P.host?.(sid).catch(() => null) ?? null, at = clock.currentTimeMillis(), list = await B?.agents("all").catch(() => null) ?? null;
      if (B) answered.add(sid);
      if (B && list) looks.set(sid, { B, list, at });
    })]);
    const A = joined.filter((x) => !missing.has(x.id) && !missing.has(x.labels["paseo.parent-agent-id"] ?? "")), on = new Map<string, PaseoPort>(joined.map((x) => [x.id, P]));
    for (const { B, list } of looks.values()) for (const x of list) if (!on.has(x.id)) { A.push(x); on.set(x.id, B); }
    const went: string[] = [];
    const places = doers.look(), facts = await retireFacts(P, h.launchStore, path => h.list(path), d.cfg.ledgerDir, key, places);
    const retiring = d.doersToRetire.run({ input: { A, m, facts, places, page: d.pageText.run({ input: m }), leads: [...new Set([...ids, ...aways.map((y) => y.agentId)])], ours: ofMission } });
    for (const line of retiring.running) h.say(line);
    for (const x of retiring.archive) {
      let at = "";
      try { at = await (on.get(x.id) ?? P).archiveAgent(x.id); } catch (err) {
        h.err(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
        // on the host of a lead that is kept: the retire that comes after a hand there ends it
        const away = aways.find((y) => looks.get(y.serverId)?.list.some((z) => z.id === x.id));
        throw new Die(`could not archive doer ${x.id.slice(0, 7)}${away ? ` on host ${away.name}. Archive it there, then retire again: mission retire ${m.p}/${m.s} (start refuses until then)` : ""}`);
      }
      h.say(t.table(TABLES.ARCHIVE, { agentId: x.id, status: "archived", archivedAt: at }));
      went.push(x.id);
    }
    // only now is a lead that is archived let go: while it is parked its host is read, so a retire run again finds a doer
    // that this one could not archive, or could not see
    for (const x of aways) if (ids.includes(x.agentId) && looks.has(x.serverId)) h.unpark?.(x.agentId);
    // Keep the known crew through an unsuccessful retire, before their places go away.
    const risk = "The old lead and its doers may still work there when the machine comes back.";
    const leftBehind = new Set<string>();
    for (const x of aways) {
      if (looks.has(x.serverId)) continue;
      const known = crewAt(x.serverId);
      const crew = [...new Set([...(x.crew ?? []), ...known])];
      if (known.length) h.park?.(key, { ...x, crew, ...(ids.includes(x.agentId) ? { archived: now } : {}) });
      if (!a.includes(RISK) || answered.has(x.serverId) || !h.unanswered?.(x.serverId) || !h.leaveBehind) continue;

      // Record the human's choice before releasing the hold. No call to the missing host.
      const text = `${RISK}: leaving the lead ${x.agentId.slice(0, 7)} and its crew on host ${x.name}. ${risk}`;
      h.say(text);
      d.append.run({ input: { file: f, line: { t: t.iso(clock.currentTimeMillis()), by, stream: "-", kind: "step", text, host: x.serverId, lead: x.agentId, crew } } });
      h.leaveBehind(key, x);
      leftBehind.add(x.agentId);
    }
    for (const x of crews) x.end();
    asked.stopped(went, new Date(clock.currentTimeMillis()).toISOString(), true);
    // the terminals the mission owns go with its leads (mission/terminal): none is left unmanaged
    const termsEnded = await d.endOwned.run({ input: { P, owner: `${m.p}/${m.s}` } });
    // a lead the reads above did not show: let go only on proof, the list of its host that does not have it (archived
    // there already), the same one that said which doers are there. A host that opens a link is no proof: its list can still fail. Else it stays parked: its host stays
    // in the reads, start refuses, and the next retire archives it. Say so, and end as a retire that did not finish
    const left: { x: FarLeadInfo; why: string; when: string; done?: boolean }[] = [];
    for (const x of aways) {
      if (leftBehind.has(x.agentId)) continue;
      const look = looks.get(x.serverId), it = look?.list.find((y) => y.id === x.agentId);
      if (ids.includes(x.agentId)) {
        if (!look) left.push({ x, done: true, why: "that host did not list its agents after that, so a doer or a reviewer of the mission may still run there", when: `when ${x.name} is back` });
        continue;
      }
      if (!look && answered.has(x.serverId) && a.includes(RISK)) {
        left.push({ x, done: !!x.archived, why: "that host answered but did not list its agents", when: "when it can list them" });
        continue;
      }
      if (!look && x.archived) { left.push({ x, done: true, why: "that host did not answer, so a doer or a reviewer of the mission may still run there", when: `when ${x.name} is back` }); continue; }
      if (!look) { left.push({ x, why: "that host did not answer", when: `when ${x.name} is back, and it archives it there` }); continue; }
      if (!it) {
        // a start that lost its answer may still land there: one list without it is no proof until that host had its time
        const ago = look.at - Date.parse(x.launched ?? "");
        if (!x.archived && ago >= 0 && ago < RELEASE_MS) { left.push({ x, why: `its start there lost its answer ${Math.floor(ago / 1000)} s ago, so that host may still make it`, when: "in a minute or two" }); continue; }
        h.say(`the lead on host ${x.name} (${x.agentId.slice(0, 7)}) was not there to archive (archived or gone already); its token is taken back`); h.unpark?.(x.agentId);
        continue;
      }
      // it is there, and the reads by its labels did not find it: archived by its id
      const theirs = `${it.labels.project ?? ""}/${it.labels.mission ?? ""}`;
      if (it.status === "running") { left.push({ x, why: "it is running there", when: "when its turn has ended" }); continue; }
      if (it.labels.mission && theirs !== key) { left.push({ x, why: `its labels name ${theirs}`, when: "when you have archived it there by hand, or put its labels right" }); continue; }
      try { h.say(t.table(TABLES.ARCHIVE, { agentId: x.agentId, status: "archived", archivedAt: await look.B.archiveAgent(x.agentId) })); h.unpark?.(x.agentId); }
      catch (err) { left.push({ x, why: `that host could not archive it (${err instanceof Error ? err.message : String(err)})`, when: "to try it again" }); }
    }
    const notDone = (some: typeof left): string => some.map(({ x, why, when, done }) => {
      const kept = `the lead on host ${x.name} (${x.agentId.slice(0, 7)}) was ${done ? "archived, but" : "not archived:"} ${why}. Its token is taken back, so it reaches no ledger here. Mission keeps it: run mission retire ${key} again ${when} (start refuses until then).`;
      if (!a.includes(RISK)) {
        if (!h.missedHost?.(x.serverId) || answered.has(x.serverId)) return kept;
        return kept + ` If the machine is gone for good: mission retire ${key} ${RISK}. ${risk}`;
      }
      if (looks.has(x.serverId)) return kept;
      if (answered.has(x.serverId)) return kept + " A release is unsafe.";
      return kept + " Could not confirm an enabled, configured host was offline on this try. Exactly one config entry must match exactly one host in the fresh list by server id or unique label.";
    }).join("\n");
    // one that may still be there: nothing of it is retired in the ledger, as with a lead here whose archive is refused
    const open = left.filter((y) => !y.done);
    if (open.length > 0) { if (termsEnded.length > 0) h.say(`terminals ended: ${termsEnded.join(" ")}`); throw new Die(notDone(left)); }
    // the ledger only after every lead is archived (the bash CLI wrote it first, so a failed archive left a mission the
    // ledger called retired with a lead still on it; road-loop lifecycle, the human's yes 12-08). A retire run again
    // archives the rest and writes it then.
    const { n, held } = await d.endLedger.run({ input: { m, now, dirty } });
    // the page keeps the state of the mission (the human's yes 12-08, what-to-note L-cut): 10 of 13 retired pages said
    // open. Read before a worktree goes, as its page is there.
    const pg = m.dir !== "" ? d.missionPage.run({ input: m }) : null;
    // a worktree goes with its workspace (Paseo removes the folder, uncommitted files too), so only when it holds
    // nothing that origin/main lacks (MT5); else it stays for a ship or the next lead
    const keep = m.wt ? await d.unlanded.run({ input: m.wt }) : "", branch = m.wt ? ((await d.git.run(m.wt, ["rev-parse", "--abbrev-ref", "HEAD"])) ?? "").trim() : "";
    let archived = false;
    if (m.dir !== "" && keep === "") {
      const w = d.wsFind.run({ input: { W: await d.spacesHere.run({ input: { P, W: await P.workspaces("all") } }), m } });
      if (w !== "") { h.say(t.table(TABLES.WS_ARCHIVE, { workspaceId: w, status: "archived", archivedAt: await P.archiveWorkspace(w) })); archived = true; }
    }
    h.say(`retired ${m.p}/${m.s}: ${n} open streams parked, claims freed: ${held || "none"}`);
    // the worktree on a host stays there, and nothing here shows it: what only that machine has is named (host-ready)
    // each host is asked by itself: the joined list leaves out one whose read failed, and does not say so
    const { termOn } = h;
    if (termOn) for (const [sid, { B }] of looks) {
      const x = aways.find((y) => y.serverId === sid), spaces = await B.workspaces("all").catch(() => null);
      if (!x) continue;
      if (!spaces) h.say(`mission could not look at what only host ${x.name} has of ${key}: the workspaces there do not read. Look there before you take that machine away.`);
      // the lead's worktree there, and each that a doer of its own had (doerTree)
      for (const w of (spaces ?? []).filter((y) => (y.metadata[ON_HOST] === key && y.metadata[HOST_KEY] === sid) || t.get(y.metadata.doerTree, "key") === key)) {
        const out = await termOn(x.serverId, w.dir, w.id).then(async (t) => { try { return (await t.run(ONLY_THERE, [], "")).out; } finally { await t.close().catch(() => {}); } }).catch(() => "");
        const only = onlyThere(out, { dir: w.dir, host: x.name, key });
        if (only !== "") h.say(only);
      }
    }
    if (termsEnded.length > 0) h.say(`terminals ended: ${termsEnded.join(" ")}`);
    if (m.wt) h.say(await d.git.retire(m, f, d.cfg.projects[m.p] ?? "", keep, archived, branch, (text) => d.append.run({ input: { file: f, line: { t: now, by, stream: "-", kind: "step", text } } })));
    if (dirty.length > 0) { h.say(`uncommitted files its leads edited (still in ${m.dir}; ship them, or a lead takes them):`); for (const x of dirty) h.say(`  ${x}`); }
    // the first "State:" in the head of the page, before its first ## (the pages say "... Agreed by the human: <date>.
    // State: open."; **State**: open and State: **done** too); one further down is prose
    const head = pg ? (pg.text.split(/^## /m)[0] ?? "") : "";
    const st = pg && pg.text !== "" ? (/(?:^|[^A-Za-z])[*_]{0,2}State[*_]{0,2}:[*_]{0,2}\s*[*_]{0,2}([A-Za-z]+)/i.exec(head)?.[1] ?? "").toLowerCase() : null;
    if (st === "open") h.say(`page ${pg?.path} still says State: open: write State: done <date> there when Done when is met, or leave it open for a start again`);
    else if (st === "") h.say(`page ${pg?.path} has no State line: write State: done <date> there when Done when is met`);
    if (left.length > 0) throw new Die(notDone(left));
    } finally { await free(); }
  },
});

/** adopt <project/slug>: this chat becomes the lead of the mission (the only way to take over by hand) */
export const cmdAdopt = operation({
  label: "cmd.adopt",
  depends: { caller, host: host.required, paseo: paseo.required, text, split, lock, taken, spacesHere, wsFind, meta, mtag, nextGen, first, noteHome, lfile, readLedger, append, actor },
  run: async (d, { input: a, clock }: Operation.Ctx<string[]>): Promise<number> => {
    const t = d.text, h = d.host.get();
    if (a[0] === undefined) throw new Die("give <project>/<slug>");
    const m = d.split.run({ input: a[0] }), me = d.caller.agentId, title = `m: ${m.p}/${m.s}`;
    if (!me) throw new Die("adopt runs inside the chat that becomes the lead (no PASEO_AGENT_ID here)");
    const free = await d.lock.run({ input: m });
    try {
      const P = await d.paseo.get().open();
      if (await d.taken.run({ input: { m, me } })) return 1;
      const { gen } = await d.nextGen.run({ input: m });
      const file = d.lfile.run({ input: m }), restarting = isParked(d.readLedger.run({ input: file }));
      await P.updateAgent(me, { name: title, labels: { project: m.p, mission: m.s, role: "lead", gen } });
      const row = (await P.agents("ls")).find((x) => x.id === me), w = row ? t.S(row.workspaceId) : "";
      if (restarting) d.append.run({ input: { file, line: { t: t.iso(clock.currentTimeMillis()), by: d.actor.run(), stream: "-", kind: "step", text: RESTARTED } } });
      await d.noteHome.run({ input: { m, id: me } });
      let mine = d.wsFind.run({ input: { W: await d.spacesHere.run({ input: { P, W: await P.workspaces("all") } }), m } });
      if (mine === "") {
        if ((await P.agents("ls")).filter((x) => x.workspaceId === w && x.status !== "closed" && x.id !== me).length === 0) {
          if (!(await d.meta.run({ input: { kind: "tagWorkspace", m, w } })).ok) return 2;
          mine = w;
        } else h.say(`This chat shares its workspace with other chats. It stays the lead here; the next lead of ${m.p}/${m.s} gets its own workspace "${title}".`);
      } else if (mine !== w) h.say(`${m.p}/${m.s} has its workspace ${mine}; this chat sits in ${w} (Paseo cannot move a chat). The next lead goes to ${mine}.`);
      await d.mtag.run({ input: { m, id: me, gen, prev: "", w: mine || w } });
      const at = P.workspacePort ? await P.workspacePort(w).catch(() => null) : P;
      d.first.run({ input: m }).placed({ leadId: me, workspaceId: w, serverId: (await at?.serverId?.().catch(() => null)) ?? null });
      h.say(`${me.slice(0, 7)} is the lead of ${m.p}/${m.s} (gen ${gen}). Next: mission road ${m.p}/${m.s}`);
      return 0;
    } finally { await free(); }
  },
});

/** reporter <project>: start the reporter of a project, or show its lead */
export const cmdReporter = operation({
  label: "cmd.reporter",
  depends: { cfg, host: host.required, paseo: paseo.required, split, taken, spawnLead, rules, nextGen, lfile, readLedger, append, actor, text },
  run: async (d, { input: a, clock }: Operation.Ctx<string[]>): Promise<number | void> => {
    const h = d.host.get();
    if (!a[0]) throw new Die("give the project: mission reporter <project>");
    const m = d.split.run({ input: `${a[0]}/reporter` }), hand = `${m.hd}/docs/handoff`;
    const dir = `${d.cfg.ledgerDir}/${m.p}`;
    h.mkdir(dir);
    // Wait for the winning open and discover its agent under the same lock as start/retire.
    const free = await h.flock(`${dir}/.reporter.lock`, 30);
    if (free === "busy") throw new Die(`${m.p}/reporter is busy. Try again in a minute.`);
    try {
      const P = await d.paseo.get().open();
      const launch = homeLaunch(h.launchStore, d.cfg.ledgerDir, m);
      const at = await launch.settle(P, "all");
      if (at !== "free") throw new Die(launch.refusal(at));
      const reuse = existingReporter(await P.agents("all"), m.p, message => { throw new Die(message); });
      // none listed is no proof that there is none: one on another host holds its token until it retires (as start and new).
      // One parked there, or held by a stopped move, is refused also when it is listed: its access may be gone
      const key = `${m.p}/${m.s}`, aside = !!(h.parkedOf?.(key).length || h.heldOf?.(key).length);
      if ((aside || !reuse) && (await d.taken.run({ input: { m, me: "" } }))) return 1;
      h.mkdir(hand);
      if (!h.exists(`${hand}/README.md`)) h.write(`${hand}/README.md`, REPORTER_README + "\n");
      const file = d.lfile.run({ input: m }), restarting = isParked(d.readLedger.run({ input: file }));
      if (!reuse) {
        const { gen, prev } = await d.nextGen.run({ input: m });
        const prompt = projectChatPrompt(m, h.exists(`${hand}/reporter.md`), d.rules.run({ input: m }));
        await d.spawnLead.run({ input: { m, gen, prev, prompt, chat: true } });
      }
      if (restarting) d.append.run({ input: { file, line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), stream: "-", kind: "step", text: RESTARTED } } });
      if (reuse) h.say(reuse);
    } finally { await free(); }
  },
});
