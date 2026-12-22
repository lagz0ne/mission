// pair.only (mission/mediator-2 pair-exits): the one agent a page's Doer: id names, reached in a scope that records its exits.
import { expect, test } from "bun:test";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";

import { only } from "../../src/mission/pair.ts";
import type { PortAgent } from "../../src/mission/types.ts";

/** an agent as Paseo lists it: only its id counts here */
const agent = (id: string): PortAgent => ({ id, title: null, status: "idle", labels: {}, metadata: {}, workspaceId: null, cwd: "/", createdAt: "2026-12-21T09:00:00Z", background: false });

test("only: the agent a page id names, by its whole id or the one id it starts; two or none name none", async () => {
  const lead = agent("lead0001-0000"), plain = agent("abcdef12-0000"), twin = agent("abcdef12-1111");
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  const one = (A: PortAgent[], id: string) => live.run(only, { input: { A, id } });
  try {
    expect((await one([lead, plain], "abcdef12-0000"))?.id).toBe("abcdef12-0000");
    expect((await one([lead, plain], "abcdef12"))?.id).toBe("abcdef12-0000");
    expect(await one([lead, plain, twin], "abcdef12")).toBeUndefined();
    expect(await one([lead], "ffff1234")).toBeUndefined();
  } finally {
    await live.close();
  }
});
