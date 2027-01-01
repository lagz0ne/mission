// What a restart of Mission's app does to work in flight (leg app-overlap). It MEASURES; it fixes nothing.
// Real: the built app server, the page in Chromium, a scratch Paseo that `mission daemon` starts, its sockets, and the
// signals that stop the app. Scripted: the lead (test/ops/probe-agent.cjs, no model). Plugin calls come from the page's own
// relay code in a Bun process (app/scripts/overlap-tab.ts), not from a plugin on a page.
// Offline by force: the run goes on in a network namespace of its own with no way out, so no live server can be reached
// and no other account can reach this one. Without `unshare` it stops.
// Two relays stand in the links: page to app (PAGE) and app to Paseo (HOME). Each reads the socket frames, so a cut comes
// right at the frame that carries the message of the case, never at a guessed time.
// Run: bun run build, (cd app && bun run build:client && bun run build:server), then: bun run smoke:overlap
//   MISSION_DAEMON_SERVER: a folder with @getpaseo/server at the pinned version. OPS_OVERLAP_OUT: where the log and
//   result.json go. OPS_OVERLAP_APP: another built app/ folder, such as the one of a release.
// Each case says what was delivered (Paseo's own record), what ran, what the page said, and compares it with what is known
// (`want`). Exit 1: a case differs, a cut did not hit its frame, or a broken version passed.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, connect, type NetConnectOpts, type Socket } from "node:net";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { chromium, type Browser, type Page } from "../app/node_modules/playwright";

const ROOT = join(import.meta.dir, ".."), BIN = join(ROOT, "dist", "mission"), env = process.env, APP = env.OPS_OVERLAP_APP || join(ROOT, "app");
if (!env.OPS_OVERLAP_SEALED) {
  // a dummy interface: with loopback alone Chromium calls itself offline, which is another case
  const net = 'ip link set lo up; ip link add ov0 type dummy; ip addr add 10.99.0.1/24 dev ov0; ip link set ov0 up; exec "$@"';
  const r = spawnSync("unshare", ["--user", "--map-current-user", "--net", "--keep-caps", "sh", "-ec", net, "sh", process.execPath, import.meta.path], { stdio: "inherit", env: { ...env, OPS_OVERLAP_SEALED: "1" } });
  if (r.error) console.log("FAIL: no network namespace of its own: " + r.error.message);
  process.exit(r.status ?? 1);
}
const readJson = (f: string): any => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };
const PIN: string = readJson(join(ROOT, "package.json")).dependencies["@getpaseo/client"], server = env.MISSION_DAEMON_SERVER ?? "";
const found = readJson(join(server, "node_modules", "@getpaseo", "server", "package.json"))?.version;
if (found !== PIN) { console.log(`FAIL: MISSION_DAEMON_SERVER has Paseo ${found ?? "none"}, this checkout needs ${PIN}`); process.exit(1); }
for (const f of [BIN, join(APP, "dist", "server")]) if (!existsSync(f)) { console.log("FAIL: build the command and the app first"); process.exit(1); }

const realHome = env.HOME || homedir(), cache = join(env.XDG_CACHE_HOME || join(realHome, ".cache"), "mission", "ops-overlap");
mkdirSync(cache, { recursive: true });
const base = mkdtempSync(join(cache, "run-")), OUT = env.OPS_OVERLAP_OUT || join(cache, "evidence");
mkdirSync(OUT, { recursive: true });
const LOG = join(OUT, `run-${new Date().toISOString().replace(/[:.]/g, "-")}.log`);
const clean = (s: string): string => [[base, "<scratch>"], [ROOT, "<repo>"], [server, "<server>"], [realHome, "<home>"]].reduce((t, [a, b]) => t.split(a!).join(b), s);
const keep = (s: string): void => appendFileSync(LOG, `${new Date().toISOString().slice(11, 23)} ${clean(s)}\n`);
const print = (s: string): void => { console.log(clean(s)); keep(s); };
const until = async <T>(f: () => Promise<T | null | false | undefined> | T | null | false | undefined, ms: number): Promise<T | null> => { for (const t = Date.now(); Date.now() - t < ms; await Bun.sleep(100)) { const v = await f(); if (v) return v; } return null; };
const need = async <T>(what: string, f: () => Promise<T | null | false | undefined> | T | null | false | undefined, ms: number): Promise<T> => { const v = await until(f, ms); if (v === null) throw new Error(`${what}: not seen in ${ms / 1000} s`); return v; };

