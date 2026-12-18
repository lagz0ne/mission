import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexFixture } from "../scripts/ops-codex.ts";
import { checkHistory } from "../scripts/ops-codex-turn.ts";

test("the receiving model must see earlier checkpoint messages before the new prompt", () => {
  const expected = ["checkpoint-A {}", "probe: checkpoint-A done", "checkpoint-B {}", "probe: checkpoint-B done", "new prompt"];
  checkHistory(expected.join("\ncontext\n"), expected);
  for (const bad of [
    expected.slice(1), expected.slice(-2), expected.slice().reverse(),
    [expected[0], expected[2], expected[1], expected[3], expected[4]],
  ]) expect(() => checkHistory(bad.join("\n"), expected)).toThrow("missing or reordered");
});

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
    const early = crypto.randomUUID();
    writeFileSync(join(dir, "test-expected-history"), JSON.stringify([early, prior]));
    const cases = ["", ...markers].map((value, index) => {
      const marker = "handoff-" + crypto.randomUUID();
      const context = [early + " " + prior, prior, prior + " " + early, early][index % 4];
      messages.push({ method: "session/prompt", id: messages.length + 1, params: {
        sessionId: "test", prompt: [{ type: "text", text: "prior context " + value + " " + context }, { type: "text", text: marker }],
      } });
      return { marker, value, ordered: [3, 0, 1, 1][index % 4] };
    });
    const child = spawnSync("node", [join(import.meta.dir, "ops/probe-agent.cjs"), "--canary", dir, "probe", ...args], {
      input: messages.map(m => JSON.stringify(m)).join("\n") + "\n",
      env: { HOME: dir, PATH: process.env.PATH, PASEO_AGENT_ID: "test" }, timeout: 10000,
    });
    expect(child.status).toBe(0);
    for (const { marker, value, ordered } of cases) {
      const reply = JSON.parse(readFileSync(join(dir, "test-" + marker + ".json"), "utf8"));
      expect(reply.received).toBe(true);
      expect(reply.ordered).toBe(ordered);
      expect(JSON.stringify(reply)).not.toContain(early);
      expect(JSON.stringify(reply)).not.toContain(prior);
      expect(reply.markers).toEqual(value ? [value] : []);
      expect(JSON.stringify(reply)).not.toContain("prior context");
      if (!value || value.startsWith("repo-")) fixture.verifyHandoff(reply.markers);
      else expect(() => fixture.verifyHandoff(reply.markers)).toThrow("unexpected markers");
    }
    expect(() => fixture.verifyHandoff(undefined)).toThrow("unexpected markers");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
