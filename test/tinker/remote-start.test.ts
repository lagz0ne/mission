// mission start on another host (src/mission/lead-cmds.ts hostStart, server/host-start.ts): a made-up home daemon and a
// made-up host B behind a many port, as the command line has them. The lead goes to B with the mission tools over HTTP
// and a token; a second start is refused while the token holds; a start that fails takes its token back; retire while
// B answers archives the lead there, and one whose archive fails there says to archive it by hand; retire with B
// offline takes the token back, says the lead there was not archived and ends as a retire that did not finish; start
// --host here goes back to this machine. The command and the token reach B through a terminal there (Paseo's host
// link; no ssh). The token is never printed.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";

import { disk } from "../../server/disk.ts";
import { type Opener, paseoLink } from "../../cmds/link.ts";
import { loadConfig } from "../../server/core/config.ts";
import { type HostTerm, hostLeads, type TermOpen } from "../../server/host-start.ts";
import { leadStateFile, remoteCaller } from "../../server/lead-mcp.ts";
import { controllerVersion } from "../../server/lead-state.ts";
import { leadTokensFile } from "../../server/lead-tokens.ts";
import { manyPort } from "../../server/many-port.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission } from "../../src/mission/index.ts";
import type { Host } from "../../src/mission/types.ts";
import { branchTerm } from "../branch-term.ts";
import { fakePort, loadState } from "../fake-paseo.ts";

const NOW = Date.parse("2026-12-15T10:00:00Z");

