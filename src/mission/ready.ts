import { roleStart } from "../../shared/role-starts.ts";
// Is a machine ready for a project (host-ready)? start --host, new --host, migrate and the pick of a machine ask it before
// they change anything, so a lead that runs is never ended for a machine that cannot take it; the human asks it with
// mission ready. The rows and the scripts: shared/ready.ts; the look itself: server/ready.ts. A lead at home is not held
// back by it: that machine is only shown.
import { operation, type Operation } from "@tinkered/core";

import { leadStart } from "../../shared/role-defaults.ts";
import { NEEDS_FILE, notReady, readyExit, readyLine, type ReadyRow } from "../../shared/ready.ts";
import { heartbeatOuts } from "./accounts.ts";
import type { Mission } from "./ctx.ts";
import { cfg, host, paseo } from "./deps.ts";
import { Die } from "./fail.ts";

/** The project's list on origin/main, by the clone at home (dir), as a start on a host reads it: a git project of its own. home: there is one.
 *  text: null for no list. fetched: origin answered now. read: git says whether there is a list, and gives it. */
export const needsList = operation({
  label: "ready.list",
  depends: { host: host.required },
  run: async (d, { input: dir }: Operation.Ctx<string>): Promise<{ home: boolean; fetched: boolean; read: boolean; text: string | null }> => {
    const h = d.host.get(), top = h.exists(dir + "/.git") ? await h.gitAsync(dir, ["rev-parse", "--show-prefix"]) : null;
    if (top?.trim() !== "") return { home: false, fetched: false, read: false, text: null };
    const fetched = (await h.gitAsync(dir, ["fetch", "-q", "origin", "main"])) !== null;
    if ((await h.gitAsync(dir, ["rev-parse", "--verify", "--quiet", "origin/main"])) === null) return { home: false, fetched, read: false, text: null };
    const said = await h.gitAsync(dir, ["ls-tree", "--name-only", "origin/main", "--", NEEDS_FILE]);
    const text = said === null || said.trim() === "" ? null : await h.gitAsync(dir, ["show", "origin/main:" + NEEDS_FILE]);
    return { home: true, fetched, read: said !== null && (said.trim() === "" || text !== null), text };
  },
});

/** The rows of a machine ("here", or a host's name) for a project; dir: its folder at home; s: the mission that would start there; shown:
 *  the caller shows every row, so also those that hold back no start: the project chat's account and the hooks. */
export const readyRows = operation({
  label: "ready.rows",
  depends: { cfg, host: host.required, heartbeatOuts, needsList },
  run: async (d, { input, clock }: Operation.Ctx<{ p: string; dir: string; name: string; s?: string; shown?: boolean }>): Promise<ReadyRow[]> => {
    const h = d.host.get(), { p, dir, name } = input, c = d.cfg, now = clock.currentTimeMillis();
    if (!h.ready) throw new Die("this command line cannot look at a machine");
    // home's clone says whether there is a list; with no clone here, the one on the machine does
    const { home, fetched, read, text: list } = await d.needsList.run({ input: dir });
    const doubt = !read ? "Git at home does not read whether the project has a list." : !fetched ? "Origin did not answer, so its list may be old." : "";
    // the account that a start takes, or one of the rotation when that has no room
    const chosen = !c.roleLocks?.model && input.s && input.s !== "reporter" ? roleStart(c, p + "/" + input.s, "lead") : null;
    const preferred = chosen?.row && !chosen.problems.length ? [chosen.row.model] : [];
    const on = (slug: string): string[] => [...new Set([...(slug === "reporter" ? [] : preferred), leadStart(c, slug).provider, ...(c.rotation?.accounts ?? []), ...(c.rotation?.fallback ?? [])].map((x) => x.split("/")[0] ?? "").filter((x) => x !== ""))];
    const accounts = on(input.s ?? ""), chat = on("reporter");
    const sid = name === "here" ? "home" : h.ready.serverId(name);
    const refused = sid === "" ? [] : d.heartbeatOuts.run({ input: { host: sid, now } }).map((x) => ({ id: x.id, why: x.why ?? "its last try failed" }));
    const rows = await h.ready.look({ project: p, host: name, dir, wantsRemote: home, list: home ? { text: list, doubt } : "there", accounts, refused, at: new Date(now).toISOString(), ...(input.shown ? { hooks: true as const, ...(chat.join() !== accounts.join() ? { chat } : {}) } : {}) });
    // what the look left on the machine is the human's to know, also when only what is not ready is shown
    if (!input.shown) for (const x of rows) if (x.kind === "paseo" && x.name === "workspace") h.err("host " + name + ": " + x.says + "\n");
    return rows;
  },
});

