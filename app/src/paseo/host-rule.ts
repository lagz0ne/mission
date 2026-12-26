import { type HostTarget, parseHostTarget } from "@getpaseo/protocol/host-target";
import { operation } from "@tinkered/core";
import { z } from "zod/mini";

// Which hosts Mission lets its daemon add (docs/research/embed.md, Daemon to daemon, pick B). A host is reached by its
// serverId, and only ssh (the host's key) and a pairing link (the relay's pinned key) prove that the daemon which
// answers is the one asked for. A plain address (host:port, tcp://, ws://) proves nothing, so the server refuses it
// before the daemon sees it. unix:// (pipe:// on Windows) stays: a daemon on this machine.

/** What a tab asks the daemon's addHost with: its connection first. */
const added = z.object({ connection: z.string() });

/** The refusal of a plain address, in the words the add form shows. */
export const plainRefused =
  "A plain address can’t verify which server answers. Use ssh:// or a pairing link from paseo pair. Use unix:// for a server on this machine.";

/** A connection as Paseo reads it; null when Paseo cannot read it (the daemon says why). */
export const targetOf = operation({
  label: "paseo.host.target",
  run: (_, { input }: { input: string }): HostTarget | null => {
    try {
      return parseHostTarget(input);
    } catch {
      return null;
    }
  },
});

/** Why Mission refuses to add this host; "" when it passes on to the daemon (which checks the rest). */
export const hostRefusal = operation({
  label: "paseo.host.rule",
  depends: { targetOf },
  run: ({ targetOf }, { input }: { input: readonly unknown[] }) => {
    const given = added.safeParse(input[0]);
    const target = given.success ? targetOf.run({ input: given.data.connection }) : null;
    if (target === null || target.kind === "ssh") return "";

    return target.offer || target.socketPath ? "" : plainRefused;
  },
});
