type Host = "home" | "b";
type Provider = "claude" | "codex";

// Both ordinary controls run before the first lead turn on each daemon.
// Keep only the synthetic markers, never a request body or transcript.
export function nativeSwitchGuard() {
  const checks = { home: { claude: 0, codex: 0 }, b: { claude: 0, codex: 0 } };
  const controls = new Map<string, string[]>();
  return {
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
