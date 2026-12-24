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

/** The modes a lead may give its doer when the config names none (doerModes). */
export const DOER_MODES: readonly string[] = ["auto", "acceptEdits", "auto-review"];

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

interface ReviewPort extends ProviderPort {
  agentProviderBases?(id: string): Promise<Record<string, string>>;
}

/** Use the daemon answering this prompt. A workspace lookup must never fall back to home on failure. */
export async function leadReviewsTool(port: ReviewPort, doer: {
  id: string; workspaceId: string | null; mode?: string | null; provider?: string;
}, ask: { kind: string; provider?: string }): Promise<boolean> {
  if (ask.kind !== "tool") return false;
  if (doer.mode === "auto-review") return true;
  if (doer.mode !== "auto" || !doer.provider) return false;
  // Permission requests can outlive a provider switch. Both identities must agree.
  const ids = ask.provider === undefined ? [doer.provider] : [doer.provider, ask.provider];
  if (ids.some(id => !id || id.includes("/") || id === "codex")) return false;
  if (ids.every(id => id === "claude")) return true;
  try {
    const bases = port.agentProviderBases ? await port.agentProviderBases(doer.id)
      : doer.workspaceId && port.workspacePort ? await (await port.workspacePort(doer.workspaceId)).providerBases?.()
      : await port.providerBases?.(doer.workspaceId ?? undefined);
    return !!bases && ids.every(id => providerFamily(id, bases) === "claude");
  } catch { return false; }
}
