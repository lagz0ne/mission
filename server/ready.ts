// The look of host-ready at one machine: over Mission's own Paseo there (this machine's, or a linked host's by a route), with
// the scripts of shared/ready.ts in a terminal of it, so it sees what an agent there sees. It changes nothing in the project
// and nothing at origin. A machine whose Paseo has no workspace to open a terminal in gets a hidden one for the look.
import type { Config, Host, PortUsage, ReadyAsk } from "mission-core/types.ts";
import { besideFill, type FillAsk, fillInput, fillNames, fillRows, fillSaid, type FillSaid, noFill } from "../shared/fill.ts";
import { type AccountLook, chatRow, generalRows, hooksRow, itemWords, leadRow, NEEDS_FILE, type Needs, needRows, needsOf, READY_ITEMS, READY_LOOK, type ReadyRow, saidOf, tidy } from "../shared/ready.ts";
import { spaceKey } from "../shared/far-lead.ts";
import { providerFamily } from "../shared/provider-mode.ts";
import { daemonClient, portOn } from "./daemon-port.ts";
import { findHost } from "./host-list.ts";
import { hostTarget, knownHosts } from "./host-start.ts";
import { readLeadState } from "./lead-mcp.ts";
import { settingsScript } from "./lead-shim.ts";
import { type TermOut, termRunOn } from "./term-run.ts";
import { routedClient } from "./tunnel-client.ts";

/** One machine's Paseo, as the look uses it. */
export interface ReadyLink {
  version: string;
  /** key: the mission of a workspace that a start of home made there, for a lead, a doer or a reviewer */
  spaces: () => Promise<{ id: string; dir: string; key?: string }[]>;
  /** may a workspace of ours be made in dir and ended again? Not in a worktree or a folder that its Paseo itself made: the end of
   *  the last workspace there deletes the folder (@getpaseo/server 0.22.3: server/workspace-registry-model.js keeps isPaseoOwnedWorktree
   *  for any workspace on such a folder, server/workspace-archive/internal/backing.js takes it away) */
  may: (dir: string) => Promise<boolean>;
  /** a hidden workspace in dir, and its end */
  make: (dir: string) => Promise<{ id: string; error: string }>;
  drop: (id: string) => Promise<void>;
  run: (at: { id: string; dir: string }, script: string, args: string[], input: string, ms: number) => Promise<TermOut>;
  /** again: these are tried anew first, as its Paseo keeps what it saw at its start */
  providers: (again?: string[]) => Promise<{ id: string; status: string; error: string; on: boolean }[]>;
  usage: () => Promise<PortUsage[]>;
  bases: () => Promise<Record<string, string>>;
  /** the folder that an account there has for Claude Code (CLAUDE_CONFIG_DIR), for those that have one */
  folders: () => Promise<Record<string, string>>;
  close: () => Promise<void>;
}
/** Opens it: "" is this machine. */
export type ReadyOpen = (serverId: string) => Promise<ReadyLink>;

/** may (above), from the folder and what its Paseo says of the checkout there. No word is a no. */
export const mayHold = (dir: string, s: { error?: unknown; isPaseoOwnedWorktree?: unknown } | null | undefined): boolean =>
  !/(^|[\\/])wks_[a-f0-9]{16}([\\/]|$)/.test(dir) && !s?.error && s?.isPaseoOwnedWorktree === false;

/** The live one: a client of the Paseo that cfg names, or a route through it. */
export function readyOpener(cfg: Config, env: Record<string, string | undefined>): ReadyOpen {
  return async (sid) => {
    const origin: any = await daemonClient({ ...cfg, socket: "" }, env, 10_000);
    const shut = async (): Promise<void> => { await Promise.resolve().then(() => origin.close()).catch(() => {}); };
    try {
      const r = sid === "" ? { c: origin, close: async () => {} } : await routedClient(origin, sid), port = portOn(r.c);
      return {
        version: String(r.c.getLastServerInfoMessage?.()?.version ?? ""),
        spaces: async () => (await port.workspaces("all")).map((w) => ({ id: w.id, dir: w.dir, key: spaceKey(w) })),
        may: async (dir) => mayHold(dir, await r.c.getCheckoutStatus(dir)),
        make: async (dir) => {
          const w = await r.c.createWorkspace({ source: { kind: "directory", path: dir }, title: "mission ready", background: true });
          return w?.workspace?.id ? { id: String(w.workspace.id), error: "" } : { id: "", error: String(w?.error ?? "no workspace") };
        },
        drop: async (id) => { await port.archiveWorkspace(id); },
        run: (at, script, args, input, ms) => termRunOn(r.c, { cwd: at.dir, workspaceId: at.id, name: "mission ready", ms })(script, args, input),
        providers: async (again = []) => {
          if (again.length) await r.c.refreshProvidersSnapshot({ providers: again });
          return ((await r.c.getProvidersSnapshot({})).entries ?? []).map((e: any) => ({ id: String(e.provider), status: String(e.status ?? ""), error: String(e.error ?? ""), on: e.enabled !== false }));
        },
        usage: () => port.usage!(),
        bases: () => port.providerBases!(),
        folders: async () => Object.fromEntries(Object.entries<any>((await r.c.getDaemonConfig()).config?.providers ?? {}).map(([id, p]) => [id, p?.env?.CLAUDE_CONFIG_DIR]).filter(([, dir]) => typeof dir === "string" && dir !== "")),
        close: async () => { await r.close().catch(() => {}); await shut(); },
      };
    } catch (e) { await shut(); throw e; }
  };
}

