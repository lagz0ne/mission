// Where the check of a stream runs (ledger.checkRoute): on the host of a lead that holds a token there; not run when the
// lead of the mission works on another host with no token now, or a lead on another host wrote the check; else here.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { capsule, createScope, operation, resource } from "@tinkered/core";

import { disk } from "../../server/disk.ts";
import type { Mission } from "../../src/mission/ctx.ts";
import { cfg, host, hostOf } from "../../src/mission/deps.ts";
import { checkRoute } from "../../src/mission/ledger-cmds.ts";
import type { Config, FarLeadInfo, Host } from "../../src/mission/types.ts";

// a capsule may not export a unit of another one: the probe wraps it
const route = operation({
  label: "test.checkRoute",
  depends: { checkRoute },
  run: ({ checkRoute }, { input }: { input: { m: Mission; stream: string; cmd: string } }) => checkRoute.run({ input }),
});
const probe = capsule({ label: "probe", config: { cfg, host: host.required }, exports: { route } });

test("a check runs here, on the far lead's host, or not at all", async () => {
  const root = mkdtempSync(join(tmpdir(), "mission-route-"));
  try {
    const led = join(root, "ledgers");
    mkdirSync(join(led, "p"), { recursive: true });
    const config: Config = { projects: {}, ledgerDir: led, lead: "", mode: "", thinking: "", reporterThinking: "", ctxMax: 1, checkTimeout: "1",
      checkTimeoutRun: "1", home: root, paseoHome: join(root, "paseo"), claudeHome: join(root, "claude"), cacheDir: join(root, "cache"), worktrees: {} };
    let far: FarLeadInfo | null = null;
    const backend = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, farLeadOf: () => far }) });
    const m: Mission = { p: "p", s: "m", dir: "", hd: "" };
    const put = (lines: object[]): void => { writeFileSync(join(led, "p", "m.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n"); };
    const run = async (stream: string, cmd: string) => {
      const p = probe({ cfg: config, host: hostOf({ backend }) });
      const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
      const out = await live.run(p.route, { input: { m, stream, cmd } });
      await live.close();
      return out;
    };
    // no ledger, no far lead: here
    expect(await run("s", "true")).toEqual({ kind: "local" });
    // a lead here wrote it: here
    put([{ t: "2026-12-15T10:00:00Z", by: "paseo-abc", stream: "s", kind: "open", text: "x", check: "true" }]);
    expect(await run("s", "true")).toEqual({ kind: "local" });
    // a lead on host b wrote it: only there
    put([{ t: "2026-12-15T10:00:00Z", by: "paseo-abc@b", stream: "s", kind: "open", text: "x", check: "true" }]);
    expect(await run("s", "true")).toEqual({ kind: "notRun", why: "a lead on host b wrote this check: it runs only there, not here, not run" });
    // its text as verify reads it (a newline more), or a host name with a space: still only there
    put([{ t: "2026-12-15T10:00:00Z", by: "paseo-abc@b", stream: "s", kind: "open", text: "x", check: "true\n" }]);
    expect((await run("s", "true\n")).kind).toBe("notRun");
    expect((await run("s", "true")).kind).toBe("notRun");
    put([{ t: "2026-12-15T10:00:00Z", by: "paseo-abc@host b", stream: "s", kind: "open", text: "x", check: "true" }]);
    expect(await run("s", "true")).toEqual({ kind: "notRun", why: "a lead on host host b wrote this check: it runs only there, not here, not run" });
    // another check of the stream, set by a lead here since: here
    put([{ t: "2026-12-15T10:00:00Z", by: "paseo-abc@b", stream: "s", kind: "open", text: "x", check: "true" },
      { t: "2026-12-15T10:01:00Z", by: "paseo-def", stream: "s", kind: "step", text: "y", check: "false" }]);
    expect(await run("s", "false")).toEqual({ kind: "local" });
    // the lead works on host b (its note) and holds no token: not run; a note "host: here" ends it
    put([{ t: "2026-12-15T10:00:00Z", by: "mission", stream: "-", kind: "step", text: "host: b (worktree /w)" }]);
    expect(await run("s", "true")).toEqual({ kind: "notRun", why: "the lead of p/m works on host b and holds no token now: its checks run there, not here, not run" });
    put([{ t: "2026-12-15T10:00:00Z", by: "mission", stream: "-", kind: "step", text: "host: b (worktree /w)" },
      { t: "2026-12-15T10:05:00Z", by: "mission", stream: "-", kind: "step", text: "host: here" }]);
    expect(await run("s", "true")).toEqual({ kind: "local" });
    // a doer on a provider for doers only wrote it: in its box
    put([{ t: "2026-12-15T10:00:00Z", by: "paseo-abc", stream: "-", kind: "step", text: "decided: doer abcdefgh start: model pi/a/b, effort high, mode none: w" },
      { t: "2026-12-15T10:01:00Z", by: "paseo-abcdefg", stream: "s", kind: "open", text: "x", check: "true" }]);
    expect(await run("s", "true")).toEqual({ kind: "box", provider: "pi", open: true });
    // a lead there with its token: on its host
    far = { agentId: "a1", serverId: "srv-b", name: "b" };
    expect(await run("s", "true")).toEqual({ kind: "remote", far });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
