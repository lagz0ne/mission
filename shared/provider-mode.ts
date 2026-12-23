// Profiles can extend other profiles. Ignore cycles and providers outside the two known harnesses.
export function providerFamily(provider: string, bases: Record<string, string> = {}): "claude" | "codex" | null {
  const seen = new Set<string>();
  let id: string | undefined = provider.split("/")[0];
  while (id !== undefined && id !== "claude" && id !== "codex" && !seen.has(id)) { seen.add(id); id = bases[id]; }
  return id === "claude" || id === "codex" ? id : null;
}

interface ProviderPort {
  providerBases?(workspace?: string): Promise<Record<string, string>>;
  workspacePort?(workspace: string): Promise<ProviderPort>;
}

/** An automatic start requests review. Codex calls its default permissions "auto" and review "auto-review".
 *  Resolve profiles on the daemon that owns the workspace. A fallback otherwise keeps its own defaults. */
export async function startMode(port: ProviderPort, workspace: string, provider: string, mode: string, fallback = false): Promise<string | undefined> {
  if (mode === "auto") {
    let family = providerFamily(provider);
    if (!family) {
      const target = workspace && port.workspacePort ? await port.workspacePort(workspace).catch(() => port) : port;
      family = providerFamily(provider, await target.providerBases?.(workspace).catch(() => ({})));
    }
    if (family === "codex") return "auto-review";
  }
  return fallback ? undefined : mode;
}

export interface DoerMode { provider: string; firstMode: string; explicit?: string; cap: readonly string[]; key: string }

/** Resolve once on the owner of a retained workspace, or at home before making a new sibling tree. */
export async function doerMode(port: ProviderPort, workspace: string, request: DoerMode, refuse: (message: string) => never): Promise<string> {
  const { provider, firstMode, explicit, cap, key } = request;
  let mode = explicit ?? firstMode;
  if (explicit === undefined && firstMode === "auto") {
    let family = providerFamily(provider);
    if (!family) {
      try {
        const target = workspace && port.workspacePort ? await port.workspacePort(workspace) : port;
        if (!target.providerBases && !cap.includes("auto-review")) return refuse(`cannot check the doer mode for ${provider}`);
        family = providerFamily(provider, await target.providerBases?.(workspace));
      } catch { return refuse(`cannot check the doer mode for ${provider}`); }
    }
    if (family === "codex") mode = "auto-review";
  }
  if (!cap.includes(mode)) return refuse(`mode ${mode} is above the doer cap (${cap.join(", ")}): it is the human's. Add an ask leg: mission leg ${key} ask-mode ask "doer mode ${mode}: <why>"`);
  return mode;
}

/** Auto-mode tool prompts are the mission lead's decision, regardless of harness or host.
 * This only applies to an explicit answer, never a plan, mode switch or question. */
export function leadReviewsTool(mode: string | null | undefined, kind: string): boolean {
  return kind === "tool" && (mode === "auto" || mode === "auto-review");
}