// ---- the scratch home ----
const home = join(base, "paseo"), front = join(base, "front"), fakeHome = join(base, "home"), ledgers = join(base, "ledgers"), out = join(base, "out"), cfg = join(base, "xdg", "mission", "config.json"), demo = join(base, "ws", "demo");
for (const d of [home, front, fakeHome, ledgers, out, dirname(cfg), demo, join(base, "codex")]) mkdirSync(d, { recursive: true, mode: 0o700 });
const hostPath = (env.PATH ?? "").split(delimiter).filter((d) => d !== "" && !existsSync(join(d, "mission"))).join(delimiter);
const NODE = spawnSync("bash", ["-c", "command -v node"], { encoding: "utf8" }).stdout.trim();
const childEnv = { PATH: hostPath, HOME: fakeHome, XDG_CONFIG_HOME: join(base, "xdg"), MISSION_CONFIG: cfg, MISSION_DAEMON_HOME: home, MISSION_DAEMON_SERVER: server, MISSION_DAEMON_UNIT: "", CODEX_HOME: join(base, "codex") };
writeFileSync(cfg, JSON.stringify({ projects: { demo }, ledgerDir: ledgers, daemon: "own" }, null, 2));
writeFileSync(join(home, "config.json"), JSON.stringify({
  version: 1, daemon: { listen: `unix://${join(home, "paseo.sock")}`, relay: { enabled: false } },
  features: { voiceMode: { enabled: false }, dictation: { enabled: false } },
  agents: { skills: { selection: { mode: "custom", skills: [] } }, providers: { probe: { extends: "acp", label: "Scripted", models: [{ id: "probe", label: "Scripted", isDefault: true }], command: [NODE, join(ROOT, "test", "ops", "probe-agent.cjs"), "--canary", out, "probe"] } } },
}, null, 2), { mode: 0o600 });
writeFileSync(join(home, ".mission-daemon"), "");
const daemon = (word: string) => spawnSync(BIN, ["daemon", word], { encoding: "utf8", timeout: 360_000, env: childEnv });
const must = (...a: string[]): void => { const r = spawnSync(BIN, a, { cwd: demo, encoding: "utf8", timeout: 60_000, env: { PATH: hostPath, HOME: fakeHome, MISSION_CONFIG: cfg, MISSION_HUMAN: "1" } }); if (r.status !== 0) throw new Error(`mission ${a.slice(0, 3).join(" ")}: ${clean(r.stdout + r.stderr).slice(0, 300)}`); };
const ledger = (word: string): number => { try { return readFileSync(join(ledgers, KEY + ".jsonl"), "utf8").split("\n").filter((l) => l.includes(word)).length; } catch { return 0; } };
const KEY = "demo/blue-door";

