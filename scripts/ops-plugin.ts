// The check of Mission's own Paseo plugin on one throwaway Paseo (leg plugin-check). It MEASURES; it fixes nothing.
// One scratch daemon that `mission daemon` starts, in a home of its own, with Paseo's own web app on and the relay off.
// The plugin is installed the way a host gets it: from a git repository (a scratch bare copy of origin/main), built by
// Paseo. The missions are made up. The chats are REAL Paseo agents of a SCRIPTED provider (test/ops/probe-agent.cjs):
// no model, no login. The browser is a real Chromium on Paseo's own web app and on Mission's app, both on loopback.
// Run: bun run build, (cd app && bun run build:client && bun run build:server), then: bun run smoke:plugin [--strict]
// It takes about four minutes. A run that is cut off (SIGINT, SIGTERM, SIGHUP) stops its scratch Paseo; a SIGKILL cannot.
//   MISSION_DAEMON_SERVER: a folder with @getpaseo/server at the pinned version. OPS_PLUGIN_REF: the commit to install
//   (origin/main). OPS_PLUGIN_OUT: where the log, result.json and the pictures go.
// Other accounts of this machine: both ports are loopback, and both ask for a secret of this run, made anew and never on a
// command line. Paseo's web app is behind a door that wants it as a cookie; Mission's app keeps its own sign-in. The door
// asks once for each connection, by its first request. It does not hold off root or this same user.
// The browser is fenced to this run's two ports: Paseo's web app tries localhost:6767 by itself, which can be a live Paseo.
// A row that judges is also given a broken version of what it judges, which must fail; the log says so ("broken version").
// Each part prints "ran", "FAILED <why>" or "not run <why>". Exit 0: every part gave an answer (a fault of the plugin is
// an answer, it is printed). --strict: exit 0 only when every part ran with no fault. Exit 1: a part was not measured, or a
// row passed its broken version.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, connect, type Socket } from "node:net";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "../app/node_modules/playwright";

const ROOT = join(import.meta.dir, ".."), BIN = join(ROOT, "dist", "mission"), APP = join(ROOT, "app");
const env = process.env, realHome = env.HOME || homedir(), strict = process.argv.includes("--strict");
const readJson = (f: string): any => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };
const PIN: string = readJson(join(ROOT, "package.json")).dependencies["@getpaseo/client"];
const server = env.MISSION_DAEMON_SERVER ?? "";
const found = readJson(join(server, "node_modules", "@getpaseo", "server", "package.json"))?.version;
if (found !== PIN) { console.log(`FAIL: MISSION_DAEMON_SERVER has Paseo ${found ?? "none"}, this checkout needs ${PIN}`); process.exit(1); }
for (const f of [BIN, join(APP, "dist", "server")]) if (!existsSync(f)) { console.log("FAIL: build the command and the app first: no " + f.slice(ROOT.length + 1)); process.exit(1); }

const cache = join(env.XDG_CACHE_HOME || join(realHome, ".cache"), "mission", "ops-plugin");
mkdirSync(cache, { recursive: true });
const base = mkdtempSync(join(cache, "run-")), OUT = env.OPS_PLUGIN_OUT || join(cache, "evidence");
mkdirSync(OUT, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-"), LOG = join(OUT, `run-${stamp}.log`);
// what is printed and kept names no folder of this machine
const say = (s: string): string => s.split(base).join("<scratch>").split(ROOT).join("<repo>").split(server).join("<server>").split(realHome).join("<home>");
const keep = (s: string): void => appendFileSync(LOG, say(s) + "\n");
const print = (s: string): void => { console.log(say(s)); keep(s); };
const short = (s: string, n = 200): string => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n) + "…" : t; };

const home = join(base, "paseo"), fakeHome = join(base, "home"), ledgers = join(base, "ledgers"), out = join(base, "out"), cfg = join(base, "xdg", "mission", "config.json");
const ws = { demo: join(base, "ws", "demo"), shop: join(base, "ws", "shop"), other: join(base, "ws", "other") };
const hostPath = (env.PATH ?? "").split(delimiter).filter((d) => d !== "" && !existsSync(join(d, "mission"))).join(delimiter);
const NODE = spawnSync("bash", ["-c", "command -v node"], { encoding: "utf8" }).stdout.trim();
for (const d of [home, fakeHome, ledgers, out, dirname(cfg), ...Object.values(ws)]) mkdirSync(d, { recursive: true, mode: 0o700 });
const childEnv = { PATH: hostPath, HOME: fakeHome, XDG_CONFIG_HOME: join(base, "xdg"), MISSION_CONFIG: cfg, MISSION_DAEMON_HOME: home, MISSION_DAEMON_SERVER: server, MISSION_DAEMON_UNIT: "", CODEX_HOME: join(base, "codex") };
mkdirSync(childEnv.CODEX_HOME, { recursive: true });
writeFileSync(cfg, JSON.stringify({ projects: { demo: ws.demo, shop: ws.shop }, ledgerDir: ledgers, daemon: "own" }, null, 2));
writeFileSync(join(home, "config.json"), JSON.stringify({
  version: 1, daemon: { listen: `unix://${join(home, "paseo.sock")}`, relay: { enabled: false } },
  features: { webUi: { enabled: true }, voiceMode: { enabled: false }, dictation: { enabled: false } },
  agents: { skills: { selection: { mode: "custom", skills: [] } }, providers: { probe: { extends: "acp", label: "Scripted", models: [{ id: "probe", label: "Scripted", isDefault: true }], command: [NODE, join(ROOT, "test", "ops", "probe-agent.cjs"), "--canary", out, "probe"] /* the mode that can resume a session: Paseo opens each chat again when a plugin goes off or on */ } } },
  pluginsEnabled: true,
}, null, 2), { mode: 0o600 });
writeFileSync(join(home, ".mission-daemon"), "");
const daemon = (word: string) => spawnSync(BIN, ["daemon", word], { encoding: "utf8", timeout: 360_000, env: childEnv });
const gitEnv = { PATH: env.PATH ?? "", HOME: fakeHome, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "probe", GIT_AUTHOR_EMAIL: "probe@invalid", GIT_COMMITTER_NAME: "probe", GIT_COMMITTER_EMAIL: "probe@invalid" };
const git = (cwd: string, ...a: string[]): string => { const r = spawnSync("git", ["-c", "init.defaultBranch=main", ...a], { cwd, encoding: "utf8", env: gitEnv }); if (r.status !== 0) throw new Error(`git ${a[0]}: ${short(r.stderr)}`); return r.stdout.trim(); };
/** the command as the human runs it at home: it may seed the made-up roads */
const mission = (...a: string[]) => spawnSync(BIN, a, { cwd: ws.demo, encoding: "utf8", timeout: 60_000, env: { PATH: hostPath, HOME: fakeHome, MISSION_CONFIG: cfg, MISSION_HUMAN: "1" } });
const must = (...a: string[]): void => { const r = mission(...a); if (r.status !== 0) throw new Error(`mission ${a.slice(0, 3).join(" ")}: ${short(r.stdout + r.stderr)}`); };

