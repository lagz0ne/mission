// lead-mcp's hosts that have no ssh (server/lead-mcp.ts brokerHostsOf): reached through Paseo's link and a broker.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { brokerHostsOf } from "../server/lead-mcp.ts";

const dir = mkdtempSync(join(tmpdir(), "mission-broker-hosts-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("a host with serverId, port and a clone, and no ssh, is a broker host", () => {
  const f = join(dir, "config.json");
  writeFileSync(f, JSON.stringify({ hosts: {
    relay: { serverId: "srv_a", port: 47100, projects: { p: "/clones/p" } },
    viaSsh: { ssh: "box", serverId: "srv_b", port: 47101, projects: { p: "/clones/p" } },
    noPort: { serverId: "srv_c", projects: { p: "/clones/p" } },
    noClone: { serverId: "srv_d", port: 47102 },
    relative: { serverId: "srv_e", port: 47103, projects: { p: "clones/p" } },
  } }));
  expect(brokerHostsOf(f)).toEqual([{ name: "relay", serverId: "srv_a", port: 47100, cwd: "/clones/p" }]);
});

test("no config, or no hosts: none", () => {
  expect(brokerHostsOf(join(dir, "missing.json"))).toEqual([]);
  const f = join(dir, "empty.json");
  writeFileSync(f, "{}");
  expect(brokerHostsOf(f)).toEqual([]);
});
