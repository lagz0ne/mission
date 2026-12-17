// mission term: a lead opens a terminal for the human and waits for it. The made-up Paseo runs the terminal's command in
// a real shell, so the mark of the exit code is read from what the screen shows.
import { expect, test } from "bun:test";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";

import { disk } from "../../server/disk.ts";
import { type Opener, paseoLink } from "../../cmds/link.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission } from "../../src/mission/index.ts";
import type { Host, PaseoPort, TerminalRequest } from "../../src/mission/types.ts";
import { fakePort } from "../fake-paseo.ts";
import { NOW, ROOT, STATE, worldConfig } from "../world.ts";

const LEAD = "aaaaaaaa-1111-4111-8111-111111111111";

/** How the made-up terminal goes: its command runs; it is gone halfway; no one comes. */
type Way = "runs" | "gone" | "late";

function port(way: Way, terminals = true, workspaceId: string | null = "w1") {
  const opened: TerminalRequest[] = [], meta: unknown[] = [], killed: string[] = [];
  const base = fakePort(STATE, NOW);
  const p: PaseoPort = {
    ...base,
    agents: async () => [{ id: LEAD, title: "lead", status: "running", labels: {}, metadata: {}, workspaceId, cwd: ROOT, createdAt: "2026-12-01T00:00:00Z", background: false }],
    setAgentMetadata: async (_id, m) => { meta.push(m); },
    ...(terminals ? {
      openTerminal: async (r: TerminalRequest) => { opened.push(r); return "t1"; },
      followTerminal: async (_id: string, chunk: (text: string) => void, signal: AbortSignal) => {
        if (way === "gone") { chunk("\x1b[1m[sudo] password for you: \x1b[0m"); return "Terminal t1 not found"; }
        if (way === "late") return new Promise<string>((done) => signal.addEventListener("abort", () => done("stopped")));
        // in Paseo the shell stays after the mark until the terminal is ended; here it ends at once, so no sleep is left
        const r = opened[0], words = new TextDecoder();
        const child = Bun.spawn([r?.command ?? "false", ...(r?.args ?? []).map((x) => x.replace("sleep 600; ", ""))], { stdout: "pipe" });
        for await (const bytes of child.stdout) chunk(words.decode(bytes).replace(/\n/g, "\r\n"));
        return "";
      },
      killTerminal: async (id: string) => { killed.push(id); },
    } : {}),
  };
  return { p, opened, meta, killed };
}

async function term(argv: string[], p: PaseoPort, agentId = LEAD) {
  const said = { out: "", err: "" };
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: (t) => { said.out += t; }, say: (l) => { said.out += l + "\n"; }, err: (t) => { said.err += t; } }) });
  const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port: p, close: async () => {} }) }) });
  const app = mission({ cfg: { ...worldConfig(), cacheDir: `${ROOT}/cache` }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
  const live = await createScope({ clock: makeTestClock({ now: NOW }), capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
  const code = await live.run(app.main, { input: { argv: ["term", ...argv], agentId, taskActor: "", cwd: ROOT } });
  await live.close();
  return { code, ...said };
}

test("term runs the command in a terminal of the lead's workspace, tells the human, and gives its output and exit code", async () => {
  const f = port("runs");
  const r = await term(["--name", "apt update", "--", "sh", "-c", "echo hello; echo 'world'; exit 3"], f.p);
  expect(r.code).toBe(3);
  expect(r.out).toBe("hello\nworld\n");
  expect(r.err).toBe("mission: terminal t1 runs sh -c echo hello; echo 'world'; exit 3 in your workspace; the human is told; waiting up to 15 min\n");
  expect(f.opened[0]).toMatchObject({ cwd: ROOT, workspaceId: "w1", name: "apt update", command: "sh" });
  // while it waits, the lead's metadata says where the human types; after, it says nothing
  expect(f.meta).toEqual([{ terminal: { id: "t1", workspace: "w1", name: "apt update" } }, { terminal: null }]);
  expect(f.killed).toEqual(["t1"]);

  // with no title, the terminal says what it runs; a command that ends well exits 0
  const ok = port("runs");
  expect((await term(["--", "true"], ok.p)).code).toBe(0);
  expect(ok.opened[0]?.name).toBe("For you: true");
});

test("term says so when the terminal ends first or the human does not come in time", async () => {
  const gone = await term(["--", "sudo", "true"], port("gone").p);
  expect(gone.code).toBe(1);
  expect(gone.out).toBe("[sudo] password for you: \n");
  expect(gone.err).toEndWith("mission: terminal t1 ended before the command did: Terminal t1 not found\n");

  const late = port("late");
  const r = await term(["--wait", "0.001", "--", "sudo", "true"], late.p);
  expect(r.code).toBe(124);
  expect(r.err).toEndWith("mission: the human did not finish in 0.001 min: terminal t1 is ended\n");
  expect(late.killed).toEqual(["t1"]);
});

test("term refuses what it cannot do: no command, a wrong option or wait, no agent, no terminals, no workspace", async () => {
  const f = port("runs");
  const cases: [string[], PaseoPort, string, string][] = [
    [["--name", "x", "--"], f.p, LEAD, 'mission: give the command after --: mission term [--name "<title>"] [--wait <minutes>] -- <command> [<arg>...]\n'],
    [["--fast", "--", "true"], f.p, LEAD, 'mission: term: --fast is not an option; give the command after --: mission term [--name "<title>"] [--wait <minutes>] -- <command> [<arg>...]\n'],
    [["--wait", "soon", "--", "true"], f.p, LEAD, "mission: --wait takes minutes, more than 0\n"],
    [["--", "true"], f.p, "", "mission: run it as an agent: the terminal opens in your workspace, and PASEO_AGENT_ID is not set\n"],
    [["--", "true"], port("runs", false).p, LEAD, "mission: this way to Paseo has no terminals: run the mission bin on the daemon\n"],
    [["--", "true"], port("runs", true, null).p, LEAD, `mission: agent ${LEAD} has no workspace in Paseo\n`],
  ];
  for (const [argv, p, agent, err] of cases) {
    const r = await term(argv, p, agent);
    expect([r.code, r.err]).toEqual([1, err]);
  }
  expect(f.opened).toEqual([]);
});
