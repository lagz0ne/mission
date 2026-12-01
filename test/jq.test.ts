// The helpers that stand for jq, printf and sort.
import { expect, test } from "bun:test";
import { runCheckProcess } from "../server/core/check.ts";
import { runCli } from "../server/core/cli.ts";
import { collate, padBytes } from "../server/core/jq.ts";
import { fakePort } from "./fake-paseo.ts";
import { buildWorld, NOW, STATE, worldConfig } from "./world.ts";

test("collate gives the order of sort in an en_US.UTF-8 locale", () => {
  // the order that sort gave for these words on the box that made the golden files
  const sorted = [" a","a","a_","A","A-","a-1","a1","a b","a-b","a.b","a_b","ab","A_b","-b",".b","_b","b","b -","B "];
  expect([...sorted].reverse().sort(collate)).toEqual(sorted);
  expect([...sorted].sort(() => 0).sort(collate)).toEqual(sorted);
});

test("padBytes counts bytes, as printf of bash", () => {
  expect(padBytes("ab", 4)).toBe("ab  ");
  expect(padBytes("été", 6)).toBe("été ");
  expect(padBytes("abcdef", 4)).toBe("abcdef");
});

test("a start lets its lock go before it ends: the next start in the same process is not told to wait", async () => {
  buildWorld();
  const deps = { cfg: worldConfig(), agentId: "", now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) };
  for (let i = 0; i < 40; i++) {
    const r = await runCli(["start", "gamma/solo"], deps);
    expect(r.stderr).not.toContain("another start");
  }
}, 60_000);
