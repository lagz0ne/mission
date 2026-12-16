// The MCP servers of Mission's config (server/mcp-list.ts): what reads, what is left out and why, and the grant.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { grantedTo, grantOf, mcpListOf, mcpServersOf } from "../server/mcp-list.ts";

const dir = mkdtempSync(join(tmpdir(), "mcp-list-"));
afterAll(() => rmSync(dir, { recursive: true }));

const cfg = {
  mcp: {
    docs: { host: "far", url: "http://127.0.0.1:8931/mcp", missions: ["proj/*"] },
    db: { host: "home", command: "/usr/bin/db-mcp", args: ["--ro"], envFile: "/etc/db-mcp.env", missions: ["proj/one", "other/two"] },
  },
};

describe("the list", () => {
  test("an HTTP server and a stdio one read as written", () => {
    const l = mcpListOf(cfg);
    expect(l.errors).toEqual([]);
    expect(l.servers).toEqual([
      { name: "docs", host: "far", reach: { kind: "http", url: "http://127.0.0.1:8931/mcp" }, missions: ["proj/*"] },
      { name: "db", host: "home", reach: { kind: "stdio", command: "/usr/bin/db-mcp", args: ["--ro"], envFile: "/etc/db-mcp.env" }, missions: ["proj/one", "other/two"] },
    ]);
  });
  test("no mcp is no servers and no errors; mcp that is not an object is one error", () => {
    expect(mcpListOf({ projects: {} })).toEqual({ servers: [], errors: [] });
    expect(mcpListOf({ mcp: [] }).errors).toHaveLength(1);
  });
  test("an entry that does not read is left out with its reason; the others stay", () => {
    const bad: Record<string, unknown> = {
      ok: { host: "far", url: "http://localhost:9000", missions: ["p/s"] },
      Upper: { host: "far", url: "http://127.0.0.1:1/mcp", missions: ["p/s"] },
      login: { host: "far", url: "http://127.0.0.1:1/mcp", missions: ["p/s"], env: { TOKEN: "x" } },
      head: { host: "far", url: "http://127.0.0.1:1/mcp", missions: ["p/s"], headers: { authorization: "x" } },
      odd: { host: "far", url: "http://127.0.0.1:1/mcp", missions: ["p/s"], color: "red" },
      nohost: { url: "http://127.0.0.1:1/mcp", missions: ["p/s"] },
      nomis: { host: "far", url: "http://127.0.0.1:1/mcp", missions: [] },
      star: { host: "far", url: "http://127.0.0.1:1/mcp", missions: ["*"] },
      path: { host: "far", url: "http://127.0.0.1:1/mcp", missions: ["../etc"] },
      both: { host: "far", url: "http://127.0.0.1:1/mcp", command: "x", missions: ["p/s"] },
      neither: { host: "far", missions: ["p/s"] },
      far: { host: "far", url: "http://10.0.0.5:1/mcp", missions: ["p/s"] },
      https: { host: "far", url: "https://127.0.0.1:1/mcp", missions: ["p/s"] },
      bigport: { host: "far", url: "http://127.0.0.1:70000/mcp", missions: ["p/s"] },
      httpargs: { host: "far", url: "http://127.0.0.1:1/mcp", args: ["a"], missions: ["p/s"] },
      args: { host: "far", command: "x", args: [1], missions: ["p/s"] },
      envrel: { host: "far", command: "x", envFile: "rel.env", missions: ["p/s"] },
      nocmd: { host: "far", command: "", missions: ["p/s"] },
      query: { host: "far", url: "http://127.0.0.1:1/mcp?api_key=sk-1", missions: ["p/s"] },
      frag: { host: "far", url: "http://127.0.0.1:1/mcp#x", missions: ["p/s"] },
      userinfo: { host: "far", url: "http://localhost:80@evil.example/mcp", missions: ["p/s"] },
      cmdenv: { host: "far", command: "API_KEY=sk-1 db-mcp", missions: ["p/s"] },
      argtok: { host: "far", command: "db-mcp", args: ["--token", "ghp_x"], missions: ["p/s"] },
      argkey: { host: "far", command: "db-mcp", args: ["--api-key=sk-1"], missions: ["p/s"] },
      arguser: { host: "far", command: "db-mcp", args: ["-u", "user:password"], missions: ["p/s"] },
      arghead: { host: "far", command: "db-mcp", args: ["-H", "X-Thing: y"], missions: ["p/s"] },
      argbearer: { host: "far", command: "db-mcp", args: ["Authorization: Bearer abc"], missions: ["p/s"] },
      dots: { host: "far", url: "http://127.0.0.1:1/mcp/../admin", missions: ["p/s"] },
      dot: { host: "far", url: "http://127.0.0.1:1/./mcp", missions: ["p/s"] },
    };
    const l = mcpListOf({ mcp: bad });
    expect(l.servers.map((s) => s.name)).toEqual(["ok"]);
    const why = Object.fromEntries(l.errors.map((e) => [e.slice(4, e.indexOf(":")), e]));
    expect(Object.keys(why).sort()).toEqual(Object.keys(bad).filter((k) => k !== "ok").sort());
    expect(why.login).toContain("no logins in Mission's config");
    expect(why.head).toContain("no logins in Mission's config");
    expect(why.far).toContain("loopback");
    expect(why.star).toContain("<project>/*");
    expect(why.star).not.toContain('"*"');
    for (const k of ["query", "frag", "argtok", "argkey", "arguser", "arghead", "argbearer"]) expect(why[k]).toContain("no logins in Mission's config");
    for (const k of ["dots", "dot"]) expect(why[k]).toContain("no . or ..");
    // plain words still read
    expect(mcpListOf({ mcp: { ok: { host: "far", command: "db-mcp", args: ["--port", "3000", "--read-only"], missions: ["p/s"] } } }).errors).toEqual([]);
    expect(why.cmdenv).toContain("one word");
  });
  test("the file: read at each call; no file is no servers; a file that is not JSON says so", () => {
    const f = join(dir, "config.json");
    expect(mcpServersOf(f)).toEqual({ servers: [], errors: [] });
    writeFileSync(f, JSON.stringify(cfg));
    expect(mcpServersOf(f).servers).toHaveLength(2);
    writeFileSync(f, "{");
    expect(mcpServersOf(f).errors[0]).toContain("not JSON");
    // a file there that cannot be read is not "no servers" with no word
    expect(mcpServersOf(dir).errors[0]).toContain("cannot be read");
  });
});