/** p, or an Error after ms. */
async function inTime<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([p, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("no answer in " + ms / 1000 + " s")), ms); })]); }
  finally { clearTimeout(timer); }
}

/** How long each step may take. hooks: all of the question for the hooks, which nothing waits for: the app gives the whole look 90 s. check, fill: the sender's, which waits for the one before it and for each request. late: for a hidden workspace that did not come in time, at the end of the look. */
const WAITS = { open: 20_000, list: 15_000, look: 75_000, items: 120_000, again: 45_000, late: 30_000, check: 180_000, fill: 900_000, hooks: 15_000 };
const why = (e: unknown): string => tidy(e instanceof Error ? e.message : String(e));
/** A sentence of a reason. */
const ended = (s: string): string => (/[.!?]$/.test(s) ? s : s + ".");

type Waits = typeof WAITS;
/** Every account the machine's Paseo has, and whether it is signed in. refused: the ones whose last try there failed, as
 *  the controller keeps them. lead: those a lead may run on. Null: its accounts do not read. */
async function accountsOf(l: ReadyLink, ms: Waits, lead: readonly string[], refused: readonly { id: string; why: string }[]): Promise<(AccountLook & { base: string; family: string | null })[] | null> {
  let failed = "";
  const [first, usage, bases] = await Promise.all([inTime(l.providers(), ms.list).catch(() => null), inTime(l.usage(), ms.list).catch((e) => { failed = "its usage does not read: " + why(e); return null; }), inTime(l.bases(), ms.list).catch(() => null)]);
  if (!first) return null;
  let have = first, untried = "";
  // one with no usage to ask is tried: an agent that is signed out makes no session
  const blind = first.filter((p) => p.on && lead.includes(p.id) && usage?.every((u) => u.id !== p.id)).map((p) => p.id);
  if (blind.length) have = await inTime(l.providers(blind), ms.again).catch((e) => { untried = "its Paseo could not try it: " + why(e); return first; });
  return have.map((p) => {
    const u = usage?.find((x) => x.id === p.id), no = refused.find((x) => x.id === p.id), base = bases?.[p.id] ?? p.id;
    const [good, says]: [AccountLook["good"], string] = !p.on ? [false, "it is off in its Paseo"]
      : no ? [false, no.why]
        : u ? (u.status === "available" ? [true, ""] : [false, u.error || u.status])
          : p.status === "error" || p.status === "unavailable" ? [false, p.error || p.status]
            // no usage to ask is one thing, a question that failed another
            : usage === null ? ["failed", failed] : untried !== "" && blind.includes(p.id) ? ["failed", untried] : ["unseen", ""];
    return { id: p.id, base, family: providerFamily(p.id, bases ?? {}), good, why: why(says) };
  });
}

/** What a machine with a fill starts there: the human's own file, which knows where the sender (container/send) and its folder are, and who runs it. */
const SENDER = 'f=$HOME/.local/bin/mission-send; [ -x "$f" ] || { echo "~/.local/bin/mission-send is not there"; exit 90; }; exec "$f"';

/** Asks the sender on l, in a terminal of a workspace that is there; names go in and states come out. Asked once: a run whose end was not seen may
 *  have gone on. */
export async function askSender(l: ReadyLink, a: FillAsk, ms: Waits): Promise<FillSaid> {
  const all = await inTime(l.spaces(), ms.list);
  for (const at of all.slice(0, 5)) {
    try { return fillSaid(await l.run(at, SENDER, [], fillInput(a), a.what === "check" ? ms.check : ms.fill), a); }
    // a workspace that lost its folder: nothing ran
    catch (e) { if (!why(e).startsWith("the host made no terminal")) throw e; }
  }
  throw new Error("its Paseo has no workspace to ask from");
}

