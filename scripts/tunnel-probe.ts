// Probe of Paseo's routed network tunnel: TCP from Mission's daemon (home) to a loopback port on a connected host.
// Per host: a one-use ticket from the host (over a routed DaemonClient), a second route to the host whose first frame
// is tunnel_hello, then Open frames to 127.0.0.1:<port>, the Opened or Close (with its reason) that comes back, Ping/Pong
// round trips (median), close. Read-only on the host: it opens TCP streams and closes them; with --http it sends one
// "GET / HTTP/1.0" to each port that opens and prints the first line of the answer.
// Run: bun scripts/tunnel-probe.ts <host label or serverId> [--ports 1,6767] [--pings 5] [--http]
// Env: MISSION_DAEMON_HOME (Mission's daemon home), MISSION_DAEMON_SERVER (its Paseo server folder, with node_modules).
// Nothing it prints names a folder or a connection string.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const env = process.env;
const args = process.argv.slice(2);
const opt = (k: string): string | undefined => { const i = args.indexOf(k); return i === -1 ? undefined : args[i + 1]; };
const target = args.find((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--") && args[i - 1] !== "--http"));
if (!target) { console.log("usage: bun scripts/tunnel-probe.ts <host label or serverId> [--ports 1,6767] [--pings 5] [--http]"); process.exit(2); }
const ports = (opt("--ports") ?? "1,6767").split(",").map(Number).filter((p) => Number.isInteger(p) && p > 0 && p < 65536);
const pings = Number(opt("--pings") ?? 5);
const http = args.includes("--http");
const data = env.XDG_DATA_HOME || join(env.HOME || homedir(), ".local", "share");
const home = env.MISSION_DAEMON_HOME || join(data, "mission-daemon", "home");
const server = env.MISSION_DAEMON_SERVER || join(data, "mission-daemon", "server");
const pkg = (p: string): string => join(server, "node_modules", "@getpaseo", p);

const [{ createHostClient }, { DaemonClient }, { createHostChannelTransport }, codec] = await Promise.all([
  import(pkg("client/dist/node/index.js")), import(pkg("client/dist/daemon-client.js")), import(pkg("client/dist/hosts/index.js")),
  import(pkg("protocol/dist/network-tunnel/index.js")),
]);
const { encodeNetworkTunnelFrame: enc, decodeNetworkTunnelFrame: dec, NetworkTunnelCloseReason: Reason } = codec;
const t0 = performance.now();
const ms = (): string => `${(performance.now() - t0).toFixed(0)}ms`;
const log = (s: string): void => console.log(`[${ms()}] ${s}`);
const withTimeout = <T>(p: Promise<T>, t: number, what: string): Promise<T> =>
  Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error(`${what}: no answer in ${t} ms`)), t))]);

