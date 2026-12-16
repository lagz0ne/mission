// Smoke of server/tunnel-client.ts on a real connected host (docs/research/controller.md, b-tunnel-client): from
// Mission's daemon, through its host link (ssh or relay). Read only for the host: TCP streams to one loopback port are
// opened and closed, and no byte is sent on them. Checks: 20 streams at once; a tunnel held idle past the host's 45 s
// with only the keepalive; a new tunnel after a close (a new ticket); a spent ticket refused.
// Run: bun scripts/tunnel-smoke.ts <host label or serverId> [--port 6767] [--hold 60]
// Env: MISSION_DAEMON_HOME (Mission's daemon home). Prints PASS or FAIL: n; nothing it prints names a folder.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { hello, openTunnel, REASONS, TunnelError } from "../server/tunnel-client.ts";

const env = process.env;
const args = process.argv.slice(2);
const opt = (k: string): string | undefined => { const i = args.indexOf(k); return i === -1 ? undefined : args[i + 1]; };
const target = args.find((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--")));
if (!target) { console.log("usage: bun scripts/tunnel-smoke.ts <host label or serverId> [--port 6767] [--hold 60]"); process.exit(2); }
const port = Number(opt("--port") ?? 6767), hold = Number(opt("--hold") ?? 60);
const home = env.MISSION_DAEMON_HOME || join(env.XDG_DATA_HOME || join(env.HOME || homedir(), ".local", "share"), "mission-daemon", "home");
const t0 = performance.now();
let bad = 0;
const line = (ok: boolean, what: string): void => { if (!ok) bad++; console.log("[" + ((performance.now() - t0) / 1000).toFixed(1) + "s] " + (ok ? "ok   " : "FAIL ") + what); };

const { createHostClient } = await import("@getpaseo/client/node");
const [{ DaemonClient }, { createHostChannelTransport }] = await Promise.all([import("@getpaseo/client/internal/daemon-client"), import("@getpaseo/client/internal/hosts")]);
const listen: string = JSON.parse(readFileSync(join(home, "paseo.pid"), "utf8")).listen;
const origin: any = createHostClient(listen, { clientId: "mission-tunnel-smoke-" + crypto.randomUUID().slice(0, 8), clientType: "cli", localCredential: () => readFileSync(join(home, "local-credential"), "utf8").trim(), connectTimeoutMs: 10_000, reconnect: { enabled: false } } as any);
try {
  await origin.connect();
  const row = ((await origin.listHosts()).hosts ?? []).find((h: any) => h.label === target || h.serverId === target);
  if (!row) throw new Error("no connected host " + target);
  const sid: string = row.serverId;
  console.log("host " + (row.label ?? "-") + " " + sid + " v" + row.version + " " + row.status);

  // 1. 20 streams at once
  const t = await openTunnel(origin, sid, { pingMs: 15_000 });
  line(true, "tunnel open");
  const opened = await Promise.allSettled(Array.from({ length: 20 }, () => t.open("127.0.0.1", port)));
  const ok = opened.filter((r) => r.status === "fulfilled").length;
  line(ok === 20, "20 streams at once: " + ok + " opened" + (ok < 20 ? " (" + String((opened.find((r) => r.status === "rejected") as any)?.reason?.message) + ")" : ""));
  for (const r of opened) if (r.status === "fulfilled") r.value.close();
  await new Promise((r) => setTimeout(r, 300));
  line(t.size === 0, "all closed (" + t.size + " left)");

  // 2. idle past the host's 45 s, with only the keepalive
  let early = "";
  void t.closed.then((w) => { early = w; });
  await new Promise((r) => setTimeout(r, hold * 1000));
  line(early === "", "held " + hold + " s idle" + (early ? ": closed early (" + early + ")" : ""));
  const rtt = await t.ping().catch((e) => e as Error);
  line(typeof rtt === "number", "ping after the hold" + (typeof rtt === "number" ? ": " + rtt.toFixed(0) + " ms" : ": " + rtt.message));
  const s = await t.open("127.0.0.1", port).catch((e) => e as Error);
  line(!(s instanceof Error), "a stream after the hold" + (s instanceof Error ? ": " + s.message : ""));
  if (!(s instanceof Error)) s.close();

  // 3. a new tunnel after a close: a new ticket each time
  t.close("smoke done");
  line((await t.closed) === "smoke done", "closed here");
  const t2 = await openTunnel(origin, sid, { pingMs: 15_000 }).catch((e) => e as Error);
  if (t2 instanceof Error) line(false, "a second tunnel: " + t2.message);
  else {
    const s2 = await t2.open("127.0.0.1", port).catch((e) => e as Error);
    line(!(s2 instanceof Error), "a second tunnel, a stream on it");
    t2.close();
  }

  // 4. a spent ticket is refused
  const scope = "mission-smoke-" + crypto.randomUUID();
  const route = await origin.openHostRoute(sid, scope);
  const rc: any = new DaemonClient({ url: "ws://routed-host/ws", clientId: scope, transportFactory: createHostChannelTransport(origin, sid, scope, route), reconnect: { enabled: false } } as any);
  await rc.connect();
  const tk = await rc.createNetworkTunnelTicket();
  await rc.close().catch(() => {});
  const ticket: string = tk?.ticket ?? tk?.payload?.ticket;
  const tr = () => createHostChannelTransport(origin, sid, "mission-smoke-" + crypto.randomUUID(), null)({ url: "ws://routed-host/ws" }) as any;
  const first = await hello(tr(), ticket).catch((e) => e as Error);
  line(!(first instanceof Error), "the ticket's first use");
  if (!(first instanceof Error)) first.wire.close();
  const again = await hello(tr(), ticket, 10_000).catch((e) => e as Error);
  line(again instanceof TunnelError, "the same ticket again is refused" + (again instanceof Error ? " (" + again.message.slice(0, 80) + ")" : ": it was taken"));
  if (!(again instanceof Error)) again.wire.close();
} catch (e) {
  line(false, (e as Error).message ?? String(e));
} finally {
  await origin.close().catch(() => {});
}
console.log(bad === 0 ? "PASS" : "FAIL: " + bad);
process.exit(bad === 0 ? 0 : 1);
