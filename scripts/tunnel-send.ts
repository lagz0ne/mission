// Send one file to a loopback port on a connected host, through Paseo's routed network tunnel (server/tunnel-client.ts),
// for a move of Mission's home when there is no ssh between the machines. The host side runs scripts/tunnel-recv.ts on
// that port: it writes the bytes to a file and answers with their sha256 and size, which this script checks.
// Run: bun scripts/tunnel-send.ts <host label or serverId> <port> <file>
// Env: MISSION_DAEMON_HOME (Mission's daemon home). Prints OK <sha256> <bytes> or FAIL: <why>; exit 0 only on OK.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { openTunnel } from "../server/tunnel-client.ts";

const env = process.env;
const [target, portArg, path] = process.argv.slice(2);
const port = Number(portArg);
if (!target || !path || !Number.isInteger(port) || port <= 0 || port > 65535) {
  console.log("usage: bun scripts/tunnel-send.ts <host label or serverId> <port> <file>");
  process.exit(2);
}
const home = env.MISSION_DAEMON_HOME || join(env.XDG_DATA_HOME || join(env.HOME || homedir(), ".local", "share"), "mission-daemon", "home");
const body = new Uint8Array(readFileSync(path));
const want = createHash("sha256").update(body).digest("hex");
const fail = (why: string): never => { console.log("FAIL: " + why); process.exit(1); };

const { createHostClient } = await import("@getpaseo/client/node");
const listen: string = JSON.parse(readFileSync(join(home, "paseo.pid"), "utf8")).listen;
const origin: any = createHostClient(listen, { clientId: "mission-tunnel-send-" + crypto.randomUUID().slice(0, 8), clientType: "cli", localCredential: () => readFileSync(join(home, "local-credential"), "utf8").trim(), connectTimeoutMs: 10_000, reconnect: { enabled: false } } as any);
let code = 1;
try {
  await origin.connect();
  const row = ((await origin.listHosts()).hosts ?? []).find((h: any) => h.label === target || h.serverId === target);
  if (!row) fail("no connected host " + target);
  const t = await openTunnel(origin, row.serverId, { pingMs: 15_000 });
  const s = await t.open("127.0.0.1", port);
  let answer = "";
  const dec = new TextDecoder();
  s.onData((b) => { answer += dec.decode(b, { stream: true }); });
  const hostEnd = new Promise<void>((ok) => s.onEnd(ok));
  for (let i = 0; i < body.length; i += 32 * 1024) await s.write(body.subarray(i, i + 32 * 1024));
  s.end();
  await Promise.race([hostEnd, s.ended, new Promise((r) => setTimeout(r, 60_000))]);
  const [sha, size] = answer.trim().split(/\s+/);
  if (sha !== want || Number(size) !== body.length) fail("host has " + (answer.trim() || "no answer") + ", sent " + want + " " + body.length);
  console.log("OK " + want + " " + body.length);
  s.close();
  t.close("sent");
  code = 0;
} catch (e) {
  console.log("FAIL: " + (e instanceof Error ? e.message : String(e)));
} finally {
  try { await origin.close(); } catch { /* closing anyway */ }
}
process.exit(code);
