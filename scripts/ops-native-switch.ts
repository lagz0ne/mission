import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

type Host = "home" | "b";
type Provider = "claude" | "codex";

// Both ordinary controls run before the first lead turn on each daemon.
// Keep only the synthetic markers, never a request body or transcript.
export function nativeSwitchGuard() {
  const checks = { home: { claude: 0, codex: 0 }, b: { claude: 0, codex: 0 } };
  const controls = new Map<string, string[]>();
  return {
    rotation(moves: { to: string; mode: string | null }[], listed: boolean) {
      if (!listed && !moves.length) return;
      if (!listed || moves.length !== 1 || moves[0].to !== "codex" || moves[0].mode !== "auto-review") {
        throw new Error("expected Claude Auto to move only to a listed Codex Auto review");
      }
    },
    switched(mode: string | null, sandbox?: string | null) {
      if (mode !== "auto-review" || sandbox !== "workspace-write") {
        throw new Error("expected Codex Auto review with workspace-write, got " + mode + " with " + sandbox);
      }
    },
    inspect(host: Host, provider: Provider, control: boolean, input: string, privateMarkers: string[]) {
      if (control) {
        if (!privateMarkers.some(marker => input.includes(marker))) throw new Error("missing private control marker");
        controls.set(host + provider, privateMarkers);
        return;
      }
      for (const source of ["claude", "codex"]) {
        const markers = controls.get(host + source);
        if (!markers) throw new Error("missing " + source + " control");
        if (markers.some(marker => input.includes(marker))) throw new Error("private " + source + " marker in " + provider + " request");
      }
      checks[host][provider]++;
    },
    verify(host: Host) {
      const { claude, codex } = checks[host];
      if (claude !== 4 || codex !== 2) throw new Error("incomplete native switch marker checks");
    },
  };
}

export type SwitchGuard = ReturnType<typeof nativeSwitchGuard>;

// Mission's own hooks keep turn times and road prints in the daemon user's cache.
// A provider file, a link, or even a Mission record for another lead still fails the run.
export function cleanScratchHome(home: string, leads: ReadonlySet<string>, mission: string): boolean {
  const budget = ".cache/lead-budget";
  const dirs = new Set([".cache", budget, budget + "/turn-ended", budget + "/road-printed"]);
  const prints = z.strictObject({ prints: z.array(z.strictObject({
    key: z.literal(mission), mark: z.string().regex(/^[a-f0-9]{64}$/), at: z.number(), t: z.number(),
  })).min(1).max(20) });
  function clean(dir: string): boolean {
    const entries = readdirSync(join(home, dir), { withFileTypes: true });
    return (!dir || entries.length > 0) && entries.every(e => {
      const path = join(dir, e.name);
      if (e.isDirectory()) return dirs.has(path) && clean(path);
      if (!e.isFile() || !e.name.endsWith(".json") || !leads.has(e.name.slice(0, -5))) return false;
      const text = readFileSync(join(home, path), "utf8");
      if (dir === budget + "/turn-ended") return /^\d+( \d+)?\n$/.test(text);
      return dir === budget + "/road-printed" && prints.safeParse(JSON.parse(text)).success;
    });
  }
  try { return clean(""); } catch { return false; }
}
