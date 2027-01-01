// Does a turn that ends quiet stay quiet with a real Paseo (leg quiet-push)? The app's tests have a fake daemon link; here
// the order of a real one counts: is the reply in the chat when the turn's end is told, and do the turn ids match?
// Real: the built app server, its Agents page in Chromium, its push to a push service on this machine, and a scratch
// Paseo that `mission daemon` starts. Scripted: the lead (an ACP agent written below, no model).
// Offline by force, as ops-overlap.ts: a network namespace of its own with no way out; without `unshare` it stops.
// Run: bun run build, (cd app && bun run build:client && bun run build:server), then: bun run smoke:quiet
//   MISSION_DAEMON_SERVER: a folder with @getpaseo/server at the pinned version. OPS_QUIET_OUT: where the log and
//   result.json go. OPS_QUIET_APP: another built app/ folder; one from before this leg must fail.
// Exit 1: a case differs from what it should be.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { chromium, type Browser, type Page } from "../app/node_modules/playwright";

const ROOT = join(import.meta.dir, ".."), BIN = join(ROOT, "dist", "mission"), env = process.env, APP = env.OPS_QUIET_APP || join(ROOT, "app");
if (!env.OPS_QUIET_SEALED) {
  const net = 'ip link set lo up; ip link add ov0 type dummy; ip addr add 10.99.0.1/24 dev ov0; ip link set ov0 up; exec "$@"';
  const r = spawnSync("unshare", ["--user", "--map-current-user", "--net", "--keep-caps", "sh", "-ec", net, "sh", process.execPath, import.meta.path], { stdio: "inherit", env: { ...env, OPS_QUIET_SEALED: "1" } });
  if (r.error) console.log("FAIL: no network namespace of its own: " + r.error.message);
  process.exit(r.status ?? 1);
}
const readJson = (f: string): any => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };
const PIN: string = readJson(join(ROOT, "package.json")).dependencies["@getpaseo/client"], server = env.MISSION_DAEMON_SERVER ?? "";
const found = readJson(join(server, "node_modules", "@getpaseo", "server", "package.json"))?.version;
if (found !== PIN) { console.log(`FAIL: MISSION_DAEMON_SERVER has Paseo ${found ?? "none"}, this checkout needs ${PIN}`); process.exit(1); }
for (const f of [BIN, join(APP, "dist", "server")]) if (!existsSync(f)) { console.log("FAIL: build the command and the app first"); process.exit(1); }

const realHome = env.HOME || homedir(), cache = join(env.XDG_CACHE_HOME || join(realHome, ".cache"), "mission", "ops-quiet");
mkdirSync(cache, { recursive: true });
const base = mkdtempSync(join(cache, "run-")), OUT = env.OPS_QUIET_OUT || join(cache, "evidence");
mkdirSync(OUT, { recursive: true });
const LOG = join(OUT, `run-${new Date().toISOString().replace(/[:.]/g, "-")}.log`);
const clean = (s: string): string => [[base, "<scratch>"], [ROOT, "<repo>"], [server, "<server>"], [realHome, "<home>"]].reduce((t, [a, b]) => t.split(a!).join(b), s);
const print = (s: string): void => { console.log(clean(s)); appendFileSync(LOG, `${new Date().toISOString().slice(11, 23)} ${clean(s)}\n`); };
const need = async <T>(what: string, f: () => Promise<T | null | false | undefined>, ms: number): Promise<T> => { for (const t = Date.now(); Date.now() - t < ms; await Bun.sleep(100)) { const v = await f(); if (v) return v; } throw new Error(`${what}: not seen in ${ms / 1000} s`); };

