// Run once at the build and check entry points. Never imported by the command.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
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

// Command, controller and core source folders. A package may only export subpaths (or types).
const folders = [".", "cmds", "bin", "client", "server", "server/core", "shared", "src", "src/mission", "src/telemetry", "scripts", "test"];
function resolved(specifier: string, from: string): string | undefined {
  try { return Bun.resolveSync(specifier, from); } catch { return undefined; }
}

// Compare the resolved name and version, including npm aliases and the local mission-core workspace.
for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
  let want = lock?.packages?.[name]?.[0];
  if (typeof want !== "string") refuse(`Missing ${name} in bun.lock. Restore the lock. ${fix}`);
  const installed = join(root, "node_modules", name);
  let folder: string;
  try { folder = realpathSync(installed); }
  catch { refuse(`${name} missing at ${installed}. ${fix}`); }
  if (want.startsWith(name + "@workspace:")) {
    const path = want.slice((name + "@workspace:").length), ws = lock.workspaces?.[path];
    if (!ws?.version) refuse(`Missing workspace for ${name} in bun.lock. Restore the lock. ${fix}`);
    const workspace = join(root, path);
    let target: string;
    try { target = realpathSync(workspace); }
    catch { refuse(`Missing workspace ${workspace}. Restore it. ${fix}`); }
    if (folder !== target) refuse(`${installed} resolves to ${folder}, expected ${target}. ${fix}`);
    want = ws.name + "@" + ws.version;
  }
  let have = "missing";
  try {
    const p = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
    have = p.name + "@" + p.version;
  } catch { /* absent or unreadable */ }
  if (have !== want) refuse(`${name} at ${folder} installed: ${have}, bun.lock: ${want}. ${fix}`);
  const entry = resolved(name, root);
  for (const dir of folders) {
    // A nearer folder can supply just one subpath, even without a manifest or a default entry.
    const from = join(root, dir), nearer = join(from, "node_modules", name);
    if (existsSync(nearer) && realpathSync(nearer) !== folder)
      refuse(`${name} at ${nearer} shadows ${folder}. Remove the nearer install. ${fix}`);
    const manifest = resolved(name + "/package.json", from);
    if (!manifest || dirname(manifest) !== folder)
      refuse(`${name} from ${from} resolves to ${manifest ?? "no manifest"}, expected ${folder}. ${fix}`);
    const local = resolved(name, from);
    if (local !== entry)
      refuse(`${name} from ${from} resolves to ${local ?? "no entry"}, expected ${entry ?? folder}. ${fix}`);
  }
}
