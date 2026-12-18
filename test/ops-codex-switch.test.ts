import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexFixture } from "../scripts/ops-codex.ts";

test("the returning ACP provider reports only matching markers from the handoff", () => {
  const dir = mkdtempSync(join(tmpdir(), "switch-probe-"));
  try {
    const home = join(dir, "personal", "home");
    mkdirSync(home, { recursive: true });
    const fixture = codexFixture("unused", process.execPath, dir);
    const { args } = fixture.provider("home", home, join(dir, "daemon"));
    const markers: string[] = JSON.parse(args[0]!).markers;
    const messages: object[] = [{ method: "session/load", id: 1, params: { cwd: dir, sessionId: "test" } }];
    const prior = crypto.randomUUID();
    writeFileSync(join(dir, "test-expected-reply"), prior);
    const cases = ["", ...markers].map((value, index) => {
      const marker = "handoff-" + crypto.randomUUID();
      const replayed = index % 2 === 0;
      messages.push({ method: "session/prompt", id: messages.length + 1, params: {
        sessionId: "test", prompt: [{ type: "text", text: "prior context " + value + (replayed ? prior : "") }, { type: "text", text: marker }],
      } });
      return { marker, value, replayed };
    });
    const child = spawnSync("node", [join(import.meta.dir, "ops/probe-agent.cjs"), "--canary", dir, "probe", ...args], {
      input: messages.map(m => JSON.stringify(m)).join("\n") + "\n",
      env: { HOME: dir, PATH: process.env.PATH, PASEO_AGENT_ID: "test" }, timeout: 10000,
    });
    expect(child.status).toBe(0);
    for (const { marker, value, replayed } of cases) {
      const reply = JSON.parse(readFileSync(join(dir, "test-" + marker + ".json"), "utf8"));
      expect(reply.received).toBe(true);
      expect(reply.priorReply).toBe(replayed);
      expect(JSON.stringify(reply)).not.toContain(prior);
      expect(reply.markers).toEqual(value ? [value] : []);
      expect(JSON.stringify(reply)).not.toContain("prior context");
      if (!value || value.startsWith("repo-")) fixture.verifyHandoff(reply.markers);
      else expect(() => fixture.verifyHandoff(reply.markers)).toThrow("unexpected markers");
    }
    expect(() => fixture.verifyHandoff(undefined)).toThrow("unexpected markers");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