// ---- the scratch home ----
const home = join(base, "paseo"), fakeHome = join(base, "home"), ledgers = join(base, "ledgers"), cfg = join(base, "xdg", "mission", "config.json"), demo = join(base, "ws", "demo"), agentFile = join(base, "agent.cjs");
for (const d of [home, fakeHome, ledgers, dirname(cfg), demo, join(base, "codex")]) mkdirSync(d, { recursive: true, mode: 0o700 });
const hostPath = (env.PATH ?? "").split(delimiter).filter((d) => d !== "" && !existsSync(join(d, "mission"))).join(delimiter);
const NODE = spawnSync("bash", ["-c", "command -v node"], { encoding: "utf8" }).stdout.trim();
const childEnv = { PATH: hostPath, HOME: fakeHome, XDG_CONFIG_HOME: join(base, "xdg"), MISSION_CONFIG: cfg, MISSION_DAEMON_HOME: home, MISSION_DAEMON_SERVER: server, MISSION_DAEMON_UNIT: "", CODEX_HOME: join(base, "codex") };
// It answers a prompt with the words between [[ and ]]; "ask first" makes it ask for a permission, "then fail" fails the turn.
writeFileSync(agentFile, `const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
const waits = new Map(); let n = 0, ids = 1000;
const ask = (method, params) => new Promise((ok) => { const id = ++ids; waits.set(id, ok); send({ id, method, params }); });
const prompt = async (id, p) => {
  const text = (p.prompt || []).filter((b) => b.type === "text").map((b) => b.text).join("\\n"), { sessionId } = p;
  if (text.includes("ask first")) await ask("session/request_permission", { sessionId, toolCall: { toolCallId: "t" + id, title: "Run the check", kind: "execute" }, options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }, { optionId: "no", name: "Reject", kind: "reject_once" }] });
  send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: (/\\[\\[([^]*?)\\]\\]/.exec(text) || [, "done"])[1] } } } });
  if (text.includes("then fail")) return send({ id, error: { code: -32000, message: "the scripted turn failed" } });
  send({ id, result: { stopReason: "end_turn" } });
};
let rest = "";
process.stdin.on("data", (d) => { rest += d; for (let at = rest.indexOf("\\n"); at >= 0; at = rest.indexOf("\\n")) { const line = rest.slice(0, at); rest = rest.slice(at + 1); if (!line.trim()) continue; const m = JSON.parse(line);
  if (!m.method) { waits.get(m.id)?.(m.result); waits.delete(m.id); continue; }
  if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: {} }, authMethods: [] } });
  else if (m.method === "session/new") send({ id: m.id, result: { sessionId: "s" + ++n } });
  else if (m.method === "session/prompt") void prompt(m.id, m.params);
  else if (m.id !== undefined) send({ id: m.id, result: {} }); } });
`);
writeFileSync(cfg, JSON.stringify({ projects: { demo }, ledgerDir: ledgers, daemon: "own" }, null, 2));
writeFileSync(join(home, "config.json"), JSON.stringify({
  version: 1, daemon: { listen: `unix://${join(home, "paseo.sock")}`, relay: { enabled: false } },
  features: { voiceMode: { enabled: false }, dictation: { enabled: false } },
  agents: { skills: { selection: { mode: "custom", skills: [] } }, providers: { probe: { extends: "acp", label: "Scripted", models: [{ id: "probe", label: "Scripted", isDefault: true }], command: [NODE, agentFile] } } },
}, null, 2), { mode: 0o600 });
writeFileSync(join(home, ".mission-daemon"), "");
const daemon = (word: string) => spawnSync(BIN, ["daemon", word], { encoding: "utf8", timeout: 360_000, env: childEnv });