// ---- a relay in a link that reads the frames ----
type Way = "out" | "back"; // out: toward the server; back: its answers
type Do = "pass" | "hold" | "drop";
/** the whole frames of a byte stream, each as sent, with its text */
const framesOf = (): ((chunk: Buffer) => { raw: Buffer; text: string }[]) => {
  let rest = Buffer.alloc(0);
  return (chunk) => {
    rest = Buffer.concat([rest, chunk]);
    const got: { raw: Buffer; text: string }[] = [];
    for (;;) {
      if (rest.length < 2) return got;
      const masked = (rest[1]! & 128) !== 0, word = rest[1]! & 127, ext = word === 126 ? 2 : word === 127 ? 8 : 0;
      if (rest.length < 2 + ext) return got;
      const size = word === 126 ? rest.readUInt16BE(2) : word === 127 ? Number(rest.readBigUInt64BE(2)) : word, at = 2 + ext + (masked ? 4 : 0);
      if (rest.length < at + size) return got;
      const body = Buffer.from(rest.subarray(at, at + size));
      if (masked) for (let i = 0; i < size; i++) body[i]! ^= rest[at - 4 + (i % 4)]!;
      got.push({ raw: Buffer.from(rest.subarray(0, at + size)), text: body.toString("utf8") });
      rest = Buffer.from(rest.subarray(at + size));
    }
  };
};
class Wire {
  up = true;
  rule: (way: Way, text: string) => Do = () => "pass";
  readonly pairs = new Set<{ a: Socket; b: Socket; held: Record<Way, Buffer[] | null>; over: boolean; frames: number }>();
  readonly name: string;
  constructor(name: string, target: () => NetConnectOpts, at: number | string) {
    this.name = name;
    const door = createServer({ allowHalfOpen: true }, (a) => {
      if (!this.up) { a.destroy(); return; }
      const b = connect(target()), pair = { a, b, held: { out: null, back: null } as Record<Way, Buffer[] | null>, over: false, frames: 0 };
      this.pairs.add(pair);
      const end = (): void => { this.pairs.delete(pair); a.destroy(); b.destroy(); };
      a.on("error", end); b.on("error", end); a.on("close", end);
      // the server's last words, held or not, go before the end
      b.on("end", () => { pair.over = true; if (!pair.held.back) a.end(); }); b.on("close", () => { pair.over = true; if (!pair.held.back) end(); });
      a.on("end", () => b.end());
      const put = (way: Way, raw: Buffer): void => { const to = way === "out" ? b : a; if (!to.destroyed) to.write(raw); };
      const pass = (way: Way, text: string, raw: Buffer): void => {
        pair.frames++;
        const said = this.rule(way, text);
        if (said === "drop") return;
        if (said === "hold") pair.held[way] ??= [];
        const held = pair.held[way];
        if (held) held.push(raw); else put(way, raw);
      };
      let head = Buffer.alloc(0), plain = false, opened = false;
      const outFrames = framesOf(), backFrames = framesOf();
      a.on("data", (chunk: Buffer) => {
        if (plain) { put("out", chunk); return; }
        if (opened) { for (const f of outFrames(chunk)) pass("out", f.text, f.raw); return; }
        head = Buffer.concat([head, chunk]);
        const cut = head.indexOf("\r\n\r\n");
        if (cut < 0) return;
        const lines = head.subarray(0, cut).toString("latin1").split("\r\n");
        if (!lines.some((l) => /^upgrade: *websocket/i.test(l))) { plain = true; put("out", head); return; }
        opened = true;
        // no compression: the frames must be readable here
        put("out", Buffer.concat([Buffer.from(lines.filter((l) => !/^sec-websocket-extensions:/i.test(l)).join("\r\n"), "latin1"), head.subarray(cut)]));
      });
      let answer = Buffer.alloc(0), ready = false;
      b.on("data", (chunk: Buffer) => {
        if (!opened) { put("back", chunk); return; }
        if (ready) { for (const f of backFrames(chunk)) pass("back", f.text, f.raw); return; }
        answer = Buffer.concat([answer, chunk]);
        const cut = answer.indexOf("\r\n\r\n");
        if (cut < 0) return;
        ready = true; put("back", answer.subarray(0, cut + 4));
        for (const f of backFrames(answer.subarray(cut + 4))) pass("back", f.text, f.raw);
      });
    });
    if (typeof at === "number") door.listen(at, "127.0.0.1"); else door.listen(at);
    this.close = () => { door.close(); this.cut(); };
  }
  close: () => void;
  /** the link is gone, both ways; what was already passed on still arrives */
  cut(): void { for (const p of this.pairs) { p.a.destroy(); p.b.end(); } this.pairs.clear(); }
  /** lets go what is held, in order, and holds no more */
  release(): void {
    for (const p of this.pairs) for (const way of ["out", "back"] as const) {
      const held = p.held[way]; p.held[way] = null;
      for (const raw of held ?? []) { const to = way === "out" ? p.b : p.a; if (!to.destroyed) to.write(raw); }
      if (way === "back" && p.over) p.a.end();
    }
  }
  calm(): void { this.rule = () => "pass"; this.release(); }
  sockets(): number { return [...this.pairs].filter((p) => p.frames > 0).length; }
  /** the first frame that holds all the words, one way: what to do with it and after; `hit` is when it came */
  at(way: Way, words: string[], act: Do, then: () => void = () => {}): { hit: number } {
    const mark = { hit: 0 };
    this.rule = (w, text) => {
      if (w !== way || mark.hit || !words.every((x) => text.includes(x))) return "pass";
      mark.hit = Date.now(); keep(`${this.name}: ${act} ${way} at ${words.join(" + ")}`);
      setImmediate(then);
      return act;
    };
    return mark;
  }
}
const APP_PORT = 4318, PAGE_PORT = 4300, URL_ = `http://127.0.0.1:${PAGE_PORT}`;
const PAGE = new Wire("page link", () => ({ port: APP_PORT, host: "127.0.0.1" }), PAGE_PORT);
const HOME = new Wire("paseo link", () => ({ path: join(home, "paseo.sock") }), join(front, "paseo.sock"));

// ---- the app, as the service runs it ----
let app: ReturnType<typeof Bun.spawn> | null = null;
const startApp = async (): Promise<void> => {
  app = Bun.spawn([join(APP, "dist", "server")], { cwd: APP, stdout: "ignore", stderr: Bun.file(join(base, "app.err")), env: { ...childEnv, MISSION_DAEMON_HOME: front, APP_LEDGER_DIR: ledgers, HOST: "127.0.0.1", PORT: String(APP_PORT), NODE_ENV: "production", APP_GATE: "off" } });
  await need("the app's health", () => fetch(`http://127.0.0.1:${APP_PORT}/api/health`).then((r) => r.ok, () => false), 30_000);
};
const exited = async (ms: number): Promise<boolean> => (await Promise.race([app!.exited.then(() => true), Bun.sleep(ms).then(() => false)]));