const listen: string = JSON.parse(readFileSync(join(home, "paseo.pid"), "utf8")).listen;
const origin: any = createHostClient(listen, { clientId: "mission-tunnel-probe", clientType: "cli", localCredential: () => readFileSync(join(home, "local-credential"), "utf8").trim(), connectTimeoutMs: 10_000, reconnect: { enabled: false } } as any);
let bad = 0;
const closers: (() => unknown)[] = [];
try {
  await origin.connect();
  const dir = await origin.listHosts();
  const row = (dir.hosts ?? []).find((h: any) => h.label === target || h.serverId === target);
  if (!row) throw new Error(`no connected host "${target}"; hosts: ${(dir.hosts ?? []).map((h: any) => `${h.label ?? "-"} ${h.serverId}`).join(", ")}`);
  const kind = row.source?.type ?? row.source?.kind ?? (String(row.targetDescription ?? "").split("://")[1] !== undefined ? String(row.targetDescription).split("://")[0] : "?");
  log(`host ${row.label ?? "-"} ${row.serverId} v${row.version} status ${row.status} link ${kind} permissions ${JSON.stringify(row.permissions ?? null)}`);
  const serverId: string = row.serverId;

  // 1. a ticket from the host, over a routed DaemonClient (as Paseo's hosts.client opens one)
  const scopeA = `tunnel-probe-${crypto.randomUUID()}`;
  const routeA = await origin.openHostRoute(serverId, scopeA);
  const codecs = origin.getFrameCodecs?.() ?? [];
  const rc: any = new DaemonClient({ url: "ws://routed-host/ws", clientId: scopeA, ...(codecs.length > 0 ? { frameCodecs: codecs } : {}), transportFactory: createHostChannelTransport(origin, serverId, scopeA, routeA), reconnect: { enabled: false } } as any);
  closers.push(() => rc.close().catch(() => {}));
  await rc.connect();
  const feats = rc.getLastServerInfoMessage()?.features ?? {};
  log(`host features networkTunnel=${feats.networkTunnel} routedNetworkTunnel=${feats.routedNetworkTunnel}`);
  const tk = await rc.createNetworkTunnelTicket();
  const ticket: string = tk?.ticket ?? tk?.payload?.ticket;
  if (!ticket) throw new Error(`no ticket: ${JSON.stringify(Object.keys(tk ?? {}))}`);
  log(`ticket ok, expires in ${Math.round(((tk.expiresAtMs ?? tk.payload?.expiresAtMs) - Date.now()) / 1000)} s`);
  await rc.close().catch(() => {});

  // 2. a second route whose first frame is tunnel_hello
  const scopeB = `tunnel-probe-${crypto.randomUUID()}`;
  const tr: any = createHostChannelTransport(origin, serverId, scopeB)();
  closers.push(() => tr.close());
  type Frame = ReturnType<typeof dec>;
  const waiters: { want: (f: Frame) => boolean; done: (f: Frame) => void }[] = [];
  let text: (s: string) => void = () => {};
  let ended = "";
  tr.onMessage((d: unknown, binary: boolean) => {
    if (!binary || typeof d === "string") { text(String(d)); return; }
    const f = dec(d instanceof Uint8Array ? d : new Uint8Array(d as ArrayBuffer));
    const i = waiters.findIndex((w) => w.want(f));
    if (i !== -1) waiters.splice(i, 1)[0].done(f);
    else if (f.type === "window_update") { /* credit: nothing to do */ }
    else log(`  unasked frame ${f.type}${"streamId" in f ? " stream " + f.streamId : ""}`);
  });
  tr.onClose((e?: Error) => { ended = e ? `${(e as any).code ?? ""} ${e.message}` : "closed"; });
  const next = (want: (f: Frame) => boolean, t: number, what: string): Promise<Frame> =>
    withTimeout(new Promise<Frame>((done) => waiters.push({ want, done })), t, what);
  const ready = await withTimeout(new Promise<any>((ok, no) => {
    text = (s) => { const m = JSON.parse(s); if (m.type === "tunnel_ready") ok(m); else no(new Error(`tunnel refused: ${s}`)); };
    tr.onOpen(() => tr.send(JSON.stringify({ type: "tunnel_hello", ticket })));
    tr.onClose((e?: Error) => no(new Error(`route closed before tunnel_ready: ${e?.message ?? "no reason"}`)));
  }), 15_000, "tunnel_ready");
  log(`tunnel_ready maxFrame=${ready.maxFramePayloadBytes} streamWindow=${ready.initialStreamWindowBytes} connWindow=${ready.initialConnectionWindowBytes}`);
  const send = (f: object): unknown => tr.send(enc(f));

  // 3. ping/pong: median round trip
  const rtts: number[] = [];
  for (let i = 0; i < pings; i++) {
    const payload = new Uint8Array(8); new DataView(payload.buffer).setUint32(0, i);
    const s = performance.now();
    send({ type: "ping", payload });
    await next((f) => f.type === "pong" && new DataView(f.payload.buffer, f.payload.byteOffset).getUint32(0) === i, 10_000, `pong ${i}`);
    rtts.push(performance.now() - s);
  }
  const sorted = [...rtts].sort((a, b) => a - b);
  log(`ping/pong rtt median ${sorted[Math.floor(sorted.length / 2)]?.toFixed(1)} ms (n=${rtts.length}: ${rtts.map((r) => r.toFixed(1)).join(", ")})`);

  // 4. one stream per port to 127.0.0.1 on the host
  let stream = 1;
  for (const port of ports) {
    const id = stream; stream += 2;
    const s = performance.now();
    send({ type: "open", streamId: id, host: "127.0.0.1", port });
    const f = await next((x) => "streamId" in x && x.streamId === id && (x.type === "opened" || x.type === "close"), 20_000, `open 127.0.0.1:${port}`)
      .catch((e: Error) => { bad++; log(`  port ${port}: ${e.message}`); return null; });
    if (!f) continue;
    const took = (performance.now() - s).toFixed(1);
    if (f.type === "close") { log(`  port ${port}: Close reason ${Reason[f.reason] ?? f.reason}${f.message ? ` "${f.message}"` : ""} (${took} ms)`); continue; }
    log(`  port ${port}: Opened window=${f.type === "opened" ? f.initialWindowBytes : "?"} (${took} ms)`);
    if (http) {
      let got = "";
      const first = new Promise<string>((done) => {
        const want = (x: Frame): boolean => "streamId" in x && x.streamId === id && (x.type === "data" || x.type === "close" || x.type === "half_close");
        const take = (x: Frame): void => {
          if (x.type === "data") { got += new TextDecoder().decode(x.data); if (got.includes("\n")) { done(got.split("\n")[0].trim()); return; } waiters.push({ want, done: take }); }
          else done(got.split("\n")[0].trim() || `(${x.type} before any line)`);
        };
        waiters.push({ want, done: take });
      });
      send({ type: "data", streamId: id, data: new TextEncoder().encode("GET / HTTP/1.0\r\n\r\n") });
      const line = await withTimeout(first, 10_000, "http answer").catch((e: Error) => e.message);
      log(`  port ${port}: http first line: ${line}`);
    }
    send({ type: "close", streamId: id, reason: Reason.Normal });
  }
  if (ended) log(`route ended early: ${ended}`);
} catch (e) {
  bad++;
  log(`FAIL ${(e as Error).message ?? e}`);
} finally {
  for (const c of closers.reverse()) { try { await c(); } catch { /* gone */ } }
  await origin.close().catch(() => {});
}
console.log(bad === 0 ? "PASS" : `FAIL: ${bad}`);
process.exit(bad === 0 ? 0 : 1);