type Api = any;
const openOf = async (): Promise<{ c: any; api: Api }> => {
  const { createHostClient } = await import("@getpaseo/client/node");
  const { createPaseoApi } = await import("@getpaseo/client");
  const at = readJson(join(home, "paseo.pid"));
  const c: any = createHostClient(at.ownerEndpoint || at.listen, { clientId: "mission-ops-plugin", clientType: "cli", connectTimeoutMs: 10_000, reconnect: { enabled: false } });
  try { await c.connect(); } catch (e) { await c.close().catch(() => {}); throw e; }
  return { c, api: createPaseoApi(c) };
};
/** Paseo listens on its socket, as Mission starts it; a browser needs a port: loopback only, for this run, and only for a
 *  caller whose first request has this run's cookie. Nothing reaches Paseo before that. */
const SECRET = randomBytes(32).toString("base64url"), COOKIE = "ops-door", MOST = 64 * 1024;
const same = (x: string, y: string): boolean => timingSafeEqual(createHash("sha256").update(x).digest(), createHash("sha256").update(y).digest());
const sockets = new Set<Socket>();
const door = createServer((a) => {
  let first = Buffer.alloc(0);
  const end = (): void => { a.destroy(); }, late = setTimeout(end, 10_000);
  sockets.add(a); a.on("error", end); a.on("close", () => { clearTimeout(late); sockets.delete(a); });
  const read = (chunk: Buffer): void => {
    first = Buffer.concat([first, chunk]);
    const at = first.indexOf("\r\n\r\n");
    if (at < 0) { if (first.length > MOST) end(); return; }
    a.off("data", read); a.pause(); clearTimeout(late);
    const cookies = first.subarray(0, at).toString("latin1").split("\r\n").slice(1).filter((l) => /^cookie:/i.test(l)).flatMap((l) => l.slice(7).split(";")).map((x) => x.trim());
    if (!cookies.some((x) => x.startsWith(COOKIE + "=") && same(x.slice(COOKIE.length + 1), SECRET))) { keep("door: kept out " + short(first.subarray(0, first.indexOf("\r\n")).toString("latin1"), 120)); a.end("HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"); return; }
    const b = connect(join(home, "paseo.sock"));
    sockets.add(b); b.on("error", end); b.on("close", () => { sockets.delete(b); end(); }); a.on("close", () => { b.destroy(); });
    b.write(first); a.pipe(b).pipe(a);
  };
  a.on("data", read);
});
await new Promise<void>((ok) => door.listen(0, "127.0.0.1", ok));
const doorAt = door.address(), WEB = `http://localhost:${typeof doorAt === "object" && doorAt ? doorAt.port : 0}`;