// ---- what came of it ----
type Seen = Record<string, unknown>;
type Row = { part: string; what: string; got: Seen; want: Seen; ok: boolean; note: string };
const rows: Row[] = [], broken: { row: string; how: string; fails: boolean }[] = [];
const differs = (got: Seen, want: Seen): string[] => [...new Set([...Object.keys(want), ...Object.keys(got)])].filter((k) => JSON.stringify(got[k]) !== JSON.stringify(want[k]));
const row = (part: string, what: string, got: Seen, want: Seen, note = ""): void => {
  const off = differs(got, want);
  rows.push({ part, what, got, want, ok: off.length === 0, note });
  print(`${part} ${what}: ${off.length ? "DIFFERENT in " + off.join(", ") : "as known"} · ${JSON.stringify(got)}${off.length ? " · known: " + JSON.stringify(want) : ""}${note ? " · " + note : ""}`);
};
const breaks = (name: string, how: string, got: Seen, want: Seen): void => { const fails = differs(got, want).length > 0; broken.push({ row: name, how, fails }); print(`  broken version of "${name}" (${how}): ${fails ? "fails, as it must" : "PASSED, the row cannot fail"} · ${JSON.stringify(got)}`); };

let broke = "", c: any = null, browser: Browser | null = null, page: Page, tab: ReturnType<typeof spawn> | null = null, lead: any;
let n = 0;
const word = (): string => `w${++n}-${crypto.randomUUID().slice(0, 8)}`;
/** a prompt that the scripted lead answers with the word: so a delivery and its run are counted apart */
const ask = (w: string): string => "say " + JSON.stringify({ text: w });
const counts = async (w: string): Promise<{ took: number; ran: number }> => {
  const { entries } = await lead.timeline.refetch({ direction: "tail", limit: 128, projection: "projected" });
  const of = (type: string): number => entries.filter((e: any) => e.item.type === type && String(e.item.text ?? "").includes(w)).length;
  return { took: of("user_message"), ran: of("assistant_message") };
};
const PHRASES: [string, string][] = [["Waiting for the connection", "waits"], ["Could not confirm it was sent", "unclear"], ["On the leg; not sent", "on the leg, not sent"], ["Note not confirmed", "note not confirmed"], ["Not sent", "not sent"]];
/** after a lost answer the page reads the chat for the message, up to about 4 s with the link down, and only then says so */
const READS = 7000;
const says = async (): Promise<string> => { const t = await page.locator("body").innerText(); return PHRASES.find(([p]) => t.includes(p))?.[1] ?? "nothing"; };
const box = () => page.getByLabel("Message", { exact: true }).locator("visible=true").first();
const press = async (text: string): Promise<void> => { await box().fill(text); await page.getByRole("button", { name: "Send", exact: true }).locator("visible=true").first().click(); };
const again = async (): Promise<boolean> => { const b = page.getByRole("button", { name: "Send again", exact: true }).locator("visible=true").first(); if (!(await b.count())) return false; await b.click(); return true; };
/** the page's socket and the app's link are both back, and quiet */
const settled = async (): Promise<void> => {
  PAGE.up = true; PAGE.calm(); HOME.calm();
  if (!app || app.exitCode !== null || app.signalCode !== null) await startApp();
  await need("the page's socket", () => PAGE.sockets() > 0, 40_000);
  await need("the app's link to Paseo", () => HOME.sockets() > 0, 40_000);
  await Bun.sleep(2500);
};
/** once the case is over: waits for a delivery that may still come, then one more look for a second one */
const after = async (w: string, ms = 9000): Promise<{ took: number; ran: number; page: string }> => { await until(async () => (await counts(w)).ran > 0, ms); await Bun.sleep(4000); return { ...(await counts(w)), page: await says() }; };

