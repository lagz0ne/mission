import { capsule, operation } from "@tinkered/core";

/**
 * Checks the server's health for the connection bar (src/shell/connection.ts, its health slot): asks /api/health of
 * the server itself (no-store: never the HTTP cache, nor the service worker's copy), with 3 s for its answer. Only
 * {"ok": true} from it is health; an error, a bad status or no answer is not. The browser's onLine is only a hint
 * (b-offline-bar): Chromium says false with only a loopback link while the server on that box answers.
 */
const check = operation({
  label: "serverHealth.check",
  run: async (): Promise<boolean> => {
    try {
      const answer = await fetch("/api/health", {
        cache: "no-store",
        // a run-out session's sign-in redirect is no health, and following it could start a sign-in (cmds/public/sw.js)
        redirect: "error",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(3_000),
      });
      const body: unknown = answer.ok ? await answer.json() : null;
      return Reflect.get(Object(body), "ok") === true;
    } catch {
      return false;
    }
  },
});

/** The health check, for the connection's slot: `connection({ health: serverHealth.check, ... })`. */
export const serverHealth = capsule({ label: "serverHealth", exports: { check } });