export function readyWords(o: { cfg: Config; env: Record<string, string | undefined>; ledgerDir: string; configFile: string; verify?: (serverId: string) => Promise<string>; open?: ReadyOpen; waits?: Partial<Waits> }): NonNullable<Host["ready"]> {
  const ms: Waits = { ...WAITS, ...o.waits }, open = o.open ?? readyOpener(o.cfg, o.env), known = (): ReturnType<typeof knownHosts> => knownHosts(o.ledgerDir, o.configFile);
  const find = (name: string): ReturnType<typeof findHost> => findHost(known(), name, readLeadState(o.ledgerDir)?.paseo !== undefined);
  /** a link to a host that the config names, for one use */
  const linked = async <T>(name: string, use: (l: ReadyLink) => Promise<T>): Promise<T> => {
    const { serverId } = find(name);
    if (o.verify) await inTime(o.verify(serverId), ms.list);
    const opening = open(serverId);
    let l: ReadyLink;
    try { l = await inTime(opening, ms.open); } catch (e) { void opening.then((x) => x.close(), () => {}); throw e; }
    try { return await use(l); } finally { await l.close().catch(() => {}); }
  };
  const send = async (by: string, a: FillAsk): Promise<FillSaid> => {
    try { return await linked(by, (l) => askSender(l, a, ms)); } catch (e) { return noFill("the sender on " + by + " gives no answer: " + why(e)); }
  };
  return {
    fill: async (a) => {
      const { name: host, fill: by } = find(a.host);
      if (by === undefined) throw new Error("host " + host + " takes no fill: the config has no hosts." + host + ".fill");
      // one container is one project's: a fill beside somebody else's work there would give it to them
      if (a.what === "fill") {
        const spaces = await linked(host, (l) => inTime(l.spaces(), ms.list)).catch((e) => { throw new Error("whose work is on host " + host + " is not known, so nothing was sent: " + why(e)); });
        const other = spaces.find((w) => w.key !== undefined && w.key !== "" && w.key.split("/")[0] !== a.project);
        if (other) throw new Error(other.key + " has a workspace on host " + host + ", so nothing was sent: that machine would be one project's");
      }
      return { ...(await send(by, { ...a, host })), host };
    },
    hosts: (project) => known().filter((h) => (h.projects[project] ?? "") !== "").map((h) => h.name),
    serverId: (name) => { try { return find(name).serverId; } catch { return ""; } },
    look: async (a: ReadyAsk): Promise<ReadyRow[]> => {
      const rows: ReadyRow[] = [], put = (...x: Pick<ReadyRow, "kind" | "name" | "state" | "says">[]): void => { for (const r of x) rows.push({ project: a.project, machine: a.host, ...r, at: a.at }); };
      let sid = "", repo = a.dir, by: string | undefined, host = a.host;
      // a machine with a fill: whose it is counts also when nothing else of it can be looked at, as --anyway goes past the rest
      const filled = async (needs: Needs | null): Promise<void> => { if (by !== undefined) put(...fillRows({ project: a.project, host, needs, said: await send(by, { what: "check", project: a.project, host, names: needs ? fillNames(needs).names : [] }) })); };
      if (a.host !== "here") {
        // the config's words and the controller's link first: with no clone or no link nothing else can be looked at
        try {
          const h = find(a.host);
          ({ fill: by, name: host } = h);
          if (!h.projects[a.project]) { put({ kind: "git", name: "clone", state: "missing", says: "The config names no clone of " + a.project + " on host " + h.name + ": clone it there once, then add hosts." + h.name + ".projects." + a.project + ' = "<its path there>".' }); return rows; }
          if (o.verify) await inTime(o.verify(h.serverId), ms.list);
          ({ repo, h: { serverId: sid } } = hostTarget({ ledgerDir: o.ledgerDir, configFile: o.configFile, project: a.project, host: a.host, ...(o.verify ? { managed: { serverId: h.serverId } } : {}) }));
        } catch (e) { put({ kind: "paseo", name: "answers", state: "missing", says: ended(why(e)) }); await filled(null); return rows; }
      }
      const opening = open(sid);
      let l: ReadyLink;
      try { l = await inTime(opening, ms.open); }
      catch (e) { void opening.then((x) => x.close(), () => {}); put({ kind: "paseo", name: "answers", state: "missing", says: "Mission's Paseo there gives no answer: " + ended(why(e)) }); await filled(null); return rows; }
      let own = "", refused = false;
      const making: { p: ReturnType<ReadyLink["make"]> | null } = { p: null };
      try {
        put({ kind: "paseo", name: "answers", state: "ready", says: "Mission's Paseo" + (l.version ? " " + l.version : "") + " answers." });
        const accounts = accountsOf(l, ms, a.accounts, a.refused);
        // the chat's own are asked apart: a try of them that fails says nothing of the lead's
        const apart = (a.chat ?? []).filter((id) => !a.accounts.includes(id)), chats = apart.length > 0 ? accountsOf(l, ms, apart, a.refused) : null;
        // a workspace that is there may have lost its folder: then one of its own
        let at: { id: string; dir: string } | undefined;
        const run = async (script: string, args: string[], input: string, limit: number): Promise<TermOut> => {
          if (!at) {
            const all = await inTime(l.spaces(), ms.list), here = all.find((w) => w.dir === repo) ?? all[0];
            if (here) try { const out = await l.run(here, script, args, input, limit); at = here; return out; } catch { /* the next */ }
            if (!(await inTime(l.may(repo), ms.list).catch(() => false))) throw new Error("its Paseo has no workspace to look from, and one in the folder of that clone could take the folder with it when it ends (it is a worktree of that Paseo, or that Paseo does not say)");
            making.p = l.make(repo);
            const made = await inTime(making.p, ms.list);
            if (made.error !== "") { refused = true; throw new Error(made.error); }
            own = made.id;
            at = { id: own, dir: repo };
          }
          return l.run(at, script, args, input, limit);
        };
        const there = a.list === "there";
        let list = a.list === "there" ? null : a.list.text, doubt = a.list === "there" ? "" : a.list.doubt, gone = false;
        try {
          const got = saidOf(await run(READY_LOOK, [repo, a.wantsRemote ? "yes" : "no", there ? "list" : "no"], "", ms.look));
          put(...generalRows(got));
          if (there) { list = got.list; if (!got.whole) doubt = "The look ended before it came to this."; }
        } catch (e) { gone = true; put({ kind: "git", name: "clone", state: "unknown", says: "Its clone could not be looked at: " + ended(why(e)) }); }
        const mine = await accounts;
        const looks = (ids: readonly string[], of: readonly AccountLook[] | null): AccountLook[] => ids.map((id) => (of ? of.find((x) => x.id === id) ?? { id, good: false, why: "its Paseo does not have it" } : { id, good: "failed", why: "the accounts of its Paseo do not read" }));
        put(mine === null ? { kind: "signin", name: "lead", state: "unknown", says: "The accounts of its Paseo do not read." } : leadRow(looks(a.accounts, mine)));
        if (a.chat) { const own = await chats; put(chatRow(a.chat.flatMap((id) => looks([id], apart.includes(id) ? own : mine)))); }
        if (gone) { await filled(null); return rows; }
        // the hooks help a lead there, and it runs without them: no start asks for them, so none waits for this
        const claude = !a.hooks || sid === "" ? [] : (mine ?? []).filter((x) => a.accounts.includes(x.id) && x.good !== false && x.family === "claude").map((x) => x.id);
        if (claude.length > 0) {
          // the folders in a third of the time and the script in the rest, so its terminal is ended before this goes on
          const asked = inTime(l.folders(), ms.hooks / 3).then(async (dirs) => ({ dirs, ...(await run(settingsScript(), ["dry-add"], "", ms.hooks / 2)) }));
          put(hooksRow({ host, accounts: claude, ...(await inTime(asked, ms.hooks).catch((e) => ({ dirs: {}, code: null, out: null, late: /^no (answer|end) in /.test(why(e)) }))) }));
        }
        if (doubt !== "") put({ kind: "git", name: "list", state: "unknown", says: doubt });
        if (list === null) { if (doubt === "") put({ kind: "git", name: "list", state: "ready", says: "The project has no " + NEEDS_FILE + ", so only the general part above was looked at: not its tools, values, secrets and sign-ins." }); await filled(null); return rows; }
        let needs: Needs;
        try { needs = needsOf(list); }
        catch (e) { if (doubt === "") put({ kind: "git", name: "list", state: "unknown", says: NEEDS_FILE + " on origin/main does not read: " + ended(why(e)) }); await filled(null); return rows; }
        await filled(needs);
        if (by !== undefined) needs = besideFill(needs);
        const words = itemWords(needs);
        let said: ReturnType<typeof saidOf>["said"] = [];
        if (words !== "") try { said = saidOf(await run(READY_ITEMS, [repo], words, ms.items)).said; } catch { /* each row says it is not known */ }
        put(...needRows(needs, said, mine ?? []));
        return rows;
      } finally {
        // one that did not come in time is waited for once more: nobody else knows of it
        let left = "";
        const late = own === "" && !refused ? making.p : null;
        if (late) own = await inTime(late, ms.late).then((x) => x.id, (e) => { left = "A hidden workspace, \"mission ready\", was asked for and did not come (" + why(e) + "): when it is there, archive it in that Paseo."; return ""; });
        if (own !== "") await inTime(l.drop(own), ms.list).catch((e) => { left = "The hidden workspace " + own + " of this look could not be taken away (" + why(e) + "): archive it in that Paseo."; });
        if (left !== "") put({ kind: "paseo", name: "workspace", state: "ready", says: left });
        await l.close().catch(() => {});
      }
    },
  };
}
