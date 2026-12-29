import { createScope } from "@tinkered/core";
import { mcpTool } from "../cmds/mcp.ts";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadConfig } from "../server/core/config.ts";
import { serveLeadMcp, tokenStore, leadTokensFile } from "../server/lead-mcp.ts";
import { doerAccess, doerCredentials } from "../server/remote-doer.ts";
import { reviewTarget } from "../shared/review.ts";

test("a remote handover never runs Git at home", async () => {
  const git = (): never => { throw Error("unexpected Git lookup"); };
  const target = await reviewTarget(git, "", "doer", "ready for check deadbeef", () => false, true);
  expect(target.target).toBe("remote-doer");
});

test("a remote doer under a home lead writes only while its separate grant and live assignment agree", async () => {
  const dir = mkdtempSync(join(tmpdir(), "remote-doer-")), mission = "p/one", serverId = "srv-test", agentId = "ccccccc3-1111-4111-8111-111111111111";
  const cfg = loadConfig({ HOME: dir });
  cfg.projects = { p: dir }; cfg.ledgerDir = join(dir, "led");
  mkdirSync(join(dir, "docs/handoff"), { recursive: true });
  mkdirSync(join(cfg.ledgerDir, "p"), { recursive: true });
  const ledger = join(cfg.ledgerDir, "p/one.jsonl"), page = join(dir, "docs/handoff/one.md");
  const entry = (leg: string, state: string, by: string) => JSON.stringify({ kind: "leg", stream: "-", leg, state, by, text: leg, t: "2026-12-20T02:00:00Z" });
  writeFileSync(ledger, entry("build", "next", "human") + "\n" + entry("busy", "now", "paseo-aaaaaaa") + "\n");
  const line = "Doer: aaaaaaa1 (12-20); second: bbbbbbb2 (12-20) app; third: " + agentId + " (12-20) docs";
  writeFileSync(page, line);
  const record = (id: string, host: string, day: number, role = "doer") => ({ host, id, createdAt: `2026-12-0${day}T02:00:00Z`, labels: { project: "p", mission: "one", role }, metadata: { mission: { key: mission, role, workspace: "w-" + id } }, workspaceId: "w-" + id, status: "idle" });
  const me = record(agentId, serverId, 4);
  const home = [record("lead0001", "home", 1, "lead"), record("aaaaaaa1", "home", 2), record("bbbbbbb2", "home", 3)];
  let roster = [...home, me];
  const creds = doerCredentials(cfg.ledgerDir), tokens = tokenStore(leadTokensFile(cfg.ledgerDir));
  const token = creds.issue({createdAt:me.createdAt, mission, serverId, agentId });
  expect(tokens.find(token)).toBeNull();
  expect(() => creds.issue({createdAt:me.createdAt,mission,serverId,agentId:agentId.slice(0,7)})).toThrow();
  let edit = 0, down = false, revoke = false, reads = 0, stale = false;
  const access = doerAccess(cfg, async () => {
    if (edit && ++edit === 3) writeFileSync(ledger,entry("build","next","human").replace('"text":"build"','"text":"changed"')+"\n",{flag:"a"});
    if (stale && ++reads > 1) return home;
    if (down) throw new Error("offline");
    if (revoke) creds.withdraw(agentId);
    return roster;
  });
  const scope = await createScope({ capsules: [mcpTool] }).ready;
  const server = await serveLeadMcp({ scope, tokens, doers: access });
  let seq = 0;
  const post = async (name: string, args: Record<string, unknown>, headers: Record<string, string> = {}, path = "/doer", secret = token) => {
    const r = await fetch(`http://127.0.0.1:${server.port}${path}`, { method: "POST", headers: { authorization: "Bearer " + secret, "content-type": "application/json", ...headers },
      body: JSON.stringify({ id: ++seq, jsonrpc: "2.0", method: "tools/call", params: { name, arguments: args } }) });
    const body = await r.json() as any;
    return r.ok && body.result?.isError === false;
  };
  const note = { mission, leg: "build", text: "found: allowed" };
  try {
    const list = await fetch(`http://127.0.0.1:${server.port}/doer`, {
      method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ id: ++seq, jsonrpc: "2.0", method: "tools/list" }),
    });
    const catalog = await list.json() as { result: { tools: { name: string }[] } };
    const names = catalog.result.tools.map(t => t.name);
    expect(names).toContain("leg");
    for (const name of ["claim", "free", "who"]) {
      expect(names).not.toContain(name);
      expect(await post(name, { mission, paths: ["a.ts"], leg: "build" })).toBe(false);
    }
    edit = 1;
    expect(await post("leg", { mission, leg: "build", state: "now" })).toBe(false);
    edit = 0;
    expect(await post("leg", { mission, leg: "build", state: "now" })).toBe(true);
    const beforeReady = readFileSync(ledger, "utf8"), sha = "a".repeat(40);
    const ready = await access.run(token, ["leg", mission, "build", "now", "ready for check " + sha]);
    expect(ready).toEqual({ code: 1, out: "", err: "mission: build needs a passing behavior check. Ask your lead to check " + sha + " at home, then send this line again.\n" });
    expect(readFileSync(ledger, "utf8")).toBe(beforeReady);
    expect(await post("note", note)).toBe(true);
    expect(await post("open", { mission, leg:"build", stream:"build.1", text:"docs" })).toBe(true);
    expect(await post("log", { mission, stream:"build.1", text:"done" })).toBe(true);
    expect(await post("close", { mission, stream:"build.1", text:"docs" })).toBe(true);
    expect(await post("leg", { mission, leg: "build", state: "done" })).toBe(false);
    expect(await post("send", { mission: "p/other", text: "please reply" })).toBe(false);
    // An adopted one counts from its adoption: made first, it is still the second, here and for its own grant.
    const adopted = (a: typeof me, born: string) => ({ ...a, createdAt: born, metadata: { mission: { ...a.metadata.mission, since: a.createdAt } } });
    roster = [home[0]!, home[1]!, adopted(home[2]!, "2026-11-01T00:00:00Z"), me];
    expect(await post("note", note)).toBe(true);
    roster = [...home, adopted(me, "2026-11-01T00:00:00Z")];
    expect(await post("note", note)).toBe(true);
    // The home daemon returns unarchived doers at rest. They still occupy their slots.
    for (const host of ["home", "beside"]) {
      roster = [home[0]!, { ...home[1]!, host, status: "closed" }, home[2]!, me];
      expect(await post("note", note)).toBe(true);
      const held = readFileSync(ledger, "utf8");
      writeFileSync(page, "Doer: bbbbbbb2 (12-20); second: " + agentId + " (12-20) docs");
      expect(await post("note", note)).toBe(false);
      expect(readFileSync(ledger, "utf8")).toBe(held);
      writeFileSync(page, line);
    }
    // up to five doers, home's and remote ones together; a sixth, or one the page does not name, stops the write
    const fourth = record("ddddddd4", "home", 5), fifth = record("eeeeeee5", "home", 6);
    const longer = line + "; fourth: ddddddd4 (12-20) tests; fifth: eeeeeee5 (12-20) bench";
    for (const [n, text, ok] of [[1, longer.split("; fifth:")[0]!, true], [2, longer, true], [2, longer.split("; fifth:")[0]!, false], [3, longer, false]] as const) {
      writeFileSync(page, text);
      roster = [...home, me, ...[fourth, fifth, record("fffffff6", "home", 7)].slice(0, n)];
      expect(await post("note", note)).toBe(ok);
    }
    writeFileSync(page, line);
    roster = [...home, me];
    const stream = (name:string,leg:string,check = "") => JSON.stringify({ kind:"open",stream:name,leg,check,by:"human",text:"work",t:"2026-12-23T00:00:00Z" });
    writeFileSync(ledger, [stream("busy.1","busy"),stream("checked","build","false")].join("\n")+"\n",{flag:"a"});
    const before = readFileSync(ledger, "utf8");
    expect(before).toContain("paseo-ccccccc@srv-test");
    expect(await post("log", { mission, stream:"-", text:"worktree: /tmp/foo on main" })).toBe(false);
    expect(await post("log", { mission, stream:"busy.1", text:"wrong owner" })).toBe(false);
    expect(await post("close", { mission, stream:"checked", text:"no" })).toBe(false);
    stale = true;
    expect(await post("note", note)).toBe(false);
    stale = false;
    const absent = "ddddddd4-1111-4111-8111-111111111111";
    creds.issue({ mission, serverId, agentId:absent, createdAt:me.createdAt });
    expect(await post("note", note)).toBe(false);
    creds.withdraw(absent);
    for (const lead of [{...home[0]!,status:"stopped"},{...home[0]!,metadata:me.metadata}]) {
      roster = [lead,...home.slice(1),me];
      expect(await post("note", note)).toBe(false);
    }
    roster = [...home,me];
    expect(await post("open", { mission, leg: "busy", stream: "busy.2", text: "wrong owner" })).toBe(false);
    expect(await post("leg", { mission, leg: "build", state: "cut", what: "no" })).toBe(false);
    expect(await post("doer", { mission, action: "stop" })).toBe(false);
    expect(await post("note", { ...note, mission: "p/two" })).toBe(false);
    expect(await post("note", { ...note, agentId:"wrong" })).toBe(false);
    expect(await post("note", note, {}, "/doer", tokens.mint({ mission, serverId, agentId }))).toBe(false);
    tokens.revoke(() => true);
    for (const key of ["x-mission-doer", "x-mission-host", "x-mission-mission"]) expect(await post("note", note, { [key]: "wrong" })).toBe(false);
    for (const path of ["/mcp", "/s/tools"]) expect(await post("note", note, {}, path)).toBe(false);
    expect(await post("note", note, { "x-mission-doer": agentId }, "/doer", "unknown")).toBe(false);
    writeFileSync(page, line.split("; third:")[0]!);
    expect(await post("note", note)).toBe(false);
    writeFileSync(page, line);
    for (const bad of [home, [...home,{...me,id:agentId+"a"}], [...home,{...me,workspaceId:"other"}], [...home,{...me,status:"stopped"}], [...home, { ...me, host: "moved" }], [...home, { ...me, status: "archived" }], [...home, { ...me, metadata: { mission: { ...me.metadata.mission, role: "retired" } } }], [...home, me, me], [...home, me, record("other000", "home", 2)]]) {
      roster = bad;
      expect(await post("note", note)).toBe(false);
    }
    roster = [...home, me];
    down = true;
    expect(await post("note", note)).toBe(false);
    down = false; revoke = true;
    expect(await post("note", note)).toBe(false);
    expect(await post("note", note)).toBe(false);
    expect(readFileSync(ledger, "utf8")).toBe(before);
  } finally { await server.close(); await scope.close(); rmSync(dir, { recursive: true, force: true }); }
});

