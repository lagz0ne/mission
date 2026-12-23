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
