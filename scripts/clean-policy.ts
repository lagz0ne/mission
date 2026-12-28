// Linux, from the checkout root. No daemon, login, provider or command from a settings file.
// bun --no-env-file scripts/clean-policy.ts [--private <existing isolated home>]
// bun --no-env-file scripts/clean-policy.ts --compare <first.json> <second.json>
import { createHash } from "node:crypto";
import { lstatSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { z } from "zod";
import { codexRefused, guardHooks, settingsText } from "../server/isolated.ts";
import { expectedKit } from "../server/managed-peer.ts";

const hash = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const names = ["Claude policy", "Claude managed MCP", "Codex system", "Claude project", "Codex project",
  "Claude private", "Codex private", "Pi private"] as const;
const item = z.strictObject({ kind: z.enum(["hook", "MCP", "saved trust", "disabled trust", "notify"]), name: z.string().refine(n => label(n) === n), digest });
const source = z.strictObject({ status: z.enum(["read", "absent", "fresh", "refused", "not known"]),
  items: z.array(item), digest: digest.optional() }).refine(s =>
    s.status === "read" || s.status === "refused" ? !!s.digest : !s.digest && !s.items.length);
const report = z.strictObject({ version: z.literal(1), kit: digest, sources: z.record(z.enum(names), source) });
type Source = z.infer<typeof source>;
type Data = Record<string, unknown>;
const unknown = (): Source => ({ status: "not known", items: [] });
function record(o: unknown): Data {
  if (!o || typeof o !== "object" || Array.isArray(o)) throw Error();
  return o as Data;
}

// Do not use a command, trust key (often a path), URL or file name as a display name.
function label(name: string) {
  return /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(name) && !/(?:[a-z0-9]{24}|^(?:[spr]k[-_]|xox|gh[pousr]_|github_|akia|asia|eyj|bearer|token|secret))/i.test(name)
    ? name : "unnamed";
}

// Missing optional files are different from files we cannot safely inspect.
function exists(path: string, dir: boolean): boolean {
  const parent = dirname(path);
  if (parent !== path && !exists(parent, true)) return false;
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return false;
  if (dir ? !st.isDirectory() || !(st.mode & 0o111) : !st.isFile() || st.nlink !== 1 || !(st.mode & 0o444)) throw Error();
  return true;
}
function read(path: string) {
  if (!exists(path, false)) return;
  const text = settingsText(dirname(path), basename(path));
  if (text === undefined || text.includes("\uFFFD")) throw Error();
  return text;
}

function scan(root: string | undefined, files: string[], layer: "policy" | "project" | "private"): Source {
  if (root === undefined) return { status: "fresh", items: [] };
  const items: Source["items"] = [], documents: string[] = [];
  let refused = false;
  function add(kind: typeof items[number]["kind"], name: string, body: unknown) {
    items.push({ kind, name: label(name), digest: hash(body) });
  }
  function servers(o: Data) {
    for (const key of ["mcpServers", "mcp_servers"]) {
      if (!(key in o)) continue;
      for (const [name, settings] of Object.entries(record(o[key]))) {
        add("MCP", name, record(settings));
        if (layer === "private") refused = true;
      }
    }
  }
  try {
    if (!exists(root, true)) return unknown();
    if (files.includes("claude-code/managed-settings.json")) {
      const dir = join(root, "claude-code/managed-settings.d");
      if (exists(dir, true)) {
        if (!(lstatSync(dir).mode & 0o444)) return unknown();
        files = files.concat(readdirSync(dir).filter(n => n.endsWith(".json") && !n.startsWith(".")).sort()
          .map(n => join("claude-code/managed-settings.d", n)));
      }
    }
    for (const file of files) {
      const text = read(join(root, file));
      if (text === undefined) continue;
      const toml = file.endsWith(".toml");
      const data = record(toml ? Bun.TOML.parse(text) : JSON.parse(text));
      if (file.endsWith("managed-mcp.json") && !("mcpServers" in data)) return unknown();
      if (file.endsWith("hooks.json") && !("hooks" in data)) return unknown();
      if (layer === "private") {
        if (toml && codexRefused(text)) refused = true;
        if (file === ".claude/settings.json" && guardHooks(data.hooks, root)) delete data.hooks;
        if (file.endsWith(".claude.json") && data.projects) {
          for (const p of Object.values(record(data.projects))) servers(record(p));
        }
        if (file.endsWith("hooks.json") || file.endsWith("mcp.json")) refused = true;
      }
      servers(data);
      if ("notify" in data) add("notify", "notify", data.notify);
      if ("hooks" in data) for (const [event, groups] of Object.entries(record(data.hooks))) {
        if (toml && event === "state") {
          for (const state of Object.values(record(groups))) {
            const rule = record(state);
            if ("enabled" in rule && typeof rule.enabled !== "boolean") return unknown();
            if ("trusted_hash" in rule || "trusted_content_hash" in rule) {
              const saved = rule.trusted_hash ?? rule.trusted_content_hash;
              if (typeof saved !== "string" || !saved) return unknown();
              add(rule.enabled === false ? "disabled trust" : "saved trust", "hook", rule);
            }
          }
          continue;
        }
        if (!Array.isArray(groups)) return unknown();
        for (const group of groups) {
          const definition = record(group);
          if (!Array.isArray(definition.hooks) || !definition.hooks.length) return unknown();
          for (const entry of definition.hooks) record(entry);
          add("hook", event, definition);
          if (layer === "private") refused = true;
        }
      }
      documents.push(hash([file, data]));
    }
    if (!documents.length) return { status: "absent", items };
    return { status: refused ? "refused" : "read", items, digest: hash(documents) };
  } catch { return unknown(); }
}

// These are local declarations. Project trust, policy precedence and remote grants can affect execution.
export function inspect({ etc, cwd, home }: { etc: string; cwd: string; home?: string }): z.infer<typeof report> {
  const claude = [".claude/settings.json", ".claude/settings.local.json"];
  const codex = [".codex/config.toml", ".codex/hooks.json"];
  return { version: 1, kit: expectedKit, sources: {
    "Claude policy": scan(etc, ["claude-code/managed-settings.json"], "policy"),
    "Claude managed MCP": scan(etc, ["claude-code/managed-mcp.json"], "policy"),
    "Codex system": scan(etc, ["codex/config.toml", "codex/managed_config.toml", "codex/requirements.toml", "codex/hooks.json"], "policy"),
    "Claude project": scan(cwd, [".mcp.json", ...claude], "project"),
    "Codex project": scan(cwd, codex, "project"),
    "Claude private": scan(home, [...claude, ".claude.json", ".claude/.claude.json"], "private"),
    "Codex private": scan(home, codex, "private"),
    "Pi private": scan(home, [".pi/agent/mcp.json"], "private"),
  } };
}

// Validate both snapshots before showing the changed sources. Never print a parse error.
export function compare(first: unknown, second: unknown) {
  const differences: { source: string; before: Source | string; after: Source | string }[] = [];
  const a = report.safeParse(first), b = report.safeParse(second);
  if (!a.success || !b.success) return { result: "not known", differences };
  if (a.data.kit !== b.data.kit) differences.push({ source: "kit", before: a.data.kit, after: b.data.kit });
  let uncertain = false;
  for (const name of names) {
    const left = a.data.sources[name], right = b.data.sources[name];
    const missing = left.status === "not known" || right.status === "not known";
    uncertain ||= missing;
    if (missing || hash(left) !== hash(right)) differences.push({ source: name, before: left, after: right });
  }
  return { result: uncertain ? "not known" : differences.length ? "different" : "same", differences };
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    if (args[0] === "--compare" && args.length === 3) {
      const saved = (file: string) => JSON.parse(read(resolve(file)) ?? "");
      console.log(JSON.stringify(compare(saved(args[1]), saved(args[2])), null, 2));
    } else if (process.platform === "linux" && (!args.length || (args.length === 2 && args[0] === "--private" && args[1]))) {
      console.log(JSON.stringify(inspect({ etc: "/etc", cwd: process.cwd(), home: args[1] && resolve(args[1]) }), null, 2));
    } else throw Error();
  } catch {
    console.log(JSON.stringify({ result: "not known" }));
    process.exitCode = 2;
  }
}