// ---- the parts ----
type Part = { part: string; what: string; v: "ran" | "FAILED" | "not run"; why: string };
const parts: Part[] = [], faults: string[] = [];
const mark = (part: string, what: string, v: Part["v"], why = ""): void => { parts.push({ part, what, v, why }); print(`${part} ${what}: ${v}${why ? " · " + why : ""}`); };
const check = (part: string, what: string, ok: boolean, why: string): boolean => { mark(part, what, ok ? "ran" : "FAILED", why); return ok; };
/** What a judge says of a row, and the row it makes. */
type Verdict = { ok: boolean; why: string };
const judged = (part: string, what: string, v: Verdict): boolean => check(part, what, v.ok, v.why);
const broken: { row: string; how: string; fails: boolean; why: string }[] = [];
/** the same judge on a broken version: it must fail, else the row proves nothing and the run ends in exit 1 */
const breaks = (row: string, how: string, v: Verdict): void => { broken.push({ row, how, fails: !v.ok, why: v.why }); print(`  broken version of "${row}" (${how}): ${v.ok ? "PASSED, the row cannot fail" : "fails, as it must"} · ${v.why}`); };
type Call = { name: string; mission?: string; isError: boolean; text: string };
/** the one call of this tool on this mission. A tool that was not offered, or was called twice, is no answer */
const callOf = (calls: Call[], name: string, on: string): Call | string => { const f = calls.filter((x) => x.name === name && x.mission === on); return f.length === 1 && f[0] ? f[0] : f.length === 0 ? `${name} was not offered, so nothing was refused` : `${name} ran ${f.length} times`; };
/** done: the tool answered with no error, its text has the word, and the ledger has the line once (lines null: a read) */
const done = (calls: Call[], name: string, on: string, word: string, lines: number | null): Verdict => {
  const x = callOf(calls, name, on);
  if (typeof x === "string") return { ok: false, why: x };
  return { ok: !x.isError && x.text.includes(word) && (lines === null || lines === 1), why: x.isError ? "refused: " + short(x.text, 140) : lines === null ? short(x.text, 90) : `${lines} line in the ledger` };
};
/** refused: Mission's own words that name the mission, and no line in its ledger. Any other error is no refusal */
const refusal = (calls: Call[], name: string, on: string, lines: number): Verdict => {
  const x = callOf(calls, name, on);
  if (typeof x === "string") return { ok: false, why: x };
  if (!x.isError || lines > 0) return { ok: false, why: `${name} was accepted, ${lines} line(s) in the ledger of ${on}` };
  return x.text.startsWith("mission: ") && x.text.includes(on) ? { ok: true, why: short(x.text, 140) } : { ok: false, why: `${name} failed, but not by a refusal of Mission: ${short(x.text, 100)}` };
};
const all = (...vs: Verdict[]): Verdict => ({ ok: vs.every((v) => v.ok), why: (vs.some((v) => !v.ok) ? vs.filter((v) => !v.ok) : vs).map((v) => v.why).join(" | ") });
const until = async <T>(f: () => Promise<T | null | false | undefined> | T | null | false | undefined, ms: number): Promise<T | null> => { for (const t = Date.now(); Date.now() - t < ms; await Bun.sleep(300)) { const v = await f(); if (v) return v; } return null; };
const alive = (pid: unknown): boolean => { if (typeof pid !== "number") return false; try { process.kill(pid, 0); return true; } catch { return false; } };
const ledger = (key: string): string[] => { try { return readFileSync(join(ledgers, key + ".jsonl"), "utf8").split("\n").filter(Boolean); } catch { return []; } };
const allLines = (): number => ["demo/blue-door", "demo/old-bridge", "shop/lamp"].reduce((n, k) => n + ledger(k).length, 0);
const pic = (name: string): string => join(OUT, name + ".png");

/** one turn of a scripted chat: the word, then its answer file */
const turn = async (agent: any, word: string, arg: unknown): Promise<any> => {
  const f = join(out, `${agent.id}-${word}.json`); rmSync(f, { force: true });
  await agent.send(word + " " + JSON.stringify(arg));
  const got = await until(() => readJson(f), 90_000);
  if (got === null) throw new Error(`the scripted chat gave no answer to "${word}"`);
  return got;
};
const said = async (agent: any): Promise<string[]> => (await agent.timeline.refetch({ direction: "tail", limit: 128, projection: "projected" })).entries.filter((e: any) => e.item.type === "user_message").map((e: any) => String(e.item.text ?? ""));
const NUDGE = "Your report to the human has no road";
/** a report with no road, then the wait: how many times the lead was told so */
const nudges = async (agent: any, tag: string, wait: number): Promise<number> => {
  const before = (await said(agent)).filter((t) => t.includes(NUDGE)).length;
  await turn(agent, "say", { text: `The door is ready (${tag}).\n\nWAITING: human - Q1` });
  await Bun.sleep(wait);
  return (await said(agent)).filter((t) => t.includes(NUDGE)).length - before;
};

const texts = (p: Page): Promise<string> => p.locator("body").innerText();
const openPaseo = async (b: Browser, workspace: string, sid: string, size: { width: number; height: number }, touch: boolean): Promise<Page> => {
  const p = await (await fence(b, { viewport: size, deviceScaleFactor: 2, ...(touch ? { isMobile: true, hasTouch: true } : {}) })).newPage();
  p.setDefaultTimeout(20_000);
  await p.context().addCookies([{ name: COOKIE, value: SECRET, url: WEB, httpOnly: true, sameSite: "Strict" }]);
  p.on("pageerror", (e) => keep("paseo web: " + e.message.slice(0, 300)));
  await p.goto(WEB + "/", { waitUntil: "domcontentloaded" });
  await p.getByTestId("plugin-execution-approval-allow").click(); // each browser is asked once
  await p.goto(`${WEB}/h/${sid}/workspace/${workspace}`, { waitUntil: "domcontentloaded" });
  await p.locator("[data-testid=workspace-header-title]:visible").first().waitFor();
  return p;
};
// The browser reaches this run and nothing else. Paseo's web app looks for a Paseo on the default port by itself, and on a
// machine with a live one it would knock there: each other address is stopped in the browser, before it leaves.
const reach = new Set([new URL(WEB).host]), stopped: string[] = [];
const fence = async (b: Browser, options: Parameters<Browser["newContext"]>[0]): Promise<BrowserContext> => {
  const x = await b.newContext({ ...options, serviceWorkers: "block" }), other = (u: URL): boolean => /^(https?|wss?):$/.test(u.protocol) && !reach.has(u.host);
  const no = (u: string): void => { const { protocol, host } = new URL(u); stopped.push(protocol + "//" + host); keep("browser: stopped " + protocol + "//" + host); };
  await x.route(other, (r) => { no(r.request().url()); return r.abort(); });
  await x.routeWebSocket(other, (s) => { no(s.url()); void s.close(); });
  return x;
};
const seen = (p: Page, id: string) => p.locator(`[data-testid="${id}"]:visible`);
const PANEL = "workspace-new-tab-menu-plugin:mission:mission";
const openPanel = async (p: Page): Promise<void> => {
  await seen(p, "workspace-new-tab-button").first().click();
  await p.getByTestId(PANEL).click();
  await p.getByText("Road", { exact: true }).first().waitFor();
};

