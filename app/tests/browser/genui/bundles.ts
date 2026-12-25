import older from "./client-0.3.3.bundle.txt?raw";
import latest from "./client-0.4.1.bundle.txt?raw";

/** One release of the Generative UI plugin, as the daemon's catalog gives it. */
export type Genui = { version: string; clientBundle: string; clientBundleHash: string };

/** The releases Mission draws: the servers change to a new one at their own time (NOTICE.md). */
export const genuis: readonly Genui[] = [
  { version: "0.3.3", clientBundle: older, clientBundleHash: "c29017e7" },
  { version: "0.4.1", clientBundle: latest, clientBundleHash: "6f09759c" },
];