// ---- an answer ----
let asks = 0;
const openAsk = async (): Promise<{ leg: string; answer: (text: string) => Promise<void>; field: () => ReturnType<Page["getByLabel"]>; unfold: () => Promise<{ chip: string; box: string }> }> => {
  const leg = `ask${++asks}`;
  must("leg", KEY, leg, "ask", `Q${asks}: blue or navy? Pick: navy`);
  const chip = page.locator("button, [role=button], a").filter({ hasText: leg }).filter({ hasText: "Answer" }).locator("visible=true").first();
  const field = () => page.getByLabel("Answer " + leg, { exact: true }).locator("visible=true").first();
  await need("the question " + leg, async () => (await chip.count()) > 0, 20_000);
  /** the question, opened when it is folded (an answer folds it at the press), and what it says */
  const unfold = async (): Promise<{ chip: string; box: string }> => {
    const said = (await chip.count()) ? (await chip.innerText()).replace(leg, "").replace(/\s+/g, " ").trim() : "gone";
    if (said !== "gone" && !(await field().count())) { await chip.click(); await until(async () => (await field().count()) > 0, 5000); }
    const line = FAULT.exec(await page.locator("body").innerText())?.[1] ?? "nothing";
    return { chip: said, box: line.replace(/ \(trace [0-9a-f]+\)/, "") };
  };
  // an answer in the same second as its question is not yet an answer to the board; no human is that fast
  await Bun.sleep(1500); await chip.click(); await field().waitFor();
  return { leg, field, unfold, answer: async (text) => { await field().fill(text); await page.locator("form").filter({ has: field() }).first().getByRole("button", { name: "Send", exact: true }).click(); } };
};
let shots = 0;
const look = async (what: string): Promise<void> => { const f = `answer-${++shots}.png`; await page.screenshot({ path: join(OUT, f) }); keep(`-- ${f} · ${what}\n` + (await page.locator("body").innerText()).slice(-1200)); };
/** the red line under a question's box, without its trace number */
const FAULT = /^(Note not confirmed.*|On the leg; not sent:.*|Could not check the question.*|The question changed.*|Another answer came first.*|Waited too long.*|Not sent.*)$/m;
type Question = Awaited<ReturnType<typeof openAsk>>;
/** where an answer stands when nobody touches it: what was written and told, what the chat shows, and what only the opened question shows */
const standing = async (q: Question, w: string): Promise<Seen> => {
  const chat = await says(), { chip, box } = await q.unfold(); await look("where it stands, " + w);
  return { ledger: ledger(w), told: (await counts(w)).took, chat, chip, box };
};
const told = async (w: string, ms = 9000): Promise<void> => { await until(async () => (await counts(w)).took > 0, ms); await Bun.sleep(4000); };
/** the human's second press, on what the box kept */
const retry = async (w: string): Promise<Seen> => {
  const b = page.getByRole("button", { name: "Try again", exact: true }).locator("visible=true").first(), there = (await b.count()) > 0;
  if (there) await b.click();
  await told(w, 12_000); return { pressed: there, ledger: ledger(w), told: (await counts(w)).took };
};
const shut = async (leg: string): Promise<void> => { must("leg", KEY, leg, "done", "the door is navy"); await page.keyboard.press("Escape"); await Bun.sleep(1200); };

