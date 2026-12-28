// Run once at the build and check entry points. Never imported by the command.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pkg from "../package.json";

export function refuse(message: string): never {
  console.error(message);
  process.exit(1);
}

// The commit of bun-v1.5.0. A canary can report the release version too. Update with packageManager.
const RELEASED = "9749a871ac9f4fec0bc51eea60116890314e5e37";
if (pkg.packageManager !== "bun@" + Bun.version || Bun.revision !== RELEASED)
  refuse(`Using Bun ${Bun.version} (${Bun.revision.slice(0, 9)}). Install the release pinned by package.json (${pkg.packageManager}).`);

const root = join(import.meta.dir, ".."), fix = "Run bun install --frozen-lockfile";
type Lock = { packages: Record<string, [string]>, workspaces: Record<string, { name: string, version: string }> };
let lock: Lock;
try { lock = Bun.JSONC.parse(readFileSync(join(root, "bun.lock"), "utf8")) as Lock; }
catch { refuse(`Cannot read bun.lock. Restore it and run bun install --frozen-lockfile`); }

// Compare the resolved name and version, including npm aliases and the local mission-core workspace.
for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
  let want = lock?.packages?.[name]?.[0];
  if (typeof want !== "string") refuse(`Missing ${name} in bun.lock. Restore the lock. ${fix}`);
  if (want.startsWith(name + "@workspace:")) {
    const ws = lock.workspaces?.[want.slice((name + "@workspace:").length)];
    if (!ws?.version) refuse(`Missing workspace for ${name} in bun.lock. Restore the lock. ${fix}`);
    want = ws.name + "@" + ws.version;
  }
  let have = "missing";
  try {
    const p = JSON.parse(readFileSync(join(root, "node_modules", name, "package.json"), "utf8"));
    have = p.name + "@" + p.version;
  } catch { /* absent or unreadable */ }
  if (have !== want) refuse(`${name} installed: ${have}, bun.lock: ${want}. ${fix}`);
}
