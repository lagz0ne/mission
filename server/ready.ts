// The look of host-ready at one machine: over Mission's own Paseo there (this machine's, or a linked host's by a route), with
// the scripts of shared/ready.ts in a terminal of it, so it sees what an agent there sees. It changes nothing in the project
// and nothing at origin. A machine whose Paseo has no workspace to open a terminal in gets a hidden one for the look.
import type { Config, Host, PortUsage, ReadyAsk } from "mission-core/types.ts";
import { type AccountLook, generalRows, itemWords, leadRow, NEEDS_FILE, type Needs, needRows, needsOf, READY_ITEMS, READY_LOOK, type ReadyRow, saidOf } from "../shared/ready.ts";
import { daemonClient, portOn } from "./daemon-port.ts";
import { findHost } from "./host-list.ts";
import { hostTarget, knownHosts } from "./host-start.ts";
import { readLeadState } from "./lead-mcp.ts";
import { type TermOut, termRunOn } from "./term-run.ts";
import { routedClient } from "./tunnel-client.ts";

/** One machine's Paseo, as the look uses it. */
export interface ReadyLink {
  version: string;
  spaces: () => Promise<{ id: string; dir: string }[]>;
  /** a hidden workspace in dir, and its end */
  make: (dir: string) => Promise<string>;
  drop: (id: string) => Promise<void>;
  run: (at: { id: string; dir: string }, script: string, args: string[], input: string, ms: number) => Promise<TermOut>;
  /** again: these are tried anew first, as its Paseo keeps what it saw at its start */
  providers: (again?: string[]) => Promise<{ id: string; status: string; error: string; on: boolean }[]>;
  usage: () => Promise<PortUsage[]>;
  bases: () => Promise<Record<string, string>>;
  close: () => Promise<void>;
}
/** Opens it: "" is this machine. */
export type ReadyOpen = (serverId: string) => Promise<ReadyLink>;

