import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expectedKit } from "../server/managed-peer.ts";
import { leadHookSettings, quoteArg } from "../server/isolated.ts";
import * as policy from "../scripts/clean-policy.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function machine() {
  const root = mkdtempSync(join(tmpdir(), "policy-"));
  roots.push(root);
  const etc = join(root, "etc"), cwd = join(root, "repo"), home = join(root, "private");
  for (const d of [etc, cwd, home]) mkdirSync(d, { mode: 0o700 });
  const put = (file: string, value: unknown) => {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
    return path;
  };
  return { root, home, put, read: () => policy.inspect({ etc, cwd, home }) };
}
const hook = { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "private-command" }] }] } };
const mcp = { mcpServers: { notes: { command: "private-command", env: { VALUE: "private-value" } } } };

test("machine hooks, Claude fragments and managed MCP are distinct from checkout servers", () => {
  const a = machine();
  a.put("etc/claude-code/managed-settings.json", hook);
  a.put("etc/claude-code/managed-settings.d/extra.json", { permissions: { deny: ["private-value"] } });
  a.put("etc/claude-code/managed-mcp.json", mcp);
  a.put("etc/codex/hooks.json", hook);
  a.put("etc/codex/config.toml", '[mcp_servers.tasks]\ncommand="private-command"');
  a.put("repo/.mcp.json", mcp);
  const r = a.read();
  expect(r.kit).toBe(expectedKit);
  for (const source of ["Claude policy", "Codex system"] as const) {
    expect(r.sources[source].items).toContainEqual(expect.objectContaining({ kind: "hook", name: "SessionStart" }));
  }
  for (const source of ["Claude managed MCP", "Claude project"] as const) {
    expect(r.sources[source].items).toContainEqual(expect.objectContaining({ kind: "MCP", name: "notes" }));
  }
  expect(r.sources["Codex system"].items).toContainEqual(expect.objectContaining({ kind: "MCP", name: "tasks" }));
  expect(JSON.stringify(r)).not.toMatch(/private-command|private-value|extra\.json/);
  a.put("etc/claude-code/managed-settings.d/extra.json", {});
  expect(policy.compare(r, a.read()).differences.map(d => d.source)).toEqual(["Claude policy"]);
});

test("an extra trust record changes the comparison without disclosing or installing trust", () => {
  const a = machine(), before = a.read();
  const text = '[hooks.state."private-name"]\ntrusted_hash = "private-hash"\n';
  const file = a.put("private/.codex/config.toml", text);
  const after = a.read(), diff = policy.compare(before, after);
  expect(after.sources["Codex private"].items).toContainEqual(expect.objectContaining({ kind: "saved trust" }));
  expect(after.sources["Codex private"].status).toBe("refused");
  expect(diff.result).toBe("different");
  expect(diff.differences.map(d => d.source)).toEqual(["Codex private"]);
  expect(JSON.stringify([after, diff])).not.toMatch(/private-name|private-hash/);
  expect(readFileSync(file, "utf8")).toBe(text);
});

test("unreadable, malformed or linked inputs never compare equal, even to themselves", () => {
  const a = machine();
  const file = a.put("etc/claude-code/managed-settings.json", hook);
  chmodSync(file, 0);
  for (const change of [() => {}, () => { chmodSync(file, 0o600); writeFileSync(file, "{bad"); },
    () => { rmSync(file); symlinkSync(a.put("other", hook), file); }]) {
    change();
    const r = a.read();
    expect(r.sources["Claude policy"].status).toBe("not known");
    expect(policy.compare(r, r).result).toBe("not known");
  }
  expect(policy.compare({}, {}).result).toBe("not known");
});

test("equal machines with different private roots recognise Mission's approved hooks", () => {
  const a = machine(), b = machine();
  for (const m of [a, b]) {
    m.put("private/.claude/settings.json", { hooks: leadHookSettings(quoteArg(process.execPath), m.home) });
    m.put("etc/claude-code/managed-mcp.json", mcp);
  }
  const first = a.read(), second = b.read();
  expect(first.sources["Claude private"].items).toEqual([]);
  expect(policy.compare(first, second)).toEqual({ result: "same", differences: [] });
  expect(JSON.stringify(first)).not.toContain(a.root);
});

test("comparison of saved files rejects damaged reports and never echoes an unsafe name", () => {
  const a = machine();
  a.put("repo/.mcp.json", { mcpServers: { [a.root]: {}, ["sk_" + "x".repeat(30)]: {} } });
  const report = a.read(), script = join(import.meta.dir, "../scripts/clean-policy.ts");
  expect(JSON.stringify(report)).not.toContain(a.root);
  expect(JSON.stringify(report)).not.toContain("x".repeat(30));
  const file = a.put("report", report);
  const read = () => Bun.spawnSync([process.execPath, "--no-env-file", script, "--compare", file, file]);
  expect(JSON.parse(read().stdout.toString()).result).toBe("same");
  writeFileSync(file, "private-error");
  const failed = read();
  expect(JSON.parse(failed.stdout.toString()).result).toBe("not known");
  expect(failed.stderr.toString()).toBe("");
});

test("a missing home or a report missing a required digest cannot say same", () => {
  const a = machine();
  a.put("etc/codex/requirements.toml", "allow_login = false");
  const incomplete = a.read();
  delete incomplete.sources["Codex system"].digest;
  expect(policy.compare(incomplete, incomplete).result).toBe("not known");
  rmSync(a.home, { recursive: true });
  expect(policy.compare(a.read(), a.read()).result).toBe("not known");
});

test("one comparison names the MCP that changed without repeating unsafe input", () => {
  const a = machine(), before = a.read();
  a.put("repo/.mcp.json", mcp);
  const after = a.read();
  const change = policy.compare(before, after);
  expect(JSON.stringify(change)).toContain("notes");
  after.sources["Claude project"].items[0].name = a.home;
  expect(JSON.stringify(policy.compare(before, after))).not.toContain(a.home);
});
