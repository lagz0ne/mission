// A retire takes back a far lead's token, then removes its file on the host: by ssh where the config has it, else by a
// terminal there (server/host-start.ts hostLeads revokeLeads, leg b-term-retire).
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
  test("a host with no ssh: the file goes by a terminal there; one with ssh: by ssh", async () => {
    const { dir, cfg } = setup(), opened: string[] = [], scripts: string[] = [], sshTo: string[] = [];
    let closed = 0;
    const ssh = (dest: string, script: string) => { sshTo.push(dest + " " + script); return { code: 0, out: "mission-shim-ok" }; };
    const hostTerm = async (sid: string) => {
      opened.push(sid);
      return { run: async (script: string) => { scripts.push(script); return { code: 0, out: "mission-shim-ok" }; }, close: async () => { closed++; } };
    };
    const h = hostLeads({} as Host, dir, cfg, undefined, ssh as never, undefined, hostTerm as never);
    expect(await h.revokeLeads?.("p/x")).toBe(2);
    expect(opened).toEqual(["srv_far"]);
    expect(scripts.length).toBe(1);
    expect(scripts[0]).toContain(FAR + ".json");
    expect(scripts[0]).not.toContain(NEAR);
    expect(closed).toBe(1);
    expect(sshTo.length).toBe(1);
    expect(sshTo[0]).toStartWith("near-dest ");
    expect(sshTo[0]).toContain(NEAR);
    expect(h.farLeadOf?.("p/x")).toBeNull();
  });

  test("a terminal that fails: the tokens are gone all the same, and the retire goes on", async () => {
    const { dir, cfg } = setup();
    const ssh = () => ({ code: 0, out: "mission-shim-ok" });
    const h = hostLeads({} as Host, dir, cfg, undefined, ssh as never, undefined, (async () => { throw new Error("no workspace"); }) as never);
    expect(await h.revokeLeads?.("p/x")).toBe(2);
    expect(h.farLeadOf?.("p/x")).toBeNull();
  });

  test("a terminal whose run hangs is closed when the wait ends", async () => {
    const { dir, cfg } = setup();
    let closed = 0;
    const ssh = () => ({ code: 0, out: "mission-shim-ok" });
    const hostTerm = async () => ({ run: () => new Promise<never>(() => {}), close: async () => { closed++; } });
    const h = hostLeads({} as Host, dir, cfg, undefined, ssh as never, undefined, hostTerm as never);
    const t0 = Date.now();
    expect(await h.revokeLeads?.("p/x")).toBe(2);
    expect(Date.now() - t0).toBeLessThan(17_000);
    expect(closed).toBe(1);
  }, 20_000);

  test("no way to the host's terminals: the tokens go, no wait", () => {
    const { dir, cfg } = setup();
    const ssh = () => ({ code: 0, out: "mission-shim-ok" });
    const h = hostLeads({} as Host, dir, cfg, undefined, ssh as never);
    expect(h.revokeLeads?.("p/x")).toBe(2);
  });
});
