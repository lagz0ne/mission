// The proof of mission/make-mission-works-cross-hosts: mission commands run in a home on another host (through a Paseo
// terminal there, over the link of Mission's daemon here), so that home starts and retires a lead on a third host.
// Machine facts come as words, never from the repo. Each step prints the command's exit code and output, and writes
// them to /tmp/opencode/far-lead-proof-<step>.log.
//   bun scripts/far-lead-proof.ts <home host label or serverId> --look
//   bun scripts/far-lead-proof.ts <home host> --cwd <a folder there> --config <MISSION_CONFIG there> --cli <mission there> -- <mission words>
import { mkdirSync, writeFileSync } from "node:fs";

import { loadConfig } from "../server/core/config.ts";
import { daemonClient } from "../server/daemon-port.ts";
import { termRunOn } from "../server/term-run.ts";
import { routedClient } from "../server/tunnel-client.ts";

const argv = process.argv.slice(2), word = (k: string): string => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] ?? "" : ""; };
const target = argv[0] ?? "";
if (!target) { console.log("usage: see the head of scripts/far-lead-proof.ts"); process.exit(2); }
const origin: any = await daemonClient({ ...loadConfig(process.env, process.env.MISSION_CONFIG ?? ""), socket: "" } as any, process.env, 10_000);
let code = 1;
try {
  const row = ((await origin.listHosts()).hosts ?? []).find((h: any) => h.label === target || h.serverId === target);
  if (!row) throw new Error("no connected host " + target);
  const r = await routedClient(origin, row.serverId);
  try {
    if (argv.includes("--look")) {
      const ag = await r.c.fetchAgents?.({}).catch(() => null);
      console.log(JSON.stringify({ host: row.label, status: row.status, agents: (ag?.entries ?? ag?.agents ?? []).slice(0, 20).map((e: any) => { const a = e.agent ?? e; return { id: String(a.id).slice(0, 8), cwd: a.cwd, title: a.title }; }) }, null, 1));
      code = 0;
    } else {
      const cwd = word("--cwd"), cfg = word("--config"), cli = word("--cli"), dash = argv.indexOf("--");
      if (!cwd.startsWith("/") || !cfg || !cli || dash < 0) throw new Error("give --cwd (a full path), --config, --cli and -- <mission words>");
      const words = argv.slice(dash + 1);
      const room = async (fresh = ""): Promise<string> => {
        const ws = await r.c.createWorkspace({ source: { kind: "directory", path: cwd }, title: "mission proof", background: true, idempotencyKey: "mission-proof:" + cwd + fresh });
        const id = ws?.workspace?.id ?? ws?.id;
        if (!id) throw new Error("no workspace there: " + JSON.stringify(ws?.error ?? ws).slice(0, 200));
        return id;
      };
      const script = [
        'cfg=$1; cli=$2; shift 2',
        'case $cfg in "~/"*) cfg="$HOME/${cfg#"~/"}";; esac',
        'case $cli in "~/"*) cli="$HOME/${cli#"~/"}";; esac',
        'MISSION_CONFIG="$cfg" "$cli" "$@" 2>&1',
      ].join("\n");
      const t0 = Date.now();
      const run = (workspaceId: string) => termRunOn(r.c, { cwd, workspaceId, name: "mission proof: " + words.slice(0, 2).join(" "), ms: 600_000 })(script, [cfg, cli, ...words], "");
      // the key gives back the id of a workspace that was archived or deleted since, and that one takes no terminal: a fresh one. No terminal: nothing ran yet
      const out = await run(await room()).catch(async (e: Error) => { if (!e.message.startsWith("the host made no terminal")) throw e; return run(await room(":" + String(Date.now()))); });
      const text = "$ mission " + words.join(" ") + "\n" + out.out + "\n[exit " + out.code + " in " + ((Date.now() - t0) / 1000).toFixed(1) + " s]\n";
      console.log(text);
      mkdirSync("/tmp/opencode", { recursive: true });
      writeFileSync("/tmp/opencode/far-lead-proof-" + (word("--step") || words[0]) + ".log", text);
      code = out.code ?? 1;
    }
  } finally { await r.close().catch(() => {}); }
} catch (e) { console.log("FAIL " + (e instanceof Error ? e.message : String(e))); }
finally { await Promise.resolve().then(() => origin.close()).catch(() => {}); }
process.exit(code);
