// Read the app's account-probes.json (app/src/paseo/account-probes.server.ts). A probe belongs to a
// login, not a provider name. Resolve that login anew on the very port whose leads we are judging.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { Host, PortUsage } from "mission-core/types.ts";

import { noAnswer, silence } from "../shared/no-answer.ts";

export function roomFile(env: NodeJS.ProcessEnv): string {
  const data = env.XDG_DATA_HOME || (env.HOME && join(env.HOME, ".local/share"));
  const dir = env.APP_STATE_DIR || (data && join(data, "mission"));
  return dir ? join(dir, "account-probes.json") : "";
}

type Profile = { extends?: string; env?: Record<string, string>; enabled?: boolean };

// Same precedence as the app's tokenIn. Never open a remote server's path here.
export async function tokenKeys(providers: Record<string, Profile>, ids: string[], local: boolean): Promise<Map<string, string>> {
  const keys = new Map<string, string>();
  for (const id of ids) {
    const p = providers[id];
    if (!p || p.enabled === false || (p.extends ?? id) !== "claude") continue;
    const env = p.env ?? {}, dir = env.CLAUDE_CONFIG_DIR;
    let token = env.CLAUDE_CODE_OAUTH_TOKEN;
    if (local && token === undefined && typeof dir === "string" && isAbsolute(dir)) {
      try { token = JSON.parse(await readFile(join(dir, "settings.json"), "utf8"))?.env?.CLAUDE_CODE_OAUTH_TOKEN; }
      catch { continue; }
    }
    if (typeof token === "string" && token) keys.set(id, "tok:" + createHash("sha256").update(token).digest("hex").slice(0, 12));
  }
  return keys;
}

// The app probes every 30 minutes, looking for due logins every five.
const MAX_AGE = 35 * 60_000;
/** The accounts of ids with room by a reading, and when it was read at the latest: the daemon's own read is of now, one
 *  of the app's can be MAX_AGE old. reported: the daemon's, as withTokenRoom took them. */
export const roomReadAt = (ids: string[], usage: PortUsage[] | null, reported: PortUsage[] | null, now: number): { id: string; at: number }[] =>
  ids.map((id) => ({ id, at: usage?.some((u) => u.id === id && reported?.includes(u)) ? now : now - MAX_AGE }));

export async function withTokenRoom(file: string, keys: Map<string, string>, usage: PortUsage[] | null, now: number): Promise<PortUsage[] | null> {
  if (!file || !keys.size) return usage;
  // Paseo's legacy list labels every Claude subscription by source ("claude"), even
  // when the base profile now uses a token. Keep explicit refusals and named reports.
  if (keys.has("claude") && usage) usage = usage.filter(u => u.id !== "claude" || u.status !== "available");
  try {
    const { probes } = JSON.parse(await readFile(file, "utf8"));
    if (!Array.isArray(probes)) return usage;
    const extra: PortUsage[] = [];
    for (const [id, key] of keys) {
      if (usage?.some(u => u.id === id)) continue;
      const matches = probes.filter(p => p?.key === key);
      if (matches.length !== 1) continue;
      const p = matches[0], age = now - Date.parse(p.at);
      if (p.failed || typeof p.at !== "string" || !(age >= 0 && age < MAX_AGE) || !Array.isArray(p.windows)) continue;
      const windows: PortUsage["windows"] = [];
      for (const w of p.windows) {
        const usedPct = w?.usedPct ?? (w?.status === "rejected" ? 100 : null);
        if (!["5h", "7d"].includes(w?.id) || !Number.isFinite(usedPct) || usedPct < 0 || usedPct > 100) continue;
        if (typeof w.resetsAt !== "string" || (w.resetsAt && !(Date.parse(w.resetsAt) > now))) continue;
        windows.push({ id: w.id, usedPct, resetsAt: w.resetsAt });
      }
      if (windows.length) extra.push({ id, status: "available", error: "", at: now - age, windows });
    }
    return extra.length ? [...(usage ?? []), ...extra] : usage;
  } catch { return usage; }
}

// Match the host route budget. A late mode list can be omitted, but a profile identifies a login.
export const PROFILES_MS = 20_000;
export async function within<T>(read: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([read, new Promise<null>(done => {
      timer = setTimeout(() => done(null), ms);
      (timer as unknown as { unref?: () => void }).unref?.();
    })]);
  } finally { clearTimeout(timer); }
}

export const startRoom: NonNullable<Host["tokenRoom"]> = async (port, rotation, usage, now) => {
  const file = roomFile(process.env);
  if (!file || !port.rotationProfiles) return usage;
  const ids = [...rotation.accounts, ...(rotation.fallback ?? [])];
  // a token login that is full is known only by these names: no answer is not "none" (shared/no-answer.ts)
  const said = await within(port.rotationProfiles(ids).then((profiles) => ({ profiles }), (e: unknown) => (noAnswer(e) ? null : { profiles: null })), PROFILES_MS);
  if (!said) throw silence();
  return said.profiles ? withTokenRoom(file, said.profiles.keys, usage, now) : usage;
};