// ---- the push service, with one device that is already subscribed ----
let pushes = 0;
const service = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (q) => { await q.arrayBuffer(); pushes++; return new Response(null, { status: 201 }); } });
const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
writeFileSync(join(dirname(cfg), "push.json"), JSON.stringify([{ endpoint: `http://127.0.0.1:${service.port}/phone`, keys: { p256dh: Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("base64url"), auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url") } }]));

// ---- the app, as the service runs it ----
const APP_PORT = 4319, URL_ = `http://127.0.0.1:${APP_PORT}`;
let app: ReturnType<typeof Bun.spawn> | null = null;
const startApp = async (): Promise<void> => {
  app = Bun.spawn([join(APP, "dist", "server")], { cwd: APP, stdout: "ignore", stderr: Bun.file(join(base, "app.err")), env: { ...childEnv, APP_LEDGER_DIR: ledgers, HOST: "127.0.0.1", PORT: String(APP_PORT), NODE_ENV: "production", APP_GATE: "off" } });
  pids.push(app.pid);
  await need("the app's health", () => fetch(URL_ + "/api/health").then((r) => r.ok, () => false), 30_000);
};

type Seen = Record<string, unknown>;
const rows: { what: string; got: Seen; want: Seen; ok: boolean; moved: boolean }[] = [], pids: number[] = [];
let broke = "", c: any = null, browser: Browser | null = null, page: Page, lead: any, before = 0;
/** what the page says of the lead by its name: its state, and the words a reader hears */
const name = async (): Promise<string> => { const at = page.locator("[data-agent-state]", { hasText: "made-up lead" }).first(); return `${await at.getAttribute("data-agent-state")}${(await at.innerText()).includes("waits on you") ? ", waits on you" : ""}`; };
const paseo = async (): Promise<any> => (await c.fetchAgent({ agentId: lead.id }).catch(() => c.fetchAgent(lead.id))).agent;
/** one case: what it does, then a look once all is at rest; `unread` is Paseo's own word, which the app does not change.
 *  `moved`: whether Paseo gave the agent another updatedAt meanwhile; the app reads a row at rest again when it did. */
const look = async (what: string, act: () => Promise<unknown>, want: { pushes: number; name: string; unread: string | null }): Promise<void> => {
  before = pushes; const was = (await paseo()).updatedAt; await act(); await Bun.sleep(2500);
  const now = await paseo(), got = { pushes: pushes - before, name: await name(), unread: now.requiresAttention ? now.attentionReason : null };
  const ok = JSON.stringify(got) === JSON.stringify(want);
  const moved = now.updatedAt !== was;
  rows.push({ what, got, want, ok, moved }); print(`${ok ? "ok" : "DIFFERENT"}: ${what} · ${JSON.stringify(got)}${ok ? "" : " · should be " + JSON.stringify(want)} · updatedAt ${moved ? "moved" : "same"}`);
};
const rest = (...status: string[]) => need("the lead at " + status.join(" or "), async () => status.includes((await paseo()).status), 20_000);
const turn = async (text: string, ...status: string[]): Promise<void> => { await c.sendAgentMessage(lead.id, text); await Bun.sleep(300); await rest(...(status.length ? status : ["idle"])); };
const peer = (reply: string, more = ""): string => `(from the lead of demo) Preview ready. ${more} [[${reply}]]`;
const quiet = "<!-- quiet -->\nChecked the preview, all is as planned.";
const stopAll = async (): Promise<void> => { await browser?.close().catch(() => {}); if (app && app.exitCode === null) { app.kill("SIGKILL"); await app.exited; } await c?.close().catch(() => {}); if (daemon("stop").status !== 0) daemon("stop"); await service.stop(true); };
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => { print(`cut off by ${sig}: stopping the scratch Paseo`); void stopAll().finally(() => { rmSync(base, { recursive: true, force: true }); process.exit(1); }); });

try {
  const up = daemon("start");
  if (up.status !== 0) throw new Error("mission daemon start: " + clean(up.stdout + up.stderr).slice(0, 400));
  const at = readJson(join(home, "paseo.pid")); pids.push(at.pid);
  const { createHostClient } = await import("@getpaseo/client/node"), { createPaseoApi } = await import("@getpaseo/client");
  c = createHostClient(at.ownerEndpoint || at.listen, { clientId: "mission-ops-quiet", clientType: "cli", connectTimeoutMs: 10_000 });
  await c.connect();
  const space: any = await (createPaseoApi(c) as any).workspaces.open(demo);
  lead = await space.agents.create({ config: { provider: "probe/probe" }, title: "made-up lead", labels: { project: "demo", mission: "blue-door", role: "lead", gen: "1" } });
  await startApp();
  browser = await chromium.launch(); page = await (await browser.newContext({ viewport: { width: 1000, height: 600 } })).newPage(); page.setDefaultTimeout(20_000);
  const open = async (): Promise<void> => { await page.goto(URL_ + "/agents", { waitUntil: "domcontentloaded" }); await page.locator("[data-agent-state]", { hasText: "made-up lead" }).first().waitFor(); await Bun.sleep(1500); };
  await open();

  await look("a turn that ends quiet", () => turn(peer(quiet)), { pushes: 0, name: "idle", unread: "finished" });
  await look("a plain turn", () => turn(peer("The release is ready: 12 tests passed.")), { pushes: 1, name: "attention, waits on you", unread: "finished" });
  await look("a quiet turn after an unread one", () => turn(peer(quiet)), { pushes: 0, name: "attention, waits on you", unread: "finished" });
  await look("read elsewhere", () => c.clearAgentAttention(lead.id), { pushes: 0, name: "idle", unread: null });
  await look("a quiet turn after that", () => turn(peer(quiet)), { pushes: 0, name: "idle", unread: "finished" });
  await page.screenshot({ path: join(OUT, "quiet.png") });
  await look("nothing happens for a while", () => Bun.sleep(3000), { pushes: 0, name: "idle", unread: "finished" });
  await look("a rename at rest", () => c.updateAgent(lead.id, { name: "made-up lead, renamed" }), { pushes: 0, name: "idle", unread: "finished" });
  await look("a label set at rest", () => c.updateAgent(lead.id, { labels: { note: "checked" } }), { pushes: 0, name: "idle", unread: "finished" });
  await look("the app starts again", async () => { app!.kill("SIGTERM"); await app!.exited; await startApp(); await open(); }, { pushes: 0, name: "idle", unread: "finished" });
  await look("marked quiet, but it says to sign in", () => turn(peer("The far host stops until you sign in there.\n<!-- quiet -->")), { pushes: 1, name: "attention, waits on you", unread: "finished" });
  await page.screenshot({ path: join(OUT, "told.png") });
  await c.clearAgentAttention(lead.id);
  await look("marked quiet, answering the human's own message", () => turn("Ship it. [[" + quiet + "]]"), { pushes: 1, name: "attention, waits on you", unread: "finished" });
  await c.clearAgentAttention(lead.id);
  await look("a new permission in a turn marked quiet", async () => { await c.sendAgentMessage(lead.id, peer(quiet, "ask first")); await need("the permission", async () => (await paseo()).pendingPermissions?.length, 20_000); }, { pushes: 1, name: "attention, waits on you", unread: null });
  await look("allowed; the turn then ends quiet", async () => { const p = (await paseo()).pendingPermissions[0]; await c.respondToPermission(lead.id, p.id, { behavior: "allow" }); await rest("idle"); }, { pushes: 0, name: "idle", unread: "finished" });
  await look("an error in a turn marked quiet", () => turn(peer(quiet, "then fail"), "error", "idle"), { pushes: 1, name: "attention, waits on you", unread: "error" });
} catch (e) { broke = clean((e as Error).stack ?? String(e)).slice(0, 600); if (page!) await page.screenshot({ path: join(OUT, "broke.png") }).catch(() => {}); }
finally { await stopAll(); }
const alive = pids.filter((p) => { try { process.kill(p, 0); return true; } catch { return false; } });
if (broke) { print("the run broke: " + broke); print(readFileSync(join(base, "app.err"), "utf8").slice(-600)); }
if (!alive.length) rmSync(base, { recursive: true, force: true }); else print("still alive: " + alive.join(", "));
const off = rows.filter((r) => !r.ok).length;
writeFileSync(join(OUT, "result.json"), clean(JSON.stringify({ at: new Date().toISOString(), paseo: found, rows, broke }, null, 2)));
print(`${rows.length} cases, ${off} not as they should be · evidence: ${LOG}`);
process.exit(broke || off || alive.length ? 1 : 0);
