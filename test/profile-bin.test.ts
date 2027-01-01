// The package's bin (bin/mission) with a running plugin: mission profile add and remove, and a start on a profile, go through
// the socket's port. An agent gets the usage it got before.
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";

import { serveSocket } from "../server/socket.ts";
import { cleanUp, ID, KEY, MODEL, PROVIDER, type World, world } from "./profile-world.ts";

afterEach(cleanUp);
const BIN = join(import.meta.dir, "..", "bin", "mission");

const bin = async (w: World, sock: string, argv: string[], env: Record<string, string> = { MISSION_HUMAN: "1" }) => {
  const child = Bun.spawn([BIN, ...argv], { cwd: w.proj, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH ?? "", HOME: w.dir, MISSION_CONFIG: w.file, MISSION_SOCKET: sock, ...env } });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, out, err };
};

test("add, a start and remove work through the bin", async () => {
  const w = world({ config: { roleStarts: {} } }), sock = join(w.dir, "s.sock"), stop = await serveSocket(sock, async () => w.port());
  const added = await bin(w, sock, ["profile", "add", KEY, "trial", MODEL, "--launcher", w.launcher]);
  expect([added.code, added.err, added.out]).toEqual([0, "", `${ID}: added. The doer of ${KEY} is assigned to it: model ${MODEL}. The kit says now: ready\n`]);
  expect(w.get().providerSets?.[ID]).toEqual(w.entry);
  const started = await bin(w, sock, ["doer", "start", KEY, "brief"]);
  expect([started.code, w.runs().map((r) => r.provider)]).toEqual([0, [PROVIDER]]);
  const removed = await bin(w, sock, ["profile", "remove", "trial"]);
  expect([removed.code, removed.err]).toEqual([0, ""]);
  expect(w.get().providerSets?.[ID]).toBeUndefined();
  expect(w.config().roleStarts.missions).toEqual({});
  stop();
}, 60_000);

test("an agent, and a caller with no terminal, may not run it through the bin", async () => {
  const w = world({ config: { roleStarts: {} } }), sock = join(w.dir, "s.sock"), stop = await serveSocket(sock, async () => w.port());
  // an agent; no terminal; a sender's process on another host, also when it says it is the human; a doer's box
  const who: Record<string, string>[] = [{ PASEO_AGENT_ID: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", MISSION_HUMAN: "1" }, {}, { MISSION_FAR_SENDER: "far", MISSION_HUMAN: "1" }, { MISSION_DOER_BOX: "box", MISSION_HUMAN: "1" }];
  for (const env of who)
    for (const argv of [["profile", "add", KEY, "trial", MODEL, "--launcher", w.launcher], ["profile", "remove", "trial"]]) {
      const r = await bin(w, sock, argv, env);
      expect(r.code).toBe(1);
      expect(r.err).toStartWith("mission: usage: mission start|");
      expect(r.err).not.toContain("mission profile");
    }
  expect(w.get().calls.filter((c) => c.op === "providers-patch")).toEqual([]);
  expect(w.config().roleStarts).toEqual({});
  stop();
}, 60_000);