const statusCases = ["lead", "doer"].flatMap(role =>
  ["closed", "unexpected", "error", "initializing", ""].flatMap(status =>
    [1, 2].map(read => ({ role, status, read, allowed: false }))));
statusCases.push({ role: "replacements", status: "running", read: 1, allowed: true });

test.each(statusCases)("remote write checks $role status '$status' at read $read", async ({ role, status, read, allowed }) => {
  const dir = mkdtempSync(join(tmpdir(), "doer-status-"));
  try {
    const mission = "p/one", serverId = "srv-test", agentId = "ccccccc3-1111-4111-8111-111111111111";
    const cfg = loadConfig({ HOME: dir });
    cfg.projects = { p: dir };
    cfg.ledgerDir = join(dir, "led");
    mkdirSync(join(dir, "docs/handoff"), { recursive: true });
    mkdirSync(join(cfg.ledgerDir, "p"), { recursive: true });
    const ledger = join(cfg.ledgerDir, "p/one.jsonl");
    const original = JSON.stringify({ kind: "leg", leg: "build", state: "next", text: "build", by: "human", t: "2026-12-20T02:00:00Z" }) + "\n";
    writeFileSync(ledger, original);
    writeFileSync(join(dir, "docs/handoff/one.md"), "Doer: " + agentId + " (12-20)");
    const createdAt = "2026-12-20T01:00:00Z";
    const agent = (id: string, role: string, host: string, status: string) => ({
      id, host, status, createdAt, workspaceId: id,
      labels: { project: "p", mission: "one", role },
      metadata: { mission: { key: mission, role, workspace: id } },
    });
    const token = doerCredentials(cfg.ledgerDir).issue({ mission, serverId, agentId, createdAt });
    let reads = 0;
    const access = doerAccess(cfg, async () => {
      reads++;
      const state = (which: string) => reads >= read && (role === which || role === "replacements") ? status : "idle";
      return [
        ...(allowed ? [agent("old-lead", "lead", "home", "closed"), agent("old-doer", "doer", serverId, "closed")] : []),
        agent("new-lead", "lead", "home", state("lead")),
        agent(agentId, "doer", serverId, state("doer")),
      ];
    });
    const write = access.run(token, ["note", mission, "build", "found: fresh"]);
    if (allowed) {
      expect((await write).code).toBe(0);
      expect(readFileSync(ledger, "utf8")).toContain("found: fresh");
    } else {
      await expect(write).rejects.toThrow("remote doer unavailable");
      expect(readFileSync(ledger, "utf8")).toBe(original);
    }
    expect(reads).toBeGreaterThanOrEqual(read);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