let broke = "", c: any = null, api: Api = null, browser: Browser | null = null, app: ReturnType<typeof Bun.spawn> | null = null;
const pids: unknown[] = [];
// cut off, by a time limit say: the scratch Paseo is a daemon of its own and would live on
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => {
  print("cut off by " + sig + ": stopping the scratch Paseo");
  app?.kill(); daemon("stop");
  if (![readJson(join(home, "paseo.pid"))?.pid, readJson(join(ledgers, ".lead-mcp.json"))?.pid, ...pids].some(alive)) rmSync(base, { recursive: true, force: true });
  process.exit(1);
});
const notePids = (): void => { pids.push(readJson(join(home, "paseo.pid"))?.pid, readJson(join(ledgers, ".lead-mcp.json"))?.pid); };
try {
  // the made-up missions
  for (const d of Object.values(ws)) { git(d, "init", "-q"); writeFileSync(join(d, "README"), "made up\n"); git(d, "add", "."); git(d, "commit", "-qm", "seed"); }
  must("leg", "demo/blue-door", "paint", "done", "the door is blue");
  must("leg", "demo/blue-door", "hinge", "now", "fit the hinge");
  must("leg", "demo/blue-door", "colour", "ask", "Q1: blue or navy? Pick: navy");
  must("leg", "demo/old-bridge", "survey", "now", "measure the span");
  must("leg", "shop/lamp", "wire", "now", "wire the lamp");

  // a. install, load, restart
  const ref = spawnSync("git", ["rev-parse", env.OPS_PLUGIN_REF || "origin/main"], { cwd: ROOT, encoding: "utf8" }).stdout.trim();
  const bare = join(base, "plugin.git");
  git(base, "init", "-q", "--bare", bare); git(ROOT, "push", "-q", bare, ref + ":refs/heads/main");
  print(`Paseo ${found} (real, scratch) · plugin from git at ${ref} · chats: scripted ACP provider, no model`);
  const started = daemon("start"); keep(started.stdout + started.stderr); notePids();
  if (started.status !== 0) throw new Error("the scratch Paseo did not start: " + short(started.stderr));
  ({ c, api } = await openOf());
  const t0 = Date.now(), row = await c.installPluginSource({ source: "file://" + bare, id: "mission", ref: "main" });
  check("a", "install from git", row.status === "running" && row.commit === ref, `${row.status} at ${String(row.commit).slice(0, 8)} in ${Math.round((Date.now() - t0) / 1000)} s`);
  const logOf = async (): Promise<string[]> => (await c.getPluginLogs("mission")).map((l: any) => `${l.stream}: ${l.message}`);
  const loaded = await logOf(); keep(loaded.join("\n"));
  check("a", "it loads", loaded.some((l) => l.includes("Plugin ready")), loaded.find((l) => l.includes("tools for the agents")) ?? "no tools line in its log");
  await c.close(); c = null;
  const stopped = daemon("stop"), again = daemon("start"); keep(stopped.stdout + stopped.stderr + again.stdout + again.stderr); notePids();
  if (stopped.status !== 0 || again.status !== 0) throw new Error("the scratch Paseo did not restart");
  ({ c, api } = await openOf());
  const back = await until(async () => (await c.listPlugins()).find((p: any) => p.id === "mission" && p.enabled && p.status === "running"), 60_000);
  const after: any = back ? await c.invokePluginRpc("mission", "mission.view", { project: "demo" }).catch((e: Error) => ({ error: e.message })) : null;
  check("a", "loaded after a restart of Paseo", !!back && String(after?.board).includes("demo/blue-door"), back ? "running, and it answers the panel's call" : "not running 60 s after the restart");

  // the made-up chats: a lead, a chat of the project with no mission, a chat outside each project
  const sid = (await api.hosts.list()).self.serverId as string;
  const spaces: any = { demo: await api.workspaces.open(ws.demo), other: await api.workspaces.open(ws.other) }, idOf = (w: any): string => w.id ?? w;
  const make = (where: "demo" | "other", title: string, labels: Record<string, string>, metadata?: Record<string, unknown>) => spaces[where].agents.create({ config: { provider: "probe/probe" }, title, labels, ...(metadata ? { metadata } : {}) });
  // the birth tag that mission start writes: without it an agent only says that it is a lead
  const lead = await make("demo", "made-up lead", { project: "demo", mission: "blue-door", role: "lead", gen: "1" }, { mission: { key: "demo/blue-door", project: "demo", slug: "blue-door", gen: "1" } });
  const claims = await make("demo", "only says it is a lead", { project: "demo", mission: "old-bridge", role: "lead", gen: "1" });
  const plain = await make("demo", "chat with no mission", {}), outside = await make("other", "chat outside the projects", {});

  // c. the lead tools
  const nonce = crypto.randomUUID().slice(0, 8), key = "demo/blue-door";
  const L = await turn(lead, "call", { calls: [
    { name: "mission_road", args: { mission: key } }, { name: "mission_log", args: { mission: key, stream: "-", text: "log " + nonce } },
    { name: "mission_note", args: { mission: key, leg: "hinge", text: "found: note " + nonce } },
    { name: "mission_log", args: { mission: "shop/lamp", stream: "-", text: "foreign " + nonce } },
  ] });
  keep(JSON.stringify(L, null, 2));
  const once = (k: string, word: string): number => ledger(k).filter((l) => l.includes(word)).length;
  const road = done(L.calls, "mission_road", key, "fit the hinge", null), log = done(L.calls, "mission_log", key, key, once(key, "log " + nonce)), foreign = refusal(L.calls, "mission_log", "shop/lamp", once("shop/lamp", nonce));
  judged("c", "road", road);
  judged("c", "log", log);
  judged("c", "note", done(L.calls, "mission_note", key, key, once(key, "note " + nonce)));
  breaks("road, log, note", "a call that Mission refused, from this run", done(L.calls, "mission_log", "shop/lamp", key, once("shop/lamp", nonce)));
  if (!judged("c", "a lead's write to another mission is refused", foreign)) faults.push("a lead can write to another mission's ledger");
  // a tool that is not there, asked of the same chat; then a call that was accepted; then an error that is not Mission's
  const gone = await turn(lead, "call", { calls: [{ name: "mission_gone", args: { mission: "shop/lamp" } }] });
  breaks("a write is refused", "the tool is not offered, from this run", refusal(gone.calls, "mission_gone", "shop/lamp", 0));
  breaks("a write is refused", "the write was accepted, from this run", refusal(L.calls, "mission_log", key, once(key, "log " + nonce)));
  breaks("a write is refused", "the connection failed, made up", refusal([{ name: "mission_log", mission: "shop/lamp", isError: true, text: "fetch failed" }], "mission_log", "shop/lamp", 0));
  const P = await turn(plain, "call", { calls: [
    { name: "mission_road", args: { mission: key } }, { name: "mission_log", args: { mission: key, stream: "-", text: "stranger " + nonce } }, { name: "mission_note", args: { mission: key, leg: "hinge", text: "found: stranger " + nonce } },
  ] });
  keep(JSON.stringify(P, null, 2));
  const strangers = once(key, "stranger " + nonce);
  if (!judged("c", "a chat of the project with no mission is refused", all(refusal(P.calls, "mission_log", key, strangers), refusal(P.calls, "mission_note", key, strangers)))) faults.push("a chat with no mission can write to a mission's ledger");
  const own = "demo/old-bridge", Q = await turn(claims, "call", { calls: [{ name: "mission_log", args: { mission: own, stream: "-", text: "claimed " + nonce } }, { name: "mission_note", args: { mission: own, leg: "survey", text: "found: claimed " + nonce } }] });
  keep(JSON.stringify(Q, null, 2));
  // a line of a note holds "found: claimed", one of a log does not
  const notes = once(own, "found: claimed " + nonce), logs = once(own, "claimed " + nonce) - notes;
  if (!judged("c", "a chat that only wears a lead's labels: its log is refused", refusal(Q.calls, "mission_log", own, logs))) faults.push("a chat with a lead's labels and no birth tag can write a log line in that mission's ledger");
  if (!judged("c", "a chat that only wears a lead's labels: its note is refused", refusal(Q.calls, "mission_note", own, notes))) faults.push("a chat with a lead's labels and no birth tag can write a note in that mission's ledger");
  await claims.archive();
  const O = await turn(outside, "call", { calls: [] }), oTools = O.servers.flatMap((s: any) => s.mission ?? []);
  check("c", "a chat outside the projects gets no mission tool", oTools.length === 0, `${oTools.length} mission tools`);

  // c. the hooks
  const S = readJson(join(out, lead.id + "-session.json")); keep(JSON.stringify(S, null, 2));
  check("c", "hook agent.open.before: the mission is in the lead's shell", S?.env?.MISSION_KEYS?.includes("MISSION_KEY") === true, "MISSION_* seen: " + ((S?.env?.MISSION_KEYS ?? []).join(", ") || "none"));
  const rules = S?.systemPrompt?.rules === true || S?.meta?.rules === true;
  mark("c", "hook agent.open.before: the lead's rules in the session", rules ? "ran" : "not run", rules ? "" : "Paseo hands an ACP chat no system prompt, so the scripted chat cannot show it; a real Claude or Codex lead is needed");
  const alone = await nudges(lead, "alone", 9000);
  check("c", "hook agent.turn.after: a report with no road", alone === 1, `the lead was told ${alone} time(s)`);

  // b. the panel in Paseo's own web app
  browser = await chromium.launch();
  // z. the door: the same request as another account of this machine sends it, with a wrong secret, and with this run's
  const ask = (at: { port: number } | { path: string }, cookie: string): Promise<string> => new Promise((ok) => {
    const s = "path" in at ? connect(at.path) : connect(at.port, "127.0.0.1"); let got = "";
    s.setTimeout(10_000, () => s.destroy()); s.on("data", (d) => { got += d.toString("latin1"); if (got.includes("\r\n")) s.destroy(); }); s.on("error", () => {}); s.on("close", () => ok(got.split("\r\n")[0] ?? ""));
    s.write(`GET / HTTP/1.1\r\nhost: 127.0.0.1\r\n${cookie ? `cookie: ${COOKIE}=${cookie}\r\n` : ""}connection: close\r\n\r\n`);
  });
  const kept = (what: string, status: string): Verdict => ({ ok: / 403 /.test(status), why: `${what}: ${status || "no answer"}` });
  const port = Number(new URL(WEB).port), inside = await ask({ port }, SECRET);
  judged("z", "the port to the scratch Paseo keeps out a caller without this run's secret", all(kept("no secret", await ask({ port }, "")), kept("a wrong secret", await ask({ port }, randomBytes(32).toString("base64url"))), { ok: / 200 /.test(inside), why: "with it: " + inside }));
  breaks("the port keeps a caller out", "no door: the same request on Paseo's own socket", kept("no secret", await ask({ path: join(home, "paseo.sock") }, "")));
  const wide = await openPaseo(browser, idOf(spaces.demo), sid, { width: 1440, height: 900 }, false);
  // z. the fence: a listener of this run's own that the browser is not allowed to reach
  let knocks = 0; const bait = createServer((s) => { knocks++; s.on("error", () => {}); s.destroy(); }); await new Promise<void>((ok) => bait.listen(0, "127.0.0.1", ok));
  const baitAt = bait.address(), baitPort = typeof baitAt === "object" && baitAt ? baitAt.port : 0;
  const knock = async (p: Page): Promise<Verdict> => {
    const was = knocks;
    await p.evaluate(async (n) => { const g: any = globalThis; await g.fetch(`http://127.0.0.1:${n}/`, { mode: "no-cors" }).catch(() => {}); await new Promise<void>((ok) => { const s = new g.WebSocket(`ws://127.0.0.1:${n}/ws`); s.onclose = s.onerror = () => ok(); setTimeout(ok, 3000); }); }, baitPort);
    return { ok: knocks === was, why: `${knocks - was} connection(s) got out to another port` };
  };
  judged("z", "the browser reaches only this run", await knock(wide));
  const free = await (await browser.newContext()).newPage();
  breaks("the browser reaches only this run", "a browser with no fence, against this run's own listener", await knock(free)); await free.context().close(); bait.close();
  await openPanel(wide);
  await wide.getByRole("button", { name: "blue-door", exact: true }).click();
  await wide.getByText("fit the hinge", { exact: false }).first().waitFor();
  const w = await texts(wide); await wide.screenshot({ path: pic("panel-desktop") });
  check("b", "desktop, 1440 px", w.includes("demo/blue-door") && w.includes("demo/old-bridge") && w.includes("Q1: blue or navy?"), "opened from New tab > Mission; both made-up missions, the question and the road; panel-desktop.png");
  await wide.getByRole("button", { name: "shop", exact: true }).click();
  await wide.getByText("wire the lamp", { exact: false }).first().waitFor();
  mark("b", "desktop: another project", "ran", "shop/lamp and its road");
  // the phone, as a phone opens it: look in each menu that lists tabs
  const thin = await openPaseo(browser, idOf(spaces.demo), sid, { width: 390, height: 844 }, true), looked: string[] = [];
  let way = "";
  const look = async (name: string): Promise<void> => { await thin.waitForTimeout(1200); looked.push(name); if (way === "" && (await thin.getByTestId(PANEL).count()) > 0) way = name; };
  await seen(thin, "workspace-tab-switcher-trigger").click(); await look("tab sheet");
  if (await thin.getByText("Mission", { exact: true }).locator("visible=true").count()) way ||= "tab sheet";
  await thin.screenshot({ path: pic("phone-tab-sheet") }); await thin.reload(); await seen(thin, "workspace-header-menu-trigger").waitFor();
  await seen(thin, "workspace-header-menu-trigger").click(); await look("Workspace actions"); await thin.reload(); await seen(thin, "workspace-explorer-toggle").waitFor();
  await seen(thin, "workspace-explorer-toggle").first().click(); await thin.waitForTimeout(1200); await seen(thin, "workspace-new-tab-button").last().click(); await look("Explorer > New tab");
  if (!check("b", "phone, 390 px: a way to open the panel", way !== "", way || "no entry in: " + looked.join(", "))) faults.push("the panel cannot be opened at phone width");
  // the same browser made narrow with the tab open: what the panel draws there
  const narrow = await openPaseo(browser, idOf(spaces.demo), sid, { width: 1440, height: 900 }, false);
  await openPanel(narrow); await narrow.getByRole("button", { name: "blue-door", exact: true }).click(); await narrow.getByText("fit the hinge", { exact: false }).first().waitFor();
  await narrow.setViewportSize({ width: 390, height: 844 }); await narrow.waitForTimeout(2500);
  const n = await texts(narrow); await narrow.screenshot({ path: pic("panel-phone") });
  // each text block scrolls sideways: how much of the board a phone shows
  const cut = await narrow.evaluate(() => { const g: any = globalThis; return [...g.document.querySelectorAll("div")].filter((e: any) => e.scrollWidth > e.clientWidth + 4 && g.getComputedStyle(e).overflowX !== "visible" && e.clientWidth > 200).map((e: any) => [e.clientWidth, e.scrollWidth]); });
  check("b", "phone, 390 px: the panel's picture (tab opened wide, then narrowed)", n.includes("demo/blue-door") && n.includes("fit the hinge"), "panel-phone.png; blocks that scroll sideways [seen, whole]: " + JSON.stringify(cut));
  // e. what the panel offers to press
  const area = wide.locator('[data-testid="plugin-panel-safe-area"]:visible').first();
  const presses: string[] = await area.getByRole("button").allInnerTexts();
  check("e", "all that can be pressed in the panel", presses.includes("Refresh"), presses.join(", ") || "nothing found");

  // d. Mission's app beside it, on the same missions
  // with its own sign-in on, by a password of this run
  const appKey = join(base, "app-password"), appPass = randomBytes(24).toString("base64url"); writeFileSync(appKey, appPass + "\n", { mode: 0o600 });
  const proc = Bun.spawn([join(APP, "dist", "server")], { cwd: APP, stdout: "pipe", stderr: "ignore", env: { ...childEnv, APP_LEDGER_DIR: ledgers, HOST: "127.0.0.1", PORT: "0", NODE_ENV: "production", APP_PASSWORD_FILE: appKey, VICTORIA_TRACES_URL: "http://127.0.0.1:9/traces", VICTORIA_LOGS_URL: "http://127.0.0.1:9/logs" } });
  app = proc; pids.push(proc.pid);
  let told = "", url = "";
  void proc.stdout.pipeTo(new WritableStream({ write(chunk) { told = (told + new TextDecoder().decode(chunk)).slice(-4096); url ||= /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(told)?.[1] ?? ""; } })).catch(() => {});
  if (!(await until(() => url, 25_000))) throw new Error("Mission's app did not listen");
  reach.add(new URL(url).host);
  const mapp = await (await fence(browser, { viewport: { width: 1440, height: 900 } })).newPage(); mapp.setDefaultTimeout(20_000);
  const missionPage = async (p: Page): Promise<string> => { await p.goto(url + "/m/demo/blue-door", { waitUntil: "domcontentloaded" }); await p.waitForTimeout(6000); return texts(p); };
  const shut = (text: string): Verdict => { const said = ["No messages yet", "WAITING: human", "fit the hinge", nonce].filter((x) => text.includes(x)); return { ok: said.length === 0, why: said.length ? "it shows the mission: " + said.join(", ") : "no word of the mission: " + short(text || "an empty page", 80) }; };
  judged("z", "Mission's app keeps out a browser that did not sign in", shut(await missionPage(mapp)));
  await mapp.goto(url + "/login", { waitUntil: "domcontentloaded" });
  await mapp.getByLabel("Password", { exact: true }).fill(appPass); await mapp.getByRole("button", { name: "Sign in" }).click(); await mapp.waitForURL((u: URL) => u.pathname !== "/login" && u.pathname !== "/api/login");
  breaks("Mission's app keeps a browser out", "the same browser, signed in", shut(await missionPage(mapp)));
  const box = mapp.getByLabel("Message", { exact: true }).locator("visible=true").first(); await box.waitFor(); await mapp.waitForTimeout(3000);
  await mapp.screenshot({ path: pic("app-beside") });
  const shows = await texts(mapp); keep("app: " + shows.slice(0, 1500));
  check("d", "Mission's app serves the same missions", shows.includes("blue-door"), "its page of demo/blue-door, with the lead's chat; app-beside.png");
  const lines0 = allLines(); await Bun.sleep(12_000);
  check("d", "app and panel open for 12 s write nothing to the ledgers", allLines() === lines0, `${allLines() - lines0} new lines`);
  const both = await nudges(lead, "beside", 12_000);
  if (!check("d", "a report with no road, both running", both === 1, `the lead was told ${both} time(s)`)) faults.push(`the road reminder came ${both} times with the app beside`);
  const L2 = await turn(lead, "call", { calls: [{ name: "mission_log", args: { mission: key, stream: "-", text: "beside " + nonce } }] });
  const names: string[] = L2.servers.flatMap((s: any) => s.mission ?? []), doubles = names.filter((x, i) => names.indexOf(x) !== i);
  check("d", "each mission tool is offered once", names.length > 0 && doubles.length === 0, `${names.length} tools on ${L2.servers.filter((s: any) => s.mission?.length).length} server; twice: ${doubles.join(", ") || "none"}`);
  check("d", "a log line lands once", once(key, "beside " + nonce) === 1, `${once(key, "beside " + nonce)} line`);
  const word = "hello from the app " + nonce;
  await box.fill(word); await mapp.getByRole("button", { name: "Send", exact: true }).locator("visible=true").first().click();
  await until(async () => (await said(lead)).some((t) => t.includes(word)), 20_000); await Bun.sleep(6000);
  const got = (await said(lead)).filter((t) => t.includes(word)).length;
  check("d", "a message sent in the app reaches the lead once", got === 1, `${got} time(s)`);
  // the human answers the question in the app: the lead hears it once, the ledger has it once
  const answer = "navy please " + nonce, chip = mapp.locator("button, [role=button], a").filter({ hasText: "colour" }).filter({ hasText: "Answer" }).locator("visible=true").first();
  if ((await until(async () => (await chip.count()) > 0, 10_000)) === null) { await mapp.screenshot({ path: pic("app-no-answer") }); keep(await texts(mapp)); mark("d", "an answer given in the app", "not run", "the app showed no answer button; app-no-answer.png"); }
  else {
    await chip.click();
    const field = mapp.getByLabel("Answer colour", { exact: true }).locator("visible=true").first(); await field.waitFor(); await field.fill(answer);
    await mapp.screenshot({ path: pic("app-answer") });
    await mapp.locator("form").filter({ has: field }).first().getByRole("button", { name: "Send", exact: true }).click();
    await until(async () => (await said(lead)).some((t) => t.includes(answer)), 20_000); await Bun.sleep(6000);
    const heard = (await said(lead)).filter((t) => t.includes(answer)).length, rows = ledger(key).filter((l) => l.includes(answer));
    keep(rows.join("\n"));
    check("d", "an answer given in the app: heard once, kept once", heard === 1 && rows.length === 1, `the lead heard it ${heard} time(s), ${rows.length} ledger line(s)`);
  }
  // the control: with the plugin off, who else sends the reminder?
  await c.disablePlugin("mission"); await Bun.sleep(1500);
  const statusOf = async (): Promise<string> => { const p = (await c.listPlugins()).find((x: any) => x.id === "mission"); return p ? (p.enabled ? p.status : "off, " + p.status) : "not installed"; };
  const whenOff = await statusOf(), off = await nudges(lead, "plugin off", 12_000);
  check("d", "control, plugin off and the app on: nobody else sends it", off === 0, `the lead was told ${off} time(s)`);
  await c.enablePlugin("mission");
  check("a", "off and on again", !!(await until(async () => (await c.listPlugins()).find((p: any) => p.id === "mission" && p.status === "running"), 30_000)), "running");
  // no leg is ready: else the hook's own hold ("go on") speaks first and hides the reminder
  must("leg", key, "hinge", "done", "the hinge fits");
  // apart: the Stop hook of Claude Code, run by hand on a made-up end of a turn (no Claude session ran)
  const stopHook = (...more: string[]): string => {
    const r = spawnSync("bun", [join(ROOT, "bin", "mission-hook.ts"), "stop", ...more], { encoding: "utf8", timeout: 30_000, env: { PATH: env.PATH ?? "", HOME: fakeHome, MISSION_CONFIG: cfg, MISSION_DAEMON_HOME: home, PASEO_AGENT_ID: lead.id }, input: JSON.stringify({ hook_event_name: "Stop", session_id: crypto.randomUUID(), last_assistant_message: "Done.\n\nWAITING: human - Q1" }) });
    keep(`stop ${more.join(" ")}: exit ${r.status} ${r.stdout} ${r.stderr}`); return r.status === 0 ? r.stdout : "exit " + r.status + " " + r.stderr;
  };
  const plainHook = stopHook(), holdHook = stopHook("--hold-only");
  // silence of --hold-only proves something only when the plain hook, on the same lead and turn, speaks
  if (!plainHook.includes(NUDGE)) mark("d", "apart, Claude's Stop hook by hand (no Claude session)", "not run", "its control stayed silent, so nothing is known: " + short(plainHook || "no words", 120));
  else check("d", "apart, Claude's Stop hook by hand (no Claude session)", !holdHook.includes(NUDGE), `plain "stop" gives the reminder too, so with the plugin a Claude lead is told twice; "stop --hold-only" ${holdHook.includes(NUDGE) ? "gives it as well" : "gives none"}`);
  const archived = await outside.archive();
  const afterArchive = (at: unknown, status: string): Verdict => ({ ok: !!at && status === "running", why: `${at ? "the chat is archived" : "the chat is not archived"}; the plugin is ${status}` });
  judged("c", "hook agent.archive.after", afterArchive(archived?.archivedAt, await statusOf()));
  breaks("hook agent.archive.after", "the plugin's state while it was off, from this run", afterArchive(archived?.archivedAt, whenOff));
  breaks("hook agent.archive.after", "a chat still open", afterArchive(plain.archivedAt, await statusOf()));
  const quiet = (lines: string[]): Verdict => { const bad = lines.filter((l) => l.startsWith("stderr")); return { ok: lines.length > 0 && bad.length === 0, why: lines.length === 0 ? "no log at all" : bad.length ? `${bad.length} error line(s): ${short(bad.join(" | "), 200)}` : `${lines.length} lines, no error` }; };
  const pluginLog = await logOf(); keep(pluginLog.join("\n"));
  if (!judged("a", "the plugin's error log at the end", quiet(pluginLog))) faults.push("the plugin wrote errors in its log");
  // last, as it spoils the log: a config file that does not read, and a new chat
  const good = readFileSync(cfg, "utf8");
  try { writeFileSync(cfg, "{ not json"); await make("demo", "chat under a broken config", {}); await until(async () => !quiet(await logOf()).ok, 15_000); breaks("the plugin's error log", "a config file that does not read, in this run", quiet(await logOf())); }
  finally { writeFileSync(cfg, good); }
} catch (e) { broke = short((e as Error).message, 400); keep("broke: " + ((e as Error).stack ?? e)); }
finally {
  await browser?.close().catch(() => {});
  if (app) { app.kill(); await app.exited; }
  await c?.close().catch(() => {});
  if (daemon("stop").status !== 0) daemon("stop");
  door.close(); for (const s of sockets) s.destroy();
}
const left = [...new Set(pids)].filter(alive);
check("z", "cleanup: no process of this run is left", left.length === 0, left.length ? "alive: " + left.join(", ") : `${new Set(pids.filter((p) => typeof p === "number")).size} stopped`);
const wrote = readdirSync(fakeHome, { recursive: true }).map(String);
keep("scratch HOME: " + wrote.join(", "));
if (left.length === 0) rmSync(base, { recursive: true, force: true });
print("the browser was stopped from: " + ([...new Set(stopped)].join(", ") || "nothing"));
const useless = broken.filter((b) => !b.fails);
if (useless.length) broke ||= "a row passed its broken version: " + useless.map((b) => b.row).join(", ");
if (broke) print("the run broke: " + broke);
for (const f of faults) print("FAULT " + f);
const failed = parts.filter((p) => p.v === "FAILED").length, not = parts.filter((p) => p.v === "not run").length;
writeFileSync(join(OUT, "result.json"), say(JSON.stringify({ at: new Date().toISOString(), paseo: found, parts, broken, faults, broke }, null, 2)));
print(`${parts.length - failed - not} ran, ${failed} failed, ${not} not run · ${broken.length - useless.length} of ${broken.length} broken versions fail`);
print("evidence: " + LOG);
process.exit(broke || left.length > 0 ? 1 : strict && failed + not > 0 ? 1 : 0);