/** Does this command's port hold the named host? The port opens a host's link once. One that failed then, or that no word of the
 *  command asked for, is not in it, though a later look (readyRows, on a link of its own) may reach the host, and what a start
 *  then made for that host would be made here (host-open-miss). true also with no links to other hosts, or a name the config
 *  does not know: the start says its own words then. */
export const heldHost = operation({
  label: "ready.held",
  depends: { host: host.required, paseo: paseo.required },
  run: async (d, { input: name }: Operation.Ctx<string>): Promise<boolean> => {
    let id = "";
    try { id = d.host.get().hostServer?.(name) ?? ""; } catch { /* an unknown name */ }
    if (id === "") return true;
    const P = await d.paseo.get().open();
    return (await P.host?.(id)?.then(() => true, () => false)) ?? false;
  },
});

/** Stops a start, a new or a migrate on a host that is not ready, with what is missing. anyway: only the human's (the commands ask who calls); it says
 *  the same and goes on, but not past a row that is firm (a machine with a fill, and not for this project). A command line that cannot look (the plugin's tools start no lead on a host) asks nothing. */
export const readyGate = operation({
  label: "ready.gate",
  depends: { host: host.required, readyRows, heldHost },
  run: async (d, { input: { m, name, anyway } }: Operation.Ctx<{ m: Mission; name: string; anyway: boolean }>): Promise<void> => {
    const h = d.host.get();
    // before anything is made or written for that host, and no --anyway goes past it
    if (!await d.heldHost.run({ input: name })) throw new Die("not started: host " + name + " did not answer when this command opened its link, so nothing was made or written: run it again");
    if (!h.ready) return;
    const no = notReady(await d.readyRows.run({ input: { p: m.p, dir: m.dir, name, s: m.s } }));
    if (no.length === 0) return;
    const rows = no.map((x) => "  " + readyLine(x) + "\n").join("");
    const firm = no.some((x) => x.firm);
    if (firm) throw new Die("host " + name + " is not ready for " + m.p + ", so nothing was changed:\n" + rows + "Every line: mission ready " + m.p + " --host " + name + ". --anyway does not go past this: a machine with a fill is for the one project that the human's table names");
    if (!anyway) throw new Die("host " + name + " is not ready for " + m.p + ", so nothing was changed:\n" + rows + "Every line: mission ready " + m.p + " --host " + name + ". To go on all the same (the human only): --anyway");
    h.err("host " + name + " is not ready for " + m.p + "; it goes on all the same (--anyway):\n" + rows);
  },
});

/** ready <project> [--host <name>|here|all] [--json]: every line of the look, for each machine with a clone of the project,
 *  or one. Read only. Exit 0: all ready; 1: something is missing; 2: something is unknown and nothing is missing. */
export const cmdReady = operation({
  label: "cmd.ready",
  depends: { cfg, host: host.required, readyRows },
  run: async (d, { input: a }: Operation.Ctx<string[]>): Promise<number> => {
    const h = d.host.get(), json = a.includes("--json"), rest = a.filter((x) => x !== "--json"), p = rest[0] ?? "", name = rest.length === 1 ? "all" : rest[2] ?? "";
    if (p === "" || p.startsWith("-") || (rest.length !== 1 && (rest.length !== 3 || rest[1] !== "--host")) || name === "" || name.startsWith("-")) throw new Die("ready takes <project> [--host <name>|here|all] [--json]");
    const dir = d.cfg.projects[p] ?? "";
    if (dir === "") throw new Die("no project " + p + " in the config");
    if (!h.ready) throw new Die("this command line cannot look at a machine");
    // home counts as a machine of the project when its folder is here
    const names = name === "all" ? [...(h.exists(dir) ? ["here"] : []), ...h.ready.hosts(p)] : [name];
    if (names.length === 0) throw new Die("no machine has a clone of " + p);
    const all = await Promise.all(names.map((x) => d.readyRows.run({ input: { p, dir, name: x, shown: true } })));
    for (const [i, rows] of all.entries()) {
      if (json) { for (const r of rows) h.say(JSON.stringify(r)); continue; }
      h.say((names[i] === "here" ? "here" : "host " + names[i]) + ": " + (notReady(rows).length === 0 ? "ready" : "not ready") + " for " + p);
      for (const r of rows) h.say("  " + readyLine(r));
    }
    return readyExit(all.flat());
  },
});
