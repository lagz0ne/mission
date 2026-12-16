// Asks a Paseo daemon what it knows of each provider's account usage (read only). Run: bun scripts/usage-probe.ts [home]
import { readFileSync } from "node:fs";
import { join } from "node:path";
const home = process.argv[2] || join(process.env.HOME || "", ".paseo-smith");
const { createHostClient } = await import("@getpaseo/client/node");
const listen: string = JSON.parse(readFileSync(join(home, "paseo.pid"), "utf8")).listen;
const c: any = createHostClient(listen, { clientId: "mission-usage-probe", clientType: "cli", localCredential: () => readFileSync(join(home, "local-credential"), "utf8").trim(), connectTimeoutMs: 10_000, reconnect: { enabled: false } } as any);
await c.connect();
try {
  const info = c.getServerInfo?.() ?? c.serverInfo ?? null;
  console.log("features.providerUsageList:", JSON.stringify(info?.features?.providerUsageList ?? info?.features ?? "unknown").slice(0, 300));
  const u = await c.listProviderUsage();
  for (const p of u.providers ?? []) console.log(JSON.stringify({ id: p.providerId, status: p.status, plan: p.planLabel, src: p.sourceLabel, err: p.error, windows: (p.windows ?? []).map((w: any) => ({ id: w.id, used: w.usedPct, resets: w.resetsAt })), balances: p.balances }));
  if ((u.providers ?? []).length === 0) console.log("no providers in usage list", JSON.stringify(u).slice(0, 300));
} catch (e) { console.log("FAIL", e instanceof Error ? e.message : String(e)); }
await c.close();
