// Each lead gets a private command directory. The listener binds the lead, never the request.
import { chmodSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LAUNCHER, SHIM_PARSE } from "./lead-shim.ts";
import type { missionLink } from "./mission-link.ts";
import { changes, SHELL_TOOLS } from "../shared/lead-tools.ts";

const client = (reporter: boolean) => String.raw`"use strict";
const { connect } = require("node:net");
const { closeSync, constants, fstatSync, openSync, readFileSync, readSync, writeFileSync } = require("node:fs");
${SHIM_PARSE}
function main(words) {
  let [cmd, ...args] = words;
  let input;
  if (${reporter} && cmd === "board") {
    if (args.length !== 1 || args[0].startsWith("-")) stop("usage: mission board <project>", 2);
    input = { project: args[0] };
  } else if (cmd === "ledger" || (cmd === "leg" && args[0] === "show")) {
    if (cmd === "leg") { cmd = "leg_show"; args.shift(); }
    const all = args.at(-1) === "--all";
    if (all) args.pop();
    if (args.length !== (cmd === "ledger" ? 1 : 2) || args.some(w => w.startsWith("--"))) {
      stop("usage: mission ledger <project>/<slug> [--all] or mission leg show <project>/<slug> <leg> [--all]", 2);
    }
    input = { mission: args[0], ...(args[1] ? { leg: args[1] } : {}), ...(all ? { all } : {}) };
  } else input = parse(words);
  // one tool takes the list, a pin and an unpin
  if (cmd === "unpin") cmd = "pin";
  const socket = connect(__dirname + "/socket");
  let data = "", done = false;
  function fail() {
    if (done) return;
    done = true;
    socket.destroy();
    const msg = "mission: no answer from home, result unknown. Check the ledger before retrying.";
    if (process.env.MISSION_NOT_RUN) try { writeFileSync(process.env.MISSION_NOT_RUN, msg); } catch {}
    process.stderr.write(msg + "\n");
    process.exitCode = 75;
  }
  socket.setTimeout(125000, fail);
  socket.on("error", fail).on("close", fail);
  socket.on("connect", () => socket.write(JSON.stringify({ cmd, input, agent: process.env.PASEO_AGENT_ID,
    check: process.env.MISSION_IN_CHECK === "1" }) + "\n"));
  socket.setEncoding("utf8");
  socket.on("data", chunk => { data += chunk; });
  socket.on("end", () => {
    let r;
    try { r = JSON.parse(data); } catch { return fail(); }
    done = true;
    process.stdout.write(r.out);
    process.stderr.write(r.err);
    process.exitCode = r.exit ?? 1;
  });
}
try { main(process.argv.slice(2)); }
catch (e) { process.stderr.write("mission: " + e.message + "\n"); process.exitCode = e instanceof Stop ? e.code : 1; }
`;

type Link = ReturnType<typeof missionLink>;
type Entry = { workspace: string | null; localKey?: string; board?: string; dir: string; ready: Promise<string>; close(): void };

export function pluginShim(call: Link["call"], connected: Link["connected"], isolated = false) {
  const entries = new Map<string, Entry>();
  async function open(agent: string, workspace: string | null, local?: { key: string; call: Link["call"] }, board?: string) {
    const old = entries.get(agent);
    if (old && old.localKey === local?.key && old.board === board) { old.workspace = workspace; return old.ready; }
    old?.close();
    const dir = mkdtempSync(join(isolated ? realpathSync(tmpdir()) : tmpdir(), "mission-"));
    const sockets = new Set<Socket>();
    const server = createServer(socket => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      socket.on("error", () => socket.destroy());
      socket.setTimeout(130_000, () => socket.destroy());
      let line = "", sent = false;
      socket.setEncoding("utf8");
      socket.on("data", chunk => {
        if (sent) return;
        line += chunk;
        if (line.length > 1024 * 1024) return socket.destroy();
        if (!line.includes("\n")) return;
        sent = true;
        let q;
        try { q = JSON.parse(line); } catch { return socket.destroy(); }
        const spec = SHELL_TOOLS.find(t => t.name === q?.cmd);
        if (!spec || !q.input || typeof q.input !== "object" || Array.isArray(q.input)) return socket.destroy();
        if (spec.name === "board" && (q.check || !isolated || !board || q.input.project !== board || Object.keys(q.input).length !== 1)) {
          socket.end(JSON.stringify({ exit: 1, out: "", err: "mission: board outside this isolated shell\n" }));
          return;
        }
        if (changes(spec, q.input) && (q.check || !agent || q.agent !== agent)) {
          socket.end(JSON.stringify({ exit: 1, out: "", err: "mission: only the lead can write, outside a check\n" }));
          return;
        }
        if (!local && !connected(agent)) return socket.destroy();
        const dispatch = local?.call ?? call;
        void dispatch(agent, "mission_" + spec.name, q.input).then(r => {
          const run = r.run ?? { exit: r.isError ? 1 : 0, out: r.isError ? "" : r.text, err: r.isError ? r.text : "" };
          socket.end(JSON.stringify(run));
        }).catch(() => socket.destroy());
      });
    });
    const close = () => {
      if (entries.get(agent)?.dir === dir) entries.delete(agent);
      for (const socket of sockets) socket.destroy();
      server.close();
      rmSync(dir, { recursive: true, force: true });
    };
    const ready = new Promise<string>((resolve, reject) => {
      chmodSync(dir, 0o700);
      // The clean PATH need not contain Node. Pin the plugin's own runtime
      // without adding the rest of the daemon's bin directory.
      if (isolated) symlinkSync(process.execPath, join(dir, ".runtime"));
      const launcher = isolated ? `#!/bin/sh
d=$(dirname "$0")
exec "$d/.runtime" ${process.versions.bun ? "--no-env-file " : ""}"$d/mission.cjs" "$@"
` : LAUNCHER;
      writeFileSync(join(dir, "mission"), launcher, { mode: 0o700 });
      writeFileSync(join(dir, "mission.cjs"), client(isolated && !!board), { mode: 0o600 });
      const path = join(dir, "socket");
      server.once("error", reject);
      server.listen(path, () => {
        try { chmodSync(path, 0o600); resolve(dir); } catch (e) { reject(e); }
      });
    }).catch(e => { close(); throw e; });
    entries.set(agent, { workspace, localKey: local?.key, board, dir, ready, close });
    return ready;
  }
  function workspace(id: string) {
    const found = [...entries].filter(([agent, e]) => !e.localKey && e.workspace === id && connected(agent));
    return found.length === 1 ? found[0][1].dir : undefined;
  }
  return { open, workspace, archive(agent: string) { entries.get(agent)?.close(); }, close() { for (const e of entries.values()) e.close(); } };
}
