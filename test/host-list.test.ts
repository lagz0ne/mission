import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hostLead } from "../server/host-start.ts";
import { leadStateFile } from "../server/lead-mcp.ts";
import { brokerHosts, findHost, type HostWords, hostWordsOf, joinHosts, LEAD_PORT, paseoHosts } from "../server/host-list.ts";

const conf = (hosts: unknown): string => { const f = join(mkdtempSync(join(tmpdir(), "host-list-")), "config.json"); writeFileSync(f, JSON.stringify({ projects: {}, hosts })); return f; };

describe("host list", () => {
  test("the config's words: projects with full paths, a good port; an old ssh word is left out", () => {
    const w = hostWordsOf(conf({ b: { projects: { p: "/r/p", q: "rel" }, port: 47200 }, s: { ssh: "-oProxy=x", serverId: "srv_s", port: 0 } }));
    expect(w).toEqual([
      { key: "b", serverId: "", port: 47200, projects: { p: "/r/p" } },
      { key: "s", serverId: "srv_s", port: 0, projects: {} },
    ]);
    expect(hostWordsOf("/no/such/file")).toEqual([]);
  });

  test("Paseo's rows joined by label, serverId key or serverId word; others named by label; old entries kept unlisted", () => {
    const words: HostWords[] = [
      { key: "box", serverId: "", port: 0, projects: { p: "/r" } },
      { key: "srv_2", serverId: "", port: 47300, projects: {} },
      { key: "old", serverId: "srv_3", port: 0, projects: { p: "/x" } },
      { key: "gone", serverId: "srv_9", port: 0, projects: {} },
    ];
    const rows = [{ label: "box", serverId: "srv_1", online: true }, { label: "", serverId: "srv_2", online: false }, { label: "laptop", serverId: "srv_3", online: true }, { label: "new", serverId: "srv_4", online: true }];
    const j = joinHosts(words, rows);
    expect(j.map((h) => [h.name, h.serverId, h.listed, h.port])).toEqual([["box", "srv_1", true, LEAD_PORT], ["srv_2", "srv_2", true, 47300], ["old", "srv_3", true, LEAD_PORT], ["new", "srv_4", true, LEAD_PORT], ["gone", "srv_9", false, LEAD_PORT]]);
    // a broker only where Paseo links it and the config names a clone
    expect(brokerHosts(j)).toEqual([{ name: "box", serverId: "srv_1", port: LEAD_PORT, cwd: "/r" }, { name: "old", serverId: "srv_3", port: LEAD_PORT, cwd: "/x" }]);
    expect(findHost(j, "srv_4").name).toBe("new");
    expect(() => findHost(j, "nope")).toThrow("the hosts are box, gone, new, old, srv_2");
    expect(() => findHost([], "nope")).toThrow("Paseo links no host");
    expect(() => findHost([], "nope", false)).toThrow("has not listed Paseo's hosts yet");
  });

  test("names stay one host each: a serverId word wins over a label, a shared label goes by serverId", () => {
    const words: HostWords[] = [{ key: "box", serverId: "srv_2", port: 0, projects: { p: "/b" } }];
    const j = joinHosts(words, [{ label: "box", serverId: "srv_1", online: true }, { label: "other", serverId: "srv_2", online: true }, { label: "ubuntu", serverId: "srv_3", online: true }, { label: "ubuntu", serverId: "srv_4", online: true }]);
    expect(j.map((h) => [h.name, h.serverId, Object.keys(h.projects).length])).toEqual([["srv_1", "srv_1", 0], ["box", "srv_2", 1], ["ubuntu", "srv_3", 0], ["srv_4", "srv_4", 0]]);
    expect(new Set(j.map((h) => h.name)).size).toBe(j.length);
    expect(brokerHosts(j)).toEqual([{ name: "box", serverId: "srv_2", port: LEAD_PORT, cwd: "/b" }]);
  });

  test("a server that two entries name takes a fill when one of them says so; a word that is no name is still one", () => {
    const S = "srv_1", row = [{ label: "box", serverId: S, online: true }], two = (a: object, b: object, rows = row) => joinHosts(hostWordsOf(conf({ a: { serverId: S }, ...a, ...b })), rows).map((h) => [h.name, h.fill]);
    const one = (a: object, b: object, rows = row) => joinHosts(hostWordsOf(conf({ ...a, ...b })), rows).map((h) => [h.name, h.fill]);
    for (const [x, y] of [[{ box: {} }, { [S]: { fill: "home" } }], [{ [S]: { fill: "home" } }, { box: {} }], [{ box: { fill: "home" } }, { [S]: {} }]] as const) expect(one(x, y).map(([, f]) => f)).toEqual(["home"]);
    expect(two({ box: { fill: "home" } }, {})).toEqual([["a", "home"]]); expect(two({ [S]: { fill: "home" } }, {}, [])).toEqual([["a", "home"]]); expect(two({}, { b: { serverId: S, fill: "home" } })).toEqual([["a", "home"], ["b", "home"]]);
    // a label that another host's entry has is not this one's
    const rows = [...row, { label: "box", serverId: "srv_2", online: true }]; expect(one({ box: { fill: "home" } }, {}, rows)).toEqual([["box", "home"], ["srv_2", undefined]]);
    for (const [word, is] of [["", "?"], [null, "?"], [7, "?"], ["home", "home"]]) { expect(hostWordsOf(conf({ box: { fill: word } }))[0]!.fill).toBe(is as string); expect(one({ box: { fill: word } }, {})).toEqual([["box", is as string]]); }
    expect("fill" in joinHosts(hostWordsOf(conf({ box: {} })), row)[0]!).toBe(false);
  });

  test("Paseo's rows: online from status, rows with no serverId left out", async () => {
    const origin = { listHosts: async () => ({ hosts: [{ label: "a", serverId: "s1", status: "online" }, { label: "b", serverId: "s2", status: "offline" }, { label: "c" }] }) };
    expect(await paseoHosts(origin)).toEqual([{ label: "a", serverId: "s1", online: true }, { label: "b", serverId: "s2", online: false }]);
  });
});

