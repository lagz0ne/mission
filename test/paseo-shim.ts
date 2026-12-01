#!/usr/bin/env bun
// The "paseo" that the bash CLI finds on its PATH when the golden files are recorded. It knows the calls the bash CLI
// makes, answers from the made-up Paseo, and prints what the real paseo CLI prints (read from its source, 0.17.6).
import { change, lsAgents, lsWorkspaces, readState } from "./fake-paseo.ts";

const FILE = process.env.FAKE_PASEO ?? "", NOW = Number(process.env.FAKE_EPOCH) * 1000;
const WITH_VALUE = ["--label", "--workspace", "--provider", "--mode", "--thinking", "--title", "--behavior", "--name"];
const pos: string[] = [], opt: Record<string, string[]> = {}, flags = new Set<string>();
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (WITH_VALUE.includes(argv[i])) (opt[argv[i]] ??= []).push(argv[++i]);
  else if (argv[i].startsWith("-")) flags.add(argv[i]);
  else pos.push(argv[i]);
}
const labels = (): Record<string, string> => Object.fromEntries((opt["--label"] ?? []).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const say = (s: string): void => { process.stdout.write(s + "\n"); };
const fail = (message: string, details?: string): never => { process.stderr.write(`Error: ${message}${details ? "\n" + details : ""}\n`); process.exit(1); };
type Col = [head: string, field: string, width?: number];
function table(cols: Col[], row: Record<string, unknown>): void {
  const cell = cols.map(([, f]) => String(row[f] ?? "")), w = cols.map(([h, , min], i) => Math.max(h.length, cell[i].length, min ?? 0));
  say(cols.map(([h], i) => h + " ".repeat(w[i] - h.length)).join("  "));
  say(cell.map((x, i) => x + " ".repeat(w[i] - x.length)).join("  "));
}
const json = (v: unknown): void => say(JSON.stringify(v, null, 2));
const home = process.env.HOME ?? "";

const cmd = pos[0] === "agent" ? pos[1] : pos[0], a = pos[0] === "agent" ? pos.slice(2) : pos.slice(1);
try {
  if (cmd === "ls") {
    const want = Object.entries(labels());
    const rank = (s: string): number => (s === "running" ? 0 : s === "idle" ? 1 : 999);
    const rows = lsAgents(FILE).filter((x) => want.every(([k, v]) => x.labels[k] === v));
    rows.sort((x, y) => rank(x.status) - rank(y.status) || new Date(y.createdAt).getTime() - new Date(x.createdAt).getTime());
    json(rows.map((x) => ({ id: x.id, shortId: x.id.slice(0, 7), name: x.title ?? "-", provider: "claude/a-model", thinking: "auto", status: x.status,
      cwd: home && x.cwd.startsWith(home) ? "~" + x.cwd.slice(home.length) : x.cwd, created: "1 hours ago", background: false, labels: x.labels, workspaceId: x.workspaceId ?? null })));
  } else if (cmd === "workspace" && a[0] === "ls") {
    json(lsWorkspaces(FILE).map((w) => ({ workspaceId: w.id, project: "a project", name: w.name, isolation: "local", cwd: w.dir, background: false })));
  } else if (cmd === "workspace" && a[0] === "archive") {
    table([["WORKSPACE ID", "workspaceId", 20], ["STATUS", "status", 10], ["ARCHIVED AT", "archivedAt", 26]], { workspaceId: a[1], status: "archived", archivedAt: change(FILE, NOW, { op: "ws-archive", id: a[1] }) });
  } else if (cmd === "inspect") {
    const x = readState(FILE).agents.find((y) => y.id === a[0]) ?? fail(`Agent not found: ${a[0]}`);
    json({ Id: x.id, Name: x.title, Status: x.status, CreatedAt: x.createdAt });
  } else if (cmd === "run") {
    const w = opt["--workspace"]?.[0] ?? fail("the bash CLI always names the workspace");
    process.stderr.write(`Using workspace ${w}\n`);
    say(change(FILE, NOW, { op: "run", workspace: w, provider: opt["--provider"]?.[0], mode: opt["--mode"]?.[0], thinking: opt["--thinking"]?.[0], title: opt["--title"]?.[0],
      labels: labels(), prompt: a[0], asHuman: !process.env.PASEO_AGENT_ID && !process.env.PASEO_WORKSPACE_ID }));
  } else if (cmd === "send") {
    const r = change(FILE, NOW, { op: "send", to: a[0], text: a[1], steer: opt["--behavior"]?.[0] === "steer", from: process.env.PASEO_AGENT_ID ?? "" });
    table([["AGENT ID", "agentId", 12], ["STATUS", "status", 12], ["MESSAGE", "message", 40]], { agentId: a[0], status: r.deliveryStatus ?? "sent",
      message: r.deliveryStatus !== "queued" ? "Message sent, not waiting for completion" : r.guidance ?? "Message queued for delivery after the current turn ends" });
  } else if (cmd === "update") {
    const name = opt["--name"]?.[0], l = labels();
    change(FILE, NOW, { op: "update", id: a[0], ...(name ? { name } : {}), ...(Object.keys(l).length > 0 ? { labels: l } : {}) });
    say("AGENT ID  NAME  LABELS  THINKING  NOTICE");
  } else if (cmd === "archive") {
    const x = readState(FILE).agents.find((y) => y.id === a[0]) ?? fail(`Agent not found: ${a[0]}`, 'Use "paseo ls" to list available agents');
    if (x.status === "running") fail(`Agent ${x.id.slice(0, 7)} is currently running`, "Use --force to archive a running agent (it will interrupt the active run), or stop it first with: paseo agent stop. Use paseo agent delete to hard-delete it.");
    table([["AGENT ID", "agentId"], ["STATUS", "status"], ["ARCHIVED AT", "archivedAt"]], { agentId: x.id, status: "archived", archivedAt: change(FILE, NOW, { op: "archive", id: x.id }) });
  } else if (cmd === "schedule" && a[0] === "ls") {
    json(readState(FILE).schedules);
  } else if (cmd === "schedule" && a[0] === "pause") {
    table([["ID", "id", 10], ["NAME", "name", 20], ["CADENCE", "cadence", 20], ["TARGET", "target", 20], ["STATUS", "status", 12], ["NEXT RUN", "nextRunAt", 24]], change(FILE, NOW, { op: "pause", id: a[1] }));
  } else fail(`the made-up paseo does not know: ${argv.join(" ")}`);
} catch (err) { fail((err as Error).message); }
