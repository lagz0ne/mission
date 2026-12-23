// The controller's broker hosts (server/lead-mcp.ts startLeadMcp): Paseo's hosts joined with the config, looked at
// again; a keeper for each new host, the old one closed when its host goes or its words change.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createScope } from "@tinkered/core";

import { mcpTool } from "../cmds/mcp.ts";
import { leadStateFile, readLeadState, startLeadMcp } from "../server/lead-mcp.ts";

// a scope of the tools that runs nothing: these tests make no call
const scope = createScope({ capsules: [mcpTool] }).ready;

const dir = mkdtempSync(join(tmpdir(), "mission-broker-hosts-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("keepers follow Paseo's hosts and the config's words; close ends them all", async () => {
  const configFile = join(dir, "config.json"), ledgerDir = join(dir, "led");
  mkdirSync(ledgerDir);
  const words = (hosts: unknown) => writeFileSync(configFile, JSON.stringify({ projects: {}, hosts }));
  words({ box: { projects: { p: "/r/p" } }, new: { projects: { p: "/r/n" } }, bare: {} });
  let rows: unknown[] = [{ label: "box", serverId: "srv_1", status: "online" }, { label: "bare", serverId: "srv_2", status: "online" }];
  let opened = 0, closedClients = 0;
  const daemon = async () => { opened++; return { c: { listHosts: async () => ({ hosts: rows }) }, close: async () => { closedClients++; } }; };
  const log: string[] = [];
  const keep = (o: any) => { log.push(`start ${o.serverId}:${o.leadPort}:${o.cwd}`); o.onState({ up: true }); return { close: async () => { log.push(`close ${o.serverId}`); } }; };
  const s = await startLeadMcp({ ledgerDir, configFile, daemon, keep: keep as any, hostsMs: 3_600_000, scope: await scope });
  try {
    await s.look();
    expect(log).toEqual(["start srv_1:47100:/r/p"]);
    expect(readLeadState(ledgerDir)?.hosts).toEqual({ box: { serverId: "srv_1", remotePort: 47100 } });
    expect(readLeadState(ledgerDir)?.paseo?.map((r) => r.label)).toEqual(["box", "bare"]);
    // when each host was last online at a look, and when the controller started and last looked (a recover reads them)
    const s1 = readLeadState(ledgerDir);
    expect(Object.keys(s1?.seen ?? {})).toEqual(["srv_1", "srv_2"]);
    expect(s1?.seen?.srv_1).toBe(s1?.lookedAt);
    expect(s1?.since).toBeLessThanOrEqual(s1?.lookedAt ?? 0);
    // box goes from Paseo, new comes
    rows = [{ label: "new", serverId: "srv_3", status: "offline" }];
    await Bun.sleep(5);
    await s.look();
    // an offline host is not seen; the ones seen before keep their time
    const s2 = readLeadState(ledgerDir);
    expect(Object.keys(s2?.seen ?? {})).toEqual(["srv_1", "srv_2"]);
    expect(s2?.seen?.srv_1).toBe(s1?.seen?.srv_1);
    expect(s2?.lookedAt).toBeGreaterThan(s1?.lookedAt ?? 0);
    expect(log.slice(1)).toEqual(["close srv_1", "start srv_3:47100:/r/n"]);
    expect(Object.keys(readLeadState(ledgerDir)!.hosts)).toEqual(["new"]);
    // its port changes in the config: a new keeper
    words({ new: { projects: { p: "/r/n" }, port: 47200 } });
    await s.look();
    expect(log.slice(3)).toEqual(["close srv_3", "start srv_3:47200:/r/n"]);
    // nothing changes: nothing restarts
    await s.look();
    expect(log).toHaveLength(5);
    expect(opened).toBe(closedClients);
  } finally { await s.close(); }
  expect(log.at(-1)).toBe("close srv_3");
  expect(existsSync(leadStateFile(ledgerDir))).toBe(false);
});

test("a look that hangs ends at its deadline; the next look works, the late rows are dropped", async () => {
  const configFile = join(dir, "config3.json"), ledgerDir = join(dir, "led3"), said: string[] = [];
  mkdirSync(ledgerDir);
  writeFileSync(configFile, JSON.stringify({ projects: {}, hosts: { box: { projects: { p: "/r" } } } }));
  let hang = true;
  const started: string[] = [];
  const daemon = async () => ({ c: { listHosts: () => hang ? new Promise(() => {}) : Promise.resolve({ hosts: [{ label: "box", serverId: "srv_1", status: "online" }] }) }, close: async () => {} });
  const s = await startLeadMcp({ ledgerDir, configFile, daemon, say: (l) => said.push(l), keep: ((o: any) => { started.push(o.serverId); return { close: async () => {} }; }) as any, hostsMs: 3_600_000, lookMs: 50, scope: await scope });
  try {
    await s.look();
    expect(said.some((l) => l.includes("a look took over"))).toBe(true);
    expect(started).toEqual([]);
    hang = false;
    await s.look();
    expect(started).toEqual(["srv_1"]);
  } finally { await s.close(); }
});

test("a daemon that cannot list: no keeper, said once a look, the state stays", async () => {
  const configFile = join(dir, "config2.json"), ledgerDir = join(dir, "led2"), said: string[] = [];
  mkdirSync(ledgerDir);
  writeFileSync(configFile, JSON.stringify({ projects: {}, hosts: { box: { projects: { p: "/r" } } } }));
  const s = await startLeadMcp({ ledgerDir, configFile, daemon: async () => { throw new Error("no socket"); }, say: (l) => said.push(l), keep: (() => { throw new Error("no keeper wanted"); }) as any, hostsMs: 3_600_000, scope: await scope });
  try {
    await s.look();
    expect(said.some((l) => l.includes("cannot list Paseo's hosts: no socket"))).toBe(true);
    expect(JSON.parse(readFileSync(leadStateFile(ledgerDir), "utf8")).hosts).toEqual({});
  } finally { await s.close(); }
});