/** The live one: a client of the Paseo that cfg names, or a route through it. */
export function readyOpener(cfg: Config, env: Record<string, string | undefined>): ReadyOpen {
  return async (sid) => {
    const origin: any = await daemonClient({ ...cfg, socket: "" }, env, 10_000);
    const shut = async (): Promise<void> => { await Promise.resolve().then(() => origin.close()).catch(() => {}); };
    try {
      const r = sid === "" ? { c: origin, close: async () => {} } : await routedClient(origin, sid), port = portOn(r.c);
      return {
        version: String(r.c.getLastServerInfoMessage?.()?.version ?? ""),
        spaces: async () => (await port.workspaces("all")).map((w) => ({ id: w.id, dir: w.dir })),
        make: async (dir) => {
          const w = await r.c.createWorkspace({ source: { kind: "directory", path: dir }, title: "mission ready", background: true });
          if (!w?.workspace?.id) throw new Error(String(w?.error ?? "no workspace"));
          return String(w.workspace.id);
        },
        drop: async (id) => { await port.archiveWorkspace(id); },
        run: (at, script, args, input, ms) => termRunOn(r.c, { cwd: at.dir, workspaceId: at.id, name: "mission ready", ms })(script, args, input),
        providers: async (again = []) => {
          if (again.length) await r.c.refreshProvidersSnapshot({ providers: again });
          return ((await r.c.getProvidersSnapshot({})).entries ?? []).map((e: any) => ({ id: String(e.provider), status: String(e.status ?? ""), error: String(e.error ?? ""), on: e.enabled !== false }));
        },
        usage: () => port.usage!(),
        bases: () => port.providerBases!(),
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

const OPEN_MS = 20_000, LIST_MS = 15_000, LOOK_MS = 75_000, ITEMS_MS = 120_000, AGAIN_MS = 45_000;
const why = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/\S*@\S*/g, "...").replace(/\s+/g, " ").trim().slice(0, 200);
/** A sentence of a reason. */
const ended = (s: string): string => (/[.!?]$/.test(s) ? s : s + ".");

/** Every account the machine's Paseo has, and whether it is signed in. refused: the ones whose last try there failed, as
 *  the controller keeps them. lead: those a lead may run on. Null: its accounts do not read. */
async function accountsOf(l: ReadyLink, lead: readonly string[], refused: readonly { id: string; why: string }[]): Promise<(AccountLook & { base: string })[] | null> {
  const [first, usage, bases] = await Promise.all([inTime(l.providers(), LIST_MS).catch(() => null), inTime(l.usage(), LIST_MS).catch(() => null), inTime(l.bases(), LIST_MS).catch(() => null)]);
  if (!first) return null;
  let have = first;
  // one with no usage to ask is tried: an agent that is signed out makes no session
  const blind = first.filter((p) => p.on && lead.includes(p.id) && usage?.every((u) => u.id !== p.id)).map((p) => p.id);
  if (blind.length) have = await inTime(l.providers(blind), AGAIN_MS).catch(() => first);
  return have.map((p) => {
    const u = usage?.find((x) => x.id === p.id), no = refused.find((x) => x.id === p.id), base = bases?.[p.id] ?? p.id;
    const [good, says]: [boolean | null, string] = !p.on ? [false, "it is off in its Paseo"]
      : no ? [false, no.why]
        : u ? (u.status === "available" ? [true, ""] : [false, u.error || u.status])
          : p.status === "error" || p.status === "unavailable" ? [false, p.error || p.status] : [null, ""];
    return { id: p.id, base, good, why: why(says) };
  });
}

export function readyWords(o: { cfg: Config; env: Record<string, string | undefined>; ledgerDir: string; configFile: string; verify?: (serverId: string) => Promise<string>; open?: ReadyOpen }): NonNullable<Host["ready"]> {
  const open = o.open ?? readyOpener(o.cfg, o.env), known = (): ReturnType<typeof knownHosts> => knownHosts(o.ledgerDir, o.configFile);
  return {
    hosts: (project) => known().filter((h) => (h.projects[project] ?? "") !== "").map((h) => h.name),
    serverId: (name) => { try { return findHost(known(), name, readLeadState(o.ledgerDir)?.paseo !== undefined).serverId; } catch { return ""; } },
    look: async (a: ReadyAsk): Promise<ReadyRow[]> => {
      const rows: ReadyRow[] = [], put = (...x: Pick<ReadyRow, "kind" | "name" | "state" | "says">[]): void => { for (const r of x) rows.push({ project: a.project, machine: a.host, ...r, at: a.at }); };
      let sid = "", repo = a.dir;
      if (a.host !== "here") {
        // the config's words and the controller's link first: with no clone or no link nothing else can be looked at
        try {
          const h = findHost(known(), a.host, readLeadState(o.ledgerDir)?.paseo !== undefined);
          if (!h.projects[a.project]) { put({ kind: "git", name: "clone", state: "missing", says: "The config names no clone of " + a.project + " on host " + h.name + ": clone it there once, then add hosts." + h.name + ".projects." + a.project + ' = "<its path there>".' }); return rows; }
          if (o.verify) await inTime(o.verify(h.serverId), LIST_MS);
          ({ repo, h: { serverId: sid } } = hostTarget({ ledgerDir: o.ledgerDir, configFile: o.configFile, project: a.project, host: a.host, ...(o.verify ? { managed: { serverId: h.serverId } } : {}) }));
        } catch (e) { put({ kind: "paseo", name: "answers", state: "missing", says: ended(why(e)) }); return rows; }
      }
      const opening = open(sid);
      let l: ReadyLink;
      try { l = await inTime(opening, OPEN_MS); }
      catch (e) { void opening.then((x) => x.close(), () => {}); put({ kind: "paseo", name: "answers", state: "missing", says: "Mission's Paseo there gives no answer: " + ended(why(e)) }); return rows; }
      let own = "";
      try {
        put({ kind: "paseo", name: "answers", state: "ready", says: "Mission's Paseo" + (l.version ? " " + l.version : "") + " answers." });
        const accounts = accountsOf(l, a.accounts, a.refused);
        // a workspace that is there may have lost its folder: then one of its own
        let at: { id: string; dir: string } | undefined;
        const run = async (script: string, args: string[], input: string, ms: number): Promise<TermOut> => {
          if (!at) {
            const all = await inTime(l.spaces(), LIST_MS), here = all.find((w) => w.dir === repo) ?? all[0];
            if (here) try { const out = await l.run(here, script, args, input, ms); at = here; return out; } catch { /* the next */ }
            own = await inTime(l.make(repo), LIST_MS);
            at = { id: own, dir: repo };
          }
          return l.run(at, script, args, input, ms);
        };
        let list = a.list, gone = false;
        try {
          const got = saidOf((await run(READY_LOOK, [repo, a.wantsRemote ? "yes" : "no", list === null ? "list" : "no"], "", LOOK_MS)).out);
          put(...generalRows(got.said));
          list ??= got.list;
        } catch (e) { gone = true; put({ kind: "git", name: "clone", state: "unknown", says: "Its clone could not be looked at: " + ended(why(e)) }); }
        const mine = await accounts;
        put(mine === null ? { kind: "signin", name: "lead", state: "unknown", says: "The accounts of its Paseo do not read." }
          : leadRow(a.accounts.map((id) => mine.find((x) => x.id === id) ?? { id, good: false, why: "its Paseo does not have it" })));
        if (gone) return rows;
        if (!list) { put({ kind: "git", name: "list", state: "ready", says: "The project has no " + NEEDS_FILE + ": its tools, values, secrets and sign-ins were not looked at." }); return rows; }
        let needs: Needs;
        try { needs = needsOf(list); }
        catch (e) { put({ kind: "git", name: "list", state: "unknown", says: NEEDS_FILE + " on origin/main does not read: " + ended(why(e)) }); return rows; }
        const words = itemWords(needs);
        let said: ReturnType<typeof saidOf>["said"] = [];
        if (words !== "") try { said = saidOf((await run(READY_ITEMS, [repo], words, ITEMS_MS)).out).said; } catch { /* each row says it is not known */ }
        put(...needRows(needs, said, mine ?? []));
        return rows;
      } finally {
        if (own !== "") await inTime(l.drop(own), LIST_MS).catch(() => {});
        await l.close().catch(() => {});
      }
    },
  };
}
