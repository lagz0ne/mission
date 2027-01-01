// A reviewer on a linked host never changes kind: a login of its kind there, or no reviewer.
import { expect, test } from "bun:test";

import { exits } from "@tinkered/cli/test";
import { capsule, createScope, type Operation, operation } from "@tinkered/core";

import { startGate } from "../../shared/start-gate.ts";
import { reviewerModel } from "../../src/mission/doer-cmds.ts";
import type { PaseoPort, PortAgent } from "../../src/mission/types.ts";

// a wrapper is exported: an operation that a capsule exports is that capsule's for every later test of the run
type Asked = { home: PaseoPort; P: PaseoPort; model: string; lead?: PortAgent; workspace?: string };
const ask = operation({ label: "test.reviewer", depends: { reviewerModel }, run: ({ reviewerModel }, { input }: Operation.Ctx<Asked>) => reviewerModel.run({ input }) });
const probe = capsule({ label: "reviewer-probe", exports: { ask } });

/** own: what this machine's logins are built on; far and have: the lead's host; lead: the lead's login there */
async function asked(model: string, lead: string, own: Record<string, string>, far: Record<string, string>, have: string[]): Promise<string> {
  const there = { providerBases: async () => far, providers: async () => have } as unknown as PaseoPort;
  // the command's port is the far host's: what it says is built on what is not this machine's word
  const P = { providerBases: async () => far, workspacePort: async () => there } as unknown as PaseoPort;
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), probe] }).ready;
  try { return await live.run(probe.ask, { input: { home: { providerBases: async () => own } as unknown as PaseoPort, P, model, lead: { provider: lead } as PortAgent, workspace: "w" } }); }
  finally { await live.close(); }
}

const gated = (own: Record<string, string>, far: Record<string, string>, logins: string[]): Promise<string> => startGate({ role: "reviewer", workspace: "w", dir: "/d",
  wanted: { provider: "mine/opus", named: true, from: { providerBases: async () => own } }, run: { provider: "mine/opus" }, on: { providers: async () => logins, providerBases: async () => far } });

test("the lead's account there when it is of the reviewer's kind, else the reviewer's own login when the host has it", async () => {
  expect(await asked("claude/opus", "work", {}, { work: "claude" }, ["claude", "work"])).toBe("work/opus");
  expect(await asked("codex/astra", "work", {}, { work: "claude" }, ["codex", "work"])).toBe("codex/astra");
  expect(await asked("mine/opus", "claude-b", { mine: "claude" }, { "claude-b": "claude" }, ["claude-b"])).toBe("claude-b/opus");
});

test("another login of the reviewer's kind there serves; a name that is another kind there does not", async () => {
  expect(await asked("claude/opus", "codex", {}, { work: "claude" }, ["codex", "work"])).toBe("work/opus");
  // the lead's own login is off there now
  expect(await asked("claude/opus", "old", {}, { old: "claude", work: "claude" }, ["work"])).toBe("work/opus");
  // none of its kind there: its own name stays, and the gate refuses that start
  expect(await asked("mine/opus", "codex", { mine: "claude" }, { mine: "codex" }, ["codex", "mine"])).toBe("mine/opus");
  expect(await gated({ mine: "claude" }, { mine: "codex" }, ["codex", "mine"])).toContain("a reviewer does not change kind");
});

test("a login that only this machine has never takes the model of the other kind's account", async () => {
  for (const own of [{ mine: "claude" }, {}] as Record<string, string>[])
  {
    expect(await asked("mine/opus", "codex", own, {}, ["codex"])).toBe("mine/opus");
    expect(await gated(own, {}, ["codex"])).toContain("does not list the login mine");
  }
});
