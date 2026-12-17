// A retire takes back a far lead's token, then removes its file on the host by a terminal there (server/host-start.ts
// hostLeads revokeLeads, leg b-term-retire). A config that still names ssh for a host changes nothing (b-drop-ssh).
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hostLeads } from "../server/host-start.ts";
import { leadTokensFile, tokenStore } from "../server/lead-tokens.ts";
import type { Host } from "../src/mission/types.ts";

const FAR = "11111111-2222-4333-8444-555555555555", NEAR = "66666666-7777-4888-8999-aaaaaaaaaaaa";

function setup(): { dir: string; cfg: string } {
  const dir = mkdtempSync(join(tmpdir(), "revoke-term-")), cfg = join(dir, "config.json");
  writeFileSync(cfg, JSON.stringify({ hosts: { far: { serverId: "srv_far" }, near: { ssh: "near-dest", serverId: "srv_near" } } }));
  const s = tokenStore(leadTokensFile(dir));
  s.mint({ mission: "p/x", agentId: FAR, serverId: "srv_far", name: "far" });
  s.mint({ mission: "p/x", agentId: NEAR, serverId: "srv_near", name: "near" });
  return { dir, cfg };
}

describe("revokeLeads", () => {
  test("each host's files go by a terminal there, also a host whose config still names ssh", async () => {
    const { dir, cfg } = setup(), opened: string[] = [], scripts: string[] = [];
    let closed = 0;
    const hostTerm = async (sid: string) => {
      opened.push(sid);
      return { run: async (script: string) => { scripts.push(script); return { code: 0, out: "mission-shim-ok" }; }, close: async () => { closed++; } };
    };
    const h = hostLeads({} as Host, dir, cfg, undefined, undefined, hostTerm as never);
    expect(await h.revokeLeads?.("p/x")).toBe(2);
    expect(opened.sort()).toEqual(["srv_far", "srv_near"]);
    expect(scripts.length).toBe(2);
    expect(scripts.find((s) => s.includes(FAR + ".json"))).not.toContain(NEAR);
    expect(scripts.find((s) => s.includes(NEAR + ".json"))).not.toContain(FAR);
    expect(closed).toBe(2);
    expect(h.farLeadOf?.("p/x")).toBeNull();
  });

  test("a terminal that fails: the tokens are gone all the same, and the retire goes on", async () => {
    const { dir, cfg } = setup();
    const h = hostLeads({} as Host, dir, cfg, undefined, undefined, (async () => { throw new Error("no workspace"); }) as never);
    expect(await h.revokeLeads?.("p/x")).toBe(2);
    expect(h.farLeadOf?.("p/x")).toBeNull();
  });

  test("a terminal whose run hangs is closed when the wait ends", async () => {
    const { dir, cfg } = setup();
    let closed = 0;
    const hostTerm = async () => ({ run: () => new Promise<never>(() => {}), close: async () => { closed++; } });
    const h = hostLeads({} as Host, dir, cfg, undefined, undefined, hostTerm as never);
    const t0 = Date.now();
    expect(await h.revokeLeads?.("p/x")).toBe(2);
    expect(Date.now() - t0).toBeLessThan(17_000);
    // one terminal for each host, each closed
    expect(closed).toBe(2);
  }, 20_000);

  test("no way to the host's terminals: the tokens go, no wait", () => {
    const { dir, cfg } = setup();
    const h = hostLeads({} as Host, dir, cfg);
    expect(h.revokeLeads?.("p/x")).toBe(2);
  });
});