describe("the grant", () => {
  const l = mcpListOf({ mcp: { ...cfg.mcp, typo: { host: "far", url: "http://127.0.0.1:1/mcp", missions: ["proj/*"], env: {} } } });
  test("a project's * lets each of its missions in, and no other project's", () => {
    expect(grantOf(l, "docs", "proj/anything").ok).toBe(true);
    // the refusal does not tell the other missions it is granted to
    const no = grantOf(l, "docs", "projx/anything");
    expect(no).toEqual({ ok: false, code: 403, why: "MCP server docs is not granted to mission projx/anything" });
  });
  test("a named mission only; a mission that is not <project>/<slug> never", () => {
    expect(grantOf(l, "db", "other/two").ok).toBe(true);
    expect(grantOf(l, "db", "proj/two").ok).toBe(false);
    expect(grantOf(l, "docs", "proj").ok).toBe(false);
    expect(grantOf(l, "docs", "proj/../x").ok).toBe(false);
  });
  test("no such server: 404; one left out: 404 with the reason it is left out", () => {
    expect(grantOf(l, "nope", "proj/one")).toEqual({ ok: false, code: 404, why: "no MCP server nope in Mission's config" });
    const g = grantOf(l, "typo", "proj/one");
    expect(g.ok).toBe(false);
    if (!g.ok) { expect(g.code).toBe(404); expect(g.why).toContain("left out"); expect(g.why).not.toContain("env"); }
  });
  test("the servers of a mission", () => {
    expect(grantedTo(l, "proj/one").map((s) => s.name)).toEqual(["docs", "db"]);
    expect(grantedTo(l, "other/two").map((s) => s.name)).toEqual(["db"]);
    expect(grantedTo(l, "zzz/one")).toEqual([]);
  });
});