test("new on a linked host and a lead on host B: start, refused twice, a failed start, retire with B offline, back here", async () => {
  const dir = mkdtempSync(join(tmpdir(), "remote-start-")), proj = join(dir, "proj"), led = join(dir, "led");
  const origin = join(dir, "origin.git"), bRepo = join(dir, "b", "proj");
  try {
    for (const d of [join(proj, "docs", "handoff"), join(dir, "home", ".paseo", "agents"), join(led, "gamma"), join(dir, "b")]) mkdirSync(d, { recursive: true });
    // the project here and B's clone of it, both of one origin whose main has the handoffs
    const git = (cwd: string, ...a: string[]) => spawnSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@invalid", ...a], { encoding: "utf8" });
    spawnSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
    rmSync(proj, { recursive: true, force: true });
    spawnSync("git", ["clone", "-q", origin, proj]);
    mkdirSync(join(proj, "docs", "handoff"), { recursive: true });
    for (const s of ["far", "fail"]) writeFileSync(join(proj, "docs", "handoff", `${s}.md`), `# Handoff: ${s}\n`);
    git(proj, "add", "."); git(proj, "commit", "-q", "-m", "one"); git(proj, "push", "-q", "origin", "HEAD:main"); git(proj, "fetch", "-q");
    spawnSync("git", ["clone", "-q", origin, bRepo]);
    const cfgFile = join(dir, "config.json");
    writeFileSync(cfgFile, JSON.stringify({ projects: { gamma: proj }, ledgerDir: led, hosts: { hostb: { serverId: "srv-b", port: 4567, projects: { gamma: bRepo } } } }));
    // the lead MCP runs here, with the broker on B on port 4567 there
    writeFileSync(leadStateFile(led), JSON.stringify({ pid: process.pid, port: 1, hosts: { hostb: { serverId: "srv-b", remotePort: 4567 } } }));
    const homeState = join(dir, "home.json"), bState = join(dir, "b.json");
    for (const f of [homeState, bState]) writeFileSync(f, JSON.stringify({ agents: [], workspaces: [], schedules: [], seq: 0, calls: [] }));
    let said = "";
    // a terminal on B: the mission command and the lead's token go there at start (term, in the lead's workspace), its
    // file goes at retire (hostTerm); a B that is offline opens none (server/lead-shim.ts *Via)
    const termCalls: { serverId: string; cwd: string; workspaceId: string; script: string; input: string }[] = [];
    let closed = 0;
    const open = async (serverId: string, cwd: string, workspaceId: string) => {
      if (loadState(bState).fail?.read) throw new Error("host srv-b does not answer");
      return { run: async (script: string, args: string[], input: string) => { const b = branchTerm(script, args, cwd); if (b) return b; termCalls.push({ serverId, cwd, workspaceId, script, input }); return { code: 0, out: "mission-shim-ok" }; }, close: async () => { closed++; } };
    };
    const term: TermOpen = open;
    const hostTerm: HostTerm = (serverId) => open(serverId, "", "");
    const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => hostLeads({ ...disk,
      cloudflare: { hint: () => "Home Cloudflare choice\n", run: () => 0 },
      controllerVersion: () => controllerVersion(led), out: (x) => { said += x; }, say: (l) => { said += l + "\n"; }, err: (x) => { said += x; } }, led, cfgFile, term, hostTerm) });
    const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port: manyPort(fakePort(homeState, NOW), [{ name: "host hostb", port: fakePort(bState, NOW), strict: false, serverId: "srv-b" }]).port, close: async () => {} }) }) });
    const cfg = loadConfig({ HOME: join(dir, "home"), MISSION_CONFIG: cfgFile });
    const app = mission({ cfg: { ...cfg, cacheDir: join(dir, "cache"), configFile: cfgFile }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
    // a scope for each command, as the command line has (paseoLink keeps its reads for one command)
    const scopeOf = () => createScope({ clock: makeTestClock({ now: NOW }), capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
    const run = async (...argv: string[]): Promise<{ code: number; out: string }> => {
      said = "";
      let code = 0;
      const live = await scopeOf();
      try { code = await live.run(app.main, { input: { argv, agentId: "", taskActor: "", cwd: dir } }); } catch (e) { said += String(e); code = -1; }
      await live.close();
      return { code, out: said };
    };
    const tokens = (): { mission: string; agentId: string }[] => { try { return Object.values(JSON.parse(readFileSync(leadTokensFile(led), "utf8")).leads); } catch { return []; } };
    const said_all: string[] = [];

    // start on B: the worktree of B's clone, the lead there with the tools over HTTP and its token
    const s1 = await run("start", "gamma/far", "--host", "hostb");
    said_all.push(s1.out);
    expect(s1.code).toBe(0);
    const bRun = loadState(bState).calls.find((c) => c.op === "run");
    expect(bRun?.session?.systemPrompt).not.toContain("Home Cloudflare choice");
    expect(bRun?.prompt).not.toContain("Home Cloudflare choice");
    const auth = String(bRun?.session?.mcpServers?.mission?.headers?.Authorization ?? "");
    expect(bRun?.session?.mcpServers?.mission).toMatchObject({ type: "http", url: "http://127.0.0.1:4567/mcp" });
    expect(auth).toMatch(/^Bearer [A-Za-z0-9_-]{40,}$/);
    expect(loadState(bState).calls.find((c) => c.op === "wt-create")).toMatchObject({ repo: bRepo, branch: "m-far", base: "origin/main" });
    expect(loadState(homeState).calls.filter((c) => c.op === "run")).toEqual([]);
    expect(tokens()).toEqual([expect.objectContaining({ mission: "gamma/far", agentId: bRun?.session?.agentId })]);
    expect(readFileSync(join(led, "gamma", "far.jsonl"), "utf8")).toContain('"text":"host: hostb (worktree ');
    // the mission command and the token file went to B on a terminal's stdin, never in its script; the lead is told where
    expect(termCalls.length).toBe(1);
    const put = termCalls[0], leadFile = JSON.parse(put?.input.split("\n")[0] ?? "{}");
    expect(put?.serverId).toBe("srv-b");
    expect(put?.workspaceId).not.toBe("");
    expect(put?.cwd).toContain("m-far");
    // two terminals there, both closed: this one, and the look at the mission's branch
    expect(closed).toBe(2);
    expect(leadFile).toMatchObject({ url: "http://127.0.0.1:4567/mcp", token: auth.slice("Bearer ".length), mission: "gamma/far" });
    expect(String(leadFile.cwd)).toContain("m-far");
    expect(put?.input).toContain("The mission command on another host");
    expect(put?.script).not.toContain(auth.slice("Bearer ".length));
    expect(String(bRun?.prompt ?? "")).toContain("The mission command on this host is ~/.local/share/mission/bin/mission");

    // a second start: refused, by the token
    const s2 = await run("start", "gamma/far");
    said_all.push(s2.out);
    expect(s2.code).toBe(1);
    expect(s2.out).toContain("has a lead on host hostb");
    expect(loadState(bState).calls.filter((c) => c.op === "run").length).toBe(1);

    // a start that fails on B: its token goes back
    const st = loadState(bState); st.fail = { run: "provider not logged in" }; writeFileSync(bState, JSON.stringify(st));
    const s3 = await run("start", "gamma/fail", "--host", "hostb");
    said_all.push(s3.out);
    expect(s3.code).not.toBe(0);
    expect(tokens().map((x) => x.mission)).toEqual(["gamma/far"]);
    // its file on B goes too, by a terminal in the workspace it was put from
    expect(termCalls.at(-1)?.script).toContain("rm -f");
    expect(termCalls.at(-1)?.workspaceId).not.toBe("");

    // retire while B answers and its lead is live there (idle): archived on B, the retire ends well. The run on a real
    // host found it ended with a silent exit 1, as dirtyOf looked here for an agent record of the lead there.
    const stL = loadState(bState); for (const a of stL.agents) a.status = "idle"; stL.fail = {}; writeFileSync(bState, JSON.stringify(stL));
    const rL = await run("retire", "gamma/far");
    said_all.push(rL.out);
    expect(rL.code).toBe(0);
    expect(loadState(bState).calls.filter((c) => c.op === "archive").map((c) => c.id)).toContain(bRun?.session?.agentId);
    expect(rL.out).toContain("retired gamma/far");
    expect(tokens()).toEqual([]);
    expect(termCalls.at(-1)?.script).toContain(`${String(bRun?.session?.agentId)}.json`);
    expect(termCalls.at(-1)?.serverId).toBe("srv-b");
    const sL = await run("start", "gamma/far");
    said_all.push(sL.out);
    expect(sL.code).toBe(0);

    // the archive on B fails while B answers: the token is back already, so the message says to archive it there by
    // hand; once that is done, retire again ends well
    const stF = loadState(bState); for (const a of stF.agents) a.status = "idle"; stF.fail = { archive: "agent busy" }; writeFileSync(bState, JSON.stringify(stF));
    const rF = await run("retire", "gamma/far");
    said_all.push(rF.out);
    expect(rF.code).not.toBe(0);
    expect(rF.out).toContain("could not archive the lead on host hostb");
    expect(rF.out).toContain("Mission keeps it: run retire again");
    expect(tokens()).toEqual([]);
    const stH = loadState(bState); for (const a of stH.agents) a.archivedAt = "2026-12-15T09:58:00Z"; stH.fail = {}; writeFileSync(bState, JSON.stringify(stH));
    const rF2 = await run("retire", "gamma/far");
    said_all.push(rF2.out);
    expect(rF2.code).toBe(0);
    const sM = await run("start", "gamma/far");
    said_all.push(sM.out);
    expect(sM.code).toBe(0);

    // retire when B answers but its lead is archived there already: nothing to archive, said, the retire ends well
    const st1 = loadState(bState); for (const a of st1.agents) a.archivedAt = "2026-12-15T09:59:00Z"; st1.fail = {}; writeFileSync(bState, JSON.stringify(st1));
    const r0 = await run("retire", "gamma/far");
    said_all.push(r0.out);
    expect(r0.code).toBe(0);
    expect(r0.out).toContain("was not there to archive");
    expect(tokens()).toEqual([]);

    // the next start goes to B again, by the note, with the next gen
    const s5 = await run("start", "gamma/far");
    said_all.push(s5.out);
    expect(s5.code).toBe(0);
    const runs = loadState(bState).calls.filter((c) => c.op === "run");
    expect(runs.length).toBe(4);
    expect(runs[3]?.labels?.gen).toBe("4");
    expect(loadState(bState).calls.filter((c) => c.op === "wt-create" && c.branch === "m-far").length).toBe(1);

    // retire with B offline: token back, the lead there not archived, said, a retire that did not finish
    const st2 = loadState(bState); st2.fail = { read: "connection closed", archive: "connection closed" }; writeFileSync(bState, JSON.stringify(st2));
    const r1 = await run("retire", "gamma/far");
    said_all.push(r1.out);
    expect(r1.code).not.toBe(0);
    expect(r1.out).toContain("was not archived: that host did not answer");
    expect(tokens()).toEqual([]);
    expect(readFileSync(join(led, "gamma", "far.jsonl"), "utf8")).toContain('"text":"retired: ');

    // the lead there is kept (parked): start refuses until a retire archives it there
    const sP = await run("start", "gamma/far", "--host", "here");
    said_all.push(sP.out);
    expect(sP.code).not.toBe(0);
    expect(sP.out).toContain("that a retire could not archive");
    // B is back: retire again archives it there, and lets it go
    const lastB = loadState(bState).calls.filter((c) => c.op === "run").at(-1)?.session?.agentId;
    const st3 = loadState(bState); st3.fail = {}; for (const a of st3.agents) a.status = "idle"; writeFileSync(bState, JSON.stringify(st3));
    const r2 = await run("retire", "gamma/far");
    said_all.push(r2.out);
    expect(r2.code).toBe(0);
    expect(loadState(bState).calls.filter((c) => c.op === "archive").map((c) => c.id)).toContain(lastB);

    // back to this machine: only once its lead is there does the ledger say so
    const stR = loadState(homeState); stR.fail = { run: "no such provider" }; writeFileSync(homeState, JSON.stringify(stR));
    const sR = await run("start", "gamma/far", "--host", "here");
    expect(sR.code).not.toBe(0);
    expect(readFileSync(join(led, "gamma", "far.jsonl"), "utf8")).not.toContain('"text":"host: here"');
    stR.fail = {}; writeFileSync(homeState, JSON.stringify({ ...loadState(homeState), fail: {} }));
    const s4 = await run("start", "gamma/far", "--host", "here");
    said_all.push(s4.out);
    expect(s4.code).toBe(0);
    expect(loadState(homeState).calls.filter((c) => c.op === "run").length).toBe(1);
    expect(readFileSync(join(led, "gamma", "far.jsonl"), "utf8")).toContain('"text":"host: here"');

    // A new mission has no handoff. Its first turn gets the goal and the chosen host owns its worktree.
    const fresh = await run("new", "gamma/fresh", "Build a clock", "--long", "--host", "srv-b");
    expect(fresh.code).toBe(0);
    const remote = loadState(bState).calls.filter(c => c.op === "run").at(-1);
    expect(remote?.session?.systemPrompt).not.toContain("Home Cloudflare choice");
    expect(remote?.prompt).not.toContain("Home Cloudflare choice");
    expect(remote?.prompt).toContain("fresh: Build a clock");
    expect(remote?.prompt).toContain("Write the mission page");
    expect(remote?.session?.systemPrompt).toContain(`\nWork and test only in the worktrees of this mission: ${termCalls.at(-1)?.cwd} on m-fresh, and each further doer in its own. Files there need no claim. Before each ship`);
    const registration = (key: string, agentId?: string) => remoteCaller(led,
      { MISSION_FAR_MISSION: key, MISSION_FAR_HOST: "srv-b", PASEO_AGENT_ID: agentId });
    expect(registration("gamma/fresh", remote?.session?.agentId)?.checkout)
      .toEqual({ dir: termCalls.at(-1)!.cwd, branch: "m-fresh" });
    expect(readFileSync(join(led, "gamma", "fresh.jsonl"), "utf8")).toContain("run: long");
    expect((await run("new", "gamma/home-away", "Use the clone", "--host", "hostb", "--main")).code).toBe(0);
    expect(loadState(bState).calls.filter(c => c.op === "run").at(-1)?.prompt).toContain("home-away: Use the clone");
    const main = loadState(bState).calls.filter(c => c.op === "run").at(-1);
    expect(main?.session?.systemPrompt).toContain(`\nWork and test only in ${termCalls.at(-1)?.cwd}.\n`);
    expect(main?.prompt).toContain(`main checkout on this host (${termCalls.at(-1)?.cwd})`);
    expect(registration("gamma/home-away", main?.session?.agentId)?.checkout)
      .toEqual({ dir: termCalls.at(-1)!.cwd, branch: "" });
    expect(readFileSync(join(led, "gamma", "home-away.jsonl"), "utf8")).toContain("main folder");
    // the first doer the human asks for with it (doer-reconcile): its request names the lead's own host, and holds there too
    writeFileSync(leadStateFile(led), JSON.stringify({ ...JSON.parse(readFileSync(leadStateFile(led), "utf8")), firstDoer: 1 }));
    const status = async (key: string) => JSON.parse((await run("doer", "status", key, "--json")).out);
    expect((await run("new", "gamma/pair", "Build a pair", "--host", "hostb", "--first-doer", "v1")).code).toBe(0);
    const pair = loadState(bState).agents.find((a) => a.labels.mission === "pair");
    expect(await status("gamma/pair")).toMatchObject({ state: "pending", leadId: pair?.id, serverId: "srv-b", workspaceId: pair?.workspaceId, doerId: null, stale: false });
    expect((await run("doer", "start", "gamma/pair", "brief")).out).toContain("the first doer of gamma/pair is pending");
    // no such host: surely no lead, so no request is left; a start that failed at B's daemon may have left one: it stays
    expect((await run("new", "gamma/nohost", "Stay away", "--host", "unknown", "--first-doer", "v1")).code).not.toBe(0);
    expect(await status("gamma/nohost")).toMatchObject({ state: "cancelled", leadId: null });
    const down = loadState(bState); down.fail = { run: "provider not logged in" }; writeFileSync(bState, JSON.stringify(down));
    expect((await run("new", "gamma/unsure", "Maybe", "--host", "hostb", "--first-doer", "v1")).code).not.toBe(0);
    expect(await status("gamma/unsure")).toMatchObject({ state: "pending", leadId: null });
    const up = loadState(bState); up.fail = {}; writeFileSync(bState, JSON.stringify(up));
    expect(loadState(bState).agents.filter((a) => a.labels.role === "doer")).toEqual([]);
    expect((await run("new", "gamma/missing", "Stay away", "--host", "unknown")).code).not.toBe(0);
    expect((await run("new", "gamma/bad", "No host", "--host")).code).not.toBe(0);
    expect(loadState(homeState).calls.filter(c => c.op === "run")).toHaveLength(1);

    // a ledger that names another host: new starts nowhere by itself, and --host there goes there (reporter-double)
    writeFileSync(join(led, "gamma", "noted.jsonl"), JSON.stringify({ t: "2026-12-14T10:00:00Z", kind: "step", stream: "-", by: "human", text: "host: hostb" }) + "\n");
    const ran = () => [homeState, bState].map((f) => loadState(f).calls.filter(c => c.op === "run").length), before = ran();
    const asked = await run("new", "gamma/noted", "Follow the ledger");
    expect([asked.code, asked.out.includes("gamma/noted is for host hostb, its ledger says. Run the same new with --host hostb to start it there, or with --host here"), ran()]).toEqual([1, true, before]);
    const noted = await run("new", "gamma/noted", "Follow the ledger", "--host", "hostb");
    expect([noted.code, loadState(homeState).calls.filter(c => c.op === "run").length]).toEqual([0, 1]);
    expect(loadState(bState).calls.filter(c => c.op === "run").at(-1)?.prompt).toContain("noted: Follow the ledger");

    // the token is never printed, nor written in a ledger
    const token = auth.slice("Bearer ".length);
    for (const o of said_all) expect(o).not.toContain(token);
    expect(readFileSync(join(led, "gamma", "far.jsonl"), "utf8")).not.toContain(token);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);

test("no clone at home: start --host reads the handoff on the host's clone; a clone with no remote works in its main folder", async () => {
  const dir = mkdtempSync(join(tmpdir(), "remote-start-nohome-")), led = join(dir, "led"), bRepo = join(dir, "b", "proj");
  try {
    for (const d of [join(dir, "home", ".paseo", "agents"), join(led, "gamma"), join(bRepo, "docs", "handoff")]) mkdirSync(d, { recursive: true });
    // B's clone has no remote and its branch is master (as the work repo); it has the handoff of far, none of none
    const git = (cwd: string, ...a: string[]) => spawnSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@invalid", ...a], { encoding: "utf8" });
    git(bRepo, "init", "-q", "-b", "master");
    writeFileSync(join(bRepo, "docs", "handoff", "far.md"), "# Handoff: far\n");
    git(bRepo, "add", "."); git(bRepo, "commit", "-q", "-m", "one");
    // home's config names the project, but home has no clone of it; an old ssh word for B is left out (b-drop-ssh)
    const cfgFile = join(dir, "config.json");
    writeFileSync(cfgFile, JSON.stringify({ projects: { gamma: join(dir, "not-here") }, ledgerDir: led, hosts: { hostb: { ssh: "hostb", serverId: "srv-b", port: 4567, projects: { gamma: bRepo } } } }));
    writeFileSync(leadStateFile(led), JSON.stringify({ pid: process.pid, port: 1, hosts: { hostb: { serverId: "srv-b", remotePort: 4567 } } }));
    const homeState = join(dir, "home.json"), bState = join(dir, "b.json");
    for (const f of [homeState, bState]) writeFileSync(f, JSON.stringify({ agents: [], workspaces: [], schedules: [], seq: 0, calls: [] }));
    let said = "";
    // a terminal on B: the probe runs there (here, in B's folder, with the slug as $1); the install and the removal only
    // say ok
    const probes: string[] = [];
    const term: TermOpen = async (_serverId, cwd) => ({
      plugin: async () => {
        const state = JSON.parse(readFileSync(leadStateFile(led), "utf8"));
        const records = JSON.parse(readFileSync(leadTokensFile(led), "utf8")).leads;
        const id = Object.values<any>(records).find(l => l.mission === "gamma/none")?.agentId;
        if (!id) return "";
        writeFileSync(leadStateFile(led), JSON.stringify({ ...state, linked: [id] }));
        return "mission-test";
      },
      run: async (script, args) => {
        const b = branchTerm(script, args, cwd);
        if (b) return b;
        if (!script.includes("mission-handoff")) return { code: 0, out: "mission-shim-ok" };
        probes.push(cwd);
        const r = spawnSync("sh", ["-c", script, "sh", ...args], { cwd, encoding: "utf8" });
        return { code: r.status, out: `${r.stdout}${r.stderr}`.trim() };
      },
      close: async () => {},
    });
    const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => hostLeads({ ...disk, out: (x) => { said += x; }, say: (l) => { said += l + "\n"; }, err: (x) => { said += x; } }, led, cfgFile, term) });
    const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port: manyPort(fakePort(homeState, NOW), [{ name: "host hostb", port: fakePort(bState, NOW), strict: false, serverId: "srv-b" }]).port, close: async () => {} }) }) });
    const cfg = loadConfig({ HOME: join(dir, "home"), MISSION_CONFIG: cfgFile });
    const app = mission({ cfg: { ...cfg, cacheDir: join(dir, "cache"), configFile: cfgFile }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
    const run = async (...argv: string[]): Promise<{ code: number; out: string }> => {
      said = "";
      let code = 0;
      const live = await createScope({ clock: makeTestClock({ now: NOW }), capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
      try { code = await live.run(app.main, { input: { argv, agentId: "", taskActor: "", cwd: dir } }); } catch (e) { said += String(e); code = -1; }
      await live.close();
      return { code, out: said };
    };
    const tokens = (): { mission: string }[] => { try { return Object.values(JSON.parse(readFileSync(leadTokensFile(led), "utf8")).leads); } catch { return []; } };

    const s1 = await run("start", "gamma/far", "--host", "hostb");
    expect(s1.out).not.toContain("origin/main does not resolve");
    expect(s1.code).toBe(0);
    // no worktree: the lead's workspace is the clone's main folder there, tagged as the mission's
    expect(loadState(bState).calls.filter((c) => c.op === "wt-create")).toEqual([]);
    expect(loadState(bState).calls.find((c) => c.op === "ws-create")).toMatchObject({ dir: bRepo });
    expect(s1.out).toContain(`Works in the main folder ${bRepo} on host hostb`);
    expect(probes).toEqual([bRepo]);
    const bRun = loadState(bState).calls.find((c) => c.op === "run");
    expect(String(bRun?.prompt ?? "")).toContain("You work in the main folder of the clone on this host");
    expect(String(bRun?.prompt ?? "")).not.toContain("git fetch origin main");
    expect(readFileSync(join(led, "gamma", "far.jsonl"), "utf8")).toContain(`"text":"host: hostb (main folder ${bRepo} there; gen `);
    expect(loadState(homeState).calls.filter((c) => c.op === "run")).toEqual([]);

    // a mission whose handoff is nowhere on B: refused, its token back, no lead
    const s2 = await run("start", "gamma/none", "--host", "hostb");
    expect(s2.code).not.toBe(0);
    expect(s2.out).toContain("docs/handoff/none.md is not in the main folder");
    expect(s2.out).toContain("Commit it there");
    expect(tokens().map((x) => x.mission)).toEqual(["gamma/far"]);
    expect(loadState(bState).calls.filter((c) => c.op === "run").length).toBe(1);

    // once it is there, the next start finds it in the main folder it uses already
    writeFileSync(join(bRepo, "docs", "handoff", "none.md"), "# Handoff: none\n");
    git(bRepo, "add", "."); git(bRepo, "commit", "-q", "-m", "two");
    // A newer controller advertises link support. It acknowledges only the new agent.
    const state = JSON.parse(readFileSync(leadStateFile(led), "utf8"));
    writeFileSync(leadStateFile(led), JSON.stringify({ ...state, linked: [] }));
    const s3 = await run("start", "gamma/none", "--host", "hostb");
    expect(s3.code).toBe(0);
    expect(s3.out).toContain(`Using main folder ${bRepo}`);
    const linked = loadState(bState).calls.filter(c => c.op === "run").at(-1);
    expect(linked?.labels?.missionLink).toBe("home");
    expect(linked?.session?.mcpServers?.mission).toBeUndefined();
    expect(linked?.prompt).toContain("mission_ tools from Paseo");
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);
