// The smoke run of mission mcp: the official MCP SDK client (the one the paseo command came with) starts the built bin as
// a stdio server, lists the tools and calls them against a ledger of a test world. Run: bun run build, then this.
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const BIN = join(import.meta.dir, "..", "dist", "mission");
const cli = (() => { const p = spawnSync("bash", ["-c", "command -v paseo"], { encoding: "utf8" }).stdout.trim(); return p === "" ? "" : dirname(dirname(realpathSync(p))); })();
const sdk = process.env.MCP_SDK_DIR || join(cli, "node_modules", "@modelcontextprotocol", "sdk");
const { Client } = await import(pathToFileURL(join(sdk, "dist", "esm", "client", "index.js")).href);
const { StdioClientTransport } = await import(pathToFileURL(join(sdk, "dist", "esm", "client", "stdio.js")).href);

const d = mkdtempSync(join(tmpdir(), "mission-mcp-smoke-")), proj = join(d, "proj");
mkdirSync(proj, { recursive: true });
writeFileSync(join(d, "config.json"), JSON.stringify({ projects: { demo: proj }, ledgerDir: join(d, "led"), paseoHome: join(d, "ph") }));
// the caller is the lead of demo/one, as Paseo keeps its record; the harness passes its id to the server
mkdirSync(join(d, "ph", "agents", "x"), { recursive: true });
writeFileSync(join(d, "ph", "agents", "x", "lead1.json"), JSON.stringify({ id: "lead1", labels: { project: "demo", mission: "one", role: "lead" } }));
const env = { PATH: process.env.PATH ?? "", HOME: d, MISSION_CONFIG: join(d, "config.json"), PASEO_AGENT_ID: "lead1" };
let bad = 0;
const ok = (good: boolean, what: string) => { if (!good) bad++; console.log(`${good ? "ok  " : "FAIL"} ${what}`); };
const client = new Client({ name: "mission-smoke", version: "0" });
await client.connect(new StdioClientTransport({ command: BIN, args: ["mcp"], env, cwd: proj, stderr: "inherit" }));
ok(client.getServerVersion()?.name === "mission", `server: ${JSON.stringify(client.getServerVersion())}`);
ok((client.getInstructions() ?? "").startsWith("The mission tools"), "instructions");
const tools = (await client.listTools()).tools.map((t: { name: string }) => t.name);
ok(tools.join(",") === "road,leg,open,log,close,note,claim,free,who,rules,send", `tools: ${tools.join(", ")}`);
const text = (r: any) => r.content.map((c: any) => c.text).join("\n");
const callT = async (name: string, args: object) => { const r = await client.callTool({ name, arguments: args }); console.log(`     ${name} -> ${r.isError ? "error" : "ok"}: ${text(r).split("\n")[0]}`); return r; };
ok(!(await callT("open", { mission: "demo/one", stream: "s1", text: "first", check: "false" })).isError, "open");
ok(!(await callT("leg", { mission: "demo/one", leg: "build", state: "now", what: "the build" })).isError, "leg");
ok(!(await callT("note", { mission: "demo/one", leg: "build", text: "found: a fact" })).isError, "note");
ok(!(await callT("log", { mission: "demo/one", stream: "s1", text: "started next: more" })).isError, "log");
const road = await callT("road", { mission: "demo/one" });
const cliRoad = spawnSync(BIN, ["road", "demo/one"], { env, cwd: proj, encoding: "utf8" }).stdout.replace(/\n+$/, "");
ok(text(road) === cliRoad && cliRoad.includes("the build"), "road through the tool is the road of the command");
ok(!(await callT("claim", { mission: "demo/one", paths: ["a.ts"] })).isError, "claim");
ok(text(await callT("who", { paths: ["a.ts"] })).includes("demo/one"), "who");
ok(!(await callT("close", { mission: "demo/one", stream: "s1", text: "done" })).isError, "close");
ok(!(await callT("free", { mission: "demo/one", paths: ["a.ts"] })).isError && text(await callT("who", { paths: ["a.ts"] })).includes("free"), "free");
const rulesT = await callT("rules", { mission: "demo/one" });
const cliRules = spawnSync(BIN, ["rules", "demo/one"], { env, cwd: proj, encoding: "utf8" }).stdout.replace(/\n+$/, "");
ok(text(rulesT) === cliRules && cliRules.startsWith("Plan the work. Check the result. Report to the human."), "rules through the tool are the rules of the command");
// send needs the lead of the other mission, through Paseo: this world has neither, so the command's own error comes back
const sendT = await callT("send", { mission: "demo/two", text: "hi" });
const cliSend = spawnSync(BIN, ["send", "demo/two", "hi"], { env, cwd: proj, encoding: "utf8" });
ok(sendT.isError === true && text(sendT) === (cliSend.stdout + cliSend.stderr).replace(/\n+$/, ""), `send gives what the command gives: ${text(sendT).split("\n")[0]}`);
ok((await callT("leg", { mission: "demo/one", leg: "build", state: "sideways", what: "x" })).isError === true, "a wrong state is an error");
ok(text(await callT("note", { mission: "demo/two", leg: "build", text: "found: not mine" })).includes("Your mission is demo/one"), "another mission's ledger is refused");
const left = (tag: string) => spawnSync("pgrep", ["-f", tag], { encoding: "utf8" }).stdout.trim();
// a check that leaves a process behind holds the command (as in the bash CLI): the server's time limit ends the call,
// and the process it left goes with it (a server with a limit of 3s)
const short = new Client({ name: "mission-smoke-short", version: "0" });
await short.connect(new StdioClientTransport({ command: BIN, args: ["mcp"], env: { ...env, MISSION_MCP_CALL_MS: "3000" }, cwd: proj, stderr: "inherit" }));
let t0 = Date.now();
const held = await short.callTool({ name: "open", arguments: { mission: "demo/one", stream: "s2", text: "leaves one", check: "sleep 41.25 & false" } });
ok(held.isError === true && text(held).includes("ended after 3s") && Date.now() - t0 < 10_000, `a held call ends at the limit in ${Date.now() - t0}ms: ${text(held).split("\n").pop()}`);
await Bun.sleep(500);
ok(left("sleep 41.25") === "", "the process the check left is gone");
await short.close();
// a slow check, cancelled by the client's timeout: the check goes too (timeout puts it in a process group of its own)
t0 = Date.now();
const slow = await client.callTool({ name: "open", arguments: { mission: "demo/one", stream: "s3", text: "slow", check: "sleep 42.25" } }, undefined, { timeout: 3000 }).then(() => "answered", (e: Error) => e.message);
ok(/timed out/i.test(slow) && Date.now() - t0 < 10_000, `a slow call times out on the client: ${slow}`);
ok(!(await callT("road", { mission: "demo/one" })).isError, "the server answers after the cancel");
await Bun.sleep(2500);
ok(left("sleep 42.25") === "", "the cancelled check is gone");
await client.close();
// many answers, then the end of the input, and a reader that comes late: every answer is out before the server ends
const many = Array.from({ length: 400 }, (_, i) => JSON.stringify({ jsonrpc: "2.0", id: i, method: "tools/list" })).join("\n") + "\n";
const p = Bun.spawn([BIN, "mcp"], { env, cwd: proj, stdin: "pipe", stdout: "pipe", stderr: "inherit" });
await p.stdin.write(many); await p.stdin.end();
await Bun.sleep(3000);
const lines = (await new Response(p.stdout).text()).split("\n").filter((l) => l !== "").length;
await p.exited;
ok(lines === 400, `400 answers to a late reader: ${lines}`);
// a signal to the server while a call runs: the call goes with it, and writes nothing after
const q = Bun.spawn([BIN, "mcp"], { env, cwd: proj, stdin: "pipe", stdout: "pipe", stderr: "inherit" });
await q.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "open", arguments: { mission: "demo/one", stream: "s4", text: "killed", check: "sleep 44.25" } } }) + "\n");
await Bun.sleep(1500);
q.kill("SIGTERM");
await q.exited;
await Bun.sleep(3000);
const ledger = spawnSync(BIN, ["ledger", "demo/one"], { env, cwd: proj, encoding: "utf8" }).stdout;
ok(left("sleep 44.25") === "" && !ledger.includes("s4"), "a SIGTERM to the server ends its call: no process left, nothing written");
console.log(bad === 0 ? "PASS" : `FAIL: ${bad}`);
process.exit(bad === 0 ? 0 : 1);