describe("a start on a host from the list (hostLead)", () => {
  const base = mkdtempSync(join(tmpdir(), "host-lead-")), ledgerDir = join(base, "led");
  mkdirSync(ledgerDir);
  const configFile = conf({ box: { port: 47300, projects: { p: "/r/p" } }, viassh: { ssh: "u@h", serverId: "srv_s", projects: { p: "/r/p" } } });
  const state = (hosts: unknown) => writeFileSync(leadStateFile(ledgerDir), JSON.stringify({ pid: process.pid, port: 1, hosts, paseo: [{ label: "box", serverId: "srv_1", online: true }, { label: "viassh", serverId: "srv_s", online: true }, { label: "Big Box", serverId: "srv_9", online: true }] }));
  const go = (host: string) => hostLead({ ledgerDir, configFile, mission: "p/m", project: "p", host, taken: [] });

  test("no controller: says how to start it", () => {
    expect(() => go("box")).toThrow("the controller does not run here: mission daemon start");
  });

  test("a broker host by its label: its port in the URL, the MCP tools only (no terminal), the token taken back on revoke", async () => {
    state({ box: { serverId: "srv_1", remotePort: LEAD_PORT } });
    const plan = go("box");
    expect([plan.name, plan.serverId, plan.repo, plan.mcp.url, plan.install]).toEqual(["box", "srv_1", "/r/p", `http://127.0.0.1:${LEAD_PORT}/mcp`, undefined]);
    await plan.revoke();
  });

  test("a host whose config still names ssh: the ssh word is left out, the host goes by its broker", async () => {
    state({ viassh: { serverId: "srv_s", remotePort: LEAD_PORT } });
    const plan = go("viassh");
    expect([plan.name, plan.serverId, plan.mcp.url, plan.install]).toEqual(["viassh", "srv_s", `http://127.0.0.1:${LEAD_PORT}/mcp`, undefined]);
    await plan.revoke();
  });

  test("refusals: its link down, no clone, a label that is no name, an unknown host", () => {
    state({});
    expect(() => go("box")).toThrow("the link to box is down (the controller is trying again; mission daemon status shows the hosts it holds): start the lead again soon. If it stays down, port 47300 may be taken there: give it another one in the config (hosts.box.port)");
    expect(() => go("srv_9")).toThrow("has no clone of p");
    expect(() => go("viassh")).toThrow(`port ${LEAD_PORT} may be taken there: give it another one in the config (hosts.viassh.port)`);
    expect(() => go("nope")).toThrow("the hosts are Big Box, box, viassh");
  });
});
