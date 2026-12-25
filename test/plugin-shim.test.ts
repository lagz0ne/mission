import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pluginShim } from "../server/plugin-shim.ts";

test("isolated command directories use the physical system temp folder", async () => {
  const base = mkdtempSync(join(realpathSync(tmpdir()), "shim-"));
  const alias = join(base, "temp");
  const old = process.env.TMPDIR;
  const shim = pluginShim(async () => { throw new Error("unused"); }, () => true, true);
  try {
    symlinkSync(base, alias);
    process.env.TMPDIR = alias;
    const dir = await shim.open("lead", "ws");
    expect(dir).toBe(realpathSync(dir));
    expect(dir.startsWith(join(base, "mission-"))).toBe(true);
    expect(statSync(join(dir, "socket")).isSocket()).toBe(true);
  } finally {
    if (old === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = old;
    shim.close();
    rmSync(base, { recursive: true, force: true });
  }
});

test("lead PATH uses the socket, preserves both streams and exit code, then cleans up", async () => {
  const calls: unknown[] = [];
  const shim = pluginShim(async (agent, tool, input) => {
    calls.push({ agent, tool, input });
    return { text: "formatted", isError: true, run: { out: "line\n\n", err: "problem\n", exit: 3 } };
  }, () => true);
  const dir = await shim.open("lead", "ws");
  const run = async (args: string[], id = "lead", check = "") => {
    const p = Bun.spawn(["mission", ...args], { env: { PATH: dir + ":" + process.env.PATH, PASEO_AGENT_ID: id, MISSION_IN_CHECK: check }, stdout: "pipe", stderr: "pipe" });
    return { out: await new Response(p.stdout).text(), err: await new Response(p.stderr).text(), exit: await p.exited };
  };
  try {
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, "socket")).mode & 0o777).toBe(0o600);
    expect(await run(["leg", "show", "ops/test", "step", "--all"])).toEqual({ out: "line\n\n", err: "problem\n", exit: 3 });
    expect(calls[0]).toEqual({ agent: "lead", tool: "mission_leg_show", input: { mission: "ops/test", leg: "step", all: true } });
    const args = ["log", "ops/test", "-", "two words"];
    for (const id of ["", "other"]) expect((await run(args, id)).exit).toBe(1);
    expect((await run(args, "lead", "1")).exit).toBe(1);
    expect(calls.length).toBe(1);
    await run(args);
    expect(calls[1]).toMatchObject({ tool: "mission_log", input: { text: "two words" } });
    await run(["ledger", "ops/test"], "");
    expect(calls[2]).toMatchObject({ tool: "mission_ledger" });
    // the list of the pins is a read, a pin is not
    await run(["pin", "ops/test"], "", "1");
    expect(calls[3]).toMatchObject({ tool: "mission_pin", input: { mission: "ops/test" } });
    expect((await run(["pin", "ops/test", "a", "x"], "lead", "1")).exit).toBe(1);
    expect(calls.length).toBe(4);
    expect(shim.workspace("ws")).toBe(dir);
    expect(shim.workspace("elsewhere")).toBeUndefined();
    await shim.open("another", "ws");
    expect(shim.workspace("ws")).toBeUndefined();
  } finally { shim.close(); }
  expect(existsSync(dir)).toBe(false);
});
