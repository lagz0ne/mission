// Where a workspace is: one rule for the reads of a lead (src/mission/agents.ts) and for who else uses a folder (src/mission/site.ts).
import { createScope, operation } from "@tinkered/core";
import { expect, test } from "bun:test";

import { spaceAt, spacesHere } from "../../src/mission/agents.ts";
import type { PortWorkspace } from "../../src/mission/types.ts";

// the daemon that holds each: home, the other Paseo of this machine, a linked host, and one that does not say
const HELD: Record<string, string> = { a: "home", b: "", c: "srv-far" }, W: PortWorkspace[] = ["a", "b", "c", "d"].map((id) => ({ id, name: id, dir: "/p", createdAt: "", metadata: {}, background: false }));
const many = { workspaceHost: async (id: string): Promise<string> => { const at = HELD[id]; if (at === undefined) throw new Error("no answer"); return at; } };
const look = operation({ label: "test.spaces", depends: { spaceAt, spacesHere }, run: async (d) => ({
  at: await Promise.all(W.map((w) => d.spaceAt.run({ input: { P: many, id: w.id } }))), here: (await d.spacesHere.run({ input: { P: many, W } })).map((w) => w.id),
  one: (await d.spacesHere.run({ input: { P: {}, W } })).map((w) => w.id) }) });

test("home and the other Paseo here are here, a linked host is away, and one that no daemon speaks for is unknown and not taken as here", async () => {
  const scope = createScope();
  try { expect(await scope.run(look)).toEqual({ at: ["here", "here", "away", "unknown"], here: ["a", "b"], one: ["a", "b", "c", "d"] }); }
  finally { await scope.close(); }
});