// ---- a plugin's call ----
const orders = new Map<number, (said: any) => void>();
let order = 0;
const tell = (cmd: string, more: Seen = {}): Promise<any> => new Promise((ok) => { const id = ++order; orders.set(id, ok); tab!.stdin!.write(JSON.stringify({ id, cmd, ...more }) + "\n"); });
const openTab = async (): Promise<void> => {
  let text = "", ready = false;
  tab = spawn(process.execPath, ["scripts/overlap-tab.ts", `ws://127.0.0.1:${PAGE_PORT}/rpc`], { cwd: join(ROOT, "app"), env: { PATH: env.PATH, HOME: fakeHome }, stdio: ["pipe", "pipe", "pipe"] });
  tab.stderr!.on("data", (d) => keep("tab: " + String(d).slice(0, 600)));
  tab.stdout!.on("data", (d) => { text += d; for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n")) { const line = text.slice(0, at); text = text.slice(at + 1); keep("tab: " + line.slice(0, 400)); let m: any; try { m = JSON.parse(line); } catch { continue; } if (m.ready) ready = true; else { orders.get(m.id)?.(m); orders.delete(m.id); } } });
  await need("the plugin's tab", () => ready, 30_000);
};

const pids: number[] = [];
const stopAll = async (): Promise<void> => {
  await browser?.close().catch(() => {});
  tab?.kill("SIGKILL");
  if (app && app.exitCode === null) { app.kill("SIGKILL"); await app.exited; }
  await c?.close().catch(() => {});
  if (daemon("stop").status !== 0) daemon("stop");
  PAGE.close(); HOME.close();
};
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => { print(`cut off by ${sig}: stopping the scratch Paseo`); void stopAll().finally(() => { rmSync(base, { recursive: true, force: true }); process.exit(1); }); });

try {
  must("leg", KEY, "hinge", "now", "fit the hinge");
  const up = daemon("start");
  if (up.status !== 0) throw new Error("mission daemon start: " + clean(up.stdout + up.stderr).slice(0, 400));
  const at = readJson(join(home, "paseo.pid"));
  pids.push(at.pid);
  // the app finds "its" Paseo by the pid file of its home: here the relay's socket
  const through = "unix://" + join(front, "paseo.sock");
  writeFileSync(join(front, "paseo.pid"), JSON.stringify({ ...at, pid: process.pid, listen: through, ...(at.ownerEndpoint ? { ownerEndpoint: through } : {}) }));
  const { createHostClient } = await import("@getpaseo/client/node"), { createPaseoApi } = await import("@getpaseo/client");
  c = createHostClient(at.ownerEndpoint || at.listen, { clientId: "mission-ops-overlap", clientType: "cli", connectTimeoutMs: 10_000 });
  await c.connect();
  const space: any = await (createPaseoApi(c) as any).workspaces.open(demo);
  lead = await space.agents.create({ config: { provider: "probe/probe" }, title: "made-up lead", labels: { project: "demo", mission: "blue-door", role: "lead", gen: "1" }, metadata: { mission: { key: KEY, project: "demo", slug: "blue-door", gen: "1" } } });
  await startApp(); pids.push(app!.pid);
  browser = await chromium.launch();
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => keep("page: " + e.message.slice(0, 300)));
  await page.goto(URL_ + "/m/" + KEY, { waitUntil: "domcontentloaded" });
  await box().waitFor(); await settled();

  // ---- a send ----
  {
    const w = word(); await press(ask(w));
    row("send", "no fault", await after(w), { took: 1, ran: 1, page: "nothing" });
    breaks("send", "the count of a word that nobody sent", { ...(await counts(word())), page: await says() }, { took: 1, ran: 1, page: "nothing" });
  }
  {
    const w = word(); PAGE.up = false; PAGE.cut(); await Bun.sleep(1500);
    await press(ask(w)); await Bun.sleep(3000);
    const during = await says(), early = (await counts(w)).took;
    PAGE.up = true;
    row("send", "pressed with the link down, link back after", { during, early, ...(await after(w, 15_000)) }, { during: "waits", early: 0, took: 1, ran: 1, page: "nothing" });
    await settled();
  }
  {
    const w = word(), cut = PAGE.at("out", [w], "pass", () => { PAGE.up = false; PAGE.cut(); });
    await press(ask(w)); await need("the cut", () => cut.hit, 10_000); await Bun.sleep(READS);
    const during = await says(); PAGE.up = true;
    row("send", "link cut right after the app got it, app stays up", { during, ...(await after(w, 15_000)) }, { during: "unclear", took: 1, ran: 1, page: "nothing" });
    await settled();
  }
  {
    // SIGTERM while Paseo has not answered yet: does the app wait for its calls, and what of a send pressed meanwhile?
    const w = word(), late = word(), hold = HOME.at("out", [w], "hold");
    await press(ask(w)); await need("the hold", () => hold.hit, 10_000);
    const t = Date.now(); app!.kill("SIGTERM"); await Bun.sleep(1000);
    await press(ask(late)); await Bun.sleep(2000);
    const waited = app!.exitCode === null; HOME.calm();
    const gone = await exited(15_000); keep(`exit ${app!.exitCode} ${Date.now() - t} ms after SIGTERM`);
    await Bun.sleep(READS); const during = await says(), code = app!.exitCode;
    await settled();
    row("send", "SIGTERM while the send is on its way to Paseo, Paseo answers 3 s later", { waited, gone, code, ...(await counts(w)) }, { waited: true, gone: true, code: 143, took: 1, ran: 1 });
    const before = { during, ...(await after(late, 9000)) }, pressed = await again();
    row("send", "a second message pressed while the app stops; Send again after", { before, pressed, ...(await after(late, 15_000)) }, { before: { during: "unclear", took: 0, ran: 0, page: "unclear" }, pressed: true, took: 1, ran: 1, page: "nothing" });
  }
  {
    // Paseo never answers: how long does a stop take, and what is left after the kill that ends it
    const w = word(), hold = HOME.at("out", [w], "hold");
    await press(ask(w)); await need("the hold", () => hold.hit, 10_000);
    app!.kill("SIGTERM"); const gone = await exited(25_000);
    app!.kill("SIGKILL"); await app!.exited; HOME.cut(); await Bun.sleep(READS);
    const during = await says(); await settled(); await Bun.sleep(3000);
    const before = { ...(await counts(w)), page: await says() }, pressed = await again(), end = await after(w, 15_000);
    row("send", "SIGTERM while Paseo never answers, then SIGKILL; Send again after", { goneIn25s: gone, during, before, pressed, ...end }, { goneIn25s: false, during: "unclear", before: { took: 0, ran: 0, page: "unclear" }, pressed: true, took: 1, ran: 1, page: "nothing" });
  }
  {
    const w = word(), hold = HOME.at("out", [w], "pass", () => { HOME.rule = (way) => (way === "back" ? "hold" : "pass"); });
    await press(ask(w)); await need("the send at Paseo", () => hold.hit, 10_000); await need("Paseo's own record", async () => (await counts(w)).took > 0, 10_000);
    app!.kill("SIGKILL"); await app!.exited; HOME.cut(); await Bun.sleep(READS);
    const during = await says(); await settled();
    row("send", "app killed after Paseo took it, before the page heard", { during, ...(await after(w, 15_000)) }, { during: "unclear", took: 1, ran: 1, page: "nothing" });
  }
  {
    // the page's Send again keeps the id: what Paseo does with the same id twice, also over a new link
    const w = word(), messageId = "mission-human-" + crypto.randomUUID(), text = ask(w);
    await c.sendAgentMessage(lead.id, text, { messageId }); await need("the first", async () => (await counts(w)).ran > 0, 10_000);
    const second = await c.sendAgentMessage(lead.id, text, { messageId }).then(() => "taken as done", (e: Error) => e.message); await Bun.sleep(3000);
    row("send", "the same message with the same id twice at Paseo", { second, ...(await counts(w)) }, { second: "taken as done", took: 1, ran: 1 });
    await c.sendAgentMessage(lead.id, text, { messageId: "mission-human-" + crypto.randomUUID() }); await Bun.sleep(3000);
    breaks("same id twice", "the second with an id of its own", { second: "taken as done", ...(await counts(w)) }, { second: "taken as done", took: 1, ran: 1 });
  }


  // ---- an answer: two steps, the line on the leg, then the word to the lead ----
  const BACK = (): void => { PAGE.rule = (way) => (way === "back" ? "hold" : "pass"); };
  {
    const w = word(), q = await openAsk(); await q.answer(w); await told(w);
    row("answer", "no fault", await standing(q, w), { ledger: 1, told: 1, chat: "nothing", chip: "waits on the lead Answered", box: "nothing" }); await shut(q.leg);
  }
  {
    const w = word(), q = await openAsk(); PAGE.up = false; PAGE.cut(); await Bun.sleep(1500);
    await q.answer(w); await Bun.sleep(3000); const early = ledger(w); await settled(); await told(w, 12_000);
    const left = await standing(q, w);
    row("answer", "pressed with the link down, link back after; then Try again", { early, left, again: await retry(w) }, { early: 0, left: { ledger: 0, told: 0, chat: "nothing", chip: "waits on you · Answer", box: "Note not confirmed. Check before trying again." }, again: { pressed: true, ledger: 1, told: 1 } });
    breaks("answer", "the same case, had it gone by itself", { ...left, ledger: 1, told: 1 }, left); await shut(q.leg);
  }
  {
    // the line is written; the app dies before it can say so
    const w = word(), q = await openAsk(), hit = PAGE.at("out", [w], "pass", BACK);
    await q.answer(w); await need("the answer at the app", () => hit.hit, 10_000); await need("the line on the leg", () => ledger(w) > 0, 10_000);
    app!.kill("SIGKILL"); await app!.exited; PAGE.cut(); await settled(); await told(w, 9000);
    const left = await standing(q, w);
    row("answer", "app killed after the line was written, before the page heard; then Try again", { left, again: await retry(w) }, { left: { ledger: 1, told: 0, chat: "nothing", chip: "waits on the lead Answered", box: "Note not confirmed. Check before trying again." }, again: { pressed: true, ledger: 1, told: 1 } });
    await shut(q.leg);
  }
  {
    // the app stops after the line; its "noted" reaches the page, and then the link is down for the word to the lead
    const w = word(), q = await openAsk(), hit = PAGE.at("out", [w], "pass", BACK);
    await q.answer(w); await need("the answer at the app", () => hit.hit, 10_000); await need("the line on the leg", () => ledger(w) > 0, 10_000); await Bun.sleep(300);
    app!.kill("SIGTERM"); await Bun.sleep(300); PAGE.up = false; PAGE.calm(); const gone = await exited(10_000); await Bun.sleep(3000); await settled(); await told(w, 12_000);
    const left = await standing(q, w);
    row("answer", "SIGTERM between the line on the leg and the word to the lead; then Try again", { gone, left, again: await retry(w) }, { gone: true, left: { ledger: 1, told: 0, chat: "nothing", chip: "waits on you · Answer", box: "On the leg; not sent: agent.send: link" }, again: { pressed: true, ledger: 1, told: 1 } });
    await shut(q.leg);
  }
  {
    const w = word(), q = await openAsk(), hold = HOME.at("out", [w], "hold");
    await q.answer(w); await need("the word to the lead", () => hold.hit, 10_000);
    app!.kill("SIGKILL"); await app!.exited; HOME.cut(); await settled(); await told(w, 9000);
    const left = await standing(q, w);
    row("answer", "app killed while the word to the lead is on its way; then Try again", { left, again: await retry(w) }, { left: { ledger: 1, told: 0, chat: "nothing", chip: "waits on you · Answer", box: "On the leg; not sent: agent.send: link" }, again: { pressed: true, ledger: 1, told: 1 } });
    await shut(q.leg);
  }

  // ---- a plugin's call through the relay ----
  await page.goto("about:blank"); await openTab();
  const call = (w: string, cmd = "send"): Promise<any> => tell(cmd, { agent: lead.id, text: ask(w) });
  const plug = (r: any): Seen => ({ ok: r.ok, ...(r.ok ? {} : { error: r.error }) });
  {
    const w = word(), r = await call(w); await until(async () => (await counts(w)).ran > 0, 9000);
    row("relay", "no fault", { ...plug(r), ...(await counts(w)) }, { ok: true, took: 1, ran: 1 });
  }
  {
    const w = word(); PAGE.up = false; PAGE.cut(); await Bun.sleep(1000);
    const r = await call(w); PAGE.up = true; await settled(); await Bun.sleep(6000);
    row("relay", "called with the link down, link back after", { ...plug(r), ...(await counts(w)) }, { ok: false, error: "daemon.call: link", took: 0, ran: 0 });
  }
  {
    const w = word(), cut = PAGE.at("out", [w], "pass", () => { PAGE.up = false; PAGE.cut(); }), r = await call(w);
    PAGE.up = true; await settled(); await until(async () => (await counts(w)).ran > 0, 9000);
    const first = { hit: cut.hit > 0, ...plug(r), ...(await counts(w)) }, r2 = await call(w); await Bun.sleep(3000);
    row("relay", "link cut right after the app got it; the plugin calls again", { first, again: r2.ok, ...(await counts(w)) }, { first: { hit: true, ok: false, error: "daemon.call: link", took: 1, ran: 1 }, again: true, took: 2, ran: 2 });
  }
  {
    const w = word(), hold = HOME.at("out", [w], "hold"), asked = call(w); await need("the hold", () => hold.hit, 10_000);
    app!.kill("SIGTERM"); await Bun.sleep(2000); const waited = app!.exitCode === null; HOME.calm(); const r = await asked; await exited(15_000); await settled(); await until(async () => (await counts(w)).ran > 0, 9000);
    row("relay", "SIGTERM while the call is on its way to Paseo", { waited, ...plug(r), ...(await counts(w)) }, { waited: true, ok: true, took: 1, ran: 1 });
  }
  {
    const w = word(), hold = HOME.at("out", [w], "hold"), asked = call(w); await need("the hold", () => hold.hit, 10_000);
    app!.kill("SIGKILL"); await app!.exited; HOME.cut(); const r = await asked; await settled(); await Bun.sleep(6000);
    row("relay", "app killed while the call is on its way to Paseo", { ...plug(r), ...(await counts(w)) }, { ok: false, error: "daemon.call: link", took: 0, ran: 0 });
  }
  {
    await tell("watch"); await need("the watch's first state", async () => (await tell("seen")).value.includes("snapshot"), 10_000);
    const before = (await tell("seen")).value.length;
    app!.kill("SIGTERM"); await exited(15_000); await settled(); const w = word(); await c.sendAgentMessage(lead.id, ask(w), {}); await need("a turn", async () => (await counts(w)).ran > 0, 10_000); await Bun.sleep(5000);
    row("relay", "a plugin's watch over a restart", { heard: (await tell("seen")).value.slice(before).filter((x: string) => x !== "update") }, { heard: ["error: daemon.observe: link"] });
  }
  {
    const w = word(), hold = HOME.at("out", [w], "pass", () => { HOME.rule = (way) => (way === "back" ? "hold" : "pass"); }), asked = call(w, "card"); await need("the card's reply at Paseo", () => hold.hit, 10_000); await need("Paseo's own record", async () => (await counts(w)).took > 0, 10_000);
    app!.kill("SIGKILL"); await app!.exited; HOME.cut(); const r = await asked; await settled();
    const mine = (await tell("rows")).value.at(-1); await tell("again", { agent: lead.id, row: mine?.id }); await Bun.sleep(4000);
    const later = (await tell("rows")).value.at(-1)?.stand;
    row("relay", "a card's reply, app killed after Paseo took it; Send again after", { ...plug(r), stand: mine?.stand, later, ...(await counts(w)) }, { ok: false, error: "Delivery not confirmed.", stand: "unclear", later: "sent", took: 1, ran: 1 });
  }
  {
    // the harness itself: a cut that waits for a frame that never comes must not count as a cut
    const w = word(), cut = PAGE.at("out", ["never-" + w], "pass"); await call(w); await Bun.sleep(1000);
    breaks("relay cut", "a cut for a frame that never came", { hit: cut.hit > 0 }, { hit: true }); PAGE.calm();
  }
} catch (e) { broke = clean((e as Error).message).slice(0, 400); keep("broke: " + ((e as Error).stack ?? e)); if (page!) { await page.screenshot({ path: join(OUT, "broke.png") }).catch(() => {}); keep(await page.locator("body").innerText().catch(() => "")); } }
finally { await stopAll(); }
const alive = pids.filter((p) => { try { process.kill(p, 0); return true; } catch { return false; } });
if (!alive.length) rmSync(base, { recursive: true, force: true });
if (broke) print("the run broke: " + broke);
if (alive.length) print("still alive: " + alive.join(", "));
const off = rows.filter((r) => !r.ok).length, useless = broken.filter((b) => !b.fails).length;
writeFileSync(join(OUT, "result.json"), clean(JSON.stringify({ at: new Date().toISOString(), paseo: found, rows, broken, broke }, null, 2)));
print(`${rows.length} cases, ${off} different from what is known · ${broken.length - useless} of ${broken.length} broken versions fail`);
print("evidence: " + LOG);
process.exit(broke || off || useless || alive.length ? 1 : 0);
